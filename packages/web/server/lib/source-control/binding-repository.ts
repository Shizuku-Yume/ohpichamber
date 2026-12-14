import { isTagString } from '../shared/guards.js';
import { bindingInputError, readContextError, requiredString } from './binding-input.js';
import { resolvePrivateRepositoryIdentity } from './repository-identity.js';
import { sshHostReaches } from '../git/ssh-host-alias.js';
import { isSafeRepositoryEndpoint, resolveBindingReadiness } from './binding-contract.js';
import type {
  BindingServiceOptions,
  RepositoryIdentity,
  PlannedRemote,
  RepositoryResolver,
  BindingRead,
} from './binding-service-contracts.js';
import { normalizeProviderInstance } from './binding-parsing.js';

export const publicContext = (context: RepositoryIdentity) => {
  const remotes = context.remotes.map((remote) => {
    const fetch = { displayUrl: remote.fetch.displayUrl, fingerprint: remote.fetch.fingerprint };
    const push = { displayUrl: remote.push.displayUrl, fingerprint: remote.push.fingerprint };
    if (!isSafeRepositoryEndpoint(fetch) || !isSafeRepositoryEndpoint(push)) {
      throw bindingInputError('repository endpoint metadata is invalid');
    }
    return { name: remote.name, fetch, push };
  });
  return {
    supported: true,
    repositoryId: context.repositoryId,
    configRevision: context.configRevision,
    bare: context.bare,
    remotes,
  };
};

export const staleBindingError = (message: string, current: BindingRead) => {
  const error = readContextError('SOURCE_CONTROL_BINDING_STALE', message, 409);
  return Object.assign(error, { current });
};

export const createBindingRepository = ({
  store, resolveRepository, resolveTransportRepository = resolvePrivateRepositoryIdentity,
  readProviderSshUrl, sshHostReaches: reachesInstance = sshHostReaches,
}: BindingServiceOptions) => {
  const resolveWith = async <Directory>(directory: Directory, resolver: RepositoryResolver, plannedRemote?: PlannedRemote) => {
    const normalizedDirectory = requiredString(directory, 'directory');
    const context = await resolver(normalizedDirectory, plannedRemote);
    if (!context.supported) {
      const error = Object.assign(new Error('Directory is not a supported Git repository'), {
        code: 'UNSUPPORTED_SOURCE_CONTROL_REPOSITORY', reason: context.reason,
      });
      throw error;
    }
    return context;
  };
  const resolve = <Directory>(directory: Directory, plannedRemote?: PlannedRemote) => resolveWith(directory, resolveRepository, plannedRemote);
  const resolveTransport = <Directory>(directory: Directory) => resolveWith(directory, resolveTransportRepository);

  const readSshUrls = async (pairs: Array<readonly [unknown, unknown]>) => {
    const urls = new Map<string, string | null>();
    if (!(readProviderSshUrl instanceof Function)) return urls;
    for (const [provider, instance] of pairs) {
      const key = `${provider}\0${instance}`;
      if (urls.has(key)) continue;
      let sshUrl = null;
      try { sshUrl = await readProviderSshUrl({ provider, instance }); }
      catch { sshUrl = null; }
      urls.set(key, sshUrl);
    }
    return urls;
  };
  const sshUrlsFor = async (providers: ReadonlyArray<{ provider: unknown; instance: unknown }>) => (Array.isArray(providers) ? readSshUrls(providers.map((entry): [unknown, unknown] => {
    let instance = entry.instance;
    if (isTagString(entry.provider)) {
      try { instance = normalizeProviderInstance(entry.provider, entry.instance); }
      catch { instance = entry.instance; }
    }
    return [entry.provider, instance];
  })) : new Map());

  const readCurrent = async (context: RepositoryIdentity): Promise<BindingRead> => {
    const record = await store.read(context.repositoryId);
    return {
      repository: publicContext(context), revision: record.revision,
      binding: record.binding ? resolveBindingReadiness(record.binding, context) : null
    };
  };

  return { resolve, resolveTransport, readSshUrls, sshUrlsFor, readCurrent, reachesInstance };
};

export type BindingRepository = ReturnType<typeof createBindingRepository>;
