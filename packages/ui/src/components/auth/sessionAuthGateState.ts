import { z } from 'zod';
import { hostProblemDetailBoolean, hostProblemDetailNumber, parseHostProblemText } from '@/lib/hostProblem';

export type GateState = 'pending' | 'authenticated' | 'locked' | 'error' | 'rate-limited';

export type RuntimeIdentity = {
  apiBaseUrl: string;
  runtimeKey: string;
};

export const runtimeIdentityMatches = (left: RuntimeIdentity, right: RuntimeIdentity): boolean => {
  return left.apiBaseUrl === right.apiBaseUrl && left.runtimeKey === right.runtimeKey;
};

const legacyTunnelLockedSchema = z.object({ tunnelLocked: z.boolean().optional() }).loose();
const legacyRetryAfterSchema = z.object({ retryAfter: z.number().optional() }).loose();

export const readTunnelLocked = (text: string): boolean => {
  const problem = parseHostProblemText(text);
  if (problem) return hostProblemDetailBoolean(problem, 'tunnelLocked') === true;
  try {
    return legacyTunnelLockedSchema.parse(JSON.parse(text)).tunnelLocked === true;
  } catch {
    return false;
  }
};

export const readRetryAfter = (text: string): number | undefined => {
  const problem = parseHostProblemText(text);
  if (problem) return hostProblemDetailNumber(problem, 'retryAfter');
  try {
    return legacyRetryAfterSchema.parse(JSON.parse(text)).retryAfter;
  } catch {
    return undefined;
  }
};
