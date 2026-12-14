import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { autosaveApprovedPlan, isPlanAutosaveEnabled } from '@oh-my-pi/pi-coding-agent/plan-mode/plan-autosave';
import type { Model } from '@oh-my-pi/pi-ai';
import type { WorkerOperation, WorkerOperationResult } from '../protocol.ts';
import { ProjectionError } from '../projection/journal.ts';
import { InternalUrlRouter, resolveLocalRoot } from '@oh-my-pi/pi-coding-agent/internal-urls';
import { readPlanFile } from '@oh-my-pi/pi-coding-agent/plan-mode/plan-files';
import { prompt as nativePrompt } from '@oh-my-pi/pi-utils';
import { PlanReferenceSchema, PlanReviewSchema, type PlanReviewResponse } from '@ohpichamber/agent-contract';
import planApprovedPrompt from '@oh-my-pi/pi-coding-agent/prompts/system/plan-mode-approved' with { type: 'text' };
import planCompactPrompt from '@oh-my-pi/pi-coding-agent/prompts/system/plan-mode-compact-instructions' with { type: 'text' };
import type { SessionRuntime } from './session-runtime.ts';
import { selectOptions, type SelectionOwner } from './session-prompts.ts';

type PlanOwner = SelectionOwner & Pick<SessionRuntime,
  | 'cwd' | 'planRevision' | 'interaction' | 'projection' | 'reviewingPlan' | 'planReviewTask'
  | 'closed' | 'fail' | 'promptTask' | 'binding' | 'failed' | 'startWorkerRun' | 'emit'
  | 'lastEmittedCompaction' | 'preparation' | 'continuationPending' | 'mode'
  | 'publishedContinuationPending' | 'compacting' | 'controllingBranch'
>;

export async function proposePlan(owner: PlanOwner, title: string) {
  const result = await owner.session.preparePlanForReview(title);
  const details = result.details;
  if (!details) throw new Error('Native plan preparation did not return plan details');
  const reference = details.planFilePath;
  // Reject host paths before opening the OMP reader or publishing any payload.
  PlanReferenceSchema.parse(reference);
  const localProtocolOptions = {
    getArtifactsDir: () => owner.session.sessionManager.getArtifactsDir(),
    getSessionId: () => owner.session.sessionManager.getSessionId(),
  };
  const localRoot = await realpath(resolveLocalRoot(localProtocolOptions));
  const locatedPath = await InternalUrlRouter.instance().locate(reference, { cwd: owner.cwd, localProtocolOptions });
  if (!locatedPath) throw new Error('The proposed session-local plan is missing');
  const resolvedPlanPath = await realpath(locatedPath);
  const pathWithinRoot = relative(localRoot, resolvedPlanPath);
  if (pathWithinRoot === '' || pathWithinRoot.startsWith(`..${sep}`) || pathWithinRoot === '..' || isAbsolute(pathWithinRoot)) {
    throw new Error('The proposed plan resolves outside the session-local artifact root');
  }
  const planText = await readPlanFile(reference, { cwd: owner.cwd, localProtocolOptions });
  if (!planText?.trim()) throw new Error('The proposed session-local plan is empty or missing');
  const review = PlanReviewSchema.parse({ type: 'plan-review', title: details.title, planReference: reference, planText });
  const revision = owner.planRevision + 1;
  owner.interaction.requestPlanReview({ ...review, title: owner.projection.publicText(review.title), planText: owner.projection.publicText(review.planText) }, response => {
    if (!response || response.action === 'reject') return;
    owner.reviewingPlan = true;
    owner.planReviewTask = continuePlanReview(owner, response, review, revision).catch(() => { if (!owner.closed) owner.fail(); }).finally(() => { owner.reviewingPlan = false; });
  });
  owner.planRevision = revision;
  // Complete propose without waiting for human input: the planning run
  // must settle before an origin:plan run can own the next execution turn.
  return result;
}

async function continuePlanReview(owner: PlanOwner, response: PlanReviewResponse, review: { title: string; planReference: string; planText: string }, revision: number): Promise<void> {
  await owner.promptTask;
  await owner.binding;
  if (owner.closed || owner.failed || revision !== owner.planRevision || owner.modeController.mode().kind !== 'plan') return;
  if (response.action === 'reject') return;
  if (response.action === 'feedback') {
    owner.reviewingPlan = false;
    void owner.startWorkerRun('plan', async () => { await owner.session.prompt(response.feedback); return true; }).catch(() => owner.fail());
    return;
  }
  let targetExecutionModel: Model | undefined;
  if (response.executionModel) {
    targetExecutionModel = owner.session.modelRegistry.find(response.executionModel.providerId, response.executionModel.modelId);
    if (!targetExecutionModel) {
      // Validation error: resolve failed review without crashing the worker session
      owner.reviewingPlan = false;
      owner.emit([{ timestamp: Date.now(), event: { type: 'session.updated', mode: owner.modeController.mode() } }]);
      return;
    }
  }
  if (isPlanAutosaveEnabled(owner.session.settings)) {
    await autosaveApprovedPlan({
      settings: owner.session.settings,
      cwd: owner.cwd,
      title: review.title,
      planContent: review.planText,
    }).catch(() => { });
  }
  const compact = response.action === 'approve-compact';
  if (compact) owner.session.markPlanInternalAbortPending();
  try {
    await owner.modeController.approve(compact ? async () => {
      owner.session.setPlanReferencePath(review.planReference);
      try {
        const previousCompaction = owner.lastEmittedCompaction;
        const result = await owner.session.compact(undefined, { internalGuidance: nativePrompt.render(planCompactPrompt, { planFilePath: review.planReference }), suppressContinuation: true });
        if (!owner.lastEmittedCompaction || owner.lastEmittedCompaction === previousCompaction) {
          const completedAt = Date.now();
          owner.emit([{ timestamp: completedAt, event: { type: 'session.compacted', compactionId: randomUUID(), tokensBefore: result.tokensBefore, completedAt } }]);
        }
      } catch (error) {
        // Compaction is best-effort: an already-compacted or too-small session
        // must not cancel the plan the user approved.
        if (owner.closed || owner.failed) throw error;
      }
    } : undefined);
  } finally { owner.session.clearPlanInternalAbortPending(); }
  if (targetExecutionModel) {
    await owner.session.setModelTemporary(targetExecutionModel);
    owner.emit([{
      timestamp: Date.now(), event: {
        type: 'session.updated', mode: owner.modeController.mode(), selection: {
          model: { providerId: targetExecutionModel.provider, modelId: targetExecutionModel.id },
          thinkingLevel: owner.session.configuredThinkingLevel() ?? null,
        }
      }
    }]);
  } else {
    owner.emit([{ timestamp: Date.now(), event: { type: 'session.updated', mode: owner.modeController.mode() } }]);
  }
  if (owner.closed || owner.failed || revision !== owner.planRevision) return;
  owner.session.setPlanReferencePath(review.planReference);
  const text = nativePrompt.render(planApprovedPrompt, { planFilePath: review.planReference, planContent: review.planText, contextPreserved: true });
  owner.session.markPlanReferenceSent();
  owner.reviewingPlan = false;
  void owner.startWorkerRun('plan', async () => { await owner.session.prompt(text); return true; }).catch(() => owner.fail());
}

export async function runPlanOperation(
  owner: PlanOwner,
  operation: Extract<WorkerOperation, { type: 'goal' | 'mode.set' | 'compact.abort' | 'compact' }>,
): Promise<WorkerOperationResult> {
  switch (operation.type) {
    case 'goal': {
      const request = operation;
      if (request.op === 'create' && (request.providerId || request.modelId || request.variant !== undefined || request.reasoningEffort !== undefined)) {
        await selectOptions(owner, { providerId: request.providerId ?? null, modelId: request.modelId ?? null, agentId: null, variant: request.variant ?? null, reasoningEffort: request.reasoningEffort ?? null });
      }
      if (request.op === 'create' || request.op === 'resume') {
        if (owner.preparation || owner.projection.activeRun() || owner.session.isRunActive || owner.continuationPending) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
      }
      if (request.op === 'create' && !request.objective?.trim()) throw new ProjectionError(400, 'INVALID_REQUEST', 'A goal objective is required');
      if (request.op === 'create' && ['plan', 'vibe'].includes(owner.mode().kind)) await owner.modeController.set('main');
      if (request.op === 'pause' || request.op === 'drop') owner.modeController.stopForHostAbort();
      try {
        await owner.modeController.goal.handle({ op: request.op, objective: request.objective, token_budget: request.tokenBudget ?? undefined });
      } catch (error) {
        throw new ProjectionError(400, 'INVALID_REQUEST', error instanceof Error ? error.message : 'Goal operation failed');
      }
      if (request.op === 'drop' && owner.modeController.mode().kind === 'goal') owner.session.sessionManager.appendModeChange('none');
      owner.publishedContinuationPending = owner.continuationPending;
      const mode = owner.modeController.mode();
      owner.emit([{ timestamp: Date.now(), event: { type: 'session.updated', mode, continuationPending: owner.continuationPending } }]);
      return { type: 'goal', mode };
    }
    case 'mode.set': {
      const currentMode = owner.modeController.mode();
      const isDisarming = operation.mode === 'main' && currentMode.kind === 'plan' && currentMode.status === 'armed';
      const isDeferredPlan = operation.mode === 'plan' && owner.session.isRunActive;
      if (!isDeferredPlan && !isDisarming && (owner.preparation || owner.projection.activeRun() || owner.session.isRunActive || owner.continuationPending)) {
        throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
      }
      const mode = await owner.modeController.set(operation.mode);
      owner.emit([{ timestamp: Date.now(), event: { type: 'session.updated', mode } }]);
      return { type: 'mode.set', mode };
    }
    case 'compact.abort': {
      const aborted = owner.compacting || owner.session.isCompacting;
      if (aborted && owner.reviewingPlan) owner.planRevision++;
      owner.session.abortCompaction();
      return { type: 'compact.abort', aborted };
    }
    case 'compact': {
      if (owner.preparation || owner.projection.activeRun() || owner.session.isRunActive || owner.continuationPending || owner.controllingBranch) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
      owner.compacting = true;
      try {
        await owner.binding;
        const previousCompaction = owner.lastEmittedCompaction;
        const result = await owner.session.compact(operation.instructions).catch(error => {
          // OMP does not export the refusal class; its name is the stable identity.
          if (error instanceof Error && error.name === 'ManualCompactionNoOpError') {
            throw new ProjectionError(422, 'SESSION_TOO_SMALL', 'Session is too small to compact');
          }
          throw error;
        });
        if (owner.lastEmittedCompaction && owner.lastEmittedCompaction !== previousCompaction) {
          return {
            type: 'compact',
            compactionId: owner.lastEmittedCompaction.compactionId,
            tokensBefore: result.tokensBefore,
            completedAt: owner.lastEmittedCompaction.completedAt,
          };
        }
        const completedAt = Date.now();
        const compactionId = randomUUID();
        owner.emit([{ timestamp: completedAt, event: { type: 'session.compacted', compactionId, tokensBefore: result.tokensBefore, completedAt } }]);
        return { type: 'compact', compactionId, tokensBefore: result.tokensBefore, completedAt };
      } finally { owner.compacting = false; }
    }
  }
}
