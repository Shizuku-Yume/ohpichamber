import type { CapturedSendOptions } from '@ohpichamber/agent-contract';

/**
 * The retired Auto model sentinel: provider `ohpichamber`, model `auto`. Auto
 * model routing is deleted, so the sentinel names no real provider and never
 * will — anywhere it survives in a captured or stored send selection it is no
 * selection at all. Normalizing it to null lets the downstream default-model
 * resolution apply, exactly like an absent selection. This is the single Host
 * owner of that rule; every send path funnels through it.
 */
export const isRetiredAutoSelection = (providerId: string | null | undefined, modelId: string | null | undefined): boolean =>
  providerId === 'ohpichamber' && modelId === 'auto';

/**
 * A send-options selection that is the sentinel becomes no selection
 * (`{ providerId: null, modelId: null }`); anything else passes through
 * unchanged. Variant and reasoning effort travel with the model, so they clear
 * alongside it.
 */
export const normalizeRetiredAutoSendOptions = (options: CapturedSendOptions): CapturedSendOptions => {
  if (!isRetiredAutoSelection(options.providerId, options.modelId)) return options;
  return { ...options, providerId: null, modelId: null, variant: null, reasoningEffort: null };
};
