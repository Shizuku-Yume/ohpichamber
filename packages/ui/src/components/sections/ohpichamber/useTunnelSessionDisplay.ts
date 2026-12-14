import React from 'react';
import { useI18n } from '@/lib/i18n';
import { formatTimeForPreference } from '@/lib/timeFormat';
import { useUIStore, type TimeFormatPreference } from '@/stores/useUIStore';
import { useDurationTickerNow } from '@/hooks/useDurationTicker';
import { toUiTunnelMode, type TunnelSessionRecord } from './tunnelRuntime';

const formatRemaining = (remainingMs: number): string => {
  const safeMs = Math.max(0, remainingMs);
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
};

const formatAbsoluteTime = (timestamp: number, timeFormatPreference: TimeFormatPreference): string => {
  return formatTimeForPreference(timestamp, timeFormatPreference, { hour: '2-digit', precision: 'second' });
};

export const useTunnelSessionDisplay = (sessionRecords: TunnelSessionRecord[], bootstrapExpiresAt: number | null | undefined) => {
  const { t } = useI18n();
  const timeFormatPreference = useUIStore((state) => state.timeFormatPreference);
  const nowTs = useDurationTickerNow(Boolean(bootstrapExpiresAt) || sessionRecords.length > 0);
  const renderedSessionRecords = React.useMemo(() => {
    return sessionRecords.map((record) => {
      const isExpired = record.expiresAt <= nowTs;
      const isActive = record.status === 'active' && !isExpired;
      const remainingTextForSession = isActive
        ? formatRemaining(record.expiresAt - nowTs)
        : (record.inactiveReason === 'expired' || isExpired ? 'expired' : 'inactive');
      const inactiveLabel = remainingTextForSession === 'expired'
        ? t('settings.ohpichamber.tunnel.state.expired')
        : (record.inactiveReason === 'tunnel-revoked'
          ? t('settings.ohpichamber.tunnel.state.revoked')
          : t('settings.ohpichamber.tunnel.state.inactive'));

      const mode = toUiTunnelMode(record.mode);
      return {
        sessionId: record.sessionId,
        createdAt: formatAbsoluteTime(record.createdAt, timeFormatPreference),
        isActive,
        mode,
        remainingTextForSession,
        inactiveLabel,
      };
    });
  }, [nowTs, sessionRecords, t, timeFormatPreference]);
  const bootstrapRemainingText = bootstrapExpiresAt && bootstrapExpiresAt > nowTs
    ? formatRemaining(bootstrapExpiresAt - nowTs)
    : t('settings.ohpichamber.tunnel.state.expired');

  return { nowTs, bootstrapRemainingText, renderedSessionRecords };
};
