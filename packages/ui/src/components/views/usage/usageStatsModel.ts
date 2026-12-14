import type { UsageStats, UsageTokens } from '@ohpichamber/agent-contract';

export type UsagePresetRange = '1d' | '7d' | '30d' | '90d' | 'all';

export type CustomRange = { start: string; end: string };
export type UsageRange = UsagePresetRange | CustomRange;

export const USAGE_RANGES: readonly UsagePresetRange[] = ['1d', '7d', '30d', '90d', 'all'];

const RANGE_DAYS = { '1d': 1, '7d': 7, '30d': 30, '90d': 90 } satisfies Record<Exclude<UsagePresetRange, 'all'>, number>;

const MAX_DAILY_BARS = 92;

export function rangeStart(range: UsagePresetRange, now: Date): number | undefined {
  if (range === 'all') return undefined;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - RANGE_DAYS[range] + 1);
  return start.getTime();
}

export const dateKey = (date: Date): string => {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
};

export const isPreset = (range: UsageRange): range is UsagePresetRange => USAGE_RANGES.some((preset) => preset === range);

function midnight(day: string, offset = 0): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date + offset);
}

export function validCustomRange(range: CustomRange, now: Date): boolean {
  return range.start >= '1970-01-01' && range.end >= range.start && range.end <= dateKey(now)
    && dateKey(midnight(range.start)) === range.start && dateKey(midnight(range.end)) === range.end;
}

export function rangeWindow(range: UsageRange, now: Date) {
  if (isPreset(range)) {
    const from = rangeStart(range, now);
    return { from, to: from === now.getTime() ? from + 1 : now.getTime() };
  }
  if (!validCustomRange(range, now)) throw new RangeError('Invalid usage dates');
  return { from: Math.max(0, midnight(range.start).getTime()), to: midnight(range.end, 1).getTime() };
}

function calendarDays(range: UsageStats['range']): string[] {
  const from = new Date(range.from);
  const days: string[] = [];
  for (let index = 0; ; index++) {
    const cursor = new Date(from.getFullYear(), from.getMonth(), from.getDate() + index);
    if (!Number.isFinite(cursor.getTime()) || cursor.getTime() >= range.to) break;
    const key = dateKey(cursor);
    if (key !== days.at(-1)) days.push(key);
  }
  return days;
}

export function dailyTokenSeries(stats: Pick<UsageStats, 'dailyTokens' | 'range'>) {
  if (!stats.dailyTokens) return [];
  const totals = new Map(stats.dailyTokens.map(({ date, total }) => [date, total]));
  return calendarDays(stats.range).map((date) => ({
    date, total: totals.has(date) ? totals.get(date) ?? null : 0,
  }));
}

export type ActivityBar = {
  start: string;
  end: string;
  steps: number;
};

export type ActivitySeries = { unit: 'day' | 'week'; bars: ActivityBar[]; max: number };

export function buildActivitySeries(stats: Pick<UsageStats, 'range' | 'activity'>): ActivitySeries {
  const stepsByDay = new Map(stats.activity.map((day) => [day.date, day.steps]));
  const days = calendarDays(stats.range).map((key) => ({ start: key, end: key, steps: stepsByDay.get(key) ?? 0 }));

  if (days.length <= MAX_DAILY_BARS) {
    return { unit: 'day', bars: days, max: Math.max(0, ...days.map((day) => day.steps)) };
  }

  const weeks: ActivityBar[] = [];
  for (let index = 0; index < days.length; index += 7) {
    const chunk = days.slice(index, index + 7);
    weeks.push({
      start: chunk[0].start,
      end: chunk[chunk.length - 1].end,
      steps: chunk.reduce((sum, day) => sum + day.steps, 0),
    });
  }
  return { unit: 'week', bars: weeks, max: Math.max(0, ...weeks.map((week) => week.steps)) };
}

export const isEmptyReport = (stats: Pick<UsageStats, 'prompts' | 'steps'> & { tokens?: UsageTokens }): boolean =>
  stats.prompts === 0 && stats.steps === 0 && !stats.tokens?.total;

export const cacheHitRate = (tokens: Pick<UsageTokens, 'input' | 'cacheRead' | 'cacheWrite'>): number | null => {
  const misses = tokens.input + tokens.cacheWrite + tokens.cacheRead;
  return misses > 0 ? tokens.cacheRead / misses : null;
};

export const averagePer = (total: number, count: number): number | null => (count > 0 ? total / count : null);

export const toolSuccessRate = (totals: { succeeded: number; failed: number }): number | null => {
  const completed = totals.succeeded + totals.failed;
  return completed > 0 ? totals.succeeded / completed : null;
};

export const costPerMillionTokens = (cost: number, tokens: number): number | null =>
  (tokens > 0 ? (cost / tokens) * 1_000_000 : null);

export const reasoningShare = (tokens: Pick<UsageTokens, 'output' | 'reasoning'>): number | null => {
  if (tokens.reasoning === null) return null;
  return tokens.output > 0 ? tokens.reasoning / tokens.output : null;
};

export type TokenSegmentKey = 'input' | 'output' | 'cacheRead' | 'cacheWrite';

interface TokenSegment {
  key: TokenSegmentKey
  value: number
}

export const tokenSegments = (tokens: UsageTokens): TokenSegment[] => [
  { key: 'input', value: tokens.input },
  { key: 'output', value: tokens.output },
  { key: 'cacheRead', value: tokens.cacheRead },
  { key: 'cacheWrite', value: tokens.cacheWrite },
];

export const projectDisplayName = (project: { label?: string | null; path: string }): string => {
  const label = project.label?.trim();
  if (label) return label;
  const segments = project.path.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] ?? project.path;
};

export const isSameLocalDay = (a: number, b: number): boolean => dateKey(new Date(a)) === dateKey(new Date(b));
