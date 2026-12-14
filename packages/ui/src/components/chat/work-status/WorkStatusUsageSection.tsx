import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/lib/i18n';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { preloadProviderLogos } from '@/hooks/useProviderLogo';
import { formatQuotaResetLabel, formatQuotaWindowValueLabel } from '@/lib/quota';
import { compactQuotaValueLabel, formatQuotaResetShort } from '@/lib/quota/utils';
import { useQuotaAutoRefresh, useQuotaStore } from '@/stores/useQuotaStore';
import { useUIStore } from '@/stores/useUIStore';
import { UsageResetTime } from '@/components/usage/UsageProviderCards';
import { useUsageProviderGroups, type UsageProviderGroup } from '@/components/usage/usageGroups';
import { UsageGiftResetButton } from '@/components/usage/UsageGiftResetButton';
import { useConfigStore } from '@/stores/useConfigStore';
import { pickUsageHeadline } from './usageHeadline';
import { WorkStatusRow, WorkStatusCollapsibleSection, WorkStatusValue } from './WorkStatusPrimitives';
import { useReportWorkStatusPresence } from './presenceContext';
import type { UsageWindow } from '@/types';

/**
 * Provider rate limits.
 *
 * The mobile popover renders these as filled cards; that language does not
 * survive here — the fills and their padding fight the panel's flat rows and
 * cost roughly twice the height. Only the data is shared
 * (`useUsageProviderGroups`); the presentation is the panel's own row
 * vocabulary, with each provider as a quiet sub-heading.
 *
 * Sits above Subagents and MCP: a spent quota stops the work outright, so it
 * belongs with the readouts that hold for the whole session rather than with
 * whatever happens to be running.
 */

const windowTone = (window: UsageWindow): 'default' | 'warning' | 'error' => {
  const used = window.usedPercent;
  if (typeof used !== 'number' || !Number.isFinite(used)) return 'default';
  if (used >= 80) return 'error';
  if (used >= 50) return 'warning';
  return 'default';
};

const ProviderRows: React.FC<React.PropsWithChildren<{ group: UsageProviderGroup }>> = ({ group, children }) => {
  const id = `usage:provider:${group.providerId}`;
  const expanded = useUIStore((state) => state.workStatusExpandedSections[id]) ?? true;
  const setExpanded = useUIStore((state) => state.setWorkStatusSectionExpanded);
  const hasRows = group.rows.length > 0;
  return (
    <>
      <WorkStatusRow
        leading={<ProviderLogo providerId={group.providerId} className="size-3.5 shrink-0" />}
        label={!hasRows && group.status ? (
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate font-semibold text-foreground">{group.providerName}</span>
            <span dir="auto" className="ms-auto max-w-[calc(100%-2rem)] shrink-0 truncate">{group.status}</span>
          </span>
        ) : (
          <span className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 font-semibold text-foreground">{group.providerName}</span>
            {group.accountLabel ? (
              <span className="min-w-0 truncate" title={group.accountLabel}>{group.accountLabel}</span>
            ) : null}
          </span>
        )}
        tooltip={!hasRows && group.status ? group.status : undefined}
        onClick={hasRows ? () => setExpanded(id, !expanded) : undefined}
        expanded={hasRows ? expanded : undefined}
        value={hasRows ? <Icon name="arrow-right-s" className={cn('size-3.5', expanded && 'rotate-90')} /> : undefined}
      />
      {hasRows && expanded ? children : null}
    </>
  );
};

export const WorkStatusUsageSection: React.FC<{ visible?: boolean }> = ({ visible = true }) => {
  const { t } = useI18n();
  const groups = useUsageProviderGroups();
  const displayMode = useQuotaStore((state) => state.displayMode);
  const isLoading = useQuotaStore((state) => state.isLoading);
  const quotaPhase = useQuotaStore((state) => state.phase);
  const dropdownProviderIds = useQuotaStore((state) => state.dropdownProviderIds);
  const fetchQuotas = useQuotaStore((state) => state.fetchQuotas);
  const timeFormatPreference = useUIStore((state) => state.timeFormatPreference);
  const currentProviderId = useConfigStore((state) => state.currentProviderId);

  // Bootstrap once to discover providers. Confirmed absence renders no readout
  // and creates no ongoing refresh demand; credential changes invalidate it.
  // Demand exists while rows are shown, or while the first read has not
  // answered; a read that failed is not demand, so it is not retried forever.
  useQuotaAutoRefresh(visible && (groups.length > 0 || quotaPhase === 'unknown'));

  React.useEffect(() => {
    if (groups.length === 0) return;
    preloadProviderLogos(groups.map((group) => group.providerId));
  }, [groups]);

  useReportWorkStatusPresence('usage', groups.length > 0 || quotaPhase === 'unknown' || quotaPhase === 'error');

  // Unread is not "nothing configured": say so rather than showing no readout.
  // A plain line, not a section, so the panel does not claim an empty provider
  // list and no icon/sprite work happens for a row that never had data.
  if (groups.length === 0) {
    if (quotaPhase === 'unknown') {
      return <p className="typography-meta text-muted-foreground">{t('settings.usage.state.unknown')}</p>;
    }
    if (quotaPhase === 'error') {
      return <p className="typography-meta text-status-error">{t('settings.usage.state.error')}</p>;
    }
    return null;
  }

  const modeLabel = displayMode === 'remaining'
    ? t('header.services.remaining')
    : t('header.services.used');

  // Collapsed, the section shows the tightest quota of the provider the
  // composer is pointed at — the number that decides whether the next turn
  // lands. With no match it falls back to the display-mode label rather than
  // showing some other provider's quota as if it were the active one.
  const headline = pickUsageHeadline(groups, currentProviderId);
  const headlineMetric = headline
    ? formatQuotaWindowValueLabel(
      headline.row.window,
      displayMode === 'remaining' ? headline.row.window.remainingPercent : headline.row.window.usedPercent,
      t,
      displayMode,
    )
    : null;

  return (
    <WorkStatusCollapsibleSection
      id="usage"
      title={t('chat.workStatus.section.usage')}
      icon="timer"
      summary={(
        <span className="flex min-w-0 items-center justify-end gap-1.5">
          {headline && headlineMetric && headlineMetric !== '-' ? (
            <>
              <span className="min-w-0 shrink-[9999] truncate">{headline.row.label}</span>
              <span className="min-w-0 truncate">
                <WorkStatusValue tone={windowTone(headline.row.window)}>{compactQuotaValueLabel(headlineMetric)}</WorkStatusValue>
              </span>
            </>
          ) : modeLabel}
        </span>
      )}
      action={(
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex shrink-0">
              <Button
                size="icon"
                variant="ghost"
                className="size-6 shrink-0 text-muted-foreground aria-disabled:opacity-50 focus-visible:ring-1 focus-visible:ring-[var(--interactive-focus-ring)]"
                onClick={() => { if (!isLoading) void fetchQuotas(dropdownProviderIds); }}
                aria-label={t('settings.usage.sidebar.actions.refreshAria')}
                aria-disabled={isLoading}
              >
                <Icon name="refresh" className={cn('size-3.5', isLoading && 'animate-spin')} />
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6}>{t('settings.usage.sidebar.actions.refreshTitle')}</TooltipContent>
        </Tooltip>
      )}
    >
      {groups.map((group) => (
        <ProviderRows key={group.providerId} group={group}>
          {group.rows.map((row) => {
            const displayPercent = displayMode === 'remaining'
              ? row.window.remainingPercent
              : row.window.usedPercent;
            const metricLabel = formatQuotaWindowValueLabel(row.window, displayPercent, t, displayMode);
            const shownMetric = compactQuotaValueLabel(metricLabel);
            const resetFallback = row.window.resetAfterFormatted ?? row.window.resetAtFormatted;
            const { providerId } = group;
            const { resetAt } = row.window;
            const resetLabel = formatQuotaResetShort(resetAt, resetFallback, timeFormatPreference, { providerId });
            const resetFull = formatQuotaResetLabel(resetAt, resetFallback, timeFormatPreference, providerId);
            const rowLabel = row.subtitle ? `${row.subtitle} · ${row.label}` : row.label;
            const tooltipLines = [
              shownMetric !== metricLabel ? `${rowLabel}: ${metricLabel}` : null,
              resetFull && resetFull !== resetLabel ? resetFull : null,
            ].filter((line): line is string => line !== null);
            return (
              <WorkStatusRow
                key={`${group.providerId}-${row.key}`}
                label={(
                  <span className="inline-flex min-w-0 items-baseline gap-1.5">
                    <span className="truncate">
                      {row.subtitle ? `${row.subtitle} · ${row.label}` : row.label}
                    </span>
                    {resetLabel ? (
                      <UsageResetTime window={row.window} providerId={providerId} timeFormatPreference={timeFormatPreference} compact />
                    ) : null}
                  </span>
                )}
                value={metricLabel === '-' ? undefined : (
                  <span className="inline-flex items-center gap-1">
                    <UsageGiftResetButton window={row.window} providerId={group.providerId} />
                    <WorkStatusValue tone={windowTone(row.window)}>{shownMetric}</WorkStatusValue>
                  </span>
                )}
                tooltip={tooltipLines.length > 0 ? tooltipLines.join('\n') : undefined}
              />
            );
          })}
        </ProviderRows>
      ))}
    </WorkStatusCollapsibleSection>
  );
};
