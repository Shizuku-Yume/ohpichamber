import { isPlainObject, isTagString } from '../shared/guards.js';
import { bindingInputError, requiredString } from './binding-input.js';
import { normalizeSourceControlProviderInstance } from './provider-instance.js';
import { isProviderId } from './provider-id.js';
import { sourceControlProviderDescriptors } from './provider-descriptors.js';
import { normalizeGitRemoteEndpoint } from '../git/credential-resolver.js';
import { sshHostReaches, sshUserOf } from '../git/ssh-host-alias.js';
import { isSafeRepositoryEndpoint } from './binding-contract.js';
import { allowsTopLevelProjects, splitProjectPath } from './project-path.js';
import { parseSshUrl } from './ssh-url.js';
import type { BindingDraft } from './binding-contract.js';
import type { SourceControlRepositoryEndpoint, SourceControlRepositoryRemote } from './binding-types.js';
import type { RemoteBindingInput, AuxiliaryBindingInput } from './binding-service-contracts.js';

export const isInteger = (value: unknown): value is number => Number.isInteger(value);
export const hasExactKeys = <Value extends object>(value: Value, required: string[], optional: string[] = []) => {
  const keys = Object.keys(value);
  return required.every((key) => keys.includes(key))
    && keys.every((key) => required.includes(key) || optional.includes(key));
};

export const providerOrigin = (provider: string, instance: string) => {
  const descriptor = sourceControlProviderDescriptors.get(provider);
  if (!descriptor) throw bindingInputError('provider is unavailable');
  return descriptor.instance.origin(instance);
};

export const providerRepositoryForEndpoint = async (provider: string, instance: string, endpoint: SourceControlRepositoryEndpoint,
  { reachesInstance = sshHostReaches, sshUrl = null }: { reachesInstance?: typeof sshHostReaches; sshUrl?: string | null } = {}) => {
  if (!isSafeRepositoryEndpoint(endpoint)) throw bindingInputError('provider endpoint is invalid');
  let normalized;
  try { normalized = normalizeGitRemoteEndpoint(endpoint.displayUrl); }
  catch { throw bindingInputError('provider endpoint is invalid'); }
  const origin = providerOrigin(provider, instance);
  const hostname = origin.hostname.toLowerCase();
  const expectedPort = Number(origin.port || (origin.protocol === 'http:' ? 80 : 443));
  const configuredSsh = parseSshUrl(sshUrl);
  const hostMatches = normalized.host === hostname
    || (normalized.protocol === 'ssh' && !endpoint.displayUrl.includes('://')
      && await reachesInstance(normalized.host, hostname, sshUserOf(endpoint.displayUrl)))
    || (normalized.protocol === 'ssh' && configuredSsh !== null
      && normalized.host === configuredSsh.host && normalized.port === configuredSsh.port);
  if (!hostMatches || (normalized.protocol !== 'ssh' && normalized.port !== expectedPort)) {
    throw bindingInputError('provider instance does not match the selected remote host');
  }
  const descriptor = sourceControlProviderDescriptors.get(provider);
  const path = descriptor?.projectPathOfRemote instanceof Function
    ? descriptor.projectPathOfRemote({ protocol: normalized.protocol, path: normalized.path })
    : normalized.path.replace(/\.git$/i, '');
  const parts = isTagString(path) ? path.split('/') : [];
  const minimum = allowsTopLevelProjects(descriptor) ? 1 : 2;
  if (parts.length < minimum || parts.some((part) => !part)) throw bindingInputError('provider repository path is invalid');
  return splitProjectPath(path);
};

export const assignRepository = (association: { repository?: { owner: string; name: string } }, repository: { owner: string; name: string }) => {
  if (repository.owner) association.repository = repository;
  else delete association.repository;
};

interface ProviderParsingOptions {
  reachesInstance?: typeof sshHostReaches;
  sshUrls?: Map<string, string | null>;
}
type ProviderBinding = BindingDraft['providers'][number];
export async function parseProviders(value: [unknown], repositoryRemotes: SourceControlRepositoryRemote[], options?: ProviderParsingOptions): Promise<[ProviderBinding]>;
export async function parseProviders(value: readonly unknown[], repositoryRemotes: SourceControlRepositoryRemote[], options?: ProviderParsingOptions): Promise<ProviderBinding[]>;
export async function parseProviders(value: readonly unknown[], repositoryRemotes: SourceControlRepositoryRemote[],
  { reachesInstance = sshHostReaches, sshUrls = new Map() }: ProviderParsingOptions = {}) {
  if (!Array.isArray(value)) throw bindingInputError('providers must be an array');
  const availableRemotes = new Set(repositoryRemotes.map((remote) => remote.name));
  const bindings = await Promise.all(value.map(async (provider) => {
    if (!isPlainObject(provider) || !hasExactKeys(provider,
      ['provider', 'instance', 'accountId', 'primaryRemote'], ['repository'])) throw bindingInputError('provider binding is invalid');
    const name = requiredString(provider.provider, 'provider');
    if (!sourceControlProviderDescriptors.has(name)) throw bindingInputError('provider is unavailable');
    const primaryRemote = requiredString(provider.primaryRemote, 'primaryRemote');
    if (!availableRemotes.has(primaryRemote)) throw bindingInputError(`remote ${primaryRemote} does not exist`);
    const endpoint = repositoryRemotes.find((remote) => remote.name === primaryRemote)?.fetch;
    if (!endpoint) throw bindingInputError(`remote ${primaryRemote} does not have a fetch endpoint`);
    const instance = normalizeProviderInstance(name, provider.instance);
    const repository = await providerRepositoryForEndpoint(name, instance, endpoint,
      { reachesInstance, sshUrl: sshUrls.get(`${name}\0${instance}`) ?? null });
    const result: BindingDraft['providers'][number] = {
      provider: name,
      instance,
      accountId: requiredString(provider.accountId, 'accountId'),
      primaryRemote,
      readiness: 'ready',
      endpoint: { displayUrl: endpoint.displayUrl, fingerprint: endpoint.fingerprint },
    };
    assignRepository(result, repository);
    if (provider.repository !== undefined) {
      if (!isPlainObject(provider.repository) || !hasExactKeys(provider.repository, ['owner', 'name'])) {
        throw bindingInputError('provider repository is invalid');
      }
      const topLevel = allowsTopLevelProjects(sourceControlProviderDescriptors.get(name)) && provider.repository.owner === '';
      const requestedRepository = {
        owner: topLevel ? '' : requiredString(provider.repository.owner, 'repository owner'),
        name: requiredString(provider.repository.name, 'repository name'),
      };
      if (requestedRepository.owner !== repository.owner || requestedRepository.name !== repository.name) {
        throw bindingInputError('provider repository does not match the selected remote');
      }
    }
    return result;
  }));
  const keys = bindings.map((binding) => `${binding.provider}\0${binding.instance}\0${binding.primaryRemote}`);
  if (new Set(keys).size !== keys.length) throw bindingInputError('provider bindings must be unique');
  return bindings;
}

export const parseRemotes = (value: RemoteBindingInput[], repositoryRemotes: SourceControlRepositoryRemote[]) => {
  if (!Array.isArray(value)) throw bindingInputError('remotes must be an array');
  const available = new Map(repositoryRemotes.map((remote) => [remote.name, remote]));
  const bindings = value.map((remote) => {
    if (!isPlainObject(remote)) throw bindingInputError('remote binding is invalid');
    const name = requiredString(remote.name, 'remote name');
    const resolved = available.get(name);
    if (!resolved) throw bindingInputError(`remote ${name} does not exist`);
    if (!['managed', 'system', 'anonymous'].includes(remote.mode)) throw bindingInputError('remote mode is invalid');
    if (!hasExactKeys(remote, ['name', 'mode'], remote.mode === 'managed' ? ['credentialId'] : ['unverifiedConfirmed'])) {
      throw bindingInputError('remote binding is invalid');
    }
    if (remote.mode === 'anonymous' && (!hasExactKeys(remote, ['name', 'mode'])
      || normalizeGitRemoteEndpoint(resolved.fetch.displayUrl).protocol !== 'https')) throw bindingInputError('Anonymous transport requires credential-free HTTPS read authority');
    if (remote.mode === 'system' && remote.credentialId !== undefined) {
      throw bindingInputError('credentialId is not allowed for system remote');
    }
    const result: BindingDraft['remotes'][number] = {
      name, fetch: resolved.fetch, push: resolved.push, mode: remote.mode,
      readiness: remote.mode !== 'system' || remote.unverifiedConfirmed === true ? 'ready' : 'confirmation-required'
    };
    if (remote.credentialId !== undefined && remote.credentialId !== null) {
      result.credentialId = requiredString(remote.credentialId, 'credentialId');
    }
    if (remote.mode === 'managed' && !result.credentialId) {
      throw bindingInputError('credentialId is required for managed remote');
    }
    return result;
  });
  const names = bindings.map((binding) => binding.name);
  if (new Set(names).size !== names.length) throw bindingInputError('remote bindings must be unique');
  return bindings;
};

export const parseAuxiliary = (value: AuxiliaryBindingInput[] | undefined) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 256) throw bindingInputError('auxiliary must be a bounded array');
  const bindings = value.map((entry) => {
    if (!isPlainObject(entry) || !hasExactKeys(entry, ['kind', 'endpoint', 'mode'], ['credentialId', 'unverifiedConfirmed'])
      || !['submodule', 'lfs'].includes(entry.kind)
      || !isPlainObject(entry.endpoint)
      || !hasExactKeys(entry.endpoint, ['displayUrl', 'fingerprint'])
      || !isSafeRepositoryEndpoint(entry.endpoint)) {
      throw bindingInputError('auxiliary binding is invalid');
    }
    if (!['managed', 'system', 'anonymous'].includes(entry.mode)
      || !hasExactKeys(entry, ['kind', 'endpoint', 'mode'], entry.mode === 'managed' ? ['credentialId']
        : entry.mode === 'system' ? ['unverifiedConfirmed'] : [])) {
      throw bindingInputError('auxiliary binding is invalid');
    }
    const result: BindingDraft['auxiliary'][number] = {
      kind: entry.kind,
      endpoint: {
        displayUrl: requiredString(entry.endpoint.displayUrl, 'auxiliary endpoint displayUrl'),
        fingerprint: requiredString(entry.endpoint.fingerprint, 'auxiliary endpoint fingerprint'),
      },
      mode: entry.mode,
      readiness: entry.mode !== 'system' || entry.unverifiedConfirmed === true ? 'ready' : 'confirmation-required',
    };
    if (result.mode === 'anonymous' && (!hasExactKeys(entry, ['kind', 'endpoint', 'mode'])
      || normalizeGitRemoteEndpoint(result.endpoint.displayUrl).protocol !== 'https')) throw bindingInputError('Anonymous auxiliary transport requires credential-free HTTPS authority');
    if (result.mode === 'managed') result.credentialId = requiredString(entry.credentialId, 'auxiliary credentialId');
    else if (entry.credentialId !== undefined) throw bindingInputError('credentialId is not allowed for system auxiliary binding');
    return result;
  });
  const keys = bindings.map((entry) => `${entry.kind}\0${entry.endpoint.fingerprint}`);
  if (new Set(keys).size !== keys.length) throw bindingInputError('auxiliary bindings must be unique');
  return bindings;
};

export const normalizeProviderInstance = <Instance>(provider: string, instance: Instance, makeError = bindingInputError) => {
  const value = requiredString(instance, 'instance', makeError);
  try {
    return normalizeSourceControlProviderInstance(provider, value);
  } catch {
    throw makeError('instance is invalid');
  }
};

export const providerInstanceKey = <Instance>(provider: string, instance: Instance, makeError = bindingInputError) => (
  sourceControlProviderDescriptors.has(provider)
    ? normalizeProviderInstance(provider, instance, makeError)
    : requiredString(instance, 'instance', makeError)
);

export const parseProviderTarget = <Target>(target: Target) => {
  if (!isPlainObject(target) || !hasExactKeys(target, ['provider', 'instance', 'accountId', 'primaryRemote'])) {
    throw bindingInputError('Provider binding target is invalid');
  }
  const provider = requiredString(target.provider, 'provider');
  if (!isProviderId(provider)) throw bindingInputError('provider is unsupported');
  return {
    provider,
    instance: providerInstanceKey(provider, target.instance),
    accountId: requiredString(target.accountId, 'accountId'),
    primaryRemote: requiredString(target.primaryRemote, 'primaryRemote'),
  };
};
