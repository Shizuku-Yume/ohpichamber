import type React from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useWaitingBlink } from '@/hooks/useDurationTicker';
import type { useTunnelStatus } from './useTunnelStatus';
import type { ManagedRemoteTunnelPreset } from './tunnelRuntime';
import { openExternalUrl } from '@/lib/url';
import {
  SettingsChipGroup, SettingsFieldRow, SettingsSection, SETTINGS_CALLOUT_TITLE_CLASS,
  SETTINGS_HELPER_CLASS, SETTINGS_WIDTH_SELECT_CLASS, SETTINGS_SPACE_ROW_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { SETTINGS_LINK_CLASS } from '@/components/sections/shared/SettingsInlineLink';
import type { useTunnelPreferences } from './useTunnelPreferences';

const MANAGED_REMOTE_TUNNEL_DOC_URL = 'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/';
const MANAGED_LOCAL_TUNNEL_DOC_URL = 'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/';

const getProviderLabel = (provider: string): string => {
  if (provider === 'cloudflare') {
    return 'Cloudflare';
  }
  if (provider === 'ngrok') {
    return 'Ngrok';
  }
  if (provider === 'tailscale') {
    return 'Tailscale';
  }
  return provider;
};

const ProviderOptionLabel: React.FC<{ provider: string }> = ({ provider }) => {
  const label = getProviderLabel(provider);
  const isCloudflare = provider === 'cloudflare';
  const isNgrok = provider === 'ngrok';

  return (
    <span className="flex items-center gap-2">
      <Icon name="cloud" className={cn('size-4 shrink-0', isCloudflare || isNgrok ? 'text-[var(--status-warning)]' : 'text-muted-foreground')} />
      <span>{label}</span>
    </span>
  );
};

type ProviderFieldsProps = React.PropsWithChildren<ReturnType<typeof useTunnelPreferences>['providerFields']>;

export const TunnelProviderFields: React.FC<ProviderFieldsProps> = ({
  state, providerError, refreshError, retryRefresh, refreshTunnelDependencyCheck, dependency, installCommand,
  checkingProvider, tunnelProvider, providerCapabilities, tunnelMode, tunnelModeOptions, providerSupportsManagedModes,
  httpsPortOptions, selectedHttpsPort, controlsBusy, handleProviderChange, handleModeChange, onPortChange, children,
}) => {
  const { t } = useI18n();
  return (
    <SettingsSection
      title={t('settings.layout.tunnel.section.setup')}
      info={(
        <div className="space-y-1">
          <p>{t('settings.ohpichamber.tunnel.description')}</p>
          <p>{t('settings.ohpichamber.tunnel.note.serverSideEnforced')}</p>
          <p>{t('settings.ohpichamber.tunnel.note.connectLinksOneTime')}</p>
        </div>
      )}
      contentClassName={SETTINGS_SPACE_ROW_CLASS}
    >
      {(providerError || refreshError) && (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <span className="typography-meta text-[var(--status-error)]">
            {providerError ? t(providerError) : refreshError && t(refreshError)}
          </span>
          <Button size="xs" variant="outline" onClick={() => {
            if (providerError) void refreshTunnelDependencyCheck(tunnelProvider);
            else retryRefresh();
          }}>
            {t('settings.ohpichamber.tunnel.actions.retry')}
          </Button>
        </div>
      )}
      {state === 'not-available' && (
        <div className="flex items-start gap-2 rounded-lg bg-[var(--status-warning)]/10 p-3">
          <Icon name="error-warning" className="mt-0.5 size-4 shrink-0 text-[var(--status-warning)]" />
          <div className="min-w-0 space-y-1">
            <p className={SETTINGS_CALLOUT_TITLE_CLASS}>
              {t('settings.ohpichamber.tunnel.notAvailable.dependencyNotFound', { dependency })}
            </p>
            <p className="typography-meta text-muted-foreground">{t('settings.ohpichamber.tunnel.notAvailable.installHint')}</p>
            <code className="typography-code block rounded bg-muted/50 px-2 py-1 text-xs text-foreground">
              {installCommand}
            </code>
            <Button size="xs" variant="outline" onClick={() => void refreshTunnelDependencyCheck(tunnelProvider)} disabled={checkingProvider}>
              {t('settings.ohpichamber.tunnel.actions.retry')}
            </Button>
          </div>
        </div>
      )}

      <div>
        <SettingsFieldRow label={t('settings.ohpichamber.tunnel.field.provider')} settingsItem="tunnel.provider">
          <Select
            value={tunnelProvider}
            onValueChange={(value) => {
              void handleProviderChange(value);
            }}
            disabled={controlsBusy}
          >
            <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS}>
              <SelectValue placeholder={t('settings.ohpichamber.tunnel.field.providerPlaceholder')}>
                {getProviderLabel(tunnelProvider)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {providerCapabilities.length > 0
                ? providerCapabilities.map((capability) => (
                  <SelectItem key={capability.provider} value={capability.provider}>
                    <ProviderOptionLabel provider={capability.provider} />
                  </SelectItem>
                ))
                : (
                  <SelectItem value="cloudflare">
                    <ProviderOptionLabel provider="cloudflare" />
                  </SelectItem>
                )}
            </SelectContent>
          </Select>
        </SettingsFieldRow>

        <SettingsFieldRow label={t('settings.ohpichamber.tunnel.field.tunnelType')} settingsItem="tunnel.type">
          <SettingsChipGroup
            value={tunnelMode}
            aria-label={t('settings.ohpichamber.tunnel.field.tunnelType')}
            onChange={(mode) => {
              void handleModeChange(mode);
            }}
            options={tunnelModeOptions.map((option) => ({
              value: option.value,
              label: t(option.labelKey),
              tooltip: t(option.tooltipKey),
              disabled: controlsBusy,
            }))}
          />
        </SettingsFieldRow>

        {httpsPortOptions && selectedHttpsPort !== null && (
          <SettingsFieldRow
            label={t('settings.ohpichamber.tunnel.field.httpsPort')}
            info={t('settings.ohpichamber.tunnel.field.httpsPortInfo')}
          >
            <Select
              value={String(selectedHttpsPort)}
              onValueChange={(value) => {
                void onPortChange(Number(value));
              }}
              disabled={controlsBusy}
            >
              <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS}>
                <SelectValue>{selectedHttpsPort}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {httpsPortOptions.map((port) => (
                  <SelectItem key={port} value={String(port)}>{port}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsFieldRow>
        )}
      </div>

      {tunnelMode === 'funnel' && (
        <div className="flex items-start gap-2 rounded-lg bg-[var(--status-warning)]/10 p-3">
          <Icon name="error-warning" className="mt-0.5 size-4 shrink-0 text-[var(--status-warning)]" />
          <p className="typography-meta text-[var(--status-warning)]">
            {t('settings.ohpichamber.tunnel.warning.funnelPublic')}
          </p>
        </div>
      )}

      {tunnelMode === 'quick' && (
        <div className="flex items-start gap-2 rounded-lg bg-[var(--status-warning)]/10 p-3">
          <Icon name="error-warning" className="mt-0.5 size-4 shrink-0 text-[var(--status-warning)]" />
          <div className="space-y-1">
            <p className="typography-meta text-[var(--status-warning)]">
              {t('settings.ohpichamber.tunnel.option.mode.quick.tooltip')}
            </p>
            {providerSupportsManagedModes && (
              <p className="typography-meta text-[var(--status-warning)]">
                {t('settings.ohpichamber.tunnel.warning.quickModeReliability')}
              </p>
            )}
          </div>
        </div>
      )}

      {tunnelMode === 'managed-remote' && (
        <p className={SETTINGS_HELPER_CLASS}>
          {t('settings.ohpichamber.tunnel.note.managedRemoteRequiresDomain')}
          {' '}
          <Button
            variant="link"
            size="xs"
            className={cn('h-auto whitespace-normal text-start font-normal px-0 has-[>svg]:px-0', SETTINGS_LINK_CLASS)}
            onClick={() => {
              void openExternalUrl(MANAGED_REMOTE_TUNNEL_DOC_URL);
            }}
          >
            {t('settings.ohpichamber.tunnel.actions.openManagedRemoteDocs')}
            <Icon name="external-link" className="size-3.5" />
          </Button>
        </p>
      )}

      {tunnelMode === 'managed-local' && (
        <p className={SETTINGS_HELPER_CLASS}>
          {t('settings.ohpichamber.tunnel.note.managedLocalUsesConfig')}
          {' '}
          <Button
            variant="link"
            size="xs"
            className={cn('h-auto whitespace-normal text-start font-normal px-0 has-[>svg]:px-0', SETTINGS_LINK_CLASS)}
            onClick={() => {
              void openExternalUrl(MANAGED_LOCAL_TUNNEL_DOC_URL);
            }}
          >
            {t('settings.ohpichamber.tunnel.actions.openManagedLocalDocs')}
            <Icon name="external-link" className="size-3.5" />
          </Button>
        </p>
      )}

      {children}
    </SettingsSection>
  );
};

export const TunnelReadStatus: React.FC<Pick<ReturnType<typeof useTunnelStatus>, 'readError' | 'retryRead'>> = ({
  readError, retryRead,
}) => {
  const { t } = useI18n();
  const checkingBlink = useWaitingBlink(!readError);
  if (readError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2">
        <span className="typography-meta text-[var(--status-error)]">{t(readError)}</span>
        <Button size="xs" variant="outline" onClick={retryRead}>{t('settings.ohpichamber.tunnel.actions.retry')}</Button>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-center py-12">
      <span className={cn('h-1.5 w-1.5 rounded-full bg-current', checkingBlink)} aria-label={t('settings.ohpichamber.tunnel.state.loading')} />
    </div>
  );
};

export const TunnelSelectionSummary: React.FC<{
  presets: ManagedRemoteTunnelPreset[] | null;
  selectedPresetId: string;
  selectedPresetName: string | undefined;
  onSelect: (id: string) => void;
  controlsBusy: boolean;
  willReplaceActiveTunnel: boolean;
}> = ({ presets, selectedPresetId, selectedPresetName, onSelect, controlsBusy, willReplaceActiveTunnel }) => {
  const { t } = useI18n();
  return (
    <>
      {presets && (
        <SettingsFieldRow label={t('settings.ohpichamber.tunnel.field.managedRemoteTunnelToConnect')}>
          <Select
            value={selectedPresetId || (presets[0]?.id ?? '')}
            onValueChange={onSelect}
            disabled={controlsBusy || presets.length <= 1}
          >
            <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS}>
              <SelectValue placeholder={t('settings.ohpichamber.tunnel.field.selectSavedTunnelPlaceholder')}>
                {selectedPresetName}
              </SelectValue>
            </SelectTrigger>
            <SelectContent fitContent>
              {presets.map((preset) => (
                <SelectItem key={preset.id} value={preset.id}>{preset.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsFieldRow>
      )}

      {willReplaceActiveTunnel && (
        <div className="flex items-start gap-2 rounded-lg bg-[var(--status-warning-background)] p-3">
          <Icon name="error-warning" className="mt-0.5 size-4 shrink-0 text-[var(--status-warning)]" />
          <p className="typography-meta text-[var(--status-warning)]">
            {t('settings.ohpichamber.tunnel.warning.replacesActiveTunnel')}
          </p>
        </div>
      )}
    </>
  );
};
