import { parseModelSelector } from '@ohpichamber/agent-contract';
import { z } from 'zod';
import { asNonEmptyString } from '../shared/guards.js';
import type { ControlInput } from './contracts.js';
import { OhPiChamberControlError } from './error.js';

export const parseModel = (value: ControlInput['model']) => {
  const model = asNonEmptyString(value);
  if (!model) throw new OhPiChamberControlError('model is required', 400);
  const parsed = parseModelSelector(model);
  if (!parsed) throw new OhPiChamberControlError('model must be in provider/model format', 400);
  return { providerID: parsed.providerId, modelID: parsed.modelId, thinkingLevel: parsed.thinkingLevel };
};

export const parseGoalTokenBudget = (value: ControlInput['goalTokenBudget']): number | undefined => {
  if (value === undefined) return undefined;
  const parsed = z.number().int().min(1000).max(100_000_000).safeParse(value);
  if (!parsed.success) {
    throw new OhPiChamberControlError('goalTokenBudget must be from 1000 to 100000000', 400);
  }
  return parsed.data;
};
