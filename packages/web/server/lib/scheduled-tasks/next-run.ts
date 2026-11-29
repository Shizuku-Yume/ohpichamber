import { DateTime } from 'luxon';
import { CronExpressionParser } from 'cron-parser';

import type { ScheduledTask } from '../projects/contracts.js';

export const TASK_DUE_SLACK_MS = 5_000;

export interface ScheduleCalculationInput {
  enabled?: boolean;
  schedule?: {
    kind?: string;
    times?: string[];
    time?: string;
    weekdays?: number[];
    date?: string;
    cron?: string;
    timezone?: string;
  } | null;
}

const parseTimeParts = (time: string | undefined): { hour: number; minute: number } | null => {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time ?? '');
  if (!match) return null;
  return {
    hour: Number(match[1]),
    minute: Number(match[2]),
  };
};

const applyTimeToDate = (baseDateTime: DateTime, time: string | undefined): DateTime | null => {
  const parsed = parseTimeParts(time);
  if (!parsed) return null;
  return baseDateTime.set({
    hour: parsed.hour,
    minute: parsed.minute,
    second: 0,
    millisecond: 0,
  });
};

const resolveScheduleTimes = (schedule: NonNullable<ScheduleCalculationInput['schedule']>): string[] => {
  const times: string[] = [];
  if (Array.isArray(schedule.times)) {
    for (const candidate of schedule.times) {
      if (/^([01]\d|2[0-3]):([0-5]\d)$/.test(candidate)) {
        times.push(candidate);
      }
    }
  }
  if (times.length === 0 && schedule.time && /^([01]\d|2[0-3]):([0-5]\d)$/.test(schedule.time)) {
    times.push(schedule.time);
  }
  return Array.from(new Set(times)).sort((a, b) => a.localeCompare(b));
};

const weekdayAsZeroBased = (dateTime: DateTime): number | null => {
  if (!Number.isFinite(dateTime.weekday)) return null;
  return dateTime.weekday % 7;
};

export const computeNextRunAt = (task: ScheduleCalculationInput | null | undefined, nowMs = Date.now()): number | null => {
  if (!task?.enabled) return null;
  const schedule = task.schedule;
  if (!schedule) return null;

  const zone = schedule.timezone && schedule.timezone.trim().length > 0
    ? schedule.timezone.trim()
    : DateTime.local().zoneName;

  const now = DateTime.fromMillis(nowMs, { zone });
  if (!now.isValid) return null;

  if (schedule.kind === 'daily') {
    const times = resolveScheduleTimes(schedule);
    if (times.length === 0) return null;
    const minAllowed = now.plus({ milliseconds: TASK_DUE_SLACK_MS });

    for (const time of times) {
      const candidateToday = applyTimeToDate(now, time);
      if (!candidateToday || !candidateToday.isValid) continue;
      if (candidateToday > minAllowed) return candidateToday.toMillis();
    }

    const tomorrow = now.plus({ days: 1 });
    const firstTomorrow = applyTimeToDate(tomorrow, times[0]);
    return firstTomorrow?.isValid ? firstTomorrow.toMillis() : null;
  }

  if (schedule.kind === 'weekly') {
    if (!Array.isArray(schedule.weekdays) || schedule.weekdays.length === 0) return null;
    const times = resolveScheduleTimes(schedule);
    if (times.length === 0) return null;
    const weekdaysSet = new Set(schedule.weekdays);
    const minAllowed = now.plus({ milliseconds: TASK_DUE_SLACK_MS });

    for (let dayOffset = 0; dayOffset <= 14; dayOffset += 1) {
      const dayCandidate = now.plus({ days: dayOffset });
      const zeroBasedWeekday = weekdayAsZeroBased(dayCandidate);
      if (zeroBasedWeekday === null || !weekdaysSet.has(zeroBasedWeekday)) continue;
      for (const time of times) {
        const withTime = applyTimeToDate(dayCandidate, time);
        if (!withTime || !withTime.isValid) continue;
        if (withTime > minAllowed) return withTime.toMillis();
      }
    }
    return null;
  }

  if (schedule.kind === 'once') {
    if (!schedule.date || !schedule.time) return null;

    const parsed = DateTime.fromFormat(
      `${schedule.date} ${schedule.time}`,
      'yyyy-LL-dd HH:mm',
      { zone },
    );
    if (!parsed.isValid) return null;

    const minAllowed = now.plus({ milliseconds: TASK_DUE_SLACK_MS });
    if (parsed <= minAllowed) return null;

    return parsed.toMillis();
  }

  if (schedule.kind === 'cron' && schedule.cron) {
    try {
      const iterator = CronExpressionParser.parse(schedule.cron, {
        tz: zone,
        currentDate: new Date(nowMs),
      });
      return iterator.next().getTime();
    } catch {
      return null;
    }
  }

  return null;
};

export const sameSchedule = (a: ScheduledTask, b: ScheduledTask): boolean => (
  JSON.stringify(a.schedule) === JSON.stringify(b.schedule)
);

export const unstartedRunAt = (task: ScheduledTask, nowMs = Date.now()): number | null => {
  const due = computeNextRunAt(task, nowMs - 2 * TASK_DUE_SLACK_MS);
  return due !== null && due > nowMs - TASK_DUE_SLACK_MS && due === task.state.nextRunAt && due !== task.state.lastScheduledFor ? due : null;
};
