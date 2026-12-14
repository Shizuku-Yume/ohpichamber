import type React from 'react';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { SETTINGS_SPACE_CHECKBOX_CLASS, SettingsSection } from '@/components/sections/shared/SettingsSection';
import type { TunnelMode } from './tunnelRuntime';
import type { useTunnelSessionDisplay } from './useTunnelSessionDisplay';

const BADGE_TONE_CLASSES = {
  warning: {
    badge: 'border-[var(--status-warning-border)] bg-[var(--status-warning-background)] text-[var(--status-warning)]',
    dot: 'text-[var(--status-warning)]',
  },
  info: {
    badge: 'border-[var(--status-info-border)] bg-[var(--status-info-background)] text-[var(--status-info)]',
    dot: 'text-[var(--status-info)]',
  },
  success: {
    badge: 'border-[var(--status-success-border)] bg-[var(--status-success-background)] text-[var(--status-success)]',
    dot: 'text-[var(--status-success)]',
  },
};

const SESSION_BADGES = {
  quick: { labelKey: 'settings.ohpichamber.tunnel.badge.quick', tone: 'warning' },
  'managed-remote': { labelKey: 'settings.ohpichamber.tunnel.badge.remote', tone: 'info' },
  'managed-local': { labelKey: 'settings.ohpichamber.tunnel.badge.local', tone: 'success' },
  serve: { labelKey: 'settings.ohpichamber.tunnel.badge.serve', tone: 'success' },
  funnel: { labelKey: 'settings.ohpichamber.tunnel.badge.funnel', tone: 'warning' },
} as const satisfies Record<TunnelMode, { labelKey: string; tone: keyof typeof BADGE_TONE_CLASSES }>;

export const TunnelSessionHistory: React.FC<{
  records: ReturnType<typeof useTunnelSessionDisplay>['renderedSessionRecords'];
}> = ({ records }) => {
  const { t } = useI18n();
  if (records.length === 0) return null;

  return (
    <SettingsSection title={t('settings.ohpichamber.tunnel.section.redeemedAccessLinks')} contentClassName={SETTINGS_SPACE_CHECKBOX_CLASS}>
      {records.map((record) => {
        const badge = SESSION_BADGES[record.mode];
        const modeBadgeClass = BADGE_TONE_CLASSES[badge.tone].badge;
        const statusDotClass = record.isActive ? BADGE_TONE_CLASSES[badge.tone].dot : 'text-muted-foreground/50';
        const modeLabel = t(badge.labelKey);

        return (
          <div
            key={record.sessionId}
            className="flex flex-wrap items-center gap-x-2 gap-y-1 oc-tile rounded-md px-3 py-2"
          >
            <Icon name="checkbox-blank-circle-fill" className={cn('size-2.5 shrink-0', statusDotClass)} />
            <span className={cn('rounded-full px-2 py-0.5 text-[0.625rem] font-medium', modeBadgeClass)}>
              {modeLabel}
            </span>
            <span className="typography-meta text-muted-foreground">
              {t('settings.ohpichamber.tunnel.session.redeemedAt', { time: record.createdAt })}
            </span>
            <span className="typography-meta text-foreground">
              {record.isActive
                ? t('settings.ohpichamber.tunnel.session.expiresIn', { remaining: record.remainingTextForSession })
                : (record.inactiveLabel === t('settings.ohpichamber.tunnel.state.inactive')
                  ? t('settings.ohpichamber.tunnel.state.inactive')
                  : t('settings.ohpichamber.tunnel.session.inactiveWithReason', { reason: record.inactiveLabel }))}
            </span>
          </div>
        );
      })}
    </SettingsSection>
  );
};
