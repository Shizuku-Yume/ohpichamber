import { DateTime, IANAZone } from 'luxon';
import { z } from 'zod';
import { CronExpressionParser } from 'cron-parser';
import type { JsonValue } from '../magic-prompts/runtime.js';
import { asNonEmptyString, isBoolean, isFiniteNumber, isNonNullObject } from '../shared/object-guards.js';
import type {
  ScheduledTask, ScheduledTaskExecution, ScheduledTaskInput, ScheduledTaskSchedule,
  ScheduledTaskState, ScheduledTaskStatePatch, ScheduledTaskStatus,
} from './contracts.js';
import { MAX_TASK_NAME_LENGTH, MAX_TASK_PROMPT_LENGTH } from './task-text-limits.js';

const MAX_CRON_LENGTH = 200;
const MAX_BRANCH_LENGTH = 200;
const MAX_LAST_ERROR_LENGTH = 2_000;

interface NormalizeTaskOptions {
  now: number;
  createId: () => string;
  existingTask: ScheduledTask | null | undefined;
  allowCreate: boolean;
  refreshUpdatedAt?: boolean;
}

type TaskScheduleSource = { times?: unknown; time?: unknown; timezone?: unknown };

const hasScheduleFields = (value: unknown): value is TaskScheduleSource & { kind?: unknown; weekdays?: unknown; date?: unknown; cron?: unknown } =>
  isNonNullObject(value);
const hasExecutionFields = (value: unknown): value is { prompt?: unknown; providerID?: unknown; modelID?: unknown; variant?: unknown; agent?: unknown; goalEnabled?: unknown; permissionAutoAccept?: unknown; useDefaults?: unknown; goalTokenBudget?: unknown } =>
  isNonNullObject(value);
const hasTaskFields = (value: unknown): value is ScheduledTaskInput => isNonNullObject(value);
export const hasStateFields = (value: unknown): value is ScheduledTaskStatePatch => isNonNullObject(value);
const isInteger = (value: unknown): value is number => Number.isInteger(value);
const isInputArray = (value: unknown): value is unknown[] => Array.isArray(value);

const clampLength = (value: string, maxLength: number) => {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
};

const isTaskStatus = (value: unknown): value is ScheduledTaskStatus =>
  value === 'running' || value === 'success' || value === 'error' || value === 'idle' || value === 'queued' || value === 'sent' || value === 'skipped' || value === 'failed' || value === 'cancelled';

const normalizeTimeValue = (time: string | null) => {
  if (!time) {
    return null;
  }
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(time)) {
    return null;
  }
  return time;
};

const normalizeDateValue = (date: string | null) => {
  if (!date) {
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return null;
  }
  const parsed = DateTime.fromISO(date, { zone: 'UTC' });
  if (!parsed.isValid || parsed.toFormat('yyyy-LL-dd') !== date) {
    return null;
  }
  return date;
};

const normalizeWeekdays = (value: unknown[]) => {
  const unique = new Set<number>();
  for (const entry of value) {
    if (!isInteger(entry)) {
      return null;
    }
    if (entry < 0 || entry > 6) {
      return null;
    }
    unique.add(entry);
  }

  if (unique.size === 0) {
    return null;
  }

  return Array.from(unique).sort((a, b) => a - b);
};

const resolveScheduleTimes = (value: TaskScheduleSource, existingSchedule: TaskScheduleSource | undefined) => {
  const times = [];

  if (isInputArray(value?.times)) {
    for (const item of value.times) {
      const normalized = normalizeTimeValue(asNonEmptyString(item));
      if (!normalized) {
        throw new Error('schedule.times is invalid: every entry must be HH:mm');
      }
      times.push(normalized);
    }
  }

  const legacySingleTime = normalizeTimeValue(asNonEmptyString(value?.time));
  if (legacySingleTime) {
    times.push(legacySingleTime);
  }

  if (times.length === 0 && isInputArray(existingSchedule?.times)) {
    for (const item of existingSchedule.times) {
      const normalized = normalizeTimeValue(asNonEmptyString(item));
      if (normalized) {
        times.push(normalized);
      }
    }
  }

  const uniqueSorted = Array.from(new Set(times)).sort((a, b) => a.localeCompare(b));
  if (uniqueSorted.length === 0) {
    return null;
  }
  return uniqueSorted;
};

const resolveDefaultTimezone = () => {
  const resolved = DateTime.local().zoneName;
  if (resolved && IANAZone.isValidZone(resolved)) {
    return resolved;
  }
  return 'UTC';
};

const normalizeTimezone = (timezone: string | null, fallback: string) => {
  if (!timezone) {
    return fallback;
  }
  return IANAZone.isValidZone(timezone) ? timezone : null;
};

const validateCronExpression = (expression: string, timezone: string) => {
  try {
    const iterator = CronExpressionParser.parse(expression, {
      tz: timezone,
      currentDate: new Date(),
    });
    iterator.next();
    return true;
  } catch {
    return false;
  }
};

const normalizeSchedule = (value: ScheduledTaskInput['schedule'], existingSchedule: ScheduledTaskSchedule | undefined): ScheduledTaskSchedule => {
  if (!hasScheduleFields(value)) {
    throw new Error('schedule is required');
  }

  const kind = asNonEmptyString(value.kind);
  if (kind !== 'daily' && kind !== 'weekly' && kind !== 'once' && kind !== 'cron') {
    throw new Error('schedule.kind is invalid: use daily, weekly, once, or cron');
  }

  const fallbackTimezone = existingSchedule?.timezone || resolveDefaultTimezone();
  const timezone = normalizeTimezone(asNonEmptyString(value.timezone), fallbackTimezone);
  if (!timezone) {
    throw new Error('schedule.timezone is invalid: use an IANA timezone name');
  }

  if (kind === 'daily') {
    const times = resolveScheduleTimes(value, existingSchedule);
    if (!times) {
      throw new Error('schedule.times is invalid: a daily schedule needs at least one HH:mm value');
    }
    return { kind, times, timezone };
  }

  if (kind === 'weekly') {
    const times = resolveScheduleTimes(value, existingSchedule);
    if (!times) {
      throw new Error('schedule.times is invalid: a weekly schedule needs at least one HH:mm value');
    }
    const weekdays = isInputArray(value.weekdays) ? normalizeWeekdays(value.weekdays) : null;
    if (!weekdays) {
      throw new Error('schedule.weekdays is invalid: a weekly schedule needs values from 0 to 6');
    }
    return { kind, times, weekdays, timezone };
  }

  if (kind === 'once') {
    const date = normalizeDateValue(asNonEmptyString(value.date));
    if (!date) {
      throw new Error('schedule.date is invalid: a once schedule needs YYYY-MM-DD');
    }

    const time = normalizeTimeValue(asNonEmptyString(value.time));
    if (!time) {
      throw new Error('schedule.time is invalid: a once schedule needs HH:mm');
    }

    return { kind, date, time, timezone };
  }

  const cron = clampLength(asNonEmptyString(value.cron) || '', MAX_CRON_LENGTH);
  if (!cron) {
    throw new Error('schedule.cron is required for cron schedule');
  }

  if (!validateCronExpression(cron, timezone)) {
    throw new Error('schedule.cron is invalid');
  }

  return { kind, cron, timezone };
};

const normalizeExecution = (value: ScheduledTaskInput['execution'], targetSessionId: string | null): ScheduledTaskExecution => {
  if (!hasExecutionFields(value)) {
    throw new Error('execution is required');
  }

  const prompt = clampLength(asNonEmptyString(value.prompt) || '', MAX_TASK_PROMPT_LENGTH);
  const providerID = asNonEmptyString(value.providerID);
  const modelID = asNonEmptyString(value.modelID);
  const variant = asNonEmptyString(value.variant);
  const agent = asNonEmptyString(value.agent);
  const goalEnabled = value.goalEnabled === true;
  const permissionAutoAccept = value.permissionAutoAccept === true;
  const useDefaults = value.useDefaults === true;
  const goalTokenBudget = isFiniteNumber(value.goalTokenBudget)
    && value.goalTokenBudget > 0
    ? Math.floor(value.goalTokenBudget)
    : undefined;

  if (!prompt) {
    throw new Error('execution.prompt is required');
  }
  if (!useDefaults && !targetSessionId && !providerID) {
    throw new Error('execution.providerID is required');
  }
  if (!useDefaults && !targetSessionId && !modelID) {
    throw new Error('execution.modelID is required');
  }
  if (targetSessionId && Boolean(providerID) !== Boolean(modelID)) throw new Error('execution providerID and modelID are required together');

  const execution: ScheduledTaskExecution = { prompt };
  if (providerID && modelID) {
    execution.providerID = providerID;
    execution.modelID = modelID;
  }
  if (useDefaults) execution.useDefaults = true;
  if (variant) execution.variant = variant;
  if (agent) execution.agent = agent;
  if (goalEnabled) execution.goalEnabled = true;
  if (goalEnabled && goalTokenBudget) execution.goalTokenBudget = goalTokenBudget;
  if (permissionAutoAccept) execution.permissionAutoAccept = true;
  return execution;
};

const OnceDeliverySchema = z.strictObject({
  scheduledFor: z.number().int().positive(),
  sessionId: z.string().min(1),
  triggeredAt: z.number().int().nonnegative(),
  receiptId: z.uuid(),
  attempt: z.number().int().positive(),
  retryAt: z.number().int().positive().optional(),
});

export const normalizeState = (value: ScheduledTaskInput['state'], fallback: ScheduledTaskState | undefined): ScheduledTaskState => {
  const source = hasStateFields(value) ? value : fallback || {};
  const lastRunAt = isFiniteNumber(source.lastRunAt)
    ? Math.max(0, Math.round(source.lastRunAt))
    : undefined;
  const lastDurationMs = isFiniteNumber(source.lastDurationMs)
    ? Math.max(0, Math.round(source.lastDurationMs))
    : undefined;
  const nextRunAt = isFiniteNumber(source.nextRunAt)
    ? Math.max(0, Math.round(source.nextRunAt))
    : undefined;
  const lastScheduledFor = isFiniteNumber(source.lastScheduledFor)
    ? Math.max(0, Math.round(source.lastScheduledFor))
    : undefined;
  const waitingForFolder = isFiniteNumber(source.waitingForFolder)
    ? Math.max(0, Math.round(source.waitingForFolder))
    : undefined;
  const lastSessionId = asNonEmptyString(source.lastSessionId);
  const lastErrorRaw = asNonEmptyString(source.lastError);
  const lastError = lastErrorRaw ? clampLength(lastErrorRaw, MAX_LAST_ERROR_LENGTH) : undefined;
  const lastRunIsolated = source.lastRunIsolated === true;
  const lastRunBranchRaw = asNonEmptyString(source.lastRunBranch);
  const lastRunBranch = lastRunBranchRaw ? clampLength(lastRunBranchRaw, MAX_BRANCH_LENGTH) : undefined;

  const state: ScheduledTaskState = {
    createdAt: isFiniteNumber(source.createdAt)
      ? Math.max(0, Math.round(source.createdAt))
      : Date.now(),
    updatedAt: isFiniteNumber(source.updatedAt)
      ? Math.max(0, Math.round(source.updatedAt))
      : Date.now(),
    lastStatus: isTaskStatus(source.lastStatus) ? source.lastStatus : 'idle',
  };
  if (lastRunAt !== undefined) state.lastRunAt = lastRunAt;
  if (lastDurationMs !== undefined) state.lastDurationMs = lastDurationMs;
  if (nextRunAt !== undefined) state.nextRunAt = nextRunAt;
  if (lastScheduledFor !== undefined) state.lastScheduledFor = lastScheduledFor;
  if (waitingForFolder !== undefined) state.waitingForFolder = waitingForFolder;
  if (source.onceDelivery !== undefined) {
    const parsed = OnceDeliverySchema.safeParse(source.onceDelivery);
    if (parsed.success) {
      const { retryAt, ...delivery } = parsed.data;
      state.onceDelivery = retryAt === undefined ? delivery : { ...delivery, retryAt };
    }
  }
  if (lastSessionId) state.lastSessionId = lastSessionId;
  if (lastError) state.lastError = lastError;
  state.lastRunIsolated = lastRunIsolated || undefined;
  state.lastRunBranch = lastRunBranch;
  return state;
};

export const normalizeTaskForStorage = (value: JsonValue | ScheduledTaskInput, options: NormalizeTaskOptions): ScheduledTask => {
  const {
    now,
    createId,
    existingTask,
    allowCreate,
    refreshUpdatedAt = true,
  } = options;

  if (!hasTaskFields(value)) {
    throw new Error('task is required');
  }

  const incomingId = asNonEmptyString(value.id);
  const existingId = asNonEmptyString(existingTask?.id);

  if (existingTask) {
    if (incomingId && incomingId !== existingId) {
      throw new Error('task.id is immutable');
    }
  }

  if (!existingTask && incomingId && !allowCreate) {
    throw new Error('task.id does not exist');
  }

  const id = existingId || incomingId || createId();
  const name = clampLength(asNonEmptyString(value.name) || '', MAX_TASK_NAME_LENGTH);
  if (!name) {
    throw new Error('task.name is required');
  }

  const enabled = isBoolean(value.enabled)
    ? value.enabled
    : (existingTask?.enabled ?? true);

  const schedule = normalizeSchedule(value.schedule, existingTask?.schedule);
  const targetSessionId = asNonEmptyString(value.targetSessionId);
  if (value.targetSessionId != null && value.targetSessionId !== '' && !targetSessionId) throw new Error('targetSessionId is invalid');
  if (targetSessionId && !/^[A-Za-z0-9_-]{4,128}$/.test(targetSessionId)) throw new Error('targetSessionId is invalid');
  const execution = normalizeExecution(value.execution, targetSessionId);

  const runInWorktree = value.runInWorktree === true || value.runInWorktree === false
    ? value.runInWorktree
    : existingTask?.runInWorktree === true;
  const branchValue = value.baseBranch;
  const branchCleared = branchValue === null || branchValue === '';
  const branchSource = branchCleared
    ? null
    : (asNonEmptyString(branchValue) ?? asNonEmptyString(existingTask?.baseBranch));
  const baseBranchRaw = branchSource || '';
  if (baseBranchRaw.length > MAX_BRANCH_LENGTH) {
    throw new Error(`baseBranch is invalid: at most ${MAX_BRANCH_LENGTH} characters, got ${baseBranchRaw.length}`);
  }
  if (baseBranchRaw && (/\s/.test(baseBranchRaw) || Array.from(baseBranchRaw).some((char) => char.charCodeAt(0) < 32))) {
    throw new Error('baseBranch is invalid: a branch name cannot contain spaces or control characters');
  }
  const cleanupWorktree = value.cleanupWorktree === true || value.cleanupWorktree === false
    ? value.cleanupWorktree
    : existingTask?.cleanupWorktree !== false;

  const loopFile = asNonEmptyString(value.loopFile) ?? asNonEmptyString(existingTask?.loopFile);

  const nowMs = Math.max(0, Math.round(now));
  const baseState = normalizeState(value.state, existingTask?.state);
  const state = {
    ...baseState,
    createdAt: existingTask?.state?.createdAt ?? baseState.createdAt ?? nowMs,
    updatedAt: refreshUpdatedAt ? nowMs : baseState.updatedAt ?? nowMs,
  };

  const storedTask: ScheduledTask = {
    id,
    name,
    enabled,
    schedule,
    execution,
    state,
  };
  if (loopFile) storedTask.loopFile = loopFile;
  if (runInWorktree) storedTask.runInWorktree = true;
  if (baseBranchRaw) storedTask.baseBranch = baseBranchRaw;
  if (cleanupWorktree === false) storedTask.cleanupWorktree = false;
  if (targetSessionId) storedTask.targetSessionId = targetSessionId;
  return storedTask;
};
