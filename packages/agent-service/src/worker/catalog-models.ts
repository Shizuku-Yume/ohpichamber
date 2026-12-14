import type { AuthApiKeyOptions } from '@oh-my-pi/pi-ai';
import { generateImage } from '@oh-my-pi/pi-ai/images';
import { modelKind } from '@oh-my-pi/pi-catalog';
import type { CreateAgentSessionOptions } from '@oh-my-pi/pi-coding-agent/sdk';
import type { ModelRegistry } from '@oh-my-pi/pi-coding-agent/config/model-registry';
import { defaultSessionModelPreset, getModelPreset } from '@oh-my-pi/pi-coding-agent/config/model-presets';
import { cfgDisabledProviders, cfgEnabledModels } from '@oh-my-pi/pi-coding-agent/config/model-settings';
import {
  filterAvailableModelsByEnabledPatterns, getModelMatchPreferences, pickDefaultAvailableModel,
  resolveAllowedModels, resolveModelRoleValue,
} from '@oh-my-pi/pi-coding-agent/config/model-resolver';
import { cfgDefaultThinkingLevel } from '@oh-my-pi/pi-coding-agent/session/settings';
import { newSessionThinkingLevel } from '@oh-my-pi/pi-coding-agent/thinking/levels';
import { resolveRoleModelFull } from '@oh-my-pi/pi-coding-agent/session/role-models';
import {
  ImageGenerateRequestSchema, ImageGenerateResultSchema, ImageModelSchema, ModelCatalogSchema,
  ProviderCatalogSchema, ProviderMutationResultSchema, PositiveCounterSchema,
  ProviderModelEnrichRequestSchema, ProviderModelEnrichResultSchema, type ProviderConfigurationRead,
  type ProviderModelDiscoveryRequest, type ProviderModelDiscoveryResult, type ProviderModelEnrichRequest,
  type ProviderModelEnrichResult, type Model, type ModelCatalog, type ModelConfigureRequest, type ModelDeleteRequest,
  type ModelMutationResult, type ModelSelection, type Provider, type ProviderCatalog,
  type ProviderConfigureRequest, type ProviderDeleteRequest, type ProviderMutationResult,
  type CompletionRequest, type ImageGenerateRequest, type ImageGenerateResult,
  type ImageModelConfigureRequest, type ImageModelMutationResult,
} from '@ohpichamber/agent-contract';
import { ProjectionError } from '../projection/journal.ts';
import { catalogModelInfo } from './catalog-model-info.ts';
import { ModelCatalogStore, type NativeModelsContext } from './catalog-models-store.ts';
import { type BoundProviderCredentialResolution, credentialReference, resolveBoundCredential } from './catalog-models-credentials.ts';
import { hasUsableTokenLimits, modelKey, publicModel, resolveModelSelection } from './catalog-models-selection.ts';
import { projectProvider, readProviderConfiguration, RETIRED_PROVIDER_IDS } from './catalog-models-provider.ts';
import { discoverProviderModels } from './catalog-models-discovery.ts';
import { configureProvider, deleteProvider, configureModel, configureImageModel, deleteModel } from './catalog-models-mutations.ts';

export { publicModel } from './catalog-models-selection.ts';
export { credentialReference, type BoundProviderCredentialResolution } from './catalog-models-credentials.ts';
export { resolveProviderDisplayName } from './catalog-models-provider.ts';
export type { NativeModelsContext } from './catalog-models-store.ts';

export type NativeCatalogModel = NonNullable<CreateAgentSessionOptions['model']>;
export type NativeReasoningEffort = NonNullable<NativeCatalogModel['thinking']>['efforts'][number];
export type ResolvedModelSelection = {
 nativeModel: NativeCatalogModel;
 publicModel: Model;
 reasoningEffort: NativeReasoningEffort | null;
 nativeCredentialSessionId?: string;
};

const IMAGE_GENERATION_TIMEOUT_MS = 5 * 60 * 1000;

export class NativeModels {
 private readonly store: ModelCatalogStore;
 /**
  * The last computed catalogs and the state they were computed from. Every
  * catalog read used to re-derive the whole model and provider list; the
  * composer and every Settings page read them, so the work repeated far more
  * often than the inputs changed. The key covers the four things a catalog
  * depends on: the committed catalog revision (model and provider writes),
  * the settings values the catalog reads (enabled models, disabled providers,
  * default thinking level, default and plan roles, match preferences), the
  * credential generation (auth writes), and the native models file.
  */
 private readonly catalogCache = new Map<'models' | 'providers', { key: string; catalog: ModelCatalog | ProviderCatalog; snapshot?: ModelRegistry['catalogRevision'] }>();

 constructor(private readonly context: NativeModelsContext) {
  this.store = new ModelCatalogStore(context);
 }

 markPoliciesApplied(): void {
  this.store.markPoliciesApplied();
 }

 modelsFileStamp(): string {
  return this.store.modelsFileStamp();
 }

 ensurePoliciesCurrent(): Promise<void> {
  return this.store.ensurePoliciesCurrent();
 }

 async readModels(workspaceId: string, revision: string): Promise<ModelCatalog> {
  const state = await this.store.catalogState();
  // The workspace reader is not a live session. Preview the SDK's default
  // without rebinding an existing session or changing any provider policy.
  const source = this.context.settings;
  const preset = defaultSessionModelPreset(source);
  const presetKey = preset && [preset.preset, source.getOwnedModelPreset(preset.preset)?.entry, source.getModelRoles()];
  const cacheKey = `models|${workspaceId}|${revision}|${state}|${JSON.stringify(presetKey)}`;
  const cached = this.catalogCache.get('models');
  if (cached?.key === cacheKey && cached.snapshot === this.context.modelRegistry.catalogRevision) return structuredClone(cached.catalog as ModelCatalog);
  await this.store.syncModelPolicies();
  const settings = preset || source.sessionModelPreset ? source.previewSessionModelPreset(preset) : source;
  const selected = preset && getModelPreset(source, preset.preset);
  const hasPresetLevel = selected?.kind === 'found' && selected.preset.defaultThinkingLevel !== undefined;
  // A model is listed only when its provider can execute: configured
  // models.yml entries (including keyless endpoints), stored/environment/
  // oauth credentials, or native keyless local providers. The full bundled
  // registry stays the source for ProviderCatalog, so Settings still offers
  // every connectable provider.
  // Chat models keep the exact candidate pool a native session resolves roles
  // from (`getAvailable()`), so the composer never offers a model the session
  // cannot start with. Image generators are a separate native kind and are asked
  // for by kind instead of being filtered out of that pool by token limits.
  const chatModels = this.context.modelRegistry.getAvailable()
   .filter(model => !Object.hasOwn(RETIRED_PROVIDER_IDS, model.provider) && hasUsableTokenLimits(model));
  const snapshot = this.context.modelRegistry.catalogRevision;
  const allowedChat = new Set(filterAvailableModelsByEnabledPatterns(chatModels, cfgEnabledModels.get(source), source, settings).map(model => modelKey({ providerId: model.provider, modelId: model.id })));
  const disabledProviders = new Set(cfgDisabledProviders.get(this.context.settings));
  const models = chatModels
   .map(model => {
    const key = modelKey({ providerId: model.provider, modelId: model.id });
    return publicModel(model, this.store.metadata.models[key], !disabledProviders.has(model.provider) && allowedChat.has(key) && this.store.metadata.models[key]?.enabled !== false);
   });
  // Image generators answer a prompt with pictures and publish no token
  // limits, so they travel beside the chat models instead of through
  // `publicModel`: a `contextWindow` there would be invented.
  const rawImageModels = this.context.modelRegistry.getAvailable('all').filter(model => modelKind(model) === 'image' && !Object.hasOwn(RETIRED_PROVIDER_IDS, model.provider));
  const allowedImage = new Set(filterAvailableModelsByEnabledPatterns(rawImageModels, cfgEnabledModels.get(source), source, settings).map(model => modelKey({ providerId: model.provider, modelId: model.id })));
  const imageModels = rawImageModels
   .map(model => {
    const key = modelKey({ providerId: model.provider, modelId: model.id });
    const configured = this.store.metadata.imageModels[key];
    return ImageModelSchema.parse({
     modelId: model.id, provider: model.provider, name: configured?.name ?? model.name,
     enabled: !disabledProviders.has(model.provider) && allowedImage.has(key) && configured?.enabled !== false,
     ...(configured?.status ? { status: configured.status } : model.isBeta ? { status: 'beta' } : {}),
    });
   });
  // Plan mode needs the `plan` role; resolve it exactly as the mode
  // controller does so the composer can disable Plan before a session exists.
  const planRole = resolveRoleModelFull(settings, 'plan', this.context.modelRegistry.getAvailable(), undefined);
  const catalog = ModelCatalogSchema.parse({
   workspaceId, revision, models, imageModels,
   defaults: await this.readDefaults(settings, hasPresetLevel), planRoleAvailable: planRole.model !== undefined
  });
  this.catalogCache.set('models', { key: cacheKey, catalog, snapshot });
  return catalog;
 }

 /**
  * The model and thinking level a new OMP session resolves from `modelRoles.default`
  * and `defaultThinkingLevel`, using the same allowed set and credential pick as
  * native session startup. The composer shows these only while no explicit choice exists.
  */
 private async readDefaults(settings: NativeModelsContext['settings'], hasPresetLevel: boolean): Promise<ModelCatalog['defaults']> {
  const matchPreferences = getModelMatchPreferences(settings);
  const allowed = await resolveAllowedModels(this.context.modelRegistry, settings, matchPreferences);
  const role = resolveModelRoleValue(settings.getModelRole('default'), allowed, { settings, matchPreferences });
  const model = role.model ?? pickDefaultAvailableModel(
   allowed.filter(candidate => this.context.modelRegistry.hasConfiguredAuth(candidate)),
   provider => this.context.modelRegistry.hasConcreteAuth(provider),
  );
  if (!model) return { model: null, thinkingLevel: null };
  const configured = cfgDefaultThinkingLevel.get(settings);
  const roleLevel = role.explicitThinkingLevel ? role.thinkingLevel : undefined;
  const thinkingLevel = newSessionThinkingLevel(model, roleLevel ?? (hasPresetLevel ? configured : undefined), configured) ?? null;
  return { model: { providerId: model.provider, modelId: model.id }, thinkingLevel };
 }

 async readProviders(workspaceId: string, revision: string): Promise<ProviderCatalog> {
  const state = await this.store.catalogState();
  const cacheKey = `providers|${workspaceId}|${revision}|${state}`;
  const cached = this.catalogCache.get('providers');
  if (cached?.key === cacheKey) return structuredClone(cached.catalog as ProviderCatalog);
  await this.store.syncModelPolicies();
  const ids = new Set([
   ...this.context.modelRegistry.getAll('all').map(model => model.provider),
   ...Object.keys(this.store.currentConfig.providers ?? {}), ...Object.keys(this.store.metadata.providers),
   ...this.context.authStorage.credentials.list().map(row => row.provider),
   ...this.context.oauthProviderIds(),
  ]);
  const catalog = ProviderCatalogSchema.parse({
   workspaceId, revision,
   providers: [...ids].filter(id => !Object.hasOwn(RETIRED_PROVIDER_IDS, id)).map(id => this.provider(id)),
  });
  this.catalogCache.set('providers', { key: cacheKey, catalog });
  return catalog;
 }

 async supportsSelectedFileHandoff(providerId: string): Promise<boolean> {
  const state = await this.store.load();
  const configured = state.metadata.providers[providerId];
  return configured !== undefined && configured.protocol === 'chat-completions'
   && state.config.providers?.[providerId] !== undefined;
 }

 readProviderConfiguration(providerId: string, revision: string): Promise<ProviderConfigurationRead> {
  return readProviderConfiguration(this.store, this, providerId, revision);
 }

 discoverProviderModels(input: ProviderModelDiscoveryRequest): Promise<ProviderModelDiscoveryResult> {
  return discoverProviderModels(this.store, this, input);
 }

 /**
  * Fill capability metadata for model ids from the bundled catalog. Offline by
  * design: no endpoint, credential, or provider-entry gate participates, and an
  * unknown id simply comes back without a `catalog` block.
  */
 async enrichProviderModels(input: ProviderModelEnrichRequest): Promise<ProviderModelEnrichResult> {
  const request = ProviderModelEnrichRequestSchema.parse(input);
  const models: ProviderModelEnrichResult['models'] = [];
  const seen = new Set<string>();
  for (const { modelId } of request.models) {
   if (seen.has(modelId)) continue;
   seen.add(modelId);
   const catalog = catalogModelInfo(modelId, request.providerId);
   models.push(catalog ? { modelId, catalog } : { modelId });
  }
  return ProviderModelEnrichResultSchema.parse({ models });
 }

 defaultCredentialRef(providerId: string): string | null {
  return Object.hasOwn(this.store.metadata.defaultCredentials, providerId)
   ? this.store.metadata.defaultCredentials[providerId] ?? null
   : this.store.metadata.providers[providerId]?.credentialRef ?? null;
 }

 async selectCredential(providerId: string, credentialRef: string | null, revision: string): Promise<ProviderMutationResult> {
  PositiveCounterSchema.parse(revision);
  const state = await this.store.load();
  await this.context.authStorage.credentials.reload();
  if (credentialRef !== null && !this.context.authStorage.credentials.list(providerId)
   .some(row => row.disabledCause === null && credentialReference(providerId, row.id) === credentialRef)) {
   throw new ProjectionError(409, 'CATALOG_CONFLICT', 'Provider credential reference is not available');
  }
  state.metadata.defaultCredentials[providerId] = credentialRef;
  const configured = state.metadata.providers[providerId];
  if (configured) configured.credentialRef = credentialRef;
  return ProviderMutationResultSchema.parse(await this.store.commit(state, () => { },
   () => ({ revision, providerId, provider: this.provider(providerId) })));
 }

 async removeCredential(providerId: string, credentialRef: string, revision: string, remove: () => Promise<void>): Promise<void> {
  if (this.defaultCredentialRef(providerId) !== credentialRef) {
   await remove();
   return;
  }
  const state = await this.store.load();
  state.metadata.defaultCredentials[providerId] = null;
  await this.store.commit(state, () => { }, () => ({ revision, providerId, provider: this.provider(providerId) }), remove);
 }

 provider(providerId: string): Provider {
  return projectProvider(this.context, this.store.metadata, providerId, this.defaultCredentialRef(providerId));
 }

 async resolveProviderCredential(
  providerId: string,
  sessionId: string | undefined,
  options?: AuthApiKeyOptions,
 ): Promise<BoundProviderCredentialResolution> {
  await this.store.load();
  await this.context.authStorage.credentials.reload();
  const source = this.context.authStorage.keys.source(providerId);
  const reference = this.defaultCredentialRef(providerId);
  const overridden = source && source.kind !== 'api_key' && source.kind !== 'oauth';
  if (overridden || !reference) {
   const targetSessionId = sessionId ?? this.context.currentNativeSessionId();
   const sessions = this.context.authStorage.sessions;
   if (targetSessionId && (overridden || sessions.sticky?.(providerId, targetSessionId)?.explicit === true)) {
    sessions.release(providerId, targetSessionId);
   }
   return { bound: false };
  }
  return {
   bound: true,
   credential: await resolveBoundCredential(this.context, providerId, reference, sessionId, options),
  };
 }

 /**
  * Runs an image generator for a workspace agent. The model must be an
  * executable `kind: 'image'` entry, and a configured credential must resolve:
  * generation is billed, so an unavailable model or credential fails before the
  * request leaves the service. The result carries bytes; the caller writes them
  * to a file instead of returning a multi-megabyte inline picture.
  */
 async generate(input: ImageGenerateRequest, signal?: AbortSignal): Promise<ImageGenerateResult> {
  const request = ImageGenerateRequestSchema.parse(input);
  await this.store.load();
  await this.store.reloadCredentials();
  await this.store.syncModelPolicies();
  const { providerId, modelId } = request.selection;
  const key = modelKey(request.selection);
  const configured = this.store.metadata.imageModels[key];
  if (configured?.enabled === false) {
   throw new ProjectionError(422, 'MODEL_UNAVAILABLE', 'Selected image model is disabled in configuration');
  }
  if (cfgDisabledProviders.get(this.context.settings).includes(providerId)) {
   throw new ProjectionError(422, 'PROVIDER_UNAVAILABLE', 'Selected provider is disabled');
  }
  const rawImageModels = this.context.modelRegistry.getAvailable('all').filter(model => modelKind(model) === 'image');
  const allowedImage = new Set(filterAvailableModelsByEnabledPatterns(rawImageModels, cfgEnabledModels.get(this.context.settings), this.context.settings).map(model => modelKey({ providerId: model.provider, modelId: model.id })));
  if (!allowedImage.has(key)) {
   throw new ProjectionError(422, 'MODEL_UNAVAILABLE', 'Selected image model is disabled by policy or pattern');
  }
  const nativeModel = rawImageModels.find(model => model.provider === providerId && model.id === modelId);
  if (!nativeModel) throw new ProjectionError(422, 'MODEL_UNAVAILABLE', 'Selected image model is disabled or unavailable');
  const source = this.context.authStorage.keys.source(providerId);
  const reference = source && source.kind !== 'api_key' && source.kind !== 'oauth'
   ? null : this.defaultCredentialRef(providerId);
  if (reference) {
   const resolved = await resolveBoundCredential(this.context, providerId, reference, this.context.currentNativeSessionId(), { modelId });
   if (!resolved) throw new ProjectionError(422, 'PROVIDER_UNAVAILABLE', 'Selected provider credential is unavailable');
  }
  // The image transports take the SDK's `ApiKey`: a bare bearer or a resolver
  // that may rotate it between attempts.
  const apiKey = this.context.modelRegistry.resolver(nativeModel, this.context.currentNativeSessionId());
  const deadline = AbortSignal.timeout(IMAGE_GENERATION_TIMEOUT_MS);
  const imageOptions: Parameters<typeof generateImage>[1] = { prompt: request.prompt };
  if (request.inputImages) imageOptions.inputImages = request.inputImages;
  if (request.aspectRatio) imageOptions.aspectRatio = request.aspectRatio;
  if (request.imageSize) imageOptions.imageSize = request.imageSize;
  if (request.count) imageOptions.count = request.count;
  const result = await generateImage(nativeModel, imageOptions, { apiKey, signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
  return ImageGenerateResultSchema.parse({
   model: request.selection,
   images: result.images.map(image => ({
    data: image.data, mimeType: image.mimeType,
    ...(image.size ? { size: image.size } : {}), ...(image.quality ? { quality: image.quality } : {}),
   })),
   ...(result.text ? { text: result.text } : {}),
  });
 }

 async selection(input: ModelSelection, controls?: Pick<CompletionRequest, 'variant' | 'reasoningEffort'>): Promise<ResolvedModelSelection> {
  await this.store.load();
  await this.store.reloadCredentials();
  await this.store.syncModelPolicies();
  if (cfgDisabledProviders.get(this.context.settings).includes(input.providerId)) {
   throw new ProjectionError(422, 'PROVIDER_UNAVAILABLE', 'Selected provider is disabled');
  }
  const enabled = filterAvailableModelsByEnabledPatterns(this.context.modelRegistry.getAll('all'), cfgEnabledModels.get(this.context.settings), this.context.settings);
  if (!enabled.some(model => model.provider === input.providerId && model.id === input.modelId)) {
   throw new ProjectionError(422, 'MODEL_UNAVAILABLE', 'Selected model is disabled or unavailable');
  }
  const nativeCredentialSessionId = this.context.currentNativeSessionId();
  const source = this.context.authStorage.keys.source(input.providerId);
  const reference = source && source.kind !== 'api_key' && source.kind !== 'oauth'
   ? null : this.defaultCredentialRef(input.providerId);
  if (reference) {
   const resolved = await resolveBoundCredential(this.context, input.providerId, reference, nativeCredentialSessionId, { modelId: input.modelId });
   if (!resolved) {
    throw new ProjectionError(422, 'PROVIDER_UNAVAILABLE', 'Selected provider credential is unavailable');
   }
  }
  const configured = this.store.metadata.models[modelKey(input)] ?? this.store.metadata.imageModels[modelKey(input)];
  const resolved = resolveModelSelection(this.context.modelRegistry, input, configured, controls);
  const headers = this.store.metadata.providerHeaders[input.providerId];
  const model = resolved.nativeModel;
  if (model.resolveHeaders || model.headers || (headers && Object.keys(headers).length > 0)) {
   resolved.nativeModel = {
    ...model, headers: undefined,
    resolveHeaders: async signal => {
     const resolvedHeaders = { ...(model.resolveHeaders ? await model.resolveHeaders(signal) : model.headers), ...headers };
     this.context.rememberProviderSecrets?.(Object.values(resolvedHeaders));
     return resolvedHeaders;
    }
   };
  }
  return { ...resolved, nativeCredentialSessionId };
 }

 configureProvider(input: ProviderConfigureRequest, revision: string): Promise<ProviderMutationResult> {
  return configureProvider(this.store, this, input, revision);
 }

 deleteProvider(input: ProviderDeleteRequest, revision: string): Promise<ProviderMutationResult> {
  return deleteProvider(this.store, input, revision);
 }

 configureModel(input: ModelConfigureRequest, revision: string): Promise<ModelMutationResult> {
  return configureModel(this.store, input, revision);
 }

 configureImageModel(input: ImageModelConfigureRequest, revision: string): Promise<ImageModelMutationResult> {
  return configureImageModel(this.store, input, revision);
 }

 deleteModel(input: ModelDeleteRequest, revision: string): Promise<ModelMutationResult> {
  return deleteModel(this.store, input, revision);
 }
}
