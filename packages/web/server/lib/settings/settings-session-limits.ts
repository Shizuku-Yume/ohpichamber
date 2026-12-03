import { z } from 'zod';
import type { SettingsDocument } from './settings-helpers.js';

const positiveAmount = z.number().positive();

const SESSION_COST_DEFAULTS = { sessionCostWarnThreshold: 5, sessionCostCriticalThreshold: 20 } as const;

const sessionCostAmount = (settings: SettingsDocument, key: keyof typeof SESSION_COST_DEFAULTS): number => {
  const amount = positiveAmount.safeParse(settings[key]);
  return amount.success ? amount.data : SESSION_COST_DEFAULTS[key];
};

const hasOrderedSessionCostAmounts = (settings: SettingsDocument): boolean => (
  sessionCostAmount(settings, 'sessionCostWarnThreshold') < sessionCostAmount(settings, 'sessionCostCriticalThreshold')
);

export const keepOrderedSessionCostAmounts = (current: SettingsDocument, next: SettingsDocument): void => {
  if (hasOrderedSessionCostAmounts(next)) return;
  for (const key of ['sessionCostWarnThreshold', 'sessionCostCriticalThreshold'] as const) {
    if (current[key] === undefined) delete next[key];
    else next[key] = current[key];
  }
};
