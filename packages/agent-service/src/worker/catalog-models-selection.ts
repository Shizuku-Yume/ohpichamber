import { getModelPricingStatus } from '@oh-my-pi/pi-catalog';
import { getSupportedEfforts } from '@oh-my-pi/pi-catalog/model-thinking';
import type { ModelRegistry } from '@oh-my-pi/pi-coding-agent/config/model-registry';
import { ModelSchema, ModelSelectionSchema, type Model, type ModelSelection, type CompletionRequest } from '@ohpichamber/agent-contract';
import { ProjectionError } from '../projection/journal.ts';
import type { NativeCatalogModel, ResolvedModelSelection } from './catalog-models.ts';

export function modelKey(selection: ModelSelection): string {
 return JSON.stringify([selection.providerId, selection.modelId]);
}

export function hasUsableTokenLimits(native: NativeCatalogModel): native is NativeCatalogModel & { contextWindow: number; maxTokens: number } {
 return native.contextWindow !== null && native.maxTokens !== null && native.contextWindow > 0 && native.maxTokens > 0;
}

function reasoningOptions(native: NativeCatalogModel, configured?: Model): Model['reasoningOptions'] {
 const efforts = getSupportedEfforts(native);
 const options: Model['reasoningOptions'] = configured?.reasoningOptions.length
  ? configured.reasoningOptions.filter(option => option.reasoningEffort !== 'persistent'
    && efforts.some(effort => effort === option.reasoningEffort))
  : efforts.filter(effort => effort !== 'persistent').map(reasoningEffort => ({
    reasoningEffort, label: reasoningEffort, budgetTokens: native.thinking?.effortBudgets?.[reasoningEffort] ?? null,
   }));
 if (native.api === 'openai-codex-responses' && native.supportsPersistentThinking !== false
  && native.thinking?.effortMap?.persistent === 'disabled' && efforts.some(effort => effort === 'persistent')) {
  const saved = configured?.reasoningOptions.find(option => option.reasoningEffort === 'persistent');
  options.push({ reasoningEffort: 'persistent', label: saved?.label ?? 'persistent', budgetTokens: null });
 }
 return options;
}

export function publicModel(native: NativeCatalogModel, configured?: Model, enabled?: boolean): Model {
 if (!hasUsableTokenLimits(native)) {
  throw new ProjectionError(422, 'MODEL_UNAVAILABLE', 'Native model has no published usable token limits');
 }
 const modalities: Model['modalities'] = [...native.input];
 if (native.kind === 'tts' || native.kind === 'stt') modalities.push('audio');
 if (native.kind === 'embedding') modalities.push('embedding');
 const options = reasoningOptions(native, configured);
 const variants: Model['variants'] = [];
 for (const effort of getSupportedEfforts(native)) {
  if (effort === 'persistent') continue;
  const route = native.thinking?.effortRouting?.[effort];
  if (route && !variants.some(variant => variant.variant === route)) {
   variants.push({ variant: route, label: route, reasoningEffort: effort });
  }
 }
 const offRoute = native.thinking?.effortRouting?.off;
 if (offRoute && !variants.some(variant => variant.variant === offRoute)) variants.push({ variant: offRoute, label: offRoute, reasoningEffort: null });
 const cost = native.cost;
 const pricingStatus = getModelPricingStatus(native);
 const hasPublishedRates = cost.input >= 0 && cost.output >= 0 && cost.cacheRead >= 0 && cost.cacheWrite >= 0
  && (pricingStatus === 'fixed' || pricingStatus === 'free');
 const candidate: Model = {
  modelId: native.id, provider: native.provider, name: configured?.name ?? native.name,
  modalities: [...new Set(modalities)], contextWindow: native.contextWindow,
  maxOutputTokens: Math.min(native.contextWindow, native.maxTokens),
  reasoningEffortSupported: native.reasoning,
  reasoningOptions: options,
  variants: (configured?.variants ?? variants).filter(variant => variant.variant !== 'persistent'
   && variant.reasoningEffort !== 'persistent'
   && (variant.reasoningEffort === null || options.some(option => option.reasoningEffort === variant.reasoningEffort))),
  pricing: configured ? configured.pricing : hasPublishedRates ? {
   inputPerMillionTokens: cost.input, outputPerMillionTokens: cost.output,
   cacheReadPerMillionTokens: cost.cacheRead, cacheWritePerMillionTokens: cost.cacheWrite,
  } : null,
 };
 // OMP's per-model default is what a selection with no level resolves to, so
 // an effort picker can show the level that actually runs instead of a
 // synthetic "default" row.
 const defaultLevel = native.thinking?.defaultLevel;
 if (defaultLevel !== undefined && candidate.reasoningOptions.some(option => option.reasoningEffort === defaultLevel)) {
  candidate.defaultReasoningEffort = defaultLevel;
 }
 if (native.supportsTools !== undefined) candidate.toolsSupported = native.supportsTools;
 if (enabled !== undefined) candidate.enabled = enabled;
 if (configured?.status) candidate.status = configured.status;
 else if (native.isBeta) candidate.status = 'beta';
 return ModelSchema.parse(candidate);
}

export function resolveModelSelection(registry: ModelRegistry, input: ModelSelection, configured?: Model,
 controls?: Pick<CompletionRequest, 'variant' | 'reasoningEffort'>): ResolvedModelSelection {
 const selection = ModelSelectionSchema.parse(input);
 const original = registry.find(selection.providerId, selection.modelId);
 if (!original || configured?.enabled === false) throw new ProjectionError(422, 'MODEL_UNAVAILABLE', 'Selected model is unavailable');
 let nativeModel = original;
 if (configured && original.thinking) {
  const effortBudgets = { ...original.thinking.effortBudgets };
  const effortRouting = { ...original.thinking.effortRouting };
  for (const effort of original.thinking.efforts) {
   if (effort === 'persistent') continue;
   const option = configured.reasoningOptions.find(option => option.reasoningEffort === effort);
   if (option?.budgetTokens !== null && option?.budgetTokens !== undefined) effortBudgets[effort] = option.budgetTokens;
   const variant = configured.variants.find(variant => variant.reasoningEffort === effort);
   if (variant && variant.variant !== 'persistent') effortRouting[effort] = variant.variant;
  }
  const off = configured.variants.find(variant => variant.reasoningEffort === null);
  if (off && off.variant !== 'persistent') effortRouting.off = off.variant;
  nativeModel = { ...original, thinking: { ...original.thinking, effortBudgets, effortRouting } };
 }
 const projected = publicModel(nativeModel, configured);
 const variant = controls?.variant == null ? undefined : projected.variants.find(item => item.variant === controls.variant);
 // A model whose thinking is addressed by effort alone has no native variant
 // routes, and settings name its level as `provider/model:high`. Treat that
 // suffix as the effort it names instead of rejecting a selection the model
 // supports; a name that is neither a variant nor an effort still fails.
 const effortNamedByVariant = variant === undefined && controls?.variant != null
  ? projected.reasoningOptions.find(option => option.reasoningEffort === controls.variant)?.reasoningEffort
  : undefined;
 if (controls?.variant != null && !variant && effortNamedByVariant === undefined) {
  throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', 'Selected model variant is unavailable');
 }
 if (variant && controls?.reasoningEffort != null && variant.reasoningEffort !== controls.reasoningEffort) {
  throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', 'Selected model variant conflicts with the reasoning effort');
 }
 if (effortNamedByVariant !== undefined && controls?.reasoningEffort != null && effortNamedByVariant !== controls.reasoningEffort) {
  throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', 'Selected model variant conflicts with the reasoning effort');
 }
 const requestedEffort = controls?.reasoningEffort ?? variant?.reasoningEffort ?? effortNamedByVariant ?? null;
 const reasoningEffort = requestedEffort === 'off' ? null
  : requestedEffort === null ? null : nativeModel.thinking?.efforts.find(effort => effort === requestedEffort);
 if (requestedEffort === 'off' && !projected.reasoningEffortSupported) {
  throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', 'Selected reasoning effort is unavailable');
 }
 if (requestedEffort !== null && requestedEffort !== 'off'
  && (reasoningEffort === undefined || !projected.reasoningOptions.some(option => option.reasoningEffort === requestedEffort))) {
  throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', 'Selected reasoning effort is unavailable');
 }
 if (variant) {
  nativeModel = nativeModel.thinking
   ? {
    ...nativeModel, requestModelId: variant.variant,
    thinking: {
     ...nativeModel.thinking,
     effortRouting: { ...nativeModel.thinking.effortRouting, [reasoningEffort ?? 'off']: variant.variant }
    }
   }
   : { ...nativeModel, requestModelId: variant.variant };
 }
 return { nativeModel, publicModel: projected, reasoningEffort: reasoningEffort ?? null };
}
