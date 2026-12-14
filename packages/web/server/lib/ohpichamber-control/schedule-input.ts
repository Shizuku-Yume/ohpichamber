import { asNonEmptyString, isBoolean } from '../shared/guards.js';
import type { ControlInput } from './contracts.js';
import { OhPiChamberControlError } from './error.js';
import { parseGoalTokenBudget, parseModel } from './execution-input.js';
import type { ScheduledTaskExecutionInput, ScheduledTaskRecord, ScheduledTaskScheduleInput } from './service-types.js';

const parseWeekdays = (value: ControlInput['weekly']): number[] => {
  const raw = asNonEmptyString(value);
  if (!raw) throw new OhPiChamberControlError('weekly is required', 400);
  const weekdays = raw.split(',').map((entry) => Number.parseInt(entry.trim(), 10));
  if (weekdays.some((entry) => !Number.isInteger(entry) || entry < 0 || entry > 6)) {
    throw new OhPiChamberControlError('weekly must contain weekdays from 0 to 6', 400);
  }
  return Array.from(new Set(weekdays)).sort((a, b) => a - b);
};

const buildSchedule = (input: ControlInput): ScheduledTaskScheduleInput => {
  const daily = asNonEmptyString(input.daily);
  const weekly = asNonEmptyString(input.weekly);
  const once = asNonEmptyString(input.once);
  const cron = asNonEmptyString(input.cron);
  const selectors = [daily, weekly, once, cron].filter((value): value is string => Boolean(value));
  if (selectors.length !== 1) {
    throw new OhPiChamberControlError('Provide exactly one of daily, weekly, once, or cron', 400);
  }
  const timezone = asNonEmptyString(input.timezone);
  if (daily) {
    const schedule: ScheduledTaskScheduleInput = { kind: 'daily', times: [daily] };
    if (timezone) schedule.timezone = timezone;
    return schedule;
  }
  if (weekly) {
    const time = asNonEmptyString(input.time);
    if (!time) throw new OhPiChamberControlError('time is required with weekly', 400);
    const schedule: ScheduledTaskScheduleInput = { kind: 'weekly', weekdays: parseWeekdays(weekly), times: [time] };
    if (timezone) schedule.timezone = timezone;
    return schedule;
  }
  if (once) {
    const time = asNonEmptyString(input.time);
    if (!time) throw new OhPiChamberControlError('time is required with once', 400);
    const schedule: ScheduledTaskScheduleInput = { kind: 'once', date: once, time };
    if (timezone) schedule.timezone = timezone;
    return schedule;
  }
  const schedule: ScheduledTaskScheduleInput = { kind: 'cron', cron: cron ?? '' };
  if (timezone) schedule.timezone = timezone;
  return schedule;
};

export const buildScheduledTask = (input: ControlInput): ScheduledTaskRecord => {
  const name = asNonEmptyString(input.name);
  const prompt = asNonEmptyString(input.prompt);
  if (!name) throw new OhPiChamberControlError('name is required', 400);
  if (!prompt) throw new OhPiChamberControlError('prompt is required', 400);
  const targetSessionId = asNonEmptyString(input.targetSessionId);
  const agent = asNonEmptyString(input.agent);
  const variant = asNonEmptyString(input.variant);
  const goalTokenBudget = input.goalTokenBudget;
  if (goalTokenBudget !== undefined && input.goal !== true) {
    throw new OhPiChamberControlError('goalTokenBudget requires goal', 400);
  }
  const validatedBudget = parseGoalTokenBudget(goalTokenBudget);
  const execution: ScheduledTaskExecutionInput = { prompt };
  if (targetSessionId && input.model === undefined) {
    execution.useDefaults = !agent;
  } else {
    const parsedModel = parseModel(input.model);
    execution.providerID = parsedModel.providerID;
    execution.modelID = parsedModel.modelID;
  }
  if (agent) execution.agent = agent;
  if (variant) execution.variant = variant;
  if (input.goal === true) execution.goalEnabled = true;
  if (validatedBudget !== undefined) execution.goalTokenBudget = validatedBudget;
  const task: ScheduledTaskRecord = {
    name,
    enabled: input.disabled !== true,
    schedule: buildSchedule(input),
    execution,
  };
  if (input.targetSessionId !== undefined) task.targetSessionId = targetSessionId ?? input.targetSessionId;
  return task;
};

export const patchScheduledTask = (existing: ScheduledTaskRecord, input: ControlInput): ScheduledTaskRecord => {
  if (existing.loopFile) {
    throw new OhPiChamberControlError(`This task comes from ${existing.loopFile}; change that file instead`, 409);
  }
  const execution: ScheduledTaskExecutionInput = { ...existing.execution };
  if (input.prompt !== undefined) {
    const prompt = asNonEmptyString(input.prompt);
    if (!prompt) throw new OhPiChamberControlError('prompt cannot be empty', 400);
    execution.prompt = prompt;
  }
  if (input.model !== undefined) {
    const parsedModel = parseModel(input.model);
    execution.providerID = parsedModel.providerID;
    execution.modelID = parsedModel.modelID;
    delete execution.variant;
    delete execution.useDefaults;
  }
  if (input.variant !== undefined) {
    const value = asNonEmptyString(input.variant);
    if (value) execution.variant = value;
    else delete execution.variant;
  }
  if (input.agent !== undefined) {
    const value = asNonEmptyString(input.agent);
    if (value) execution.agent = value;
    else delete execution.agent;
    if (value && (input.targetSessionId || existing.targetSessionId)) delete execution.useDefaults;
  }
  if (isBoolean(input.goal)) {
    if (input.goal) execution.goalEnabled = true;
    else {
      delete execution.goalEnabled;
      delete execution.goalTokenBudget;
    }
  }
  if (input.goalTokenBudget !== undefined) {
    if (!execution.goalEnabled) throw new OhPiChamberControlError('goalTokenBudget requires goal', 400);
    const budget = parseGoalTokenBudget(input.goalTokenBudget);
    if (budget !== undefined) execution.goalTokenBudget = budget;
  }
  let name = existing.name;
  if (input.name !== undefined) {
    const nextName = asNonEmptyString(input.name);
    if (!nextName) throw new OhPiChamberControlError('name cannot be empty', 400);
    name = nextName;
  }
  const replacesSchedule = Boolean(
    asNonEmptyString(input.daily)
    || asNonEmptyString(input.weekly)
    || asNonEmptyString(input.once)
    || asNonEmptyString(input.cron),
  );
  const timezone = asNonEmptyString(input.timezone);
  const schedule = replacesSchedule
    ? buildSchedule(input)
    : (timezone ? { ...existing.schedule, timezone } : existing.schedule);
  const patched: ScheduledTaskRecord = {
    targetSessionId: input.targetSessionId === undefined ? existing.targetSessionId : input.targetSessionId,
    name,
    enabled: isBoolean(input.disabled) ? !input.disabled : existing.enabled,
    schedule,
    execution,
  };
  if (existing.id !== undefined) patched.id = existing.id;
  return patched;
};
