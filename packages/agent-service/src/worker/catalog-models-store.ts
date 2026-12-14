import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { JSONC, YAML } from 'bun';
import { z } from 'zod';
import type { ModelRegistry } from '@oh-my-pi/pi-coding-agent/config/model-registry';
import type { Settings } from '@oh-my-pi/pi-coding-agent/config/settings';
import { ModelsConfigFile, validateProviderConfiguration } from '@oh-my-pi/pi-coding-agent/config/models-config';
import { ModelsConfigSchema, type ModelsConfig } from '@oh-my-pi/pi-coding-agent/config/models-config-schema';
import { cfgDisabledProviders, cfgEnabledModels } from '@oh-my-pi/pi-coding-agent/config/model-settings';
import { getModelMatchPreferences } from '@oh-my-pi/pi-coding-agent/config/model-resolver';
import { cfgDefaultThinkingLevel } from '@oh-my-pi/pi-coding-agent/session/settings';
import { cfgCompactionModelThresholds, cfgCompactionModelThresholdsEnabled, cfgExtendedContext } from '@oh-my-pi/pi-coding-agent/session/context-settings';
import type { AuthStorage } from '@oh-my-pi/pi-coding-agent/session/auth-storage';
import { stringifyYamlConfig } from '@oh-my-pi/pi-utils/yaml-config';
import { replaceFileAtomically } from '@oh-my-pi/pi-coding-agent/utils/atomic-file';
import {
  ImageModelSchema, ModelSchema, ProviderConfigurationSchema, type ModelMutationResult,
  type ProviderMutationResult, type ImageModelMutationResult,
} from '@ohpichamber/agent-contract';
import { ProjectionError } from '../projection/journal.ts';

export type NativeModelsContext = {
 modelRegistry: ModelRegistry;
 authStorage: AuthStorage;
 settings: Settings;
 modelsPath: string;
 oauthProviderIds: () => ReadonlySet<string>;
 currentNativeSessionId: () => string;
 rememberProviderSecrets?: (values: Iterable<string | undefined>) => void;
};

// These are canonical records, stored alongside native models/overrides in the native file.
// OMP owns execution fields; application-only names, status and labels are not invented SDK fields.
const MetadataSchema = z.object({
 providers: z.record(z.string(), ProviderConfigurationSchema).default({}),
 models: z.record(z.string(), ModelSchema).default({}),
 // Generators are their own record: they carry no token budget, so they cannot
 // be stored as a text model without inventing the limits the type requires.
 imageModels: z.record(z.string(), ImageModelSchema).default({}),
 defaultCredentials: z.record(z.string(), z.string().nullable()).default({}),
 providerHeaders: z.record(z.string(), z.record(z.string(), z.string())).default({}),
 providerNames: z.record(z.string(), z.string()).default({}),
}).default({ providers: {}, models: {}, imageModels: {}, defaultCredentials: {}, providerHeaders: {}, providerNames: {} });
const FileMetadataSchema = z.object({ ohpichamber: MetadataSchema });
export type CatalogMetadata = z.infer<typeof MetadataSchema>;
export type ConfigState = { config: ModelsConfig; metadata: CatalogMetadata; path: string; content: string | null };

export class ModelCatalogStore {
 metadata: CatalogMetadata = MetadataSchema.parse({});
 /** The native configuration `load()` last read, so a cached read needs no second file pass. */
 currentConfig: ConfigState['config'] = {};
 private readonly modelsFile;
 /**
  * Policy state key last applied via `modelRegistry.reapplyModelPolicies()` or
  * confirmed after `modelRegistry.refresh('offline')` via `markPoliciesApplied()`.
  * Starts null so an unrefreshed `ModelRegistry` still hydrates once on first
  * use, and clears during/after failed rebuilds so retries run.
  */
 private appliedPolicyKey: string | null = null;
 private inFlightPolicySync: { key: string; promise: Promise<void> } | null = null;
 constructor(readonly context: NativeModelsContext) {
  if (context.modelRegistry.authStorage !== context.authStorage) throw new Error('Catalog registry and credential storage must share ownership');
  this.modelsFile = ModelsConfigFile.relocate(context.modelsPath);
 }

 markPoliciesApplied(): void {
  this.appliedPolicyKey = this.policyState();
 }
 modelsFileStamp(): string {
  const filePath = this.modelsFile.path();
  try {
   const info = statSync(filePath, { bigint: true });
   return `${filePath}:${info.ino}:${info.mtimeNs}:${info.size}`;
  } catch {
   // An absent models file is a state of its own, and `load()` has already
   // resolved it; the stamp only has to change when the file appears.
   return `${filePath}:absent`;
  }
 }

 /**
  * Inputs that `modelRegistry.reapplyModelPolicies()` depends on: the native
  * models file, credential pool generation, and policy settings.
  */
 private policyState(): string {
  const settings = this.context.settings;
  return JSON.stringify([
   this.modelsFileStamp(),
   this.context.authStorage.credentials.generation,
   cfgDisabledProviders.get(settings),
   cfgExtendedContext.get(settings),
   cfgCompactionModelThresholdsEnabled.get(settings) ? cfgCompactionModelThresholds.get(settings) : undefined,
  ]);
 }

 async syncModelPolicies(): Promise<void> {
  while (true) {
   const key = this.policyState();
   if (this.inFlightPolicySync) {
    if (this.inFlightPolicySync.key === key) {
     return await this.inFlightPolicySync.promise;
    }
    await this.inFlightPolicySync.promise.catch(() => { });
    continue;
   }
   if (this.appliedPolicyKey === key) return;
   this.appliedPolicyKey = null;
   const promise = (async () => {
    await this.context.modelRegistry.reapplyModelPolicies();
    if (this.policyState() === key) {
     this.appliedPolicyKey = key;
    }
   })();
   this.inFlightPolicySync = { key, promise };
   try {
    await promise;
    return;
   } finally {
    if (this.inFlightPolicySync?.promise === promise) {
     this.inFlightPolicySync = null;
    }
   }
  }
 }

 async ensurePoliciesCurrent(): Promise<void> {
  await this.load();
  await this.reloadCredentials();
  await this.syncModelPolicies();
 }

 async reloadCredentials(): Promise<void> {
  await this.context.authStorage.credentials.poll();
 }

 /**
  * Reloads the cheap inputs a catalog depends on and returns the identity of
  * the state they describe. Both reloads are single-file reads; the expensive
  * policy re-application and catalog construction stay behind the cache.
  */
 async catalogState(): Promise<string> {
  await this.load();
  await this.reloadCredentials();
  // The settings revision moves on every reload even when nothing changed, so
  // the key uses the values a catalog actually reads instead.
  const settings = this.context.settings;
  return JSON.stringify([
   this.policyState(),
   cfgEnabledModels.get(settings),
   cfgDefaultThinkingLevel.get(settings), settings.getModelRole('default'), settings.getModelRole('plan'),
   getModelMatchPreferences(settings),
  ]);
 }

 async load(): Promise<ConfigState> {
  try { await this.context.settings.reloadFromDisk(); }
  catch { throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Native settings could not be read'); }
  const file = this.modelsFile;
  file.invalidate();
  const loaded = file.tryLoad();
  if (loaded.status === 'error') throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Native model configuration could not be read');
  let content: string | null = null;
  let metadata: CatalogMetadata = MetadataSchema.parse({});
  if (loaded.status === 'ok') {
   try {
    content = await readFile(file.path(), 'utf8');
    const parsedDocument = file.path().endsWith('.json') || file.path().endsWith('.jsonc') ? JSONC.parse(content) : YAML.parse(content);
    const parsedRecord = parsedDocument && typeof parsedDocument === 'object' ? parsedDocument : {};
    metadata = FileMetadataSchema.parse(parsedRecord).ohpichamber;
   } catch {
    throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Native catalog metadata could not be read');
   }
  }
  this.metadata = metadata;
  this.currentConfig = loaded.status === 'ok' ? loaded.value : {};
  return { config: loaded.status === 'ok' ? structuredClone(loaded.value) : {}, metadata: structuredClone(metadata), path: file.path(), content };
 }

 validate(config: ModelsConfig): ModelsConfig {
  try {
   const parsed = ModelsConfigSchema.assert(config);
   for (const [providerId, provider] of Object.entries(parsed.providers ?? {})) {
    validateProviderConfiguration(providerId, { ...provider, models: provider.models ?? [] }, 'models-config');
   }
   return parsed;
  } catch (error) {
   const detail = error instanceof Error && error.message.trim().length > 0
    ? error.message
    : 'Native model or provider configuration is invalid';
   throw new ProjectionError(422, 'INVALID_REQUEST', detail);
  }
 }

 private async write(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const staged = `${path}.${randomUUID()}.tmp`;
  try {
   const file = await open(staged, 'wx', 0o600);
   try { await file.writeFile(content, 'utf8'); await file.sync(); } finally { await file.close(); }
   await replaceFileAtomically(staged, path);
  } finally { await rm(staged, { force: true }); }
 }

 private hasMetadata(metadata: CatalogMetadata): boolean {
  return Object.keys(metadata.providers).length > 0
   || Object.keys(metadata.models).length > 0
   || Object.keys(metadata.imageModels).length > 0
   || Object.keys(metadata.defaultCredentials).length > 0
   || Object.keys(metadata.providerHeaders).length > 0
   || Object.keys(metadata.providerNames).length > 0;
 }

 async commit(state: ConfigState, project: () => void,
  result: () => ModelMutationResult | ProviderMutationResult | ImageModelMutationResult, finalize?: () => Promise<void>) {
  const config = this.validate(state.config);
  const oldMetadata = this.metadata;
  const oldEnabled = [...cfgEnabledModels.get(this.context.settings)];
  const oldDisabled = [...cfgDisabledProviders.get(this.context.settings)];
  const payload = this.hasMetadata(state.metadata) ? { ...config, ohpichamber: state.metadata } : config;
  const content = state.path.endsWith('.json') || state.path.endsWith('.jsonc')
   ? JSON.stringify(payload, null, 2) : stringifyYamlConfig(payload);
  let published = false;
  try {
   await this.write(state.path, content);
   published = true;
   project();
   await this.context.settings.flush();
   await this.syncModelPolicies();
   this.metadata = state.metadata;
   await finalize?.();
   return result();
  } catch (error) {
   if (published) {
    try {
     if (state.content === null) await rm(state.path, { force: true }); else await this.write(state.path, state.content);
     cfgEnabledModels.set(this.context.settings, oldEnabled);
     cfgDisabledProviders.set(this.context.settings, oldDisabled);
     await this.context.settings.flush();
     await this.syncModelPolicies();
     this.metadata = oldMetadata;
    } catch {
     throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Native catalog mutation failed and previous configuration could not be restored');
    }
   }
   if (error instanceof ProjectionError) throw error;
   throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Native catalog configuration could not be committed');
  }
 }
}
