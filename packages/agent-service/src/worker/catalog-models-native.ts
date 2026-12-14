import type { ModelsConfig } from '@oh-my-pi/pi-coding-agent/config/models-config-schema';
import { getModelsConfigSchemaBundle } from '@oh-my-pi/pi-coding-agent/config/models-config-schema-bundle';
import {
  JsonObjectSchema, PublicEndpointSchema, OmpModelDefinitionReadSchema, OmpModelOverrideReadSchema,
  OmpThinkingConfigSchema, type Provider, type JsonObject, type OmpConfigApiKeyStatus,
  type OmpHeadersPatch, type OmpModelDefinitionRead, type OmpModelDefinitionWrite, type OmpModelOverrideRead,
  type OmpModelOverrideWrite, type OmpProviderDiscovery, type OmpRemoteCompaction,
  type OmpThinkingConfig,
} from '@ohpichamber/agent-contract';
import { ProjectionError } from '../projection/journal.ts';
import { writableEffortMap } from './catalog-model-info.ts';

export type NativeProviderConfig = NonNullable<ModelsConfig['providers']>[string];
export type NativeModelDefinition = NonNullable<NativeProviderConfig['models']>[number];
export type NativeModelOverride = NonNullable<NativeProviderConfig['modelOverrides']>[string];
type NativeDiscovery = NonNullable<NativeProviderConfig['discovery']>;
type NativeRemoteCompaction = NonNullable<NativeProviderConfig['remoteCompaction']>;
type NativeThinking = NonNullable<NativeModelDefinition['thinking']>;
type NativeThinkingEffort = NonNullable<NativeThinking['efforts']>[number];

export function nativeApi(protocol: NonNullable<Provider['protocol']>): NonNullable<NonNullable<ModelsConfig['providers']>[string]['api']> {
 switch (protocol) {
  case 'chat-completions': return 'openai-completions';
  case 'responses': return 'openai-responses';
  case 'messages': return 'anthropic-messages';
  case 'generate-content': return 'google-generative-ai';
 }
}

export function nativeProviderApi(api: string): NonNullable<NativeProviderConfig['api']> {
 switch (api) {
  case 'openai-completions': case 'openai-responses': case 'openai-codex-responses':
  case 'azure-openai-responses': case 'anthropic-messages': case 'bedrock-converse-stream':
  case 'google-generative-ai': case 'google-vertex':
  case 'openrouter-decisions': case 'openai-decisions': case 'google-decisions':
  case 'workers-ai-systemone': case 'liquid-systemone': case 'nace-systemone':
  case 'typesafe':
   return api;
  default:
   throw new ProjectionError(422, 'INVALID_REQUEST', 'Native model or provider configuration is invalid');
 }
}

export function nativeThinkingEffort(effort: string): NativeThinkingEffort {
 switch (effort) {
  case 'minimal': case 'low': case 'medium': case 'high': case 'xhigh': case 'max': case 'persistent':
   return effort;
  default:
   throw new ProjectionError(422, 'INVALID_REQUEST', 'Native model or provider configuration is invalid');
 }
}

export const PROTOTYPE_KEY_HAZARDS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export function configApiKeyStatus(apiKey: string | undefined): OmpConfigApiKeyStatus {
 if (!apiKey) return { configured: false };
 if (apiKey.startsWith('!')) return { configured: true, source: 'command' };
 if (/^[A-Z_][A-Z0-9_]*$/.test(apiKey) && process.env[apiKey] !== undefined) {
  return { configured: true, source: 'env', envVar: apiKey };
 }
 return { configured: true, source: 'literal' };
}

export function mergeHeaders(
 existing: Record<string, string> | undefined,
 replace: Record<string, string> | undefined,
 patch: OmpHeadersPatch | undefined,
): Record<string, string> | undefined {
 if (replace !== undefined) {
  return Object.keys(replace).length > 0 ? { ...replace } : undefined;
 }
 const next: Record<string, string> = { ...(existing ?? {}) };
 if (patch !== undefined) {
  for (const key of patch.remove ?? []) delete next[key];
  for (const [key, value] of Object.entries(patch.set ?? {})) next[key] = value;
 }
 return Object.keys(next).length > 0 ? next : undefined;
}

function toThinkingRead(thinking: NonNullable<NonNullable<ModelsConfig['providers']>[string]['models']>[number]['thinking'] | undefined): OmpThinkingConfig | undefined {
 if (thinking === undefined) return undefined;
 const candidate: OmpThinkingConfig = { mode: thinking.mode, efforts: [...thinking.efforts] };
 if (thinking.defaultLevel !== undefined) candidate.defaultLevel = thinking.defaultLevel;
 const effortMap = writableEffortMap(thinking.effortMap);
 if (effortMap) candidate.effortMap = effortMap;
 if (thinking.supportsDisplay !== undefined) candidate.supportsDisplay = thinking.supportsDisplay;
 if (thinking.requiresEffort !== undefined) candidate.requiresEffort = thinking.requiresEffort;
 return OmpThinkingConfigSchema.parse(candidate);
}

function toThinkingInput(thinking: OmpThinkingConfig): NativeThinking {
 const result: NativeThinking = { mode: thinking.mode, efforts: [...thinking.efforts] };
 if (thinking.defaultLevel !== undefined) result.defaultLevel = thinking.defaultLevel;
 if (thinking.effortMap !== undefined) result.effortMap = { ...thinking.effortMap };
 if (thinking.supportsDisplay !== undefined) result.supportsDisplay = thinking.supportsDisplay;
 if (thinking.requiresEffort !== undefined) result.requiresEffort = thinking.requiresEffort;
 return result;
}

export function toDiscoveryInput(discovery: OmpProviderDiscovery): NativeDiscovery {
 const result: NativeDiscovery = { type: discovery.type };
 if (discovery.timeoutMs !== undefined) result.timeoutMs = discovery.timeoutMs;
 if (discovery.injectV1 !== undefined) result.injectV1 = discovery.injectV1;
 if (discovery.advertisedReasoning !== undefined) result.advertisedReasoning = discovery.advertisedReasoning;
 return result;
}

export function toRemoteCompactionInput(rc: OmpRemoteCompaction): NativeRemoteCompaction {
 const result: NativeRemoteCompaction = {};
 if (rc.enabled !== undefined) result.enabled = rc.enabled;
 if (rc.api !== undefined) result.api = nativeProviderApi(rc.api);
 if (rc.endpoint !== undefined) result.endpoint = rc.endpoint;
 if (rc.model !== undefined) result.model = rc.model;
 if (rc.v2StreamingEnabled !== undefined) result.v2StreamingEnabled = rc.v2StreamingEnabled;
 if (rc.v2Endpoint !== undefined) result.v2Endpoint = rc.v2Endpoint;
 if (rc.streamingEndpoint !== undefined) result.streamingEndpoint = rc.streamingEndpoint;
 return result;
}

export function toRemoteCompactionRead(rc: NativeRemoteCompaction | undefined): OmpRemoteCompaction | undefined {
 if (rc === undefined) return undefined;
 const result: OmpRemoteCompaction = {};
 if (rc.enabled !== undefined) result.enabled = rc.enabled;
 if (rc.api !== undefined) result.api = rc.api;
 if (rc.endpoint !== undefined && PublicEndpointSchema.safeParse(rc.endpoint).success) result.endpoint = rc.endpoint;
 if (rc.model !== undefined) result.model = rc.model;
 if (rc.v2StreamingEnabled !== undefined) result.v2StreamingEnabled = rc.v2StreamingEnabled;
 if (rc.v2Endpoint !== undefined && PublicEndpointSchema.safeParse(rc.v2Endpoint).success) result.v2Endpoint = rc.v2Endpoint;
 if (rc.streamingEndpoint !== undefined && PublicEndpointSchema.safeParse(rc.streamingEndpoint).success) result.streamingEndpoint = rc.streamingEndpoint;
 return result;
}

export function toCompatRead(compat: NativeProviderConfig['compat'] | undefined): JsonObject | undefined {
 if (compat === undefined) return undefined;
 return JsonObjectSchema.parse(compat);
}

export function toCompatInput(compat: JsonObject): NativeProviderConfig['compat'] {
 return getModelsConfigSchemaBundle().ApiCompatSchema.assert(compat);
}

export type NativeLoadedModel = NonNullable<NonNullable<ModelsConfig['providers']>[string]['models']>[number];
type NativeLoadedOverride = NonNullable<NonNullable<ModelsConfig['providers']>[string]['modelOverrides']>[string];

export function toModelDefinitionRead(model: NativeLoadedModel): OmpModelDefinitionRead {
 const inputModalities = model.input?.filter((entry): entry is 'text' | 'image' => entry === 'text' || entry === 'image');
 const thinking = toThinkingRead(model.thinking);
 const compat = toCompatRead(model.compat);
 const remoteCompaction = toRemoteCompactionRead(model.remoteCompaction);
 const candidate: Record<string, unknown> = {
  id: model.id,
  headerNames: Object.keys(model.headers ?? {}),
 };
 if (model.name !== undefined) candidate.name = model.name;
 if (model.api !== undefined) candidate.api = model.api;
 if (model.kind !== undefined) candidate.kind = model.kind;
 if (model.baseUrl !== undefined && PublicEndpointSchema.safeParse(model.baseUrl).success) candidate.baseUrl = model.baseUrl;
 if (model.reasoning !== undefined) candidate.reasoning = model.reasoning;
 if (thinking !== undefined) candidate.thinking = thinking;
 if (inputModalities !== undefined && inputModalities.length > 0) candidate.input = inputModalities;
 if (model.imageInputDecoder !== undefined) candidate.imageInputDecoder = model.imageInputDecoder;
 if (model.imageCountBudget !== undefined) candidate.imageCountBudget = model.imageCountBudget;
 if (model.tokenizer !== undefined) candidate.tokenizer = model.tokenizer;
 if (model.supportsTools !== undefined) candidate.supportsTools = model.supportsTools;
 if (model.cost !== undefined) candidate.cost = { ...model.cost };
 if (model.promptCache !== undefined) candidate.promptCache = { ...model.promptCache };
 if (model.premiumMultiplier !== undefined) candidate.premiumMultiplier = model.premiumMultiplier;
 if (model.contextWindow !== undefined) candidate.contextWindow = model.contextWindow;
 if (model.maxContextWindow !== undefined) candidate.maxContextWindow = model.maxContextWindow;
 if (model.maxTokens !== undefined) candidate.maxTokens = model.maxTokens;
 if (model.omitMaxOutputTokens !== undefined) candidate.omitMaxOutputTokens = model.omitMaxOutputTokens;
 if (model.preferWebsockets !== undefined) candidate.preferWebsockets = model.preferWebsockets;
 if (compat !== undefined) candidate.compat = compat;
 if (model.contextPromotionTarget !== undefined) candidate.contextPromotionTarget = model.contextPromotionTarget;
 if (model.compactionModel !== undefined) candidate.compactionModel = model.compactionModel;
 if (remoteCompaction !== undefined) candidate.remoteCompaction = remoteCompaction;
 return OmpModelDefinitionReadSchema.parse(candidate);
}

export function toModelOverrideRead(override: NativeLoadedOverride): OmpModelOverrideRead {
 const inputModalities = override.input?.filter((entry): entry is 'text' | 'image' => entry === 'text' || entry === 'image');
 const thinking = toThinkingRead(override.thinking);
 const compat = toCompatRead(override.compat);
 const remoteCompaction = toRemoteCompactionRead(override.remoteCompaction);
 const candidate: Record<string, unknown> = {
  headerNames: Object.keys(override.headers ?? {}),
 };
 if (override.name !== undefined) candidate.name = override.name;
 if (override.api !== undefined) candidate.api = override.api;
 if (override.kind !== undefined) candidate.kind = override.kind;
 if (override.reasoning !== undefined) candidate.reasoning = override.reasoning;
 if (thinking !== undefined) candidate.thinking = thinking;
 if (inputModalities !== undefined && inputModalities.length > 0) candidate.input = inputModalities;
 if (override.imageInputDecoder !== undefined) candidate.imageInputDecoder = override.imageInputDecoder;
 if (override.imageCountBudget !== undefined) candidate.imageCountBudget = override.imageCountBudget;
 if (override.tokenizer !== undefined) candidate.tokenizer = override.tokenizer;
 if (override.supportsTools !== undefined) candidate.supportsTools = override.supportsTools;
 if (override.cost !== undefined) candidate.cost = { ...override.cost };
 if (override.promptCache !== undefined) candidate.promptCache = { ...override.promptCache };
 if (override.premiumMultiplier !== undefined) candidate.premiumMultiplier = override.premiumMultiplier;
 if (override.contextWindow !== undefined) candidate.contextWindow = override.contextWindow;
 if (override.maxContextWindow !== undefined) candidate.maxContextWindow = override.maxContextWindow;
 if (override.maxTokens !== undefined) candidate.maxTokens = override.maxTokens;
 if (override.omitMaxOutputTokens !== undefined) candidate.omitMaxOutputTokens = override.omitMaxOutputTokens;
 if (override.preferWebsockets !== undefined) candidate.preferWebsockets = override.preferWebsockets;
 if (compat !== undefined) candidate.compat = compat;
 if (override.contextPromotionTarget !== undefined) candidate.contextPromotionTarget = override.contextPromotionTarget;
 if (override.compactionModel !== undefined) candidate.compactionModel = override.compactionModel;
 if (remoteCompaction !== undefined) candidate.remoteCompaction = remoteCompaction;
 return OmpModelOverrideReadSchema.parse(candidate);
}

export function toModelDefinitionInput(
 model: OmpModelDefinitionWrite,
 existingHeaders: Record<string, string> | undefined,
): NativeModelDefinition {
 const result: NativeModelDefinition = { id: model.id };
 if (model.name !== undefined) result.name = model.name;
 if (model.api !== undefined) result.api = model.api;
 if (model.kind !== undefined) result.kind = model.kind;
 if (model.baseUrl !== undefined) result.baseUrl = model.baseUrl;
 if (model.reasoning !== undefined) result.reasoning = model.reasoning;
 if (model.thinking !== undefined) result.thinking = toThinkingInput(model.thinking);
 if (model.input !== undefined) result.input = [...model.input];
 if (model.imageInputDecoder !== undefined) result.imageInputDecoder = model.imageInputDecoder;
 if (model.imageCountBudget !== undefined) result.imageCountBudget = model.imageCountBudget;
 if (model.tokenizer !== undefined) result.tokenizer = model.tokenizer;
 if (model.supportsTools !== undefined) result.supportsTools = model.supportsTools;
 if (model.cost !== undefined) result.cost = { ...model.cost };
 if (model.promptCache !== undefined) result.promptCache = { ...model.promptCache };
 if (model.premiumMultiplier !== undefined) result.premiumMultiplier = model.premiumMultiplier;
 if (model.contextWindow !== undefined) result.contextWindow = model.contextWindow;
 if (model.maxContextWindow !== undefined) result.maxContextWindow = model.maxContextWindow;
 if (model.maxTokens !== undefined) result.maxTokens = model.maxTokens;
 if (model.omitMaxOutputTokens !== undefined) result.omitMaxOutputTokens = model.omitMaxOutputTokens;
 if (model.preferWebsockets !== undefined) result.preferWebsockets = model.preferWebsockets;
 const headers = mergeHeaders(existingHeaders, model.headers, model.headersPatch);
 if (headers !== undefined) result.headers = headers;
 if (model.compat !== undefined) result.compat = toCompatInput(model.compat);
 if (model.contextPromotionTarget !== undefined) result.contextPromotionTarget = model.contextPromotionTarget;
 if (model.compactionModel !== undefined) result.compactionModel = model.compactionModel;
 if (model.remoteCompaction !== undefined) result.remoteCompaction = toRemoteCompactionInput(model.remoteCompaction);
 return result;
}

export function toModelOverrideInput(
 override: OmpModelOverrideWrite,
 existingHeaders: Record<string, string> | undefined,
): NativeModelOverride {
 const result: NativeModelOverride = {};
 if (override.name !== undefined) result.name = override.name;
 if (override.api !== undefined) result.api = override.api;
 if (override.kind !== undefined) result.kind = override.kind;
 if (override.reasoning !== undefined) result.reasoning = override.reasoning;
 if (override.thinking !== undefined) result.thinking = toThinkingInput(override.thinking);
 if (override.input !== undefined) result.input = [...override.input];
 if (override.imageInputDecoder !== undefined) result.imageInputDecoder = override.imageInputDecoder;
 if (override.imageCountBudget !== undefined) result.imageCountBudget = override.imageCountBudget;
 if (override.tokenizer !== undefined) result.tokenizer = override.tokenizer;
 if (override.supportsTools !== undefined) result.supportsTools = override.supportsTools;
 if (override.cost !== undefined) result.cost = { ...override.cost };
 if (override.promptCache !== undefined) result.promptCache = { ...override.promptCache };
 if (override.premiumMultiplier !== undefined) result.premiumMultiplier = override.premiumMultiplier;
 if (override.contextWindow !== undefined) result.contextWindow = override.contextWindow;
 if (override.maxContextWindow !== undefined) result.maxContextWindow = override.maxContextWindow;
 if (override.maxTokens !== undefined) result.maxTokens = override.maxTokens;
 if (override.omitMaxOutputTokens !== undefined) result.omitMaxOutputTokens = override.omitMaxOutputTokens;
 if (override.preferWebsockets !== undefined) result.preferWebsockets = override.preferWebsockets;
 const headers = mergeHeaders(existingHeaders, override.headers, override.headersPatch);
 if (headers !== undefined) result.headers = headers;
 if (override.compat !== undefined) result.compat = toCompatInput(override.compat);
 if (override.contextPromotionTarget !== undefined) result.contextPromotionTarget = override.contextPromotionTarget;
 if (override.compactionModel !== undefined) result.compactionModel = override.compactionModel;
 if (override.remoteCompaction !== undefined) result.remoteCompaction = toRemoteCompactionInput(override.remoteCompaction);
 return result;
}
