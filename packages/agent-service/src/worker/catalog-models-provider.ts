import { createHash } from 'node:crypto';
import { AUTHENTICATED_SENTINEL, getEnvApiKey, getEnvApiKeyName, listProvidersWithEnvKey } from '@oh-my-pi/pi-ai';
import { isGeneratedProvider, modelKind, PROVIDER_DESCRIPTORS } from '@oh-my-pi/pi-catalog';
import { authPolicyFor } from '@oh-my-pi/pi-catalog/compat/auth';
import { providerEntry } from '@oh-my-pi/pi-catalog/compat/providers';
import {
  ImageModelSchema, ProviderSchema, ProviderConfigurationSchema, ProviderConfigurationReadSchema,
  PublicEndpointSchema, OmpModelDefinitionReadSchema, OmpProviderConfigReadSchema,
  type ProviderConfigurationRead, type Provider, type OmpProviderDiscovery,
} from '@ohpichamber/agent-contract';
import { ProjectionError } from '../projection/journal.ts';
import type { NativeCatalogModel, NativeModels } from './catalog-models.ts';
import type { ModelCatalogStore, NativeModelsContext, CatalogMetadata } from './catalog-models-store.ts';
import { credentialReference } from './catalog-models-credentials.ts';
import { publicModel, hasUsableTokenLimits, modelKey } from './catalog-models-selection.ts';
import {
  configApiKeyStatus, toCompatRead, toModelDefinitionRead, toModelOverrideRead, toRemoteCompactionRead,
} from './catalog-models-native.ts';

const WELL_KNOWN_PROVIDER_NAMES: Readonly<Record<string, string>> = Object.freeze({
 '302ai': '302.AI',
 'abacus': 'Abacus.AI',
 'aihubmix': 'AiHubMix',
 'anthropic': 'Anthropic',
 'openai': 'OpenAI',
 'siliconflow': 'SiliconFlow',
 'openrouter': 'OpenRouter',
});

const DESCRIPTOR_LABELS: Readonly<Record<string, string>> = Object.freeze(
 Object.fromEntries(
  PROVIDER_DESCRIPTORS.filter(d => d.catalogDiscovery?.label)
   .map(d => [d.providerId, d.catalogDiscovery!.label!])
 )
);

const DESCRIPTOR_IDS: ReadonlySet<string> = new Set(PROVIDER_DESCRIPTORS.map(d => d.providerId));
export const RETIRED_PROVIDER_IDS = { 'opencode-zen': true, 'opencode-go': true } as const;

export function isBuiltInProvider(providerId: string): boolean {
 return isGeneratedProvider(providerId)
  || providerEntry(providerId) !== undefined
  || DESCRIPTOR_IDS.has(providerId)
  || authPolicyFor(providerId) !== undefined;
}

export function resolveProviderDisplayName(providerId: string, configuredName?: string | null): string {
 if (configuredName && configuredName.trim().length > 0) return configuredName;
 const wellKnown = WELL_KNOWN_PROVIDER_NAMES[providerId];
 if (wellKnown) return wellKnown;
 const authName = authPolicyFor(providerId)?.name;
 if (authName) return authName;
 const descriptorLabel = DESCRIPTOR_LABELS[providerId];
 if (descriptorLabel) return descriptorLabel;
 return providerId;
}

const ENV_PROVIDER_IDS: ReadonlySet<string> = new Set(listProvidersWithEnvKey());

/**
 * The environment variable that can back a provider, as a name only. OMP's own
 * resolver decides presence, so an unset or blank variable reads as absent.
 * Computed resolvers (multi-variable pickers, ADC/Bedrock probes) have no
 * single name and report `variable: null`. `active` is whether the variable
 * currently supplies the winning credential, taken from the projected source.
 */
function providerEnvironment(providerId: string, active: boolean): { variable: string | null; active: boolean } | undefined {
 // OMP's own resolver decides presence, so an unset or blank variable is absent.
 // An ambient sentinel (AWS profile, ADC) is auth without a variable to name.
 if (!active) {
  if (!ENV_PROVIDER_IDS.has(providerId)) return undefined;
  const value = getEnvApiKey(providerId);
  if (value === undefined || value === AUTHENTICATED_SENTINEL || value.trim() === '') return undefined;
 }
 return { variable: getEnvApiKeyName(providerId) ?? null, active };
}

export function customProviderBaseUrl(endpoint: string, protocol: 'chat-completions' | 'responses' | 'messages' | 'generate-content'): string {
 if (protocol !== 'chat-completions' && protocol !== 'responses') return endpoint;
 const url = new URL(endpoint);
 if (url.pathname !== '/') return endpoint;
 url.pathname = '/v1';
 return url.href;
}

export function apiProtocol(api: NativeCatalogModel['api'] | undefined): Provider['protocol'] {
 switch (api) {
  case 'openai-completions': case 'openrouter': return 'chat-completions';
  case 'openai-responses': case 'openai-codex-responses': case 'azure-openai-responses': case 'openai-images': case 'openrouter-images': return 'responses';
  case 'anthropic-messages': case 'bedrock-converse-stream': return 'messages';
  case 'google-generative-ai': case 'google-gemini-cli': case 'google-vertex': return 'generate-content';
  default: return null;
 }
}

export function projectProvider(
 context: NativeModelsContext,
 metadata: CatalogMetadata,
 providerId: string,
 reference: string | null,
): Provider {
 const configured = metadata.providers[providerId];
 const first = context.modelRegistry.getProviderModels(providerId)[0];
 const rawEndpoint = configured?.endpoint ?? context.modelRegistry.getProviderBaseUrl(providerId) ?? null;
 const source = context.authStorage.keys.source(providerId);
 const rows = context.authStorage.credentials.list(providerId).filter(row => row.disabledCause === null);
 const supportedOAuth = context.oauthProviderIds().has(providerId) || rows.some(row => row.credential.type === 'oauth');
 const authMethods: Provider['authMethods'] = supportedOAuth ? ['api-key', 'oauth'] : ['api-key'];
 let auth: Provider['auth'] = { status: 'missing' };
 if (reference && (!source || source.kind === 'api_key' || source.kind === 'oauth')) {
  const selected = rows.find(row => credentialReference(providerId, row.id) === reference);
  if (selected) {
   auth = {
    status: 'configured',
    method: selected.credential.type === 'oauth' ? 'oauth' : 'api-key',
    credentialRef: reference,
    source: 'stored-credential',
   };
  }
 } else if (source) {
  const method = source.kind === 'oauth' ? 'oauth' : 'api-key';
  const selected = rows.find(row => method === 'oauth' ? row.credential.type === 'oauth' : row.credential.type === 'api_key');
  const storedSource = source.kind === 'oauth' || source.kind === 'api_key';
  auth = {
   status: 'configured', method,
   credentialRef: storedSource && selected ? credentialReference(providerId, selected.id)
    : `credential_${createHash('sha256').update(`${providerId}\0${source.kind}`).digest('hex').slice(0, 24)}`,
   source: storedSource ? 'stored-credential' : source.kind === 'env' ? 'external-environment' : 'managed-environment',
  };
 }
 // The variable stays visible even when a stored key wins the cascade; only
 // its name travels, never the value.
 if (auth.status === 'configured') {
  const environment = providerEnvironment(providerId, auth.source === 'external-environment');
  if (environment) auth = { ...auth, environment };
 }
 const base = {
  providerId, name: resolveProviderDisplayName(providerId, configured?.name ?? metadata.providerNames[providerId]),
  protocol: configured?.protocol ?? apiProtocol(first?.api), authMethods, auth,
 };
 const withEndpoint = ProviderSchema.safeParse({ ...base, endpoint: rawEndpoint });
 return withEndpoint.success ? withEndpoint.data : ProviderSchema.parse({ ...base, endpoint: null });
}

export async function readProviderConfiguration(
 store: ModelCatalogStore,
 catalog: Pick<NativeModels, 'provider' | 'defaultCredentialRef'>,
 providerId: string,
 revision: string,
): Promise<ProviderConfigurationRead> {
 const state = await store.load();
 await store.reloadCredentials();
 await store.syncModelPolicies();
 const nativeEntry = state.config.providers?.[providerId];
 const configuredMeta = state.metadata.providers[providerId];
 const hasRegistryModels = store.context.modelRegistry.getProviderModels(providerId).length > 0;
 const builtIn = isBuiltInProvider(providerId);
 if (!builtIn && !nativeEntry && !configuredMeta && !hasRegistryModels) {
  throw new ProjectionError(422, 'PROVIDER_UNAVAILABLE', 'Provider has no configurable endpoint and protocol');
 }
 const provider = catalog.provider(providerId);
 const legacyCandidate = configuredMeta ?? {
  providerId,
  name: provider.name,
  endpoint: provider.endpoint,
  protocol: provider.protocol,
  credentialRef: catalog.defaultCredentialRef(providerId),
 };
 const parsedLegacy = ProviderConfigurationSchema.safeParse(legacyCandidate);
 const configuration = parsedLegacy.success ? parsedLegacy.data : null;

 const rawEffectiveBaseUrl = store.context.modelRegistry.getProviderBaseUrl(providerId);
 const effectiveBaseUrl = rawEffectiveBaseUrl && PublicEndpointSchema.safeParse(rawEffectiveBaseUrl).success
  ? rawEffectiveBaseUrl
  : undefined;
 const registryFirst = store.context.modelRegistry.getProviderModels(providerId)[0];
 const nativeApiParsed = registryFirst ? OmpModelDefinitionReadSchema.shape.api.safeParse(registryFirst.api) : undefined;
 const effectiveApi = nativeApiParsed?.success ? nativeApiParsed.data : undefined;

 const nativeBaseUrl = nativeEntry?.baseUrl && PublicEndpointSchema.safeParse(nativeEntry.baseUrl).success
  ? nativeEntry.baseUrl
  : undefined;
 const customName = state.metadata.providerNames[providerId] ?? configuredMeta?.name;
 const nativeCandidate: Record<string, unknown> = {
  providerId,
  isBuiltIn: builtIn,
  hasNativeEntry: nativeEntry !== undefined,
  configApiKey: configApiKeyStatus(nativeEntry?.apiKey),
  headerNames: Object.keys(nativeEntry?.headers ?? {}),
  models: (nativeEntry?.models ?? []).map(toModelDefinitionRead),
  modelOverrides: Object.fromEntries(
   Object.entries(nativeEntry?.modelOverrides ?? {}).map(([id, override]) => [id, toModelOverrideRead(override)]),
  ),
 };
 if (customName && customName.trim().length > 0) nativeCandidate.name = customName;
 if (effectiveBaseUrl !== undefined) nativeCandidate.effectiveBaseUrl = effectiveBaseUrl;
 if (effectiveApi !== undefined) nativeCandidate.effectiveApi = effectiveApi;
 if (nativeBaseUrl !== undefined) nativeCandidate.baseUrl = nativeBaseUrl;
 if (nativeEntry?.api !== undefined) nativeCandidate.api = nativeEntry.api;
 if (nativeEntry?.auth !== undefined) nativeCandidate.auth = nativeEntry.auth;
 if (nativeEntry?.authHeader !== undefined) nativeCandidate.authHeader = nativeEntry.authHeader;
 if (nativeEntry?.discovery !== undefined) {
  const discoveryCandidate: OmpProviderDiscovery = { type: nativeEntry.discovery.type };
  if (nativeEntry.discovery.timeoutMs !== undefined) discoveryCandidate.timeoutMs = nativeEntry.discovery.timeoutMs;
  if (nativeEntry.discovery.injectV1 !== undefined) discoveryCandidate.injectV1 = nativeEntry.discovery.injectV1;
  if (nativeEntry.discovery.advertisedReasoning !== undefined) discoveryCandidate.advertisedReasoning = nativeEntry.discovery.advertisedReasoning;
  nativeCandidate.discovery = discoveryCandidate;
 }
 const compat = toCompatRead(nativeEntry?.compat);
 if (compat !== undefined) nativeCandidate.compat = compat;
 if (nativeEntry?.disableStrictTools !== undefined) nativeCandidate.disableStrictTools = nativeEntry.disableStrictTools;
 if (nativeEntry?.guardrailIdentifier !== undefined) nativeCandidate.guardrailIdentifier = nativeEntry.guardrailIdentifier;
 if (nativeEntry?.guardrailVersion !== undefined) nativeCandidate.guardrailVersion = nativeEntry.guardrailVersion;
 if (nativeEntry?.guardrailTrace !== undefined) nativeCandidate.guardrailTrace = nativeEntry.guardrailTrace;
 if (nativeEntry?.requestMetadata !== undefined) nativeCandidate.requestMetadata = { ...nativeEntry.requestMetadata };
 const remoteCompaction = toRemoteCompactionRead(nativeEntry?.remoteCompaction);
 if (remoteCompaction !== undefined) nativeCandidate.remoteCompaction = remoteCompaction;
 if (nativeEntry?.transport !== undefined) nativeCandidate.transport = nativeEntry.transport;
 const native = OmpProviderConfigReadSchema.parse(nativeCandidate);

 return ProviderConfigurationReadSchema.parse({
  revision,
  configuration,
  headerNames: [...new Set([
   ...Object.keys(nativeEntry?.headers ?? {}),
   ...Object.keys(state.metadata.providerHeaders[providerId] ?? {}),
  ])],
  models: store.context.modelRegistry.getProviderModels(providerId)
   .filter(hasUsableTokenLimits)
   .map(model => publicModel(model, state.metadata.models[modelKey({ providerId, modelId: model.id })])),
  imageModels: store.context.modelRegistry.getProviderModels(providerId)
   .filter(model => modelKind(model) === 'image')
   .map(model => {
    const key = modelKey({ providerId, modelId: model.id });
    const configured = state.metadata.imageModels[key];
    return ImageModelSchema.parse({
     modelId: model.id, provider: providerId, name: configured?.name ?? model.name,
     enabled: configured?.enabled !== false,
     ...(configured?.status ? { status: configured.status } : model.isBeta ? { status: 'beta' } : {}),
    });
   }),
  native,
 });
}
