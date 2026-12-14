import { isPlainObject, isSafeInteger, isTagString } from '../shared/guards.js';
import { bindingInputError, mutationContextError, readContextError, requiredString } from './binding-input.js';
import { isProviderId } from './provider-id.js';
import { sourceControlProviderDescriptors } from './provider-descriptors.js';
import { fingerprintRemoteUrl } from './url-redaction.js';
import { credentialServesEndpoint, savedAuxiliaryGrant } from './saved-auxiliary-grant.js';
import { normalizeGitRemoteEndpoint } from '../git/credential-resolver.js';
import { scpRemoteReaches } from '../git/ssh-host-alias.js';
import { allowsTopLevelProjects } from './project-path.js';
import { parseSshUrl } from './ssh-url.js';
import type { BindingDraft } from './binding-contract.js';
import type { ReadContextRequest } from './provider-contract.js';
import type {
  RepositoryIdentity,
  TransportContextInput,
  AuxiliaryContextInput,
  TransportAuthority,
  AuxiliaryAuthority,
  BindingMutationTarget,
  PresentedBinding,
  MutationContextBody,
} from './binding-service-contracts.js';
import { hasExactKeys, isInteger, normalizeProviderInstance } from './binding-parsing.js';
import { staleBindingError, type BindingRepository } from './binding-repository.js';

const inheritedAuxiliaryGrant = (binding: PresentedBinding | null, parentRemote: string | undefined, rawEndpoint: string): {
  mode: 'system' | 'managed' | 'anonymous'; readiness: 'ready'; credentialId?: string;
} | null => {
  if (!binding) return { mode: 'system', readiness: 'ready' };
  const parent = parentRemote ? binding.remotes.find((entry) => entry.name === parentRemote) : null;
  if (!parent || parent.readiness !== 'ready') return null;
  if (parent.mode === 'system') return { mode: 'system', readiness: 'ready' };
  let endpointHost;
  let parentHost;
  try {
    endpointHost = normalizeGitRemoteEndpoint(rawEndpoint).host;
    parentHost = normalizeGitRemoteEndpoint(parent.fetch.displayUrl).host;
  } catch {
    return null;
  }
  if (!endpointHost || endpointHost !== parentHost) return null;
  if (parent.mode === 'managed') {
    return parent.credentialId && credentialServesEndpoint(parent.credentialId, rawEndpoint)
      ? { mode: 'managed', readiness: 'ready', credentialId: parent.credentialId }
      : null;
  }
  return { mode: parent.mode, readiness: 'ready' };
};

const identityRemoteGrant = (binding: PresentedBinding) => {
  const ready = binding.remotes.filter((entry) => entry.readiness === 'ready');
  const primary = binding.providers[0]?.primaryRemote;
  return ready.find((entry) => entry.name === primary)
    ?? ready.find((entry) => entry.name === 'origin')
    ?? ready[0] ?? null;
};

const endpointAuthority = (url: string) => {
  try {
    const { protocol, host, port } = normalizeGitRemoteEndpoint(url);
    return `${protocol}://${host}:${port}`;
  } catch {
    return null;
  }
};

export const inheritedRemoteGrant = (binding: PresentedBinding, remote: RepositoryIdentity['remotes'][number]) => {
  const parent = identityRemoteGrant(binding);
  if (!parent || !remote.fetch || !remote.push) return null;
  if (parent.mode !== 'system') {
    const origin = endpointAuthority(parent.fetch.displayUrl);
    const reachable = [remote.fetch, remote.push]
      .every((endpoint) => origin && endpointAuthority(endpoint.rawUrl ?? endpoint.displayUrl) === origin);
    if (!reachable) return null;
  }
  const grant: BindingDraft['remotes'][number] & { inherited: true } = {
    name: remote.name,
    fetch: { displayUrl: remote.fetch.displayUrl, fingerprint: remote.fetch.fingerprint },
    push: { displayUrl: remote.push.displayUrl, fingerprint: remote.push.fingerprint },
    mode: parent.mode,
    readiness: 'ready',
    inherited: true,
  };
  if (parent.mode === 'managed') grant.credentialId = parent.credentialId;
  return Object.freeze(grant);
};

const implicitSystemRemote = (remote: RepositoryIdentity['remotes'][number]): {
  name: string; mode: 'system'; readiness: 'ready'; credentialId?: never;
  fetch: { fingerprint: string | undefined }; push: { fingerprint: string | undefined };
} => Object.freeze({
  name: remote.name, mode: 'system' as const, readiness: 'ready' as const,
  fetch: { fingerprint: remote.fetch?.fingerprint }, push: { fingerprint: remote.push?.fingerprint },
});

const unavailableProviderError = () => {
  const error = Object.assign(new Error('Source control provider is unavailable'), { code: 'SOURCE_CONTROL_PROVIDER_UNAVAILABLE', status: 422 });
  return error;
};

export const hostOf = (value: string | null | undefined) => {
  const text = String(value ?? '').trim();
  if (!text) return null;
  try { return new URL(text.includes('://') ? text : `https://${text}`).hostname.toLowerCase() || null; }
  catch {
    const scp = text.match(/^(?:[^@/:\s]+@)?([^/:\s]+):/);
    return scp?.[1]?.toLowerCase() ?? null;
  }
};

const transportContextError = (message: string) => readContextError(
  'INVALID_GIT_TRANSPORT_CONTEXT',
  message,
  400,
);

const parseTarget = <Value>(value: Value, provider: string) => {
  if (!isPlainObject(value)
    || !hasExactKeys(value, ['project'], ['number', 'head', 'base', 'headSha'])
    || !isPlainObject(value.project)
    || !hasExactKeys(value.project, ['owner', 'name'])) {
    throw mutationContextError('Source control mutation target is invalid');
  }
  const target: BindingMutationTarget = {
    project: {
      owner: allowsTopLevelProjects(sourceControlProviderDescriptors.get(provider)) && value.project.owner === ''
        ? '' : requiredString(value.project.owner, 'target project owner', mutationContextError),
      name: requiredString(value.project.name, 'target project name', mutationContextError),
    },
  };
  if (value.number !== undefined) {
    if (!isSafeInteger(value.number) || value.number < 1) throw mutationContextError('target number is invalid');
    target.number = value.number;
  }
  for (const key of ['head', 'base', 'headSha'] as const) {
    if (value[key] !== undefined) target[key] = requiredString(value[key], `target ${key}`, mutationContextError);
  }
  return target;
};

export const createBindingAuthority = ({
  resolve, resolveTransport, readCurrent, readSshUrls, reachesInstance,
}: BindingRepository) => {
  const endpointMatchesSshUrl = (displayUrl: string, sshUrl: string | null) => {
    if (!sshUrl) return false;
    const configured = parseSshUrl(sshUrl);
    if (!configured) return false;
    try {
      const endpoint = normalizeGitRemoteEndpoint(displayUrl);
      return endpoint.protocol === 'ssh' && endpoint.host === configured.host && endpoint.port === configured.port;
    } catch {
      return false;
    }
  };

  const validateAuthority = async (input: ReadContextRequest | MutationContextBody, makeContextError: typeof bindingInputError, makeRequiredFieldError = makeContextError) => {
    if (!isPlainObject(input)) throw makeContextError('Source control read context is required');
    const directory = requiredString(input.directory, 'directory', makeRequiredFieldError);
    const repositoryId = requiredString(input.repositoryId, 'repositoryId', makeRequiredFieldError);
    const provider = requiredString(input.provider, 'provider', makeRequiredFieldError);
    if (!isProviderId(provider)) throw makeContextError('Source control provider is invalid');
    if (!sourceControlProviderDescriptors.has(provider)) throw unavailableProviderError();
    const instance = normalizeProviderInstance(provider, input.instance, makeRequiredFieldError);
    const accountId = requiredString(input.accountId, 'accountId', makeRequiredFieldError);
    const primaryRemote = requiredString(input.primaryRemote, 'primaryRemote', makeRequiredFieldError);
    const bindingRevision = input.bindingRevision;
    if (!isInteger(bindingRevision) || bindingRevision < 0) throw makeContextError('bindingRevision is required');

    const context = await resolve(directory);
    if (context.repositoryId !== repositoryId) {
      throw readContextError('SOURCE_CONTROL_BINDING_REPOSITORY_MISMATCH', 'Source control repository binding does not match this directory', 409);
    }
    const current = await readCurrent(context);
    if (current.revision !== bindingRevision || (current.binding && current.binding.revision !== bindingRevision)) {
      throw staleBindingError('Source control repository binding changed', current);
    }
    const providers = current.binding?.providers ?? [];
    const boundProvider = providers.find((candidate) => candidate.provider === provider
      && normalizeProviderInstance(candidate.provider, candidate.instance) === instance
      && candidate.accountId === accountId
      && candidate.primaryRemote === primaryRemote);
    if (!boundProvider) {
      const boundToHost = providers.some((candidate) => candidate.provider === provider
        && candidate.readiness !== 'account-unavailable'
        && normalizeProviderInstance(candidate.provider, candidate.instance) === instance);
      const remote = context.remotes.find((candidate) => candidate.name === primaryRemote);
      const remoteHost = remote ? hostOf(remote.fetch.displayUrl) : null;
      const onWebHost = Boolean(remoteHost) && remoteHost === hostOf(instance);
      if (!onWebHost && remote && !(await scpRemoteReaches(remote.fetch.displayUrl, hostOf(instance), reachesInstance))) {
        const sshUrl = (await readSshUrls([[provider, instance]])).get(`${provider}\0${instance}`) ?? null;
        if (!endpointMatchesSshUrl(remote.fetch.displayUrl, sshUrl)) {
          throw readContextError('SOURCE_CONTROL_BINDING_CONTEXT_MISMATCH', 'Source control repository binding context does not match', 409);
        }
      }
      if (boundToHost || !remoteHost) {
        throw readContextError('SOURCE_CONTROL_BINDING_CONTEXT_MISMATCH', 'Source control repository binding context does not match', 409);
      }
      return { directory, repositoryId, provider, instance, accountId, bindingRevision, primaryRemote };
    }
    if (boundProvider.readiness === 'config-changed') throw staleBindingError('Source control repository remote changed', current);
    if (boundProvider.readiness !== 'ready') {
      throw readContextError('SOURCE_CONTROL_BINDING_NEEDS_ATTENTION', 'Source control provider binding needs attention', 409);
    }
    if (!context.remotes.some((remote) => remote.name === primaryRemote)) {
      throw staleBindingError('Source control repository remote changed', current);
    }
    return { directory, repositoryId, provider, instance, accountId, bindingRevision, primaryRemote };
  };
  const invalidReadInput = (message: string) => readContextError('INVALID_SOURCE_CONTROL_READ_CONTEXT', message, 400);

  const validateGitTransportContext = async (input: TransportContextInput) => {
    const requiredKeys = ['directory', 'repositoryId', 'bindingRevision', 'configRevision', 'remote', 'endpointKind'];
    if (!isPlainObject(input) || !hasExactKeys(input, requiredKeys)) {
      throw transportContextError('Git transport context is invalid');
    }
    const directory = requiredString(input.directory, 'directory', transportContextError);
    const repositoryId = requiredString(input.repositoryId, 'repositoryId', transportContextError);
    const configRevision = requiredString(input.configRevision, 'configRevision', transportContextError);
    const remote = requiredString(input.remote, 'remote', transportContextError);
    const endpointKind = input.endpointKind;
    if (endpointKind !== 'fetch' && endpointKind !== 'push') {
      throw transportContextError('endpointKind is invalid');
    }
    const bindingRevision = input.bindingRevision;
    if (!Number.isInteger(bindingRevision) || bindingRevision < 0) {
      throw transportContextError('bindingRevision is required');
    }

    const context = await resolveTransport(directory);
    const transportRevision = requiredString(context.transportRevision, 'transportRevision', transportContextError);
    const current = await readCurrent(context);
    const conflict = (message: string) => staleBindingError(message, current);
    if (context.repositoryId !== repositoryId) throw conflict('Git transport repository changed');
    if (current.revision !== bindingRevision || (current.binding && current.binding.revision !== bindingRevision)) {
      throw conflict('Git transport binding changed');
    }
    if (context.configRevision !== configRevision) {
      throw conflict('Git transport repository remotes changed');
    }
    const repositoryRemote = context.remotes.find((candidate) => candidate.name === remote);
    const boundRemote = current.binding
      ? current.binding.remotes.find((candidate) => candidate.name === remote)
      ?? (repositoryRemote ? inheritedRemoteGrant(current.binding, repositoryRemote) : null)
      : (repositoryRemote ? implicitSystemRemote(repositoryRemote) : null);
    if (!repositoryRemote || !boundRemote) throw conflict('Git transport remote binding changed');
    if (boundRemote.readiness !== 'ready') {
      throw Object.assign(conflict('Git transport remote binding needs attention'), { reason: 'needs-attention' });
    }
    const endpoint = repositoryRemote[endpointKind];
    const boundEndpoint = boundRemote[endpointKind];
    if (!endpoint?.rawUrl || !endpoint.fingerprint || boundEndpoint?.fingerprint !== endpoint.fingerprint) {
      throw conflict('Git transport endpoint changed');
    }
    if (boundRemote.mode === 'managed' && !boundRemote.credentialId) {
      throw conflict('Managed Git transport credential is missing');
    }
    if (boundRemote.mode === 'anonymous') {
      if (endpointKind === 'push') throw readContextError('INVALID_REQUEST', 'Anonymous Git transport is read-only', 400);
      if (normalizeGitRemoteEndpoint(endpoint.rawUrl).protocol !== 'https') throw readContextError('RUNTIME_UNSUPPORTED', 'Anonymous Git transport requires HTTPS', 501);
    }

    const authority: TransportAuthority = {
      directory,
      repositoryId,
      bindingRevision,
      configRevision,
      transportRevision,
      remote,
      endpointKind,
      endpoint: endpoint.rawUrl,
      endpointFingerprint: endpoint.fingerprint,
      transportMode: boundRemote.mode,
    };
    if (boundRemote.credentialId) authority.credentialId = boundRemote.credentialId;
    const primaryOf = (current.binding?.providers ?? [])
      .filter((candidate) => candidate.primaryRemote === remote && candidate.readiness === 'ready'
        && sourceControlProviderDescriptors.has(candidate.provider))
      .map((candidate) => candidate.provider);
    if (primaryOf.length) authority.primaryOf = primaryOf;
    return Object.freeze(authority);
  };
  const validateGitAuxiliaryContext = async (input: AuxiliaryContextInput) => {
    const requiredKeys = ['directory', 'repositoryId', 'bindingRevision', 'configRevision', 'kind', 'rawEndpoint'];
    if (!isPlainObject(input) || !hasExactKeys(input, requiredKeys, ['parentRemote', 'derivedFromRemote'])
      || !['submodule', 'lfs'].includes(input.kind)) {
      throw transportContextError('Git auxiliary transport context is invalid');
    }
    const directory = requiredString(input.directory, 'directory', transportContextError);
    const repositoryId = requiredString(input.repositoryId, 'repositoryId', transportContextError);
    const configRevision = requiredString(input.configRevision, 'configRevision', transportContextError);
    const rawEndpoint = requiredString(input.rawEndpoint, 'rawEndpoint', transportContextError);
    if (!Number.isInteger(input.bindingRevision) || input.bindingRevision < 0) {
      throw transportContextError('bindingRevision is required');
    }
    const context = await resolveTransport(directory);
    const current = await readCurrent(context);
    const conflict = (message: string) => staleBindingError(message, current);
    if (context.repositoryId !== repositoryId || context.configRevision !== configRevision) {
      throw conflict('Git auxiliary repository authority changed');
    }
    if (current.revision !== input.bindingRevision
      || (current.binding && current.binding.revision !== input.bindingRevision)) {
      throw conflict('Git auxiliary binding changed');
    }
    const fingerprint = fingerprintRemoteUrl(rawEndpoint);
    const saved = savedAuxiliaryGrant(current.binding?.auxiliary ?? [], input.kind, rawEndpoint, isTagString(input.derivedFromRemote) ? input.derivedFromRemote : undefined);
    const grant = saved === undefined ? inheritedAuxiliaryGrant(current.binding, input.parentRemote, rawEndpoint) : saved;
    if (!grant || grant.readiness !== 'ready') throw readContextError('GIT_AUXILIARY_AUTHORIZATION_REQUIRED', 'Git auxiliary endpoint authorization is required', 409);
    const authority: AuxiliaryAuthority = {
      directory, repositoryId, bindingRevision: input.bindingRevision, configRevision,
      transportRevision: requiredString(context.transportRevision, 'transportRevision', transportContextError),
      kind: input.kind, endpoint: rawEndpoint, endpointFingerprint: fingerprint,
      transportMode: grant.mode,
    };
    if (grant.credentialId) authority.credentialId = grant.credentialId;
    return Object.freeze(authority);
  };

  return {
    validateReadContext: (input: ReadContextRequest) => validateAuthority(input, invalidReadInput, bindingInputError),
    validateMutationContext: async (input: MutationContextBody) => {
      const context = await validateAuthority(input, mutationContextError);
      const repository = await resolve(context.directory);
      const current = await readCurrent(repository);
      if (current.binding?.remotes.some((grant) => grant.readiness === 'config-changed')) {
        throw staleBindingError('Source control repository remotes changed', current);
      }
      return {
        ...context,
        idempotencyKey: requiredString(isPlainObject(input) ? input.idempotencyKey : undefined, 'idempotencyKey', mutationContextError),
        target: parseTarget(isPlainObject(input) ? input.target : undefined, context.provider),
      };
    },
    validateGitTransportContext,
    validateGitAuxiliaryContext,
  };
};
