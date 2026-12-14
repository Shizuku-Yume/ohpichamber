import { describe, expect, test } from 'bun:test';

import {
  averagePer,
  buildActivitySeries,
  cacheHitRate,
  costPerMillionTokens,
  dailyTokenSeries,
  isEmptyReport,
  isSameLocalDay,
  projectDisplayName,
  rangeStart,
  rangeWindow,
  reasoningShare,
  tokenSegments,
  toolSuccessRate,
} from './usageStatsModel';

const local = (year: number, month: number, day: number, hour = 0) => new Date(year, month - 1, day, hour).getTime();

describe('rangeStart', () => {
  test('starts at local midnight and counts today as the first day', () => {
    const now = new Date(2026, 8, 23, 15, 30);
    expect(rangeStart('1d', now)).toBe(local(2026, 9, 23));
    expect(rangeStart('7d', now)).toBe(local(2026, 9, 17));
    expect(rangeStart('30d', now)).toBe(local(2026, 8, 25));
    expect(rangeStart('all', now)).toBeUndefined();
  });
});

describe('buildActivitySeries', () => {
  test('fills inactive days with zero bars across the whole range', () => {
    const series = buildActivitySeries({
      range: { from: local(2026, 9, 1), to: local(2026, 9, 4, 12) },
      activity: [{ date: '2026-09-02', steps: 5 }, { date: '2026-09-04', steps: 2 }],
    });
    expect(series.unit).toBe('day');
    expect(series.bars.map((bar) => [bar.start, bar.steps])).toEqual([
      ['2026-09-01', 0],
      ['2026-09-02', 5],
      ['2026-09-03', 0],
      ['2026-09-04', 2],
    ]);
    expect(series.max).toBe(5);
  });

  test('treats the range end as exclusive', () => {
    const series = buildActivitySeries({ range: { from: local(2026, 9, 1), to: local(2026, 9, 3) }, activity: [] });
    expect(series.bars.map((bar) => bar.start)).toEqual(['2026-09-01', '2026-09-02']);
  });

  test('groups long ranges into weeks without losing steps', () => {
    const series = buildActivitySeries({
      range: { from: local(2026, 1, 1), to: local(2026, 9, 1) },
      activity: [{ date: '2026-01-01', steps: 3 }, { date: '2026-01-07', steps: 4 }, { date: '2026-08-31', steps: 1 }],
    });
    expect(series.unit).toBe('week');
    expect(series.bars[0]).toEqual({ start: '2026-01-01', end: '2026-01-07', steps: 7 });
    expect(series.bars.reduce((sum, bar) => sum + bar.steps, 0)).toBe(8);
    expect(series.bars[series.bars.length - 1].end).toBe('2026-08-31');
  });
});

test('a report with no prompts and no steps is empty', () => {
  expect(isEmptyReport({ prompts: 0, steps: 0 })).toBe(true);
  expect(isEmptyReport({ prompts: 1, steps: 0 })).toBe(false);
});

test('a project reads as its label, else its folder name', () => {
  expect(projectDisplayName({ label: ' Chamber ', path: '/code/ohpichamber' })).toBe('Chamber');
  expect(projectDisplayName({ path: '/code/ohpichamber/' })).toBe('ohpichamber');
  expect(projectDisplayName({ label: '', path: 'C:\\code\\app' })).toBe('app');
});

test('same local day compares calendar dates, not 24 hours', () => {
  expect(isSameLocalDay(local(2026, 9, 23, 0), local(2026, 9, 23, 23))).toBe(true);
  expect(isSameLocalDay(local(2026, 9, 22, 23), local(2026, 9, 23, 0))).toBe(false);
});

describe('cacheHitRate', () => {
  test('reads over everything that could have been a miss', () => {
    expect(cacheHitRate({ input: 10, cacheRead: 30, cacheWrite: 10 })).toEqual(0.6);
    expect(cacheHitRate({ input: 0, cacheRead: 0, cacheWrite: 0 })).toBeNull();
    expect(cacheHitRate({ input: 5, cacheRead: 0, cacheWrite: 0 })).toBe(0);
  });
});

describe('averagePer', () => {
  test('divides only when there is something to divide by', () => {
    expect(averagePer(10, 4)).toEqual(2.5);
    expect(averagePer(10, 0)).toBeNull();
  });
});

describe('toolSuccessRate', () => {
  test('succeeded over completed calls, unfinished excluded', () => {
    expect(toolSuccessRate({ succeeded: 3, failed: 1 })).toEqual(0.75);
    expect(toolSuccessRate({ succeeded: 0, failed: 0 })).toBeNull();
  });
});

describe('costPerMillionTokens', () => {
  test('scales spend to a million tokens', () => {
    expect(costPerMillionTokens(2, 1_000_000)).toEqual(2);
    expect(costPerMillionTokens(1, 250_000)).toEqual(4);
    expect(costPerMillionTokens(3, 0)).toBeNull();
  });
});

describe('reasoningShare', () => {
  test('reasoning as a share of output, which already includes it', () => {
    expect(reasoningShare({ output: 40, reasoning: 10 })).toEqual(0.25);
    expect(reasoningShare({ output: 10, reasoning: 10 })).toEqual(1);
    expect(reasoningShare({ output: 0, reasoning: 0 })).toBeNull();
    expect(reasoningShare({ output: 40, reasoning: null })).toBeNull();
  });
});

describe('tokenSegments', () => {
  test('fixed order with output taken as reported, since it already includes reasoning', () => {
    const tokens = { input: 10, output: 5, reasoning: 3, cacheRead: 30, cacheWrite: 5, total: 50 };
    const segments = tokenSegments(tokens);
    expect(segments).toEqual([
      { key: 'input', value: 10 },
      { key: 'output', value: 5 },
      { key: 'cacheRead', value: 30 },
      { key: 'cacheWrite', value: 5 },
    ]);
    expect(segments.reduce((sum, segment) => sum + segment.value, 0)).toBe(tokens.total);
    expect(tokenSegments({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 }).map((segment) => segment.key)).toEqual([
      'input',
      'output',
      'cacheRead',
      'cacheWrite',
    ]);
  });
  test('unknown reasoning does not fabricate output tokens', () => {
    expect(tokenSegments({ input: 1, output: 2, reasoning: null, cacheRead: 0, cacheWrite: 0, total: 3 })[1].value).toBe(2);
  });
});

describe('calendar spending', () => {
  const now = new Date(2026, 11, 20);
  test('custom end is inclusive in local time across DST and zero days stay between data points', () => {
    const zone = process.env.TZ;
    try {
      process.env.TZ = 'America/Los_Angeles';
      const range = rangeWindow({ start: '2026-03-08', end: '2026-03-08' }, now);
      expect(range).toEqual({ from: Date.UTC(2026, 2, 8, 8), to: Date.UTC(2026, 2, 9, 7) });
      expect(rangeWindow({ start: '2026-11-01', end: '2026-11-01' }, now)).toEqual({
        from: Date.UTC(2026, 10, 1, 7), to: Date.UTC(2026, 10, 2, 8),
      });
      process.env.TZ = 'Asia/Shanghai';
      const days = rangeWindow({ start: '2026-12-14', end: '2026-12-15' }, now);
      expect(days).toEqual({ from: Date.UTC(2026, 11, 13, 16), to: Date.UTC(2026, 11, 15, 16) });
      expect(dailyTokenSeries({
        range: { from: Date.UTC(2026, 11, 13, 16), to: days.to },
        dailyTokens: [{ date: '2026-12-14', total: 20 }],
      })).toEqual([{ date: '2026-12-14', total: 20 }, { date: '2026-12-15', total: 0 }]);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
  test('rejects incomplete dates, invalid dates, inverted ranges and dates after today', () => {
    for (const start of ['', '2026-02-30', '2026-05-30']) {
      expect(() => rangeWindow({ start, end: '2026-05-29' }, now)).toThrow();
    }
    expect(() => rangeWindow({ start: '2026-12-12', end: '2026-12-21' }, now)).toThrow();
    const boundary = new Date(2026, 11, 20);
    expect(rangeWindow('1d', boundary)).toEqual({ from: boundary.getTime(), to: boundary.getTime() + 1 });
  });
  test('does not infer an unknown value or manufacture daily zeros from legacy totals', () => {
    const range = { from: local(2026, 1, 1), to: local(2026, 5, 1) };
    expect(dailyTokenSeries({ range })).toEqual([]);
    const days = dailyTokenSeries({ range, dailyTokens: [{ date: '2026-01-02', total: null }] });
    expect(days).toHaveLength(120);
    expect(days[0]).toEqual({ date: '2026-01-01', total: 0 });
    expect(days[1]).toEqual({ date: '2026-01-02', total: null });
    expect(days.at(-1)?.date).toBe('2026-04-30');
    expect(isEmptyReport({ prompts: 0, steps: 0, tokens: { total: 3, input: 2, output: 1, cacheRead: 0, cacheWrite: 0, reasoning: null } })).toBe(false);
  });
});
