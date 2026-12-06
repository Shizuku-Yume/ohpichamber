import { sourceControlProviderDescriptors } from './provider-descriptors.js';
import type { createSettingsRuntime } from '../settings/settings-runtime.js';
import type { AccountEvents, ProviderDescriptor, ProviderId, ProviderImplementation, ProviderMutations } from './provider-contract.js';
import type { BindingTransportAccount } from './binding-service-contracts.js';
import type { createSourceControlAuthStore } from './auth-storage.js';
import type { GitHubProviderOptions } from '../github/provider.js';

export type AccountEventPayloads = {
  connected: Parameters<AccountEvents['connected']>[0];
  invalidated: { provider: string; instance: unknown; accountId: unknown };
  removed: Parameters<AccountEvents['removed']>[0];
};
type ReadSettings = ReturnType<typeof createSettingsRuntime>['readSettingsFromDisk'];
type AuthStore = ReturnType<typeof createSourceControlAuthStore>;
type AccountListener = { [Kind in keyof AccountEventPayloads]?: (payload: AccountEventPayloads[Kind]) => void | Promise<void> };

export type RegisteredMutationInput = object;
type RegisteredProviderTarget = object;
export interface TransportCredentialRequest {
  instance: string;
  credentialId: string;
  credentialRevision?: number | undefined;
}

export interface RegisteredProvider {
  auth: ProviderImplementation['auth'];
  transport: {
    readCredential(input: TransportCredentialRequest): Promise<BindingTransportAccount | null>;
  };
  resources: ProviderImplementation['resources'];
  mutations?: ProviderMutations<RegisteredMutationInput, RegisteredProviderTarget>;
  classifyFailure(cause: unknown): string;
}

export interface ProviderServices {
  readSettings: ReadSettings;
  configRoot: string | undefined;
  fetch?: typeof fetch | undefined;
  descriptor: ProviderDescriptor;
  authStore: AuthStore;
  events: ReturnType<typeof createAccountEvents>;
}
type ProviderLoader = () => Promise<{ createProvider: (services: ProviderServices) => RegisteredProvider }>;
type ProviderLoaders = Readonly<Partial<Record<ProviderId, ProviderLoader>>>;
type RegistrySupplied = 'descriptor' | 'authStore' | 'events';
type SharedServices = Pick<ProviderServices, 'readSettings' | 'configRoot' | 'fetch'>;
type HostOptions<Options> = Options extends unknown
  ? Omit<Options, RegistrySupplied | keyof SharedServices> & Partial<SharedServices>
  : never;
export interface BuiltInHostServices {
  readonly github?: HostOptions<GitHubProviderOptions>;
}
type ProviderHostServices = NonNullable<BuiltInHostServices[keyof BuiltInHostServices]>;
type HostServices = BuiltInHostServices & { readonly [id: ProviderId]: ProviderHostServices | undefined };

const BUILT_IN_LOADERS: ProviderLoaders = Object.freeze({
  github: () => import('../github/provider.js'),
});

export function createAccountEvents() {
  const listeners: AccountListener[] = [];
  const emit = <Kind extends keyof AccountEventPayloads>(kind: Kind) => async (payload: AccountEventPayloads[Kind]) => {
    for (const listener of [...listeners]) await listener[kind]?.(payload);
  };
  return Object.freeze({
    connected: emit('connected'),
    invalidated: emit('invalidated'),
    removed: emit('removed'),
    subscribe: (listener: AccountListener) => {
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
  });
}

interface RegistryOptions {
  authStore: AuthStore;
  readSettings?: ReadSettings;
  configRoot?: string;
  fetch?: typeof fetch;
  hostServices?: HostServices;
  descriptors?: typeof sourceControlProviderDescriptors;
  loaders?: ProviderLoaders;
}

export function createSourceControlProviders({
  authStore,
  readSettings = async () => ({}),
  configRoot,
  fetch: fetchImpl,
  hostServices = {},
  descriptors = sourceControlProviderDescriptors,
  loaders = BUILT_IN_LOADERS,
}: RegistryOptions) {
  const events = createAccountEvents();
  const implementations = new Map<ProviderId, Promise<RegisteredProvider>>();

  const implementation = (id: ProviderId): Promise<RegisteredProvider | null> => {
    const descriptor = descriptors.get(id);
    const load = descriptor ? loaders[id] : null;
    if (!descriptor || !(load instanceof Function)) return Promise.resolve(null);
    let loading = implementations.get(id);
    if (!loading) {
      const services: SharedServices = { readSettings, configRoot };
      if (fetchImpl) services.fetch = fetchImpl;
      loading = load().then((module) => module.createProvider({
        ...services,
        ...hostServices[id],
        descriptor,
        authStore,
        events,
      }));
      loading.catch(() => implementations.delete(id));
      implementations.set(id, loading);
    }
    return loading;
  };

  return Object.freeze({
    descriptors,
    events,
    has: (id: ProviderId) => descriptors.has(id),
    list: () => descriptors.list(),
    describe: (id: ProviderId) => descriptors.get(id),
    implementation,
    readTransportCredential: async ({ provider, instance, credentialId, credentialRevision }: TransportCredentialRequest & { provider: ProviderId }) => {
      const impl = await implementation(provider);
      if (!(impl?.transport?.readCredential instanceof Function)) return null;
      return impl.transport.readCredential({ instance, credentialId, credentialRevision });
    },
  });
}
