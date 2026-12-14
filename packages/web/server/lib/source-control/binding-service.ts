import { isPlainObject, isSafeInteger, isTagString } from '../shared/guards.js';
import { bindingInputError, isOneOf, readContextError, requiredString } from './binding-input.js';
import { isProviderId, isProviderUsername } from './provider-id.js';
import { sourceControlProviderDescriptors } from './provider-descriptors.js';
import { parseGitCredentialReference } from '../git/credential-resolver.js';
import { sshHostNameOf, withSshHostNames } from '../git/ssh-host-alias.js';
import { resolveBindingReadiness } from './binding-contract.js';
import type { SourceControlManagedCredentialPresentation } from './binding-types.js';
import type { AccountIdentity } from './provider-contract.js';
import type {
  BindingServiceOptions,
  PlannedRemote,
  BindingRead,
  BindingIntent,
  BindingIntentRequest,
  AccountIdentityRequest,
} from './binding-service-contracts.js';
import {
  hasExactKeys,
  isInteger,
  providerRepositoryForEndpoint,
  assignRepository,
  parseProviders,
  parseRemotes,
  parseAuxiliary,
  normalizeProviderInstance,
  providerInstanceKey,
  parseProviderTarget,
} from './binding-parsing.js';
import { publicContext, staleBindingError, createBindingRepository } from './binding-repository.js';
import { inheritedRemoteGrant, createBindingAuthority } from './binding-authority.js';
import { createTransportMutations } from './binding-transport-mutations.js';

export { hostOf } from './binding-authority.js';

const safePresentationText = (value: unknown, maximum = 512): value is string => isTagString(value) && value.length > 0
  && value.length <= maximum && value.trim() === value && !/[\0\r\n]/.test(value);

export function createBindingService(options: BindingServiceOptions) {
  const { store, readTransportAccount, readManagedSshCredentialPresentation, sshHostName: resolveHostName = sshHostNameOf } = options;
  const repository = createBindingRepository(options);
  const { resolve, readCurrent, sshUrlsFor, reachesInstance } = repository;
  const authority = createBindingAuthority(repository);
  const transport = createTransportMutations(options, repository, authority.validateGitTransportContext);

  const unavailablePresentation = (): SourceControlManagedCredentialPresentation => ({ status: 'unavailable' });
  const resolveCredentialPresentation = async (credentialId: string | undefined, deadline: number): Promise<SourceControlManagedCredentialPresentation> => {
    if (!isTagString(credentialId)) return unavailablePresentation();
    let reference;
    try { reference = parseGitCredentialReference(credentialId); }
    catch { return unavailablePresentation(); }
    try {
      if (reference.transport === 'ssh') {
        const metadata = await readManagedSshCredentialPresentation?.(credentialId, deadline);
        return metadata && isTagString(metadata.fingerprint) && /^SHA256:[A-Za-z0-9+/]{43}=?$/.test(metadata.fingerprint)
          ? { status: 'available', transport: 'ssh', fingerprint: metadata.fingerprint }
          : unavailablePresentation();
      }
      if (reference.transport !== 'https' || reference.version !== 2 || !reference.providerUserId) {
        return unavailablePresentation();
      }
      const instance = normalizeProviderInstance(reference.provider, reference.instance);
      const account = await readTransportAccount?.({
        provider: reference.provider,
        instance,
        accountId: reference.credentialId,
        credentialRevision: reference.credentialRevision,
      });
      if (account?.credentialId !== reference.credentialId
        || account.credentialRevision !== reference.credentialRevision
        || account.providerUserId !== reference.providerUserId
        || !safePresentationText(account.providerUserId)
        || account.status !== 'valid' || !['oauth', 'pat', 'cli'].includes(account.source)
        || !(isInteger(account.user?.id) && account.user.id >= 0)
        || !isProviderUsername(account.user.login)
        || account.providerUserId !== `${instance}#${account.user.id}`) return unavailablePresentation();
      return {
        status: 'available', transport: 'https', provider: reference.provider, instance,
        source: account.source, username: account.user.login, providerUserId: account.providerUserId,
      };
    } catch {
      return unavailablePresentation();
    }
  };
  const omitUnregisteredProviders = (stored: BindingRead): BindingRead => {
    const binding = stored.binding;
    if (!binding) return stored;
    const providers = binding.providers.filter((entry) => sourceControlProviderDescriptors.has(entry.provider));
    return providers.length === binding.providers.length ? stored : { ...stored, binding: { ...binding, providers } };
  };
  const presentRead = async (stored: BindingRead) => {
    if (!stored.binding) return { ...stored, repository: await withSshHostNames(stored.repository, resolveHostName) };
    const binding = stored.binding;
    const granted = new Set(binding.remotes.map((remote) => remote.name));
    const inherited = (stored.repository?.remotes ?? [])
      .filter((remote) => !granted.has(remote.name))
      .map((remote) => inheritedRemoteGrant(binding, remote))
      .filter((remote) => remote !== null);
    const read = inherited.length
      ? { ...stored, binding: { ...stored.binding, remotes: [...stored.binding.remotes, ...inherited] } }
      : { ...stored, binding };
    const managed = [...new Set(read.binding.remotes
      .filter((remote) => remote.mode === 'managed')
      .map((remote) => remote.credentialId))];
    const presentations = new Map<string | undefined, SourceControlManagedCredentialPresentation>();
    const deadline = Date.now() + 10_000;
    for (let index = 0; index < Math.min(managed.length, 256); index += 8) {
      const batch = managed.slice(index, index + 8);
      await Promise.all(batch.map(async (credentialId) => {
        presentations.set(credentialId, await resolveCredentialPresentation(credentialId, deadline));
      }));
    }
    return {
      ...read, repository: await withSshHostNames(read.repository, resolveHostName), binding: {
        ...read.binding,
        remotes: read.binding.remotes.map((remote) => {
          if (remote.mode !== 'managed') return remote;
          const presentation = presentations.get(remote.credentialId) ?? unavailablePresentation();
          return { ...remote, presentation };
        }),
      }
    };
  };

  return {
    resolveContext: async <Directory>(directory: Directory) => withSshHostNames(publicContext(await resolve(directory)), resolveHostName),
    listRemoteGrants: () => store.listRemoteGrants(),
    get: async <Directory>(directory: Directory, plannedRemote?: PlannedRemote) => presentRead(omitUnregisteredProviders(await readCurrent(await resolve(directory, plannedRemote)))),
    present: async (stored: BindingRead) => presentRead(omitUnregisteredProviders(stored)),
    ...authority,
    ...transport,
    mutateProvider: async (input: BindingIntentRequest) => {
      if (!isPlainObject(input) || !isOneOf(['add', 'replace', 'remove'] as const, input.operation)
        || !hasExactKeys(input, ['directory', 'expectedRepositoryId', 'expectedRevision', 'operation',
          ...(input.operation === 'add' ? [] : ['target']),
          ...(input.operation === 'remove' ? [] : ['provider'])])) {
        throw bindingInputError('Provider binding mutation is invalid');
      }
      const expectedRepositoryId = requiredString(input.expectedRepositoryId, 'expectedRepositoryId');
      if (expectedRepositoryId !== input.expectedRepositoryId) throw bindingInputError('expectedRepositoryId is invalid');
      if (!isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) {
        throw bindingInputError('expectedRevision is required');
      }
      const context = await resolve(input.directory);
      if (context.repositoryId !== expectedRepositoryId) {
        throw readContextError('SOURCE_CONTROL_BINDING_REPOSITORY_MISMATCH',
          'Repository identity changed. Reload the repository before editing its provider binding.', 409);
      }
      const current = await readCurrent(context);
      if (current.revision !== input.expectedRevision) {
        throw staleBindingError('Source control repository binding changed. Reload before editing.', current);
      }
      const binding = current.binding;
      const providers = [...(binding?.providers ?? [])];
      let targetIndex = -1;
      if (input.operation !== 'add') {
        const parsedTarget = parseProviderTarget(input.target);
        targetIndex = providers.findIndex((candidate) => candidate.provider === parsedTarget.provider
          && providerInstanceKey(candidate.provider, candidate.instance) === parsedTarget.instance
          && candidate.accountId === parsedTarget.accountId && candidate.primaryRemote === parsedTarget.primaryRemote);
        if (targetIndex < 0) throw staleBindingError('The edited provider association changed. Reload before editing.', current);
      }
      if (input.operation === 'remove') {
        providers.splice(targetIndex, 1);
      } else {
        if (!isPlainObject(input.provider)
          || !hasExactKeys(input.provider, ['provider', 'instance', 'accountId', 'primaryRemote'], ['repository'])
          || (input.provider.repository !== undefined && (!isPlainObject(input.provider.repository)
            || !hasExactKeys(input.provider.repository, ['owner', 'name'])))) {
          throw bindingInputError('Provider binding is invalid');
        }
        const sshUrls = await sshUrlsFor([{ provider: input.provider.provider, instance: input.provider.instance }]);
        const [provider] = await parseProviders([input.provider], context.remotes, { reachesInstance, sshUrls });
        const previous = providers[targetIndex];
        if (previous?.endpoint && previous.primaryRemote === provider.primaryRemote) {
          provider.endpoint = previous.endpoint;
          assignRepository(provider, await providerRepositoryForEndpoint(provider.provider, provider.instance, previous.endpoint,
            { reachesInstance, sshUrl: sshUrls.get(`${provider.provider}\0${provider.instance}`) ?? null }));
        }
        if (providers.some((candidate, index) => index !== targetIndex && candidate.provider === provider.provider
          && normalizeProviderInstance(candidate.provider, candidate.instance) === provider.instance
          && candidate.primaryRemote === provider.primaryRemote)) {
          throw staleBindingError('A provider association already exists for this remote. Edit that association instead.', current);
        }
        if (input.operation === 'add') providers.push(provider);
        else providers[targetIndex] = provider;
      }
      const latest = await resolve(input.directory);
      if (latest.repositoryId !== context.repositoryId || latest.configRevision !== context.configRevision) {
        throw staleBindingError('Repository provider authority changed. Reload before editing.', current);
      }
      const record = await store.compareAndSwap(context.repositoryId, input.expectedRevision, resolveBindingReadiness({
        ...(binding ?? { remotes: [], auxiliary: [], state: 'bound', configRevision: context.configRevision }),
        providers,
      }, context));
      return { repository: publicContext(context), ...record, binding: resolveBindingReadiness(record.binding, context) };
    },
    set: async (input: Pick<BindingIntent, 'directory' | 'expectedRepositoryId' | 'expectedRevision' | 'expectedConfigRevision' | 'binding'>) => {
      if (!isPlainObject(input) || !hasExactKeys(input, [
        'directory', 'expectedRepositoryId', 'expectedRevision', 'expectedConfigRevision', 'binding',
      ])) throw bindingInputError('Whole source control binding replacement is invalid');
      const { directory, expectedRepositoryId, expectedRevision, expectedConfigRevision, binding } = input;
      if (!Number.isInteger(expectedRevision) || expectedRevision < 0) throw bindingInputError('expectedRevision is required');
      if (!isPlainObject(binding) || !hasExactKeys(binding, ['providers', 'remotes', 'state'], ['auxiliary'])) {
        throw bindingInputError('binding is required');
      }
      const context = await resolve(directory);
      const current = await readCurrent(context);
      const conflict = () => staleBindingError('Repository binding authority changed. Reload before replacing it.', current);
      const repositoryAuthority = requiredString(expectedRepositoryId, 'expectedRepositoryId');
      const configAuthority = requiredString(expectedConfigRevision, 'expectedConfigRevision');
      if (repositoryAuthority !== expectedRepositoryId || configAuthority !== expectedConfigRevision
        || repositoryAuthority !== context.repositoryId || configAuthority !== context.configRevision
        || current.revision !== expectedRevision) throw conflict();
      if (binding.state !== 'bound' && binding.state !== 'needs-attention') throw bindingInputError('binding state is invalid');
      const state = binding.state;
      const sshUrls = await sshUrlsFor(binding.providers);
      const providers = await parseProviders(binding.providers, context.remotes, { reachesInstance, sshUrls });
      const remotes = parseRemotes(binding.remotes, context.remotes);
      const auxiliary = parseAuxiliary(binding.auxiliary);
      const latest = await resolve(directory);
      if (latest.repositoryId !== context.repositoryId || latest.configRevision !== context.configRevision) throw conflict();
      const record = await store.compareAndSwap(context.repositoryId, expectedRevision, {
        providers,
        remotes,
        auxiliary,
        state,
        configRevision: context.configRevision,
      });
      return { repository: publicContext(context), ...record };
    },
    resetRepositoryBinding: async (input: BindingIntentRequest) => {
      if (!isPlainObject(input) || !hasExactKeys(input, [
        'directory', 'expectedRepositoryId', 'expectedRevision', 'expectedConfigRevision', 'confirmed',
      ]) || input.confirmed !== true) throw bindingInputError('Explicit confirmation is required to reset a source control binding');
      const { directory, expectedRepositoryId, expectedRevision, expectedConfigRevision } = input;
      if (!isInteger(expectedRevision) || expectedRevision < 0) throw bindingInputError('expectedRevision is required');
      const context = await resolve(directory);
      const current = await readCurrent(context);
      const conflict = () => staleBindingError('Repository binding authority changed. Reload before resetting it.', current);
      const repositoryAuthority = requiredString(expectedRepositoryId, 'expectedRepositoryId');
      const configAuthority = requiredString(expectedConfigRevision, 'expectedConfigRevision');
      if (repositoryAuthority !== expectedRepositoryId || configAuthority !== expectedConfigRevision
        || repositoryAuthority !== context.repositoryId || configAuthority !== context.configRevision
        || current.revision !== expectedRevision || !current.binding) throw conflict();
      const latest = await resolve(directory);
      if (latest.repositoryId !== context.repositoryId || latest.configRevision !== context.configRevision) throw conflict();
      const record = await store.compareAndSwap(context.repositoryId, expectedRevision, null);
      return { repository: publicContext(context), ...record };
    },
    accountConnected: async (identity: AccountIdentity & { credentialRevision: number; providerUserId: string }) => {
      if (!isPlainObject(identity)) throw bindingInputError('account identity is required');
      const provider = requiredString(identity.provider, 'provider');
      if (!isProviderId(provider)) throw bindingInputError('provider is unsupported');
      if (!sourceControlProviderDescriptors.has(provider) || !(store.adoptAccount instanceof Function)) return [];
      return store.adoptAccount({
        provider,
        instance: normalizeProviderInstance(provider, identity.instance),
        accountId: requiredString(identity.accountId, 'accountId'),
        credentialRevision: identity.credentialRevision,
        providerUserId: requiredString(identity.providerUserId, 'providerUserId'),
      });
    },
    accountUnavailable: async (identity: AccountIdentityRequest) => {
      if (!isPlainObject(identity)) throw bindingInputError('account identity is required');
      const provider = requiredString(identity.provider, 'provider');
      if (!isProviderId(provider)) throw bindingInputError('provider is unsupported');
      if (!sourceControlProviderDescriptors.has(provider)) return [];
      return store.reconcileAccount({
        provider,
        instance: normalizeProviderInstance(provider, identity.instance),
        accountId: requiredString(identity.accountId, 'accountId'),
      });
    },
  };
}
