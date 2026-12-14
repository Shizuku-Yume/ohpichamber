import React from 'react';

import type { UsageStats } from '@ohpichamber/agent-contract';
import { useI18n } from '@/lib/i18n';
import { dailyTokenSeries } from './usageStatsModel';

interface Formats {
  integer: Intl.NumberFormat;
  compact: Intl.NumberFormat;
  day: Intl.DateTimeFormat;
}

function plot(stats: UsageStats) {
  const days = dailyTokenSeries(stats);
  const peak = days.reduce((max, day) => Math.max(max, day.total ?? 0), 0);
  const x = (index: number) => days.length === 1 ? 50 : index * 100 / (days.length - 1);
  const y = (total: number) => 97 - (total / Math.max(1, peak)) * 94;
  const path = days.map(({ total }, i) => {
    if (total === null) return '';
    const start = days[i - 1]?.total == null;
    const isolated = start && days[i + 1]?.total == null;
    return (start ? 'M' : 'L') + x(i) + ',' + y(total) + (isolated ? 'h0' : '');
  }).join(' ');
  return { days, peak, path, x, y };
}

export function DailyTokenChart({ stats, formats }: { stats: UsageStats; formats: Formats }) {
  const { t } = useI18n();
  const { days, peak, path, x, y } = React.useMemo(() => plot(stats), [stats]);
  const [selected, setSelected] = React.useState<number | null>(null);
  const last = days.length - 1;
  if (last < 0) return null;
  const index = Math.min(selected ?? last, last);
  const day = days[index];
  const title = t('sessions.scheduledTasks.editor.scheduleType.daily') + ' · ' + t('usageStats.metric.tokens');
  const label = (key: string) => formats.day.format(new Date(key));
  const value = label(day.date) + ' · ' + (day.total === null ? '—' : formats.integer.format(day.total));
  const select = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width) setSelected(Math.max(0, Math.min(last, Math.round((event.clientX - rect.left) * last / rect.width))));
  };

  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h2 className="typography-ui-label font-semibold text-foreground">{title}</h2>
        <span className="typography-meta tabular-nums text-muted-foreground">{value}</span>
      </div>
      <div dir="ltr" className="flex items-stretch gap-3 rounded-lg border border-edge bg-[var(--surface-elevated)] p-3 typography-micro text-muted-foreground">
        <div className="flex h-28 flex-col justify-between text-end tabular-nums">
          <span>{formats.compact.format(peak)}</span>
          <span>0</span>
        </div>
        <div className="min-w-0 flex-1">
          <div
            role="slider" tabIndex={0} aria-label={title} aria-valuemin={0} aria-valuemax={last}
            aria-valuenow={index} aria-valuetext={value} onPointerDown={select} onPointerMove={select}
            className="relative h-28 touch-pan-y rounded-sm border-b border-edge focus-visible:ring-2 focus-visible:ring-[var(--interactive-focus-ring)]"
            onKeyDown={(event) => {
              const next = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? index - 1
                : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? index + 1
                  : event.key === 'Home' ? 0 : event.key === 'End' ? last : null;
              if (next === null) return;
              event.preventDefault();
              setSelected(Math.max(0, Math.min(next, last)));
            }}
          >
            <svg aria-hidden="true" className="h-full w-full overflow-visible text-chart-2" preserveAspectRatio="none" viewBox="0 0 100 100">
              <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </svg>
            <div className="pointer-events-none absolute inset-y-0 border-l border-dashed border-muted-foreground" style={{ left: x(index) + '%' }} />
            {day.total !== null ? (
              <div className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-2" style={{ left: x(index) + '%', top: y(day.total) + '%' }} />
            ) : null}
          </div>
          <div className="mt-1.5 flex flex-wrap justify-between gap-1">
            <span>{label(days[0].date)}</span>
            {last > 0 ? <span>{label(days[last].date)}</span> : null}
          </div>
        </div>
      </div>
    </section>
  );
}
