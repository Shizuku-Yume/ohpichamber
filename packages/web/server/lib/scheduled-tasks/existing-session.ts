import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { EntityIdSchema, PromptRequestSchema, QueueAppendRequestSchema, SessionSnapshotSchema } from '@ohpichamber/agent-contract';
import type { PromptRequest, QueueAppendRequest, QueueState, RuntimeSession, SessionSnapshot } from '@ohpichamber/agent-contract';
import { OhPiChamberControlError } from '../ohpichamber-control/error.js';
import { computeNextRunAt, sameSchedule, TASK_DUE_SLACK_MS } from './next-run.js';
import { PromptQueueError } from '../message-queue/sqlite-store.js';
import { asNonEmptyString } from '../shared/guards.js';
import { parseJsonObject } from '../shared/json-values.js';
import type { JsonValue } from '../shared/json-values.js';
import type { ScheduledOnceDelivery, ScheduledTask, ScheduledTaskStatePatch, ScheduledTaskStateResult, ScheduledTaskStatus } from '../projects/contracts.js';
import { normalizeRetiredAutoSendOptions } from '../host/auto-sentinel.js';

export interface ScheduledTaskProvenance {
  projectId: string;
  taskId: string;
  sessionId: string;
  workspaceId: string;
  mode: 'new' | 'existing';
  triggeredAt?: number | undefined;
}

export interface ScheduledTaskSessionScope {
  sessionId: string;
  projectId: string;
  workspaceId: string;
  hostProjectId?: string;
  cwd: string;
  agentDirectory?: string;
  agentDirectoryId?: string;
}

export interface ScheduledTaskRunEvent {
  projectID: string;
  taskID: string;
  status: ScheduledTaskStatus;
  ranAt: number;
  sessionID?: string;
}

export interface ExistingSessionProjectConfigPort {
  listScheduledTasks: (projectID: string) => Promise<ScheduledTask[]>;
  updateScheduledTaskState: (projectID: string, taskID: string, patch: ScheduledTaskStatePatch) => Promise<ScheduledTaskStateResult>;
  updateScheduledTaskStateIf: (
    projectID: string,
    taskID: string,
    predicate: (task: ScheduledTask) => boolean,
    patch: ScheduledTaskStatePatch,
  ) => Promise<ScheduledTaskStateResult>;
}

export interface ExistingSessionMessageQueuePort {
  getState: (scope: ScheduledTaskSessionScope) => Promise<QueueState>;
  append: (scope: ScheduledTaskSessionScope, commandId: string, request: QueueAppendRequest) => Promise<QueueState>;
  hasScheduledTask?: (projectId: string, taskId: string) => Promise<boolean>;
  cancelScheduledTask?: (projectId: string, taskId: string) => Promise<JsonValue | object | void>;
}

export interface ExistingSessionTasksDependencies {
  projectConfigRuntime: ExistingSessionProjectConfigPort;
  messageQueueRuntime?: ExistingSessionMessageQueuePort | undefined;
  sessionService?: {
    open?: ((sessionId: string) => Promise<SessionSnapshot>) | undefined;
  } | undefined;
  resolveSessionScope?: ((sessionId: string) => Promise<ScheduledTaskSessionScope | null>) | undefined;
  isSessionArchived?: ((sessionId: string) => Promise<boolean>) | undefined;
  emitTaskRunEvent?: ((event: ScheduledTaskRunEvent) => void) | undefined;
  expandPrompt?: ((scope: ScheduledTaskSessionScope, input: PromptRequest) => Promise<PromptRequest>) | undefined;
}

export interface TargetCandidate {
  sessionId: string;
  directory: string;
}

export type ExistingSessionRunResult =
  | { ok: true; task: ScheduledTask | null; sessionID: string; directory: string }
  | { ok: false; delivery?: 'rejected' | 'unknown'; queued?: boolean; skipped?: boolean; error?: string; statusCode?: number; task?: ScheduledTask | null };

const ErrorMetaSchema = z.object({
  message: z.string().optional(),
  status: z.number().optional(),
  statusCode: z.number().optional(),
});

export const createScheduledTaskContext = (provenance: ScheduledTaskProvenance, deliveryReceiptId: string = randomUUID()) => ({
  kind: 'context' as const,
  text: '',
  metadata: { scheduledTask: provenance },
  deliveryReceiptId,
});

const TARGET_CANDIDATE_LIMIT = 500;
const MAX_ATTEMPTS = 10;
const PREPARE_LEASE_MS = 120_000;

const ownsOccurrence = (task: ScheduledTask, delivery: ScheduledOnceDelivery): boolean =>
  task.enabled && task.schedule.kind === 'once' && task.targetSessionId === delivery.sessionId
  && task.state.onceDelivery?.receiptId === delivery.receiptId
  && task.state.lastScheduledFor === delivery.scheduledFor
  && computeNextRunAt(task, 0) === delivery.scheduledFor;

const ProvenanceSchema = z.object({
  projectId: z.string(),
  taskId: z.string(),
  sessionId: z.string(),
  workspaceId: z.string(),
  mode: z.enum(['new', 'existing']),
  triggeredAt: z.number().optional(),
});

type ContextPart = Extract<PromptRequest['input']['context'][number], { kind: 'context' }>;

const scheduledProvenance = (capture: { request?: PromptRequest } | null | undefined): ScheduledTaskProvenance | undefined => {
  const entry = capture?.request?.input?.context?.find(
    (item): item is ContextPart => item.kind === 'context' && Boolean(item.metadata?.scheduledTask),
  );
  const parsed = ProvenanceSchema.safeParse(entry?.metadata?.scheduledTask);
  return parsed.success ? parsed.data : undefined;
};

export const createExistingSessionTasks = ({
  projectConfigRuntime,
  messageQueueRuntime,
  sessionService,
  resolveSessionScope,
  isSessionArchived,
  emitTaskRunEvent,
  expandPrompt,
}: ExistingSessionTasksDependencies) => {
  const admissions = new Set<string>();

  const validateTarget = async (
    projectId: string,
    targetSessionId: string | undefined,
  ): Promise<{ session: RuntimeSession; scope: ScheduledTaskSessionScope; directory: string }> => {
    if (!targetSessionId || !EntityIdSchema.safeParse(targetSessionId).success) {
      throw new OhPiChamberControlError('targetSessionId is invalid', 400);
    }
    if (!resolveSessionScope || !sessionService?.open || !isSessionArchived) {
      throw new OhPiChamberControlError('Scheduled target service is unavailable', 503);
    }
    const scope = await resolveSessionScope(targetSessionId);
    if (!scope || scope.sessionId !== targetSessionId) {
      throw new OhPiChamberControlError('Scheduled target not found', 404);
    }
    if (scope.hostProjectId !== projectId) {
      throw new OhPiChamberControlError('Scheduled target is outside the task project', 409);
    }
    if (await isSessionArchived(targetSessionId)) {
      throw new OhPiChamberControlError('Scheduled target is archived', 409);
    }
    const snapshot = SessionSnapshotSchema.parse(await sessionService.open(targetSessionId));
    if (snapshot.session.sessionId !== targetSessionId
      || snapshot.session.projectId !== scope.projectId
      || snapshot.session.workspaceId !== scope.workspaceId) {
      throw new OhPiChamberControlError('Scheduled target scope mismatch', 409);
    }
    return { session: snapshot.session, scope, directory: scope.cwd };
  };

  const listEligibleTargets = async (
    projectId: string,
    candidates: readonly JsonValue[] | undefined,
  ): Promise<TargetCandidate[]> => {
    const list = Array.isArray(candidates) ? candidates.slice(0, TARGET_CANDIDATE_LIMIT) : [];
    const eligible: TargetCandidate[] = [];
    for (const rawCandidate of list) {
      const candidate = parseJsonObject(rawCandidate);
      const sessionId = asNonEmptyString(candidate?.sessionId);
      const directory = asNonEmptyString(candidate?.directory);
      if (!sessionId || !directory || !EntityIdSchema.safeParse(sessionId).success) continue;
      if (!resolveSessionScope) throw new OhPiChamberControlError('Scheduled target service is unavailable', 503);
      const scope = await resolveSessionScope(sessionId).catch(() => null);
      if (!scope || scope.sessionId !== sessionId || scope.hostProjectId !== projectId || !scope.cwd) continue;
      if (path.resolve(scope.cwd) !== path.resolve(directory)) continue;
      if (await isSessionArchived?.(sessionId)) continue;
      eligible.push({ sessionId, directory });
    }
    return eligible;
  };

  const record = async (
    projectId: string,
    taskId: string,
    status: ScheduledTaskStatus,
    error: string | undefined,
    lastRunAt?: number,
    guard?: (task: ScheduledTask) => boolean,
    extra?: ScheduledTaskStatePatch,
  ): Promise<ScheduledTask | null> => {
    const patch: ScheduledTaskStatePatch = {
      ...extra,
      lastStatus: status,
      lastError: error || undefined,
      updatedAt: Date.now(),
    };
    if (lastRunAt !== undefined) patch.lastRunAt = lastRunAt;
    const result = guard
      ? await projectConfigRuntime.updateScheduledTaskStateIf(projectId, taskId, guard, patch)
      : await projectConfigRuntime.updateScheduledTaskState(projectId, taskId, patch);
    if (guard && !result.updated) return null;
    const event: ScheduledTaskRunEvent = {
      projectID: projectId,
      taskID: taskId,
      status,
      ranAt: Date.now(),
    };
    if (result.task?.state?.lastSessionId) event.sessionID = result.task.state.lastSessionId;
    emitTaskRunEvent?.(event);
    return result.task;
  };

  const run = async (
    projectId: string,
    task: ScheduledTask,
    reason: 'scheduled' | 'manual',
    scheduledFor: number | undefined,
    nextRunAt: number | null,
  ): Promise<ExistingSessionRunResult> => {
    const triggeredAt = Math.max(Date.now(), (task.state.lastRunAt ?? 0) + 1);
    const previous = task.state.onceDelivery;
    const once: ScheduledOnceDelivery | null = reason === 'scheduled' && task.schedule.kind === 'once'
      && scheduledFor !== undefined && task.targetSessionId
      ? { scheduledFor, triggeredAt, sessionId: task.targetSessionId, receiptId: randomUUID(), attempt: (previous?.attempt ?? 0) + 1 }
      : null;
    let appending = false;
    const key = JSON.stringify([projectId, task.id]);
    if ((previous && reason === 'manual') || (task.schedule.kind === 'once' && admissions.has(key))) {
      return { ok: false, queued: true, error: 'task is already queued', statusCode: 409 };
    }
    if (admissions.has(key)) {
      await record(projectId, task.id, 'skipped', 'task is already queued').catch(() => undefined);
      return { ok: false, queued: true, error: 'task is already queued', statusCode: 409 };
    }
    admissions.add(key);
    try {
      if (reason === 'scheduled') {
        const claimPatch: ScheduledTaskStatePatch = {
          lastScheduledFor: scheduledFor, waitingForFolder: undefined, nextRunAt: nextRunAt ?? undefined,
        };
        if (once) claimPatch.onceDelivery = { ...once, retryAt: Date.now() + PREPARE_LEASE_MS };
        const claim = await projectConfigRuntime.updateScheduledTaskStateIf(
          projectId,
          task.id,
          (candidate) => {
            if (!candidate.enabled || candidate.targetSessionId !== task.targetSessionId || !sameSchedule(candidate, task)) return false;
            const pending = candidate.state.onceDelivery;
            if (pending) {
              return once !== null && pending.receiptId === previous?.receiptId && pending.scheduledFor === scheduledFor
                && pending.retryAt !== undefined && pending.retryAt <= Date.now() && pending.attempt < MAX_ATTEMPTS;
            }
            return !previous && (scheduledFor === undefined || candidate.state.lastScheduledFor === undefined
              || Math.abs(candidate.state.lastScheduledFor - scheduledFor) > TASK_DUE_SLACK_MS);
          },
          claimPatch,
        );
        if (!claim.updated) return { ok: false, skipped: true };
      }
      const targetSessionId = task.targetSessionId;
      if (!targetSessionId) throw new OhPiChamberControlError('targetSessionId is invalid', 400);
      const { scope, directory } = await validateTarget(projectId, targetSessionId);
      if (!messageQueueRuntime?.hasScheduledTask) {
        throw new OhPiChamberControlError('Scheduled queue provenance service is unavailable', 503);
      }
      if (await messageQueueRuntime.hasScheduledTask(projectId, task.id)) {
        throw new OhPiChamberControlError('task is already queued', 409);
      }
      const options = normalizeRetiredAutoSendOptions(task.execution.useDefaults
        ? { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }
        : {
          providerId: task.execution.providerID ?? null,
          modelId: task.execution.modelID ?? null,
          agentId: null,
          variant: task.execution.variant ?? null,
          reasoningEffort: null,
        });
      const scheduledTask: ScheduledTaskProvenance = {
        projectId,
        taskId: task.id,
        sessionId: scope.sessionId,
        workspaceId: scope.workspaceId,
        mode: 'existing',
        triggeredAt,
      };
      if (!expandPrompt) throw new OhPiChamberControlError('Native scheduled prompt capture is unavailable', 503);
      const request = PromptRequestSchema.parse(
        await expandPrompt(
          scope,
          PromptRequestSchema.parse({
            input: { text: task.execution.prompt, attachments: [], context: [createScheduledTaskContext(scheduledTask, once?.receiptId)] },
            options,
          }),
        ),
      );
      const queue = await messageQueueRuntime.getState(scope);
      const append = QueueAppendRequestSchema.parse({ expectedRevision: queue.revision, content: task.execution.prompt, request });
      const queuedTask = await record(
        projectId, task.id, 'queued', undefined, triggeredAt,
        (candidate) => once ? ownsOccurrence(candidate, once) : !candidate.state.onceDelivery,
        once ? { lastSessionId: targetSessionId, onceDelivery: once, nextRunAt: undefined } : { lastSessionId: targetSessionId },
      );
      if (!queuedTask) return { ok: false, skipped: true };
      appending = true;
      await messageQueueRuntime.append(scope, once?.receiptId ?? randomUUID(), append);
      return { ok: true, task: queuedTask, sessionID: targetSessionId, directory };
    } catch (error) {
      const parsedError = ErrorMetaSchema.safeParse(error);
      const message = parsedError.success && parsedError.data.message ? parsedError.data.message : 'Scheduled task failed';
      const statusCode = parsedError.success ? (parsedError.data.statusCode ?? parsedError.data.status) : undefined;
      const queued = statusCode === 409 && message === 'task is already queued';
      if (once) {
        const unknown = appending && !(error instanceof PromptQueueError && error.status >= 400 && error.status < 500);
        const retry = !unknown && once.attempt < MAX_ATTEMPTS
          && (statusCode === undefined || statusCode >= 500 || queued || (error instanceof PromptQueueError && error.code === 'QUEUE_CONFLICT'));
        const retryAt = retry ? Date.now() + Math.min(60_000, 5_000 * 2 ** (once.attempt - 1)) : undefined;
        const updated = await record(
          projectId, task.id, unknown ? 'queued' : 'failed',
          unknown ? `Queue admission unconfirmed: ${message}` : message, triggeredAt,
          (candidate) => ownsOccurrence(candidate, once),
          {
            onceDelivery: unknown ? once : retryAt ? { ...once, retryAt } : undefined,
            lastScheduledFor: retryAt ? undefined : once.scheduledFor,
            nextRunAt: retryAt,
          },
        );
        if (!updated) return { ok: false, skipped: true, error: message };
        return { ok: false, queued, error: message, task: updated, delivery: unknown ? 'unknown' : 'rejected' };
      }
      let updated: ScheduledTask | null = task;
      try {
        updated = await record(projectId, task.id, queued ? 'skipped' : 'failed', message, triggeredAt,
          (candidate) => !candidate.state.onceDelivery);
      } catch (persistError) {
        const parsedPersist = ErrorMetaSchema.safeParse(persistError);
        console.warn('[scheduled-tasks] admission failure state write failed:', parsedPersist.success ? parsedPersist.data.message : undefined);
      }
      const failure: ExistingSessionRunResult = { ok: false, queued, error: message, task: updated };
      if (statusCode !== undefined) failure.statusCode = statusCode;
      return failure;
    } finally {
      admissions.delete(key);
    }
  };

  const beforeSend = async (scope: ScheduledTaskSessionScope, capture: { request?: PromptRequest }): Promise<void> => {
    const provenance = scheduledProvenance(capture);
    if (!provenance) return;
    const { projectId, taskId } = provenance;
    const task = (await projectConfigRuntime.listScheduledTasks(projectId)).find((entry) => entry.id === taskId);
    if (!task) throw new OhPiChamberControlError('Scheduled task was removed', 409);
    if (scope.hostProjectId !== projectId
      || (provenance.workspaceId && provenance.workspaceId !== scope.workspaceId)
      || (provenance.sessionId && provenance.sessionId !== scope.sessionId)) {
      throw new OhPiChamberControlError('Scheduled target scope changed', 409);
    }
    if (provenance.mode === 'new') {
      if (task.targetSessionId) throw new OhPiChamberControlError('Scheduled task target changed', 409);
      return;
    }
    if (task.targetSessionId !== scope.sessionId) throw new OhPiChamberControlError('Scheduled task target changed', 409);
    const owner = task.state.onceDelivery;
    if (!owner && task.schedule.kind === 'once' && (task.state.lastRunAt !== provenance.triggeredAt || task.state.lastStatus !== 'queued')) {
      throw new OhPiChamberControlError('Scheduled occurrence changed', 409);
    }
    if (owner && (!ownsOccurrence(task, owner) || owner.triggeredAt !== provenance.triggeredAt
      || !capture.request?.input.context.some((item) => item.kind === 'context' && item.deliveryReceiptId === owner.receiptId))) {
      throw new OhPiChamberControlError('Scheduled occurrence changed', 409);
    }
    const target = await validateTarget(projectId, scope.sessionId);
    if (target.scope.workspaceId !== scope.workspaceId || target.scope.cwd !== scope.cwd) {
      throw new OhPiChamberControlError('Scheduled target moved', 409);
    }
  };

  const result = async (
    provenance: ScheduledTaskProvenance, status: ScheduledTaskStatus | 'unknown', error?: string, receiptId?: string,
  ) => {
    if (provenance.mode === 'new') return null;
    const { projectId, taskId, triggeredAt, sessionId } = provenance;
    const current = (await projectConfigRuntime.listScheduledTasks(projectId)).find((entry) => entry.id === taskId);
    if (!current) return null;
    const owner = current.state.onceDelivery;
    const matches = (candidate: ScheduledTask) => candidate.state.lastRunAt === triggeredAt
      && candidate.state.lastSessionId === sessionId && candidate.state.lastStatus === 'queued';
    if (!owner) {
      if (status === 'unknown') return null;
      return record(projectId, taskId, status, error, undefined, (candidate) => !candidate.state.onceDelivery && matches(candidate));
    }
    if (owner.triggeredAt !== triggeredAt || owner.sessionId !== sessionId || owner.retryAt !== undefined
      || (status !== 'cancelled' && receiptId !== owner.receiptId)) return null;
    const pending = status === 'unknown';
    return record(
      projectId, taskId, pending ? 'queued' : status, error, undefined,
      (candidate) => matches(candidate) && ownsOccurrence(candidate, owner) && (!pending || candidate.state.lastError !== error),
      pending ? {} : { onceDelivery: undefined, nextRunAt: undefined, completeOnce: status === 'sent' },
    );
  };

  return {
    validateTarget,
    listEligibleTargets,
    run,
    beforeSend,
    result,
    cancel: (projectId: string, taskId: string) => messageQueueRuntime?.cancelScheduledTask?.(projectId, taskId),
  };
};
