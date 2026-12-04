import type { CapturedSendOptions } from '@ohpichamber/agent-contract';

export const isRetiredAutoSelection = (providerId: string | null | undefined, modelId: string | null | undefined): boolean =>
  providerId === 'ohpichamber' && modelId === 'auto';

export const normalizeRetiredAutoSendOptions = (options: CapturedSendOptions): CapturedSendOptions => {
  if (!isRetiredAutoSelection(options.providerId, options.modelId)) return options;
  return { ...options, providerId: null, modelId: null, variant: null, reasoningEffort: null };
};
