import { problemMessage } from '@/lib/problemMessage';
import React from 'react';
import { toast } from '@/components/ui';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { updateDesktopSettings } from '@/lib/persistence';
import { useI18n } from '@/lib/i18n';
import { SETTINGS_WIDTH_SELECT_CLASS, SettingsFieldRow, SettingsSection } from '@/components/sections/shared/SettingsSection';
import type { useTunnelStatus } from './useTunnelStatus';

type TtlOption = { value: string; label: string; ms: number | null };
const BOOTSTRAP_TTL_OPTIONS: TtlOption[] = [
  { value: '1800000', label: '30m', ms: 30 * 60 * 1000 },
  { value: '180000', label: '3m', ms: 3 * 60 * 1000 },
  { value: '7200000', label: '2h', ms: 2 * 60 * 60 * 1000 },
  { value: '28800000', label: '8h', ms: 8 * 60 * 60 * 1000 },
  { value: '86400000', label: '24h', ms: 24 * 60 * 60 * 1000 },
];

const SESSION_TTL_OPTIONS: TtlOption[] = [
  { value: '3600000', label: '1h', ms: 60 * 60 * 1000 },
  { value: '28800000', label: '8h', ms: 8 * 60 * 60 * 1000 },
  { value: '43200000', label: '12h', ms: 12 * 60 * 60 * 1000 },
  { value: '86400000', label: '24h', ms: 24 * 60 * 60 * 1000 },
  { value: '604800000', label: '1w', ms: 7 * 24 * 60 * 60 * 1000 },
  { value: '2592000000', label: '30d', ms: 30 * 24 * 60 * 60 * 1000 },
];

const ttlOptionValue = (options: TtlOption[], ttlMs: number | null, fallback: string) => {
  const matched = options.find((entry) => entry.ms === ttlMs);
  return matched?.value || fallback;
};

const ttlOptionLabel = (options: TtlOption[], ttlMs: number | null, fallback: string) => {
  const value = ttlOptionValue(options, ttlMs, fallback);
  return options.find((entry) => entry.value === value)?.label || value;
};

type LifetimeProps = Pick<ReturnType<typeof useTunnelStatus>,
  'bootstrapTtlMs' | 'setBootstrapTtlMs' | 'sessionTtlMs' | 'setSessionTtlMs'
> & { controlsBusy: boolean };

export const TunnelLifetime: React.FC<LifetimeProps> = ({
  bootstrapTtlMs, setBootstrapTtlMs, sessionTtlMs, setSessionTtlMs, controlsBusy,
}) => {
  const { t } = useI18n();
  const [isSavingTtl, setIsSavingTtl] = React.useState(false);

  const saveTtlSettings = React.useCallback(async (nextBootstrapTtlMs: number | null, nextSessionTtlMs: number) => {
    setIsSavingTtl(true);
    try {
      const result = await updateDesktopSettings({
        tunnelBootstrapTtlMs: nextBootstrapTtlMs,
        tunnelSessionTtlMs: nextSessionTtlMs,
      });
      if (!result.ok) {
        toast.error(t('settings.ohpichamber.tunnel.toast.saveTtlFailed'));
        return;
      }
      setBootstrapTtlMs(nextBootstrapTtlMs);
      setSessionTtlMs(nextSessionTtlMs);
    } catch (error) {
      toast.error(problemMessage(error, t('settings.ohpichamber.tunnel.toast.saveTtlFailed')));
    } finally {
      setIsSavingTtl(false);
    }
  }, [setBootstrapTtlMs, setSessionTtlMs, t]);

  const handleBootstrapTtlChange = React.useCallback(async (value: string) => {
    const option = BOOTSTRAP_TTL_OPTIONS.find((entry) => entry.value === value);
    if (!option) {
      return;
    }
    await saveTtlSettings(option.ms, sessionTtlMs);
  }, [saveTtlSettings, sessionTtlMs]);

  const handleSessionTtlChange = React.useCallback(async (value: string) => {
    const option = SESSION_TTL_OPTIONS.find((entry) => entry.value === value);
    if (!option || option.ms === null) {
      return;
    }
    await saveTtlSettings(bootstrapTtlMs, option.ms);
  }, [bootstrapTtlMs, saveTtlSettings]);

  return (
    <SettingsSection title={t('settings.layout.tunnel.section.lifetime')} settingsItem="tunnel.ttl">
      <SettingsFieldRow label={t('settings.ohpichamber.tunnel.field.connectLinkTtl')}>
        <Select
          value={ttlOptionValue(BOOTSTRAP_TTL_OPTIONS, bootstrapTtlMs, '1800000')}
          onValueChange={(value) => {
            void handleBootstrapTtlChange(value);
          }}
          disabled={isSavingTtl || controlsBusy}
        >
          <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS}>
            <SelectValue className="truncate">
              {ttlOptionLabel(BOOTSTRAP_TTL_OPTIONS, bootstrapTtlMs, '1800000')}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {BOOTSTRAP_TTL_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsFieldRow>
      <SettingsFieldRow label={t('settings.ohpichamber.tunnel.field.tunnelSessionTtl')}>
        <Select
          value={ttlOptionValue(SESSION_TTL_OPTIONS, sessionTtlMs, '28800000')}
          onValueChange={(value) => {
            void handleSessionTtlChange(value);
          }}
          disabled={isSavingTtl || controlsBusy}
        >
          <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS}>
            <SelectValue className="truncate">
              {ttlOptionLabel(SESSION_TTL_OPTIONS, sessionTtlMs, '28800000')}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {SESSION_TTL_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsFieldRow>
    </SettingsSection>
  );
};
