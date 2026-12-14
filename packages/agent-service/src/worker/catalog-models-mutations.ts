import { IMAGE_GENERATION_APIS, modelKind } from '@oh-my-pi/pi-catalog';
import { cfgDisabledProviders, cfgEnabledModels } from '@oh-my-pi/pi-coding-agent/config/model-settings';
import { filterAvailableModelsByEnabledPatterns } from '@oh-my-pi/pi-coding-agent/config/model-resolver';
import {
  ImageModelConfigureRequestSchema, ImageModelMutationResultSchema, ImageModelSchema,
  ModelConfigureRequestSchema, ModelDeleteRequestSchema, ModelMutationResultSchema,
  ProviderConfigurationSchema, ProviderConfigureRequestSchema, ProviderDeleteRequestSchema,
  ProviderMutationResultSchema, PositiveCounterSchema, type Model, type ModelConfigureRequest,
  type ModelDeleteRequest, type ModelMutationResult, type ProviderConfigureRequest,
  type ProviderDeleteRequest, type ProviderMutationResult, type ImageModelConfigureRequest,
  type ImageModelMutationResult, type OmpProviderConfigWrite, formatModelRef,
} from '@ohpichamber/agent-contract';
import { ProjectionError } from '../projection/journal.ts';
import type { NativeModels } from './catalog-models.ts';
import type { ModelCatalogStore, ConfigState } from './catalog-models-store.ts';
import { credentialReference } from './catalog-models-credentials.ts';
import { modelKey, publicModel } from './catalog-models-selection.ts';
import { isBuiltInProvider, resolveProviderDisplayName, apiProtocol, customProviderBaseUrl } from './catalog-models-provider.ts';
import {
  type NativeProviderConfig, type NativeModelDefinition, type NativeModelOverride, type NativeLoadedModel,
  nativeApi, nativeProviderApi, nativeThinkingEffort, PROTOTYPE_KEY_HAZARDS, mergeHeaders, toDiscoveryInput,
  toRemoteCompactionInput, toCompatInput, toModelDefinitionInput, toModelOverrideInput,
} from './catalog-models-native.ts';

function enabledModelSelectors(selectors: ReadonlySet<string>): string[] {
 // [] means unrestricted to OMP. A nonmatching glob keeps an explicit empty allowlist
 // on the native selector path without its fuzzy/substring fallback.
 return selectors.size > 0 ? [...selectors] : ['__ohpichamber_no_enabled_models__/*'];
}

function configureNativeProvider(
 store: ModelCatalogStore,
 catalog: Pick<NativeModels, 'defaultCredentialRef'>,
 state: ConfigState,
 native: OmpProviderConfigWrite,
 configuration: ProviderConfigureRequest['configuration'],
): void {
 const providerId = native.providerId;
 if (providerId.includes('/') || PROTOTYPE_KEY_HAZARDS.has(providerId)) {
  throw new ProjectionError(422, 'INVALID_REQUEST', 'Provider identity is invalid');
 }
 if (configuration?.credentialRef !== undefined && configuration.credentialRef !== null
  && !store.context.authStorage.credentials.list(providerId)
   .some(row => credentialReference(providerId, row.id) === configuration.credentialRef && row.disabledCause === null)) {
  throw new ProjectionError(409, 'CATALOG_CONFLICT', 'Provider credential reference is not available');
 }
 const existing = state.config.providers?.[providerId];
 const nextProvider: NativeProviderConfig = {};

 const nextBaseUrl = native.baseUrl === undefined ? existing?.baseUrl : native.baseUrl === null ? undefined : native.baseUrl;
 if (nextBaseUrl !== undefined) nextProvider.baseUrl = nextBaseUrl;

 const nextApi = native.api === undefined ? existing?.api : native.api === null ? undefined : nativeProviderApi(native.api);
 if (nextApi !== undefined) nextProvider.api = nextApi;

 const nextApiKey = native.configApiKey === undefined ? existing?.apiKey : native.configApiKey === null ? undefined : native.configApiKey;
 if (nextApiKey !== undefined) nextProvider.apiKey = nextApiKey;
 const nextAuthHeader = native.authHeader === undefined ? existing?.authHeader : native.authHeader === null ? undefined : native.authHeader;
 if (nextAuthHeader !== undefined) nextProvider.authHeader = nextAuthHeader;

 const existingHeaders = {
  ...(existing?.headers ?? {}),
  ...(state.metadata.providerHeaders[providerId] ?? {}),
 };
 const nextHeaders = mergeHeaders(
  Object.keys(existingHeaders).length > 0 ? existingHeaders : undefined,
  native.headers,
  native.headersPatch,
 );
 if (nextHeaders !== undefined) nextProvider.headers = nextHeaders;

 const nextDiscovery = native.discovery === undefined
  ? existing?.discovery
  : native.discovery === null
   ? undefined
   : toDiscoveryInput(native.discovery);
 if (nextDiscovery !== undefined) nextProvider.discovery = nextDiscovery;

 const nextCompat = native.compat === undefined
  ? existing?.compat
  : native.compat === null
   ? undefined
   : toCompatInput(native.compat);
 if (nextCompat !== undefined) nextProvider.compat = nextCompat;

 const nextDisableStrictTools = native.disableStrictTools === undefined
  ? existing?.disableStrictTools
  : native.disableStrictTools === null
   ? undefined
   : native.disableStrictTools;
 if (nextDisableStrictTools !== undefined) nextProvider.disableStrictTools = nextDisableStrictTools;

 const nextGuardrailId = native.guardrailIdentifier === undefined
  ? existing?.guardrailIdentifier
  : native.guardrailIdentifier === null
   ? undefined
   : native.guardrailIdentifier;
 if (nextGuardrailId !== undefined) nextProvider.guardrailIdentifier = nextGuardrailId;

 const nextGuardrailVersion = native.guardrailVersion === undefined
  ? existing?.guardrailVersion
  : native.guardrailVersion === null
   ? undefined
   : native.guardrailVersion;
 if (nextGuardrailVersion !== undefined) nextProvider.guardrailVersion = nextGuardrailVersion;

 const nextGuardrailTrace = native.guardrailTrace === undefined
  ? existing?.guardrailTrace
  : native.guardrailTrace === null
   ? undefined
   : native.guardrailTrace;
 if (nextGuardrailTrace !== undefined) nextProvider.guardrailTrace = nextGuardrailTrace;

 const nextRequestMetadata = native.requestMetadata === undefined
  ? existing?.requestMetadata
  : native.requestMetadata === null
   ? undefined
   : { ...native.requestMetadata };
 if (nextRequestMetadata !== undefined) nextProvider.requestMetadata = nextRequestMetadata;

 const nextRemoteCompaction = native.remoteCompaction === undefined
  ? existing?.remoteCompaction
  : native.remoteCompaction === null
   ? undefined
   : toRemoteCompactionInput(native.remoteCompaction);
 if (nextRemoteCompaction !== undefined) nextProvider.remoteCompaction = nextRemoteCompaction;

 const nextTransport = native.transport === undefined
  ? existing?.transport
  : native.transport === null
   ? undefined
   : native.transport;
 if (nextTransport !== undefined) nextProvider.transport = nextTransport;

 if (native.models !== undefined) {
  const existingModelsById = new Map<string, NativeLoadedModel>();
  for (const row of existing?.models ?? []) existingModelsById.set(row.id, row);
  if (native.models.length > 0) {
   nextProvider.models = native.models.map(model => toModelDefinitionInput(model, existingModelsById.get(model.id)?.headers));
  }
  for (const [key, metaModel] of Object.entries(state.metadata.models)) {
   if (metaModel.provider === providerId) delete state.metadata.models[key];
  }
 } else if (existing?.models !== undefined) {
  nextProvider.models = existing.models.map(row => ({ ...row }));
 }

 if (native.modelOverrides !== undefined) {
  const existingOverrides = existing?.modelOverrides ?? {};
  const nextOverrides: Record<string, NativeModelOverride> = {};
  for (const [modelId, override] of Object.entries(native.modelOverrides)) {
   if (PROTOTYPE_KEY_HAZARDS.has(modelId) || override === null) continue;
   nextOverrides[modelId] = toModelOverrideInput(override, existingOverrides[modelId]?.headers);
  }
  if (Object.keys(nextOverrides).length > 0) nextProvider.modelOverrides = nextOverrides;
 } else if (existing?.modelOverrides !== undefined) {
  nextProvider.modelOverrides = { ...existing.modelOverrides };
 }

 let nextAuth = native.auth === undefined
  ? existing?.auth
  : native.auth === null
   ? undefined
   : native.auth;
 if ((nextProvider.models?.length ?? 0) > 0 && !nextProvider.apiKey) {
  if (nextAuth === undefined || (native.auth === undefined && native.configApiKey === null && nextAuth === 'apiKey')) {
   nextAuth = 'none';
  }
 }
 if (nextAuth !== undefined) nextProvider.auth = nextAuth;
 const hasOverrideOrModels = Boolean(
  nextProvider.baseUrl
  || nextProvider.headers
  || nextProvider.apiKey
  || nextProvider.auth === 'none'
  || nextProvider.compat
  || nextProvider.disableStrictTools
  || nextProvider.guardrailIdentifier
  || nextProvider.requestMetadata
  || nextProvider.remoteCompaction
  || (nextProvider.modelOverrides && Object.keys(nextProvider.modelOverrides).length > 0)
  || nextProvider.discovery
  || (nextProvider.models && nextProvider.models.length > 0)
 );

 state.config.providers ??= {};
 if (!hasOverrideOrModels && isBuiltInProvider(providerId)) {
  delete state.config.providers[providerId];
 } else {
  state.config.providers[providerId] = nextProvider;
 }

 if (native.name === null) {
  delete state.metadata.providerNames[providerId];
 } else if (native.name !== undefined) {
  state.metadata.providerNames[providerId] = native.name;
 } else if (configuration?.name) {
  state.metadata.providerNames[providerId] = configuration.name;
 }

 if (native.headers !== undefined || native.headersPatch !== undefined) {
  delete state.metadata.providerHeaders[providerId];
 }
 if (configuration?.credentialRef !== undefined) {
  state.metadata.defaultCredentials[providerId] = configuration.credentialRef;
 }

 const legacyName = state.metadata.providerNames[providerId] ?? configuration?.name ?? resolveProviderDisplayName(providerId);
 const legacyProtocol = configuration?.protocol ?? apiProtocol(nextProvider.api);
 const legacyEndpoint = nextProvider.baseUrl ?? configuration?.endpoint;
 const legacyParsed = ProviderConfigurationSchema.safeParse({
  providerId,
  name: legacyName,
  endpoint: legacyEndpoint,
  protocol: legacyProtocol,
  credentialRef: configuration?.credentialRef ?? catalog.defaultCredentialRef(providerId),
 });
 if (legacyParsed.success && (configuration !== undefined || state.metadata.providers[providerId] !== undefined) && (nextProvider.models?.length ?? 0) > 0) {
  state.metadata.providers[providerId] = legacyParsed.data;
 } else {
  delete state.metadata.providers[providerId];
 }
}

export async function configureProvider(
 store: ModelCatalogStore,
 catalog: Pick<NativeModels, 'provider' | 'defaultCredentialRef'>,
 input: ProviderConfigureRequest,
 revision: string,
): Promise<ProviderMutationResult> {
 const request = ProviderConfigureRequestSchema.parse(input);
 const targetProviderId = request.native?.providerId ?? request.configuration?.providerId;
 if (!targetProviderId || targetProviderId.includes('/') || PROTOTYPE_KEY_HAZARDS.has(targetProviderId)) {
  throw new ProjectionError(422, 'INVALID_REQUEST', 'Provider identity is invalid');
 }
 PositiveCounterSchema.parse(revision);
 const state = await store.load();
 await store.reloadCredentials();
 await store.syncModelPolicies();

 if (request.native !== undefined) {
  configureNativeProvider(store, catalog, state, request.native, request.configuration);
  return ProviderMutationResultSchema.parse(await store.commit(state, () => {
   cfgDisabledProviders.set(store.context.settings, cfgDisabledProviders.get(store.context.settings).filter(id => id !== targetProviderId));
  }, () => ProviderMutationResultSchema.parse({ revision, providerId: targetProviderId, provider: catalog.provider(targetProviderId) })));
 }

 if (!request.configuration) {
  throw new ProjectionError(422, 'INVALID_REQUEST', 'Provider configuration is missing');
 }
 const configuration = {
  ...request.configuration,
  endpoint: customProviderBaseUrl(request.configuration.endpoint, request.configuration.protocol),
 };
 if (configuration.credentialRef !== null && !store.context.authStorage.credentials.list(configuration.providerId)
  .some(row => credentialReference(configuration.providerId, row.id) === configuration.credentialRef && row.disabledCause === null)) {
  throw new ProjectionError(409, 'CATALOG_CONFLICT', 'Provider credential reference is not available');
 }
 state.config.providers ??= {};
 const previousProvider = state.config.providers[configuration.providerId];
 const previousApi = previousProvider?.api ?? (state.metadata.providers[configuration.providerId]
  ? nativeApi(state.metadata.providers[configuration.providerId].protocol) : undefined);
 if (previousApi !== nativeApi(configuration.protocol)) {
  for (const model of previousProvider?.models ?? []) {
   const key = modelKey({ providerId: configuration.providerId, modelId: model.id });
   // Older canonical writes copied the provider API onto chat models. External
   // definitions and differing explicit transports remain native-owned overrides.
   if (state.metadata.models[key] && (model.kind === undefined || model.kind === 'chat') && model.api === previousApi) {
    delete model.api;
   }
  }
 }
 state.config.providers[configuration.providerId] = {
  ...state.config.providers[configuration.providerId], baseUrl: configuration.endpoint, api: nativeApi(configuration.protocol),
 };
 state.metadata.providers[configuration.providerId] = configuration;
 state.metadata.defaultCredentials[configuration.providerId] = configuration.credentialRef;
 if (request.headers !== undefined) {
  delete state.config.providers[configuration.providerId].headers;
  state.metadata.providerHeaders[configuration.providerId] = request.headers;
 }
 const allowed = filterAvailableModelsByEnabledPatterns(store.context.modelRegistry.getAll('all'),
  cfgEnabledModels.get(store.context.settings), store.context.settings);
 if (request.models !== undefined) {
  if (request.models.some(model => model.provider !== configuration.providerId)
   || new Set(request.models.map(model => model.modelId)).size !== request.models.length) {
   throw new ProjectionError(422, 'INVALID_REQUEST', 'Configured models must have unique identities within this provider');
  }
  // The text model list cannot express generators, so a text-list replacement
  // keeps the `kind: image` rows the image form owns and rebuilds the rest.
  const keptImages = (state.config.providers[configuration.providerId].models ?? [])
   .filter(row => row.kind === 'image' && state.metadata.imageModels[modelKey({ providerId: configuration.providerId, modelId: row.id })]);
  state.config.providers[configuration.providerId].models = keptImages;
  for (const [key, model] of Object.entries(state.metadata.models)) {
   if (model.provider === configuration.providerId) delete state.metadata.models[key];
  }
  for (const model of request.models) stageModel(store, state, model);
 }
 return ProviderMutationResultSchema.parse(await store.commit(state, () => {
  cfgDisabledProviders.set(store.context.settings, cfgDisabledProviders.get(store.context.settings).filter(id => id !== configuration.providerId));
  if (request.models?.some(model => model.enabled !== undefined)) {
   const selectors = new Set(allowed.filter(row => row.provider !== configuration.providerId).map(row => formatModelRef({ provider: row.provider, modelId: row.id })));
   for (const model of request.models) {
    if (model.enabled !== false) selectors.add(formatModelRef({ provider: model.provider, modelId: model.modelId }));
   }
   cfgEnabledModels.set(store.context.settings, enabledModelSelectors(selectors));
  }
 }, () => ProviderMutationResultSchema.parse({ revision, providerId: configuration.providerId, provider: catalog.provider(configuration.providerId) })));
}

export async function deleteProvider(
 store: ModelCatalogStore,
 input: ProviderDeleteRequest,
 revision: string,
): Promise<ProviderMutationResult> {
 const request = ProviderDeleteRequestSchema.parse(input);
 PositiveCounterSchema.parse(revision);
 const state = await store.load();
 if (state.config.providers) delete state.config.providers[request.providerId];
 delete state.metadata.providers[request.providerId];
 delete state.metadata.defaultCredentials[request.providerId];
 delete state.metadata.providerHeaders[request.providerId];
 delete state.metadata.providerNames[request.providerId];
 for (const [key, model] of Object.entries(state.metadata.models)) if (model.provider === request.providerId) delete state.metadata.models[key];
 for (const [key, model] of Object.entries(state.metadata.imageModels)) if (model.provider === request.providerId) delete state.metadata.imageModels[key];
 return ProviderMutationResultSchema.parse(await store.commit(state, () => {
  cfgDisabledProviders.set(store.context.settings, [...new Set([...cfgDisabledProviders.get(store.context.settings), request.providerId])]);
 }, () => ProviderMutationResultSchema.parse({ revision, providerId: request.providerId, provider: null })));
}

function stageModel(store: ModelCatalogStore, state: ConfigState, model: Model): void {
 const existing = store.context.modelRegistry.find(model.provider, model.modelId);
 const providerBase = store.context.modelRegistry.getProviderBaseUrl(model.provider);
 const configuredProvider = state.config.providers?.[model.provider];
 const api = configuredProvider?.api ?? existing?.api;
 const baseUrl = configuredProvider?.baseUrl ?? providerBase;
 if (!api || !baseUrl) throw new ProjectionError(422, 'PROVIDER_UNAVAILABLE', 'Configure the native provider before configuring this model');
 if (model.modalities.some(modality => modality === 'audio' && existing?.kind !== 'tts' && existing?.kind !== 'stt'
  || modality === 'embedding' && existing?.kind !== 'embedding')) {
  throw new ProjectionError(422, 'INVALID_REQUEST', 'Requested modalities do not match the native provider runner');
 }
 const nativeInput = model.modalities.filter((modality): modality is 'text' | 'image' => modality === 'text' || modality === 'image');
 if (nativeInput.length === 0) throw new ProjectionError(422, 'INVALID_REQUEST', 'Native model requires a supported input modality');
 if (model.reasoningOptions.some(option => option.reasoningEffort === 'persistent' && option.budgetTokens !== null)
  || model.variants.some(variant => variant.reasoningEffort === 'persistent' || variant.variant === 'persistent')) {
  throw new ProjectionError(422, 'INVALID_REQUEST', 'Persistent reasoning cannot use a token budget or a custom variant');
 }
 const reasoning: NativeModelDefinition['thinking'] = model.reasoningOptions.length > 0
  ? { mode: existing?.thinking?.mode ?? 'effort', efforts: model.reasoningOptions.map(option => nativeThinkingEffort(option.reasoningEffort)) }
  : undefined;
 const cost = model.pricing === null ? existing?.cost : {
  input: model.pricing.inputPerMillionTokens, output: model.pricing.outputPerMillionTokens,
  cacheRead: model.pricing.cacheReadPerMillionTokens ?? 0, cacheWrite: model.pricing.cacheWritePerMillionTokens ?? 0,
 };
 state.config.providers ??= {};
 const provider: NativeProviderConfig = { ...configuredProvider, api: nativeProviderApi(api), baseUrl };
 const raw: NativeModelDefinition = {
  id: model.modelId, name: model.name,
  input: nativeInput, reasoning: model.reasoningEffortSupported,
  contextWindow: model.contextWindow, maxTokens: model.maxOutputTokens,
 };
 const previousDefinition = configuredProvider?.models?.find(row => row.id === model.modelId);
 const previouslyGenerated = state.metadata.models[modelKey({ providerId: model.provider, modelId: model.modelId })]
  && (previousDefinition?.kind === undefined || previousDefinition.kind === 'chat') && previousDefinition?.api === configuredProvider?.api;
 if (previousDefinition?.api && !previouslyGenerated) raw.api = previousDefinition.api;
 else if (existing?.kind && existing.kind !== 'chat') raw.api = existing.api;
 if (existing?.kind) {
  if (existing.kind === 'search') {
   throw new ProjectionError(422, 'INVALID_REQUEST', 'Native model or provider configuration is invalid');
  }
  raw.kind = existing.kind;
 }
 if (reasoning?.efforts.includes('persistent') && (raw.api ?? api) !== 'openai-codex-responses') {
  throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', 'Selected model transport does not support persistent reasoning');
 }
 if (reasoning) raw.thinking = reasoning;
 if (cost) raw.cost = cost;
 if (model.toolsSupported !== undefined) raw.supportsTools = model.toolsSupported;
 // Native 'none' is a keyless fallback, not a credential override: stored/env auth still wins.
 // It permits custom definitions without copying AuthStorage's secrets into models.yml.
 state.config = store.validate({
  ...state.config, providers: {
   ...state.config.providers,
   [model.provider]: { ...provider, auth: provider.auth ?? 'none', models: [...(provider.models ?? []).filter(row => row.id !== model.modelId), raw] },
  }
 });
 state.metadata.models[modelKey({ providerId: model.provider, modelId: model.modelId })] = model;
}

export async function configureModel(
 store: ModelCatalogStore,
 input: ModelConfigureRequest,
 revision: string,
): Promise<ModelMutationResult> {
 const request = ModelConfigureRequestSchema.parse(input);
 PositiveCounterSchema.parse(revision);
 const state = await store.load();
 await store.reloadCredentials();
 await store.syncModelPolicies();
 const model = request.model;
 stageModel(store, state, model);
 const before = store.context.modelRegistry.getAll('all');
 const allowed = filterAvailableModelsByEnabledPatterns(before, cfgEnabledModels.get(store.context.settings), store.context.settings);
 const selection = { providerId: model.provider, modelId: model.modelId };
 return ModelMutationResultSchema.parse(await store.commit(state, () => {
  if (model.enabled !== undefined) {
   const selectors = new Set(allowed.filter(row => row.provider !== model.provider || row.id !== model.modelId).map(row => formatModelRef({ provider: row.provider, modelId: row.id })));
   if (model.enabled) selectors.add(formatModelRef({ provider: model.provider, modelId: model.modelId }));
   cfgEnabledModels.set(store.context.settings, enabledModelSelectors(selectors));
  }
 }, () => {
  const published = store.context.modelRegistry.find(model.provider, model.modelId);
  if (!published) throw new ProjectionError(422, 'MODEL_UNAVAILABLE', 'Configured native model was not published');
  return ModelMutationResultSchema.parse({ revision, selection, model: publicModel(published, model, model.enabled) });
 }));
}

/**
 * Writes an image generator as its own native record. The text `ModelSchema`
 * cannot express this: a generator has no token budget, and marking a chat
 * model as one would invent limits it does not have. The native file receives
 * `kind: image` on the api that actually serves generation, and enablement
 * travels through the same enabled-model selectors as chat models.
 */
export async function configureImageModel(
 store: ModelCatalogStore,
 input: ImageModelConfigureRequest,
 revision: string,
): Promise<ImageModelMutationResult> {
 const request = ImageModelConfigureRequestSchema.parse(input);
 PositiveCounterSchema.parse(revision);
 const state = await store.load();
 await store.reloadCredentials();
 await store.syncModelPolicies();
 const model = request.model;
 const existing = store.context.modelRegistry.find(model.provider, model.modelId);
 const configuredProvider = state.config.providers?.[model.provider];
 const modelApi = existing?.api ?? (configuredProvider?.api && (IMAGE_GENERATION_APIS as readonly string[]).includes(configuredProvider.api) ? configuredProvider.api : 'openai-images');
 const baseUrl = configuredProvider?.baseUrl ?? store.context.modelRegistry.getProviderBaseUrl(model.provider);
 if (!baseUrl) throw new ProjectionError(422, 'PROVIDER_UNAVAILABLE', 'Configure the native provider before configuring this model');
 if (!(IMAGE_GENERATION_APIS as readonly string[]).includes(modelApi)) {
  throw new ProjectionError(422, 'INVALID_REQUEST', 'This provider api cannot run image generation');
 }
 const raw: NativeModelDefinition = {
  id: model.modelId, name: model.name, api: modelApi, kind: 'image', input: ['text'],
 };
 state.config.providers ??= {};
 const provider: NativeProviderConfig = {
  ...configuredProvider,
  ...(configuredProvider?.api ? { api: nativeProviderApi(configuredProvider.api) } : {}),
  baseUrl,
 };
 state.config = store.validate({
  ...state.config, providers: {
   ...state.config.providers,
   [model.provider]: { ...provider, auth: provider.auth ?? 'none', models: [...(provider.models ?? []).filter(row => row.id !== model.modelId), raw] },
  }
 });
 state.metadata.imageModels[modelKey({ providerId: model.provider, modelId: model.modelId })] = ImageModelSchema.parse(model);
 const selection = { providerId: model.provider, modelId: model.modelId };
 return ImageModelMutationResultSchema.parse(await store.commit(state, () => {
  if (model.enabled !== undefined) {
   const allowed = filterAvailableModelsByEnabledPatterns(store.context.modelRegistry.getAll('all'), cfgEnabledModels.get(store.context.settings), store.context.settings);
   const selectors = new Set(allowed.filter(row => row.provider !== model.provider || row.id !== model.modelId).map(row => formatModelRef({ provider: row.provider, modelId: row.id })));
   if (model.enabled) selectors.add(formatModelRef({ provider: model.provider, modelId: model.modelId }));
   cfgEnabledModels.set(store.context.settings, enabledModelSelectors(selectors));
  }
 }, () => {
  const published = store.context.modelRegistry.getAll('all').find(row => row.provider === model.provider && row.id === model.modelId && modelKind(row) === 'image');
  if (!published) throw new ProjectionError(422, 'MODEL_UNAVAILABLE', 'Configured native image model was not published');
  return ImageModelMutationResultSchema.parse({
   revision, selection,
   model: ImageModelSchema.parse({
    modelId: published.id, provider: published.provider, name: model.name,
    enabled: model.enabled ?? !cfgDisabledProviders.get(store.context.settings).includes(published.provider),
    ...(model.status ? { status: model.status } : {}),
   }),
  });
 }));
}

export async function deleteModel(
 store: ModelCatalogStore,
 input: ModelDeleteRequest,
 revision: string,
): Promise<ModelMutationResult> {
 const request = ModelDeleteRequestSchema.parse(input);
 PositiveCounterSchema.parse(revision);
 const state = await store.load();
 await store.reloadCredentials();
 await store.syncModelPolicies();
 const patterns = cfgEnabledModels.get(store.context.settings);
 const allowed = filterAvailableModelsByEnabledPatterns(store.context.modelRegistry.getAll('all'), patterns, store.context.settings);
 const selectors = new Set(allowed.filter(model => model.provider !== request.selection.providerId || model.id !== request.selection.modelId)
  .map(model => `${model.provider}/${model.id}`));
 const provider = state.config.providers?.[request.selection.providerId];
 if (provider) {
  provider.models = provider.models?.filter(model => model.id !== request.selection.modelId);
  if (provider.modelOverrides) delete provider.modelOverrides[request.selection.modelId];
 }
 delete state.metadata.models[modelKey(request.selection)];
 return ModelMutationResultSchema.parse(await store.commit(state, () => {
  if (patterns.length > 0) cfgEnabledModels.set(store.context.settings, enabledModelSelectors(selectors));
 }, () => {
  const restored = store.context.modelRegistry.find(request.selection.providerId, request.selection.modelId);
  return ModelMutationResultSchema.parse({
   revision, selection: request.selection, model: restored ? publicModel(restored, undefined,
    !cfgDisabledProviders.get(store.context.settings).includes(restored.provider) && (patterns.length === 0 || selectors.has(`${restored.provider}/${restored.id}`))) : null
  });
 }));
}
