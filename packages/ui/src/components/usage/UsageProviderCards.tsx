import React from 'react';
import { create } from 'zustand';
import { getSafeStorage } from '@/stores/utils/safeStorage';
import { useMinuteTickerNow } from '@/hooks/useDurationTicker';
import { formatQuotaResetShort } from '@/lib/quota/utils';
import { Button } from '@/components/ui/button';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { formatQuotaResetLabel, formatQuotaWindowValueLabel } from '@/lib/quota';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { TimeFormatPreference } from '@/stores/useUIStore';
import type { UsageWindow } from '@/types';
import type { UsageProviderGroup } from './usageGroups';

const RESET_DISPLAY_KEY = 'ohpichamber.usage.resetDisplay';
const useRelativeReset = create<boolean>(() => getSafeStorage().getItem(RESET_DISPLAY_KEY) === 'relative');

const relativeReset = (remaining: number, t: ReturnType<typeof useI18n>['t']): string => {
  if (remaining < 60_000) return t('sessions.scheduledTasks.dialog.relativeTime.inLessThanOneMinute');
  const minutes = Math.floor(remaining / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  let duration: string;
  if (days > 0) {
    duration = t('common.relative.daysAgoCompact', { count: days });
    if (days < 7 && hours % 24) duration += ` ${t('common.relative.hoursAgoCompact', { count: hours % 24 })}`;
  } else if (hours > 0 && minutes % 60) {
    duration = t('common.duration.hoursMinutesCompact', { hours, minutes: minutes % 60 });
  } else {
    duration = hours ? t('common.relative.hoursAgoCompact', { count: hours }) : t('common.relative.minutesAgoCompact', { count: minutes });
  }
  return t('sessions.scheduledTasks.dialog.relativeTime.inDuration', { duration });
};

export const UsageResetTime: React.FC<{
  window: UsageWindow;
  providerId?: string;
  timeFormatPreference: TimeFormatPreference;
  compact?: boolean;
  withLabel?: boolean;
}> = ({ window, providerId, timeFormatPreference, compact, withLabel }) => {
  const { t } = useI18n();
  const relative = useRelativeReset();
  const { resetAt } = window;
  const now = useMinuteTickerNow(relative && Boolean(resetAt));
  const fallback = window.resetAfterFormatted ?? window.resetAtFormatted;
  const absolute = formatQuotaResetLabel(resetAt, fallback, timeFormatPreference, providerId);
  const label = (time: string) => withLabel ? t('settings.usage.card.resetsAt', { time }) : time;
  if (!absolute) return null;
  if (!resetAt || !Number.isFinite(resetAt) || resetAt <= now) return label(absolute);
  const duration = relativeReset(resetAt - now, t);
  const shown = compact ? formatQuotaResetShort(resetAt, fallback, timeFormatPreference, { providerId }) : absolute;
  const other = relative ? absolute : duration;
  return (
    <Button
      variant="link"
      size="xs"
      className="max-w-full justify-start truncate font-normal text-muted-foreground"
      title={`${t('settings.ohpichamber.visual.field.timeFormat')}: ${label(other)}`}
      aria-pressed={relative}
      onClick={() => {
        getSafeStorage().setItem(RESET_DISPLAY_KEY, relative ? 'absolute' : 'relative');
        useRelativeReset.setState(!relative);
      }}
    >
      {label(relative ? duration : shown)}
    </Button>
  );
};

const getWindowValueClass = (window: UsageWindow): string => {
  const usedPercent = window.usedPercent;
  if (typeof usedPercent !== 'number' || !Number.isFinite(usedPercent)) return 'text-foreground';
  if (usedPercent >= 80) return 'text-[var(--status-error)]';
  if (usedPercent >= 50) return 'text-[var(--status-warning)]';
  return 'text-foreground';
};

/**
 * One lightly tinted card per provider, each holding a run of quota windows.
 *
 * Built for narrow columns: labels truncate, values stay pinned right, and
 * nothing relies on horizontal room the container may not have. Shared by the
 * mobile session-metadata popover and the work-status panel.
 */
export const UsageProviderCards: React.FC<{
  groups: UsageProviderGroup[];
  displayMode: 'usage' | 'remaining';
  timeFormatPreference: TimeFormatPreference;
  className?: string;
}> = ({ groups, displayMode, timeFormatPreference, className }) => {
  const { t } = useI18n();
  return (
    <div className={cn('space-y-1.5', className)}>
      {groups.map((group) => (
        <div key={group.providerId} className="min-w-0 rounded-xl bg-foreground/[0.03] p-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <ProviderLogo providerId={group.providerId} className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate typography-ui-label font-medium text-foreground">
              {group.providerName}
            </span>
            {group.planLabel ? (
              <span className="shrink-0 typography-micro capitalize text-muted-foreground">
                {group.planLabel}
              </span>
            ) : null}
            {group.accountLabel ? (
              <span className="min-w-0 truncate typography-micro text-muted-foreground" title={group.accountLabel}>
                {group.accountLabel}
              </span>
            ) : null}
            {group.status && group.rows.length === 0 ? (
              <span className="shrink-0 truncate typography-micro text-muted-foreground">{group.status}</span>
            ) : null}
          </div>

          {group.rows.length > 0 ? (
            <div className="mt-1.5 space-y-1">
              {group.rows.map((row) => {
                const displayPercent = displayMode === 'remaining'
                  ? row.window.remainingPercent
                  : row.window.usedPercent;
                const metricLabel = formatQuotaWindowValueLabel(row.window, displayPercent, t, displayMode);
                return (
                  <div key={row.key} className="flex min-w-0 items-baseline justify-between gap-3">
                    <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                      <span className="shrink-0 truncate typography-ui-label text-muted-foreground">
                        {row.subtitle ? `${row.subtitle} · ${row.label}` : row.label}
                      </span>
                      <UsageResetTime window={row.window} providerId={group.providerId} timeFormatPreference={timeFormatPreference} />
                    </span>
                    <span
                      className={cn(
                        'shrink-0 typography-ui-label font-semibold tabular-nums',
                        getWindowValueClass(row.window),
                      )}
                    >
                      {metricLabel === '-' ? '' : metricLabel}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}

          {group.status && group.rows.length > 0 ? (
            <div className="mt-1.5 typography-micro text-muted-foreground">{group.status}</div>
          ) : null}
        </div>
      ))}
    </div>
  );
};
