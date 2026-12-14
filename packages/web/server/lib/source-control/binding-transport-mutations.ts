import { isPlainObject, isSafeInteger, isTagString } from '../shared/guards.js';
import {
  assertExactStrings,
  assertRequiredString,
  bindingInputError,
  isOneOf,
  readContextError,
  requiredString,
} from './binding-input.js';
import { sourceControlProviderDescriptors } from './provider-descriptors.js';
import { fingerprintRemoteUrl, redactRemoteUrl } from './url-redaction.js';
import { carriedOverAuxiliaryGrant } from './saved-auxiliary-grant.js';
import {
  createHttpsCredentialReference,
  endpointIsInstanceOrigin,
  normalizeGitRemoteEndpoint,
  parseGitCredentialReference,
} from '../git/credential-resolver.js';
import { bindingSummary, isSafeRepositoryEndpoint, resolveBindingReadiness } from './binding-contract.js';
import type { BindingDraft } from './binding-contract.js';
import type { BindingServiceOptions, CloneBindingInput, BindingIntentRequest } from './binding-service-contracts.js';
import { hasExactKeys, providerOrigin, parseProviders, parseAuxiliary, normalizeProviderInstance } from './binding-parsing.js';
import { publicContext, staleBindingError, type BindingRepository } from './binding-repository.js';
import type { createBindingAuthority } from './binding-authority.js';

export const createTransportMutations = (
  { store, readTransportAccount, validateManagedSshCredential, resolveCheckoutAuxiliary }: BindingServiceOptions,
  { resolveTransport, readCurrent, sshUrlsFor, reachesInstance }: BindingRepository,
  validateGitTransportContext: ReturnType<typeof createBindingAuthority>['validateGitTransportContext'],
) => ({
  bindClonedRepository: async ({ directory, approvedEndpoint, transportMode, credentialId, unverifiedConfirmed, providerAccount, auxiliaryGrants = [] }: CloneBindingInput) => {
    if (!['system', 'managed', 'anonymous'].includes(transportMode)
      || (transportMode === 'anonymous' && (credentialId !== undefined || unverifiedConfirmed !== undefined
        || normalizeGitRemoteEndpoint(approvedEndpoint).protocol !== 'https'))
      || (transportMode === 'system' && (unverifiedConfirmed !== true || credentialId !== undefined))
      || (transportMode === 'managed' && !credentialId)) throw bindingInputError('Clone transport authority is invalid');
    if (transportMode === 'managed') {
      try {
        if (unverifiedConfirmed !== undefined || parseGitCredentialReference(credentialId).transport !== normalizeGitRemoteEndpoint(approvedEndpoint).protocol) {
          throw bindingInputError('Clone credential protocol does not match');
        }
      } catch { throw bindingInputError('Clone credential protocol does not match'); }
    }
    const context = await resolveTransport(directory);
    const remote = context.remotes.find((entry) => entry.name === 'origin');
    const fingerprint = fingerprintRemoteUrl(approvedEndpoint);
    if (!remote || [remote.fetch, remote.push].some((endpoint) => endpoint.rawUrl !== approvedEndpoint
      || endpoint.fingerprint !== fingerprint)) {
      throw bindingInputError('Cloned endpoints differ from the approved endpoint');
    }
    const endpoint = { displayUrl: redactRemoteUrl(approvedEndpoint), fingerprint };
    const selected: BindingDraft['remotes'][number] = { name: 'origin', fetch: endpoint, push: endpoint, mode: transportMode, readiness: 'ready' };
    if (credentialId) selected.credentialId = credentialId;
    const auxiliary = parseAuxiliary(auxiliaryGrants.map((grant) => {
      const input: NonNullable<Parameters<typeof parseAuxiliary>[0]>[number] = { kind: grant.kind, endpoint: grant.endpoint, mode: grant.transportMode };
      if (grant.credentialId) input.credentialId = grant.credentialId;
      if (grant.transportMode === 'system') input.unverifiedConfirmed = grant.unverifiedConfirmed;
      return input;
    }));
    const cloneSshUrls = providerAccount ? await sshUrlsFor([providerAccount]) : new Map();
    const providers = providerAccount
      ? await parseProviders([{ ...providerAccount, primaryRemote: 'origin' }], [{ name: 'origin', fetch: endpoint, push: endpoint }],
        { reachesInstance, sshUrls: cloneSshUrls })
      : [];
    return store.compareAndSwap(context.repositoryId, 0, {
      configRevision: context.configRevision, providers, remotes: [selected], auxiliary,
      state: bindingSummary({ providers, remotes: [selected], auxiliary }),
    });
  },
  configureTransportBinding: async (input: BindingIntentRequest) => {
    const keys = ['directory', 'expectedRepositoryId', 'expectedRevision', 'expectedConfigRevision',
      'expectedFetchFingerprint', 'expectedPushFingerprint', 'remote', 'transport'];
    if (!isPlainObject(input) || !isOneOf(['system', 'https', 'ssh', 'anonymous'] as const, input.transport)
      || !hasExactKeys(input, [...keys, ...(input.transport === 'system' ? ['unverifiedConfirmed']
        : input.transport === 'https' ? ['credentialAccount'] : input.transport === 'ssh' ? ['sshCredentialId'] : [])])) {
      throw bindingInputError('Git transport binding intent is invalid');
    }
    if (input.transport === 'system' && input.unverifiedConfirmed !== true) {
      throw bindingInputError('Explicit confirmation of unverified System Git is required');
    }
    assertExactStrings(input, ['expectedRepositoryId', 'expectedConfigRevision', 'expectedFetchFingerprint', 'expectedPushFingerprint', 'remote'] as const);
    if (!isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
      throw bindingInputError('expectedRevision is required');
    }
    const context = await resolveTransport(input.directory);
    const current = await readCurrent(context);
    const conflict = (authority = current) => staleBindingError('Repository transport authority changed. Reload before editing.', authority);
    if (context.repositoryId !== input.expectedRepositoryId || current.revision !== input.expectedRevision
      || context.configRevision !== input.expectedConfigRevision) throw conflict();
    const remote = context.remotes.find((candidate) => candidate.name === input.remote);
    if (!remote || !remote.fetch || !remote.push
      || remote.fetch.fingerprint !== input.expectedFetchFingerprint
      || remote.push.fingerprint !== input.expectedPushFingerprint) throw conflict();
    const binding = current.binding;
    if (input.transport === 'anonymous' && normalizeGitRemoteEndpoint(remote.fetch.rawUrl).protocol !== 'https') {
      throw readContextError('RUNTIME_UNSUPPORTED', 'Anonymous Git transport requires HTTPS', 501);
    }
    let credentialId;
    if (input.transport === 'ssh') {
      for (const endpoint of [remote.fetch, remote.push]) {
        if (normalizeGitRemoteEndpoint(endpoint.rawUrl).protocol !== 'ssh') throw bindingInputError('Managed SSH credentials require SSH endpoints');
      }
      if (!(validateManagedSshCredential instanceof Function)) throw readContextError('RUNTIME_UNSUPPORTED', 'Managed SSH inventory is unavailable', 501);
      credentialId = requiredString(input.sshCredentialId, 'SSH credential reference');
      try { await validateManagedSshCredential(credentialId); }
      catch { throw bindingInputError('Selected managed SSH credential is unavailable'); }
    }
    if (input.transport === 'https') {
      const account = input.credentialAccount;
      if (!isPlainObject(account) || !hasExactKeys(account, ['provider', 'instance', 'accountId'])
        || !isTagString(account.provider) || !sourceControlProviderDescriptors.has(account.provider)) throw bindingInputError('Credential account is invalid');
      const reference = {
        provider: account.provider,
        instance: normalizeProviderInstance(account.provider, account.instance),
        accountId: requiredString(account.accountId, 'credential accountId'),
      };
      if (reference.accountId !== account.accountId) throw bindingInputError('Credential account is invalid');
      const origin = providerOrigin(reference.provider, reference.instance);
      for (const endpoint of [remote.fetch, remote.push]) {
        let parsed;
        try { parsed = normalizeGitRemoteEndpoint(endpoint.rawUrl); }
        catch { throw bindingInputError('Managed HTTPS endpoint is invalid'); }
        if (!endpointIsInstanceOrigin(sourceControlProviderDescriptors.get(reference.provider), origin, parsed)) {
          throw bindingInputError('Credential account does not match the HTTPS endpoint');
        }
      }
      const resolved = await readTransportAccount?.(reference);
      const id = resolved?.credentialId;
      const revision = resolved?.credentialRevision;
      const providerUserId = resolved?.providerUserId;
      const secret = resolved?.secret;
      if (id !== reference.accountId || resolved?.status !== 'valid'
        || !isSafeInteger(revision) || revision < 1
        || !isTagString(providerUserId) || !providerUserId.startsWith(`${reference.instance}#`)
        || !isTagString(secret) || !secret || /[\r\n\0]/.test(secret)) {
        throw bindingInputError('Selected credential account is unavailable');
      }
      credentialId = createHttpsCredentialReference({
        provider: reference.provider,
        instance: reference.instance,
        credentialId: id,
        credentialRevision: revision,
        providerUserId,
      });
    }
    const selected: BindingDraft['remotes'][number] = {
      name: remote.name,
      fetch: { displayUrl: remote.fetch.displayUrl, fingerprint: remote.fetch.fingerprint },
      push: { displayUrl: remote.push.displayUrl, fingerprint: remote.push.fingerprint },
      mode: input.transport === 'anonymous' ? 'anonymous' : input.transport === 'system' ? 'system' : 'managed',
      readiness: 'ready',
    };
    if (credentialId) selected.credentialId = credentialId;
    const remotes: BindingDraft['remotes'] = [...(binding?.remotes ?? [])];
    const index = remotes.findIndex((entry) => entry.name === selected.name);
    if (index < 0) remotes.push(selected);
    else remotes[index] = selected;
    const latest = await resolveTransport(input.directory);
    if (latest.repositoryId !== context.repositoryId || latest.configRevision !== context.configRevision) {
      throw conflict(await readCurrent(latest));
    }
    const latestRemote = latest.remotes.find((entry) => entry.name === remote.name);
    if (!latestRemote || !latestRemote.fetch || !latestRemote.push
      || latestRemote.fetch.fingerprint !== remote.fetch.fingerprint
      || latestRemote.push.fingerprint !== remote.push.fingerprint) throw conflict(await readCurrent(latest));
    const record = await store.compareAndSwap(context.repositoryId, input.expectedRevision, {
      ...(binding ?? { providers: [], auxiliary: [], state: 'bound' }),
      configRevision: context.configRevision, remotes,
    });
    return { repository: publicContext(context), ...record, binding: resolveBindingReadiness(record.binding, context) };
  },
  removeTransportBinding: async (input: BindingIntentRequest) => {
    const keys = ['directory', 'expectedRepositoryId', 'expectedRevision', 'expectedConfigRevision',
      'expectedFetchFingerprint', 'expectedPushFingerprint', 'remote'];
    if (!isPlainObject(input) || !hasExactKeys(input, keys)) {
      throw bindingInputError('Git transport binding removal intent is invalid');
    }
    assertExactStrings(input, ['expectedRepositoryId', 'expectedConfigRevision', 'expectedFetchFingerprint', 'expectedPushFingerprint', 'remote'] as const);
    if (!isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw bindingInputError('expectedRevision is required');
    }
    const context = await resolveTransport(input.directory);
    const current = await readCurrent(context);
    const conflict = (authority = current) => staleBindingError('Repository transport authority changed. Reload before removing it.', authority);
    if (context.repositoryId !== input.expectedRepositoryId || context.configRevision !== input.expectedConfigRevision
      || current.revision !== input.expectedRevision || !current.binding) throw conflict();
    const remote = context.remotes.find((candidate) => candidate.name === input.remote);
    const grant = current.binding.remotes.find((candidate) => candidate.name === input.remote);
    if (!remote || !remote.fetch || !remote.push
      || remote.fetch.fingerprint !== input.expectedFetchFingerprint
      || remote.push.fingerprint !== input.expectedPushFingerprint
      || !grant || grant.fetch.fingerprint !== input.expectedFetchFingerprint
      || grant.push.fingerprint !== input.expectedPushFingerprint) throw conflict();
    const latest = await resolveTransport(input.directory);
    if (latest.repositoryId !== context.repositoryId || latest.configRevision !== context.configRevision) {
      throw conflict(await readCurrent(latest));
    }
    const latestRemote = latest.remotes.find((candidate) => candidate.name === input.remote);
    if (!latestRemote || !latestRemote.fetch || !latestRemote.push
      || latestRemote.fetch.fingerprint !== remote.fetch.fingerprint
      || latestRemote.push.fingerprint !== remote.push.fingerprint) throw conflict(await readCurrent(latest));
    const remotes = current.binding.remotes.filter((candidate) => candidate.name !== input.remote);
    const record = await store.compareAndSwap(context.repositoryId, input.expectedRevision, {
      ...current.binding,
      remotes,
      state: bindingSummary({ ...current.binding, remotes }),
    });
    return { repository: publicContext(context), ...record, binding: resolveBindingReadiness(record.binding, context) };
  },
  configureAuxiliaryBinding: async (input: BindingIntentRequest) => {
    const commonKeys = [
      'operation', 'directory', 'expectedRepositoryId', 'expectedRevision', 'expectedConfigRevision',
      'parentRemote', 'expectedParentFingerprint', 'kind', 'path', 'expectedEndpointFingerprint',
    ];
    const extraKeys = input?.operation === 'configure'
      ? input.transport === 'system' ? ['transport', 'unverifiedConfirmed']
        : input.transport === 'https' ? ['transport', 'credentialAccount']
          : input.transport === 'ssh' ? ['transport', 'sshCredentialId'] : ['transport']
      : [];
    if (!isPlainObject(input) || !isOneOf(['configure', 'remove'] as const, input.operation)
      || input.operation === 'configure' && !isOneOf(['system', 'https', 'ssh', 'anonymous'] as const, input.transport)
      || !hasExactKeys(input, commonKeys, extraKeys)
      || !isOneOf(['submodule', 'lfs'] as const, input.kind)
      || !(resolveCheckoutAuxiliary instanceof Function)) {
      throw bindingInputError('Git auxiliary binding intent is invalid');
    }
    if (!isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw bindingInputError('expectedRevision is required');
    }
    assertExactStrings(input, ['expectedRepositoryId', 'expectedConfigRevision', 'parentRemote',
      'expectedParentFingerprint', 'expectedEndpointFingerprint'] as const);
    const checkoutPath = requiredString(input.path, 'path');
    if (checkoutPath !== input.path || checkoutPath.length > 4096 || new RegExp(String.raw`[\0-\x1f\x7f]`).test(checkoutPath)
      || checkoutPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(checkoutPath)
      || checkoutPath.includes('\\') || checkoutPath === '..' || checkoutPath.startsWith('../')
      || checkoutPath.includes('/../')) throw bindingInputError('path is invalid');
    if (input.operation === 'configure' && input.transport === 'system' && input.unverifiedConfirmed !== true) {
      throw bindingInputError('Explicit confirmation of unverified System Git is required');
    }
    assertRequiredString(input.directory, 'directory');
    const context = await resolveTransport(input.directory);
    const current = await readCurrent(context);
    const conflict = (authority = current) => staleBindingError('Repository auxiliary authority changed. Reload before editing.', authority);
    if (context.repositoryId !== input.expectedRepositoryId || context.configRevision !== input.expectedConfigRevision
      || current.revision !== input.expectedRevision || !current.binding) throw conflict();
    const parent = context.remotes.find((entry) => entry.name === input.parentRemote);
    if (!parent || !parent.fetch || parent.fetch.fingerprint !== input.expectedParentFingerprint) throw conflict();
    const parentAuthority = await validateGitTransportContext({
      directory: input.directory,
      repositoryId: input.expectedRepositoryId,
      bindingRevision: input.expectedRevision,
      configRevision: input.expectedConfigRevision,
      remote: input.parentRemote,
      endpointKind: 'fetch',
    });
    const { directory, parentRemote, kind } = input;
    const discover = () => resolveCheckoutAuxiliary({
      directory,
      parentEndpoint: parentAuthority.endpoint,
      parentRemoteName: parentRemote,
      kind,
      path: checkoutPath,
    });
    const discovered = await discover();
    if (!discovered || discovered.kind !== input.kind || discovered.path !== checkoutPath
      || discovered.endpoint?.fingerprint !== input.expectedEndpointFingerprint
      || !isSafeRepositoryEndpoint(discovered.endpoint)) throw conflict();

    const auxiliary: BindingDraft['auxiliary'] = [...current.binding.auxiliary];
    const exactIndex = auxiliary.findIndex((entry) => entry.kind === input.kind
      && entry.endpoint.fingerprint === discovered.endpoint.fingerprint);
    const carried = exactIndex < 0 && discovered.rawEndpoint
      ? carriedOverAuxiliaryGrant(auxiliary, input.kind, discovered.rawEndpoint, discovered.derivedFromRemote) : undefined;
    const targetIndex = carried ? auxiliary.indexOf(carried) : exactIndex;
    if (input.operation === 'remove') {
      if (targetIndex < 0) throw conflict();
      auxiliary.splice(targetIndex, 1);
    } else {
      const endpointProtocol = normalizeGitRemoteEndpoint(discovered.endpoint.displayUrl).protocol;
      if (input.transport === 'anonymous' && endpointProtocol !== 'https') {
        throw readContextError('RUNTIME_UNSUPPORTED', 'Anonymous auxiliary transport requires HTTPS', 501);
      }
      let credentialId;
      if (input.transport === 'ssh') {
        if (endpointProtocol !== 'ssh') throw bindingInputError('Managed SSH credentials require an SSH endpoint');
        if (!(validateManagedSshCredential instanceof Function)) {
          throw readContextError('RUNTIME_UNSUPPORTED', 'Managed SSH inventory is unavailable', 501);
        }
        credentialId = requiredString(input.sshCredentialId, 'SSH credential reference');
        try { await validateManagedSshCredential(credentialId); }
        catch { throw bindingInputError('Selected managed SSH credential is unavailable'); }
      } else if (input.transport === 'https') {
        if (!['https', 'http'].includes(endpointProtocol)) throw bindingInputError('Managed HTTPS credentials require an HTTPS endpoint');
        const account = input.credentialAccount;
        if (!isPlainObject(account) || !hasExactKeys(account, ['provider', 'instance', 'accountId'])
          || !isTagString(account.provider) || !sourceControlProviderDescriptors.has(account.provider)) throw bindingInputError('Credential account is invalid');
        const reference = {
          provider: account.provider,
          instance: normalizeProviderInstance(account.provider, account.instance),
          accountId: requiredString(account.accountId, 'credential accountId'),
        };
        if (reference.accountId !== account.accountId) throw bindingInputError('Credential account is invalid');
        const origin = providerOrigin(reference.provider, reference.instance);
        const endpoint = normalizeGitRemoteEndpoint(discovered.endpoint.displayUrl);
        if (!endpointIsInstanceOrigin(sourceControlProviderDescriptors.get(reference.provider), origin, endpoint)) {
          throw bindingInputError('Credential account does not match the HTTPS endpoint');
        }
        const resolved = await readTransportAccount?.(reference);
        const secret = resolved?.secret;
        if (resolved?.credentialId !== reference.accountId || resolved?.status !== 'valid'
          || !Number.isSafeInteger(resolved?.credentialRevision) || resolved.credentialRevision < 1
          || !isTagString(resolved?.providerUserId) || !resolved.providerUserId.startsWith(`${reference.instance}#`)
          || !isTagString(secret) || !secret || /[\r\n\0]/.test(secret)) {
          throw bindingInputError('Selected credential account is unavailable');
        }
        credentialId = createHttpsCredentialReference({
          provider: reference.provider,
          instance: reference.instance,
          credentialId: resolved.credentialId,
          credentialRevision: resolved.credentialRevision,
          providerUserId: resolved.providerUserId,
        });
      }
      const selected: BindingDraft['auxiliary'][number] = {
        kind: input.kind,
        endpoint: discovered.endpoint,
        mode: input.transport === 'system' ? 'system' : input.transport === 'anonymous' ? 'anonymous' : 'managed',
        readiness: 'ready',
      };
      if (credentialId) selected.credentialId = credentialId;
      if (targetIndex < 0) auxiliary.push(selected);
      else auxiliary[targetIndex] = selected;
    }
    const latest = await resolveTransport(input.directory);
    if (latest.repositoryId !== context.repositoryId || latest.configRevision !== context.configRevision) {
      throw conflict(await readCurrent(latest));
    }
    const latestParent = latest.remotes.find((entry) => entry.name === input.parentRemote);
    if (!latestParent || !latestParent.fetch
      || latestParent.fetch.fingerprint !== parent.fetch.fingerprint) throw conflict(await readCurrent(latest));
    const rediscovered = await discover();
    if (!rediscovered || rediscovered.kind !== input.kind || rediscovered.path !== checkoutPath
      || rediscovered.endpoint?.fingerprint !== discovered.endpoint.fingerprint
      || rediscovered.endpoint?.displayUrl !== discovered.endpoint.displayUrl) throw conflict(await readCurrent(latest));
    const record = await store.compareAndSwap(context.repositoryId, input.expectedRevision, {
      ...current.binding,
      auxiliary,
      state: bindingSummary({ ...current.binding, auxiliary }),
    });
    return { repository: publicContext(context), ...record, binding: resolveBindingReadiness(record.binding, context) };
  },
});
