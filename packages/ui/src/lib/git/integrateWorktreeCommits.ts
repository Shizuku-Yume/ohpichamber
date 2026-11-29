import { z } from 'zod';
import { runtimeFetch } from '@/lib/runtime-fetch';

export type IntegratePlan = {
  repoRoot: string;
  sourceBranch: string;
  targetBranch: string;
  commits: string[];
};

type IntegrateConflictDetails = {
  statusPorcelain: string;
  unmergedFiles: string[];
  diff: string;
  currentPatchMeta: string;
  currentPatch: string;
};

export type IntegrateInProgress = {
  repoRoot: string;
  tempWorktreePath: string;
  revision: number;
  sourceBranch: string;
  targetBranch: string;
  targetSha: string;
  pickBase: string;
  commits: string[];
  skippedCommits: string[];
  remainingCommits: string[];
  currentCommit: string;
  finish?: { outcome: 'aborted' | 'publishing' | 'published'; moved: number };
};

export type IntegrateConflict = {
  kind: 'conflict';
  state: IntegrateInProgress;
  details: IntegrateConflictDetails;
  message?: string;
  reason?: 'changed' | 'alreadyOpen' | 'sessionsHeld';
};

type IntegrateSessionsMoved = { sessionsMoved?: number; sessionsDirectory?: string | null };

export type IntegrateResult =
  | { kind: 'noop'; reason: string }
  | ({ kind: 'success'; moved: number; kept?: boolean } & IntegrateSessionsMoved)
  | { kind: 'gone' }
  | { kind: 'busy' }
  | IntegrateConflict;

export type IntegrateAbortResult =
  | ({ kind: 'aborted' | 'kept' | 'success'; kept?: boolean } & IntegrateSessionsMoved)
  | { kind: 'gone' }
  | { kind: 'busy' }
  | IntegrateConflict;


const integratePlanSchema = z.object({
  repoRoot: z.string(),
  sourceBranch: z.string(),
  targetBranch: z.string(),
  commits: z.array(z.string()),
});

const integrateConflictDetailsSchema = z.object({
  statusPorcelain: z.string(),
  unmergedFiles: z.array(z.string()),
  diff: z.string(),
  currentPatchMeta: z.string(),
  currentPatch: z.string(),
});

const integrateInProgressSchema = z.object({
  repoRoot: z.string(),
  tempWorktreePath: z.string(),
  revision: z.number(),
  sourceBranch: z.string(),
  targetBranch: z.string(),
  targetSha: z.string(),
  pickBase: z.string(),
  commits: z.array(z.string()),
  skippedCommits: z.array(z.string()),
  remainingCommits: z.array(z.string()),
  currentCommit: z.string(),
  finish: z.object({ outcome: z.enum(['aborted', 'publishing', 'published']), moved: z.number() }).optional(),
});

const integrateConflictSchema = z.object({
  kind: z.literal('conflict'),
  state: integrateInProgressSchema,
  details: integrateConflictDetailsSchema,
  message: z.string().optional(),
  reason: z.enum(['changed', 'alreadyOpen', 'sessionsHeld']).optional(),
});

const sessionsMovedFields = {
  sessionsMoved: z.number().optional(),
  sessionsDirectory: z.string().nullable().optional(),
};

const integrateResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('noop'), reason: z.string() }),
  z.object({ kind: z.literal('success'), moved: z.number(), kept: z.boolean().optional(), ...sessionsMovedFields }),
  z.object({ kind: z.literal('gone') }),
  z.object({ kind: z.literal('busy') }),
  integrateConflictSchema,
]);

const integrateAbortResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('aborted'), kept: z.boolean().optional(), ...sessionsMovedFields }),
  z.object({ kind: z.literal('kept'), kept: z.boolean().optional(), ...sessionsMovedFields }),
  z.object({ kind: z.literal('success'), kept: z.boolean().optional(), ...sessionsMovedFields }),
  z.object({ kind: z.literal('gone') }),
  z.object({ kind: z.literal('busy') }),
  integrateConflictSchema,
]);

const errorPayloadSchema = z.object({ error: z.string().optional() });

type IntegrateRequestBody =
  | IntegratePlan
  | IntegrateInProgress
  | { repoRoot: string; sourceBranch: string; targetBranch: string }
  | { directory: string }
  | { plan: IntegratePlan }
  | { state: IntegrateInProgress };
const postIntegrate = async <T>(action: string, body: IntegrateRequestBody, schema: z.ZodType<T>): Promise<T> => {
  const response = await runtimeFetch(`/api/git/integrate/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const parsed = errorPayloadSchema.safeParse(await response.json().catch(() => null));
    throw new Error(parsed.success ? parsed.data.error || `Git integrate request failed: ${response.statusText}` : `Git integrate request failed: ${response.statusText}`);
  }
  return schema.parse(await response.json());
};

export async function computeIntegratePlan(args: {
  repoRoot: string;
  sourceBranch: string;
  targetBranch: string;
}): Promise<IntegratePlan> {
  return postIntegrate('plan', args, integratePlanSchema);
}

export async function listIntegrateConflicts(directory: string): Promise<IntegrateConflict[]> {
  return postIntegrate('conflicts', { directory }, z.array(integrateConflictSchema));
}

export async function integrateWorktreeCommits(plan: IntegratePlan): Promise<IntegrateResult> {
  return postIntegrate('run', { plan }, integrateResultSchema);
}

export async function abortIntegrate(state: IntegrateInProgress): Promise<IntegrateAbortResult> {
  return postIntegrate('abort', { state }, integrateAbortResultSchema);
}

export async function continueIntegrate(state: IntegrateInProgress): Promise<IntegrateResult> {
  return postIntegrate('continue', { state }, integrateResultSchema);
}
