import { problemMessage } from '@/lib/problemMessage';
import { HostRequestError, hostProblemDetailString, readHostProblem, readHostError } from '@/lib/hostProblem';
import React from 'react';
import QRCode from 'qrcode';
import { toast } from '@/components/ui';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { openExternalUrl } from '@/lib/url';
import { useUIStore } from '@/stores/useUIStore';
import {
  SettingsSection, SettingsStackedField, SETTINGS_HELPER_CLASS, SETTINGS_SPACE_ROW_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { SettingsInlineLink } from '@/components/sections/shared/SettingsInlineLink';
import { tunnelStart, tunnelErrorKey, toUiTunnelMode, TUNNEL_MODE_OPTIONS } from './tunnelRuntime';
import { ManagedTunnelPresets } from './ManagedTunnelPresets';
import { useTunnelStatus } from './useTunnelStatus';
import { useTunnelPreferences, hasAllowedManagedLocalConfigExtension } from './useTunnelPreferences';
import { useTunnelSessionDisplay } from './useTunnelSessionDisplay';
import { TunnelProviderFields, TunnelReadStatus, TunnelSelectionSummary } from './TunnelProviderFields';
import { ManagedLocalConfig } from './ManagedLocalConfig';
import { TunnelLifetime } from './TunnelLifetime';
import { TunnelSessionHistory } from './TunnelSessionHistory';

export const TunnelSettings: React.FC = () => {
  const { t } = useI18n();
  const status = useTunnelStatus();
  const {
    state, setState, tunnelInfo, setTunnelInfo, activeTunnelMode, setActiveTunnelMode,
    tunnelProvider, tunnelMode, setTunnelMode, managedLocalConfigPath, setManagedLocalConfigPath,
    managedRemoteTunnelPresets, selectedPresetId, setSelectedPresetId, savedTokenPresetIds, setSavedTokenPresetIds,
    sessionRecords, setSessionRecords, localPort, setLocalPort, readError, refreshError, providerError, retryRead, retryRefresh,
  } = status;
  const [qrDataUrl, setQrDataUrl] = React.useState<string | null>(null);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [managedRemoteValidationError, setManagedRemoteValidationError] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);
  const [needsPassword, setNeedsPassword] = React.useState(false);
  const [approvalUrl, setApprovalUrl] = React.useState<string | null>(null);
  const [sessionTokensByPresetId, setSessionTokensByPresetId] = React.useState<Record<string, string>>({});
  const {
    isSavingMode, saveTunnelSettings, managedLocalConfigExtensionError, isManagedLocalConfigPathInvalid,
    selectedPreset, handleSelectPreset, selectedHttpsPort, controlsBusy, providerFields,
    isSelectedModeTunnelReady, willReplaceActiveTunnel,
  } = useTunnelPreferences(status, setErrorMessage, setManagedRemoteValidationError);
  const { nowTs, bootstrapRemainingText, renderedSessionRecords } = useTunnelSessionDisplay(sessionRecords, tunnelInfo?.bootstrapExpiresAt);
  const isConnectLinkLive = React.useMemo(() => {
    if (!tunnelInfo?.connectUrl) {
      return false;
    }
    if (tunnelInfo.bootstrapExpiresAt === null) {
      return true;
    }
    return tunnelInfo.bootstrapExpiresAt > nowTs;
  }, [nowTs, tunnelInfo?.bootstrapExpiresAt, tunnelInfo?.connectUrl]);

  React.useEffect(() => {
    if (!tunnelInfo?.connectUrl) {
      setQrDataUrl(null);
      return;
    }

    let cancelled = false;
    QRCode.toDataURL(tunnelInfo.connectUrl, {
      width: 256,
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' },
    }).then((dataUrl) => {
      if (!cancelled) {
        setQrDataUrl(dataUrl);
      }
    }).catch(() => {
      if (!cancelled) {
        setQrDataUrl(null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [tunnelInfo?.connectUrl]);

  const handleStart = React.useCallback(async () => {
    setErrorMessage(null);
    setApprovalUrl(null);
    setNeedsPassword(false);
    setManagedRemoteValidationError(null);

    if (tunnelMode === 'managed-local' && managedLocalConfigPath && !hasAllowedManagedLocalConfigExtension(managedLocalConfigPath)) {
      setErrorMessage(managedLocalConfigExtensionError);
      toast.error(managedLocalConfigExtensionError);
      return;
    }

    setState('starting');

    try {
      let managedRemoteTunnelHostname = '';
      let managedRemoteTunnelToken = '';

      if (tunnelMode === 'managed-remote') {
        if (!selectedPreset) {
          setState('idle');
          setManagedRemoteValidationError(t('settings.ohpichamber.tunnel.toast.selectOrAddManagedRemoteFirst'));
          toast.error(t('settings.ohpichamber.tunnel.toast.selectOrAddManagedRemoteFirst'));
          return;
        }

        managedRemoteTunnelHostname = selectedPreset.hostname;
        managedRemoteTunnelToken = (sessionTokensByPresetId[selectedPreset.id] || '').trim();

        if (!await saveTunnelSettings({ tunnelMode: 'managed-remote' })) {
          setState('idle');
          return;
        }
      }

      const res = await runtimeFetch('/api/ohpichamber/tunnel/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: tunnelProvider,
          mode: tunnelMode,
          ...(tunnelMode === 'managed-remote' && selectedPreset ? {
            managedRemoteTunnelPresetId: selectedPreset.id,
            managedRemoteTunnelPresetName: selectedPreset.name,
          } : {}),
          ...(tunnelMode === 'managed-remote' && managedRemoteTunnelHostname ? { managedRemoteTunnelHostname } : {}),
          ...(tunnelMode === 'managed-remote' && managedRemoteTunnelToken ? { managedRemoteTunnelToken } : {}),
          ...(tunnelMode === 'managed-local' && managedLocalConfigPath ? { configPath: managedLocalConfigPath } : {}),
          httpsPort: selectedHttpsPort ?? undefined,
        }),
      });
      if (!res.ok) {
        const problem = await readHostProblem(res);
        if (tunnelMode === 'managed-remote' && problem?.detail?.includes('Managed remote tunnel token is required')) {
          setState('idle');
          setManagedRemoteValidationError(t('settings.ohpichamber.tunnel.toast.managedRemoteTokenRequiredBeforeStarting'));
          toast.error(t('settings.ohpichamber.tunnel.toast.addManagedRemoteTokenBeforeStarting'));
          return;
        }
        setState('error');
        const reason = tunnelErrorKey(problem);
        setNeedsPassword(reason === 'settings.ohpichamber.tunnel.state.passwordRequired');
        const message = t(reason ?? 'settings.ohpichamber.tunnel.toast.startFailed');
        setErrorMessage(message);
        setApprovalUrl(hostProblemDetailString(problem, 'approvalUrl') ?? null);
        toast.error(message);
        return;
      }
      const data = tunnelStart.parse(await res.json());

      const startedUrl = typeof data.url === 'string' ? data.url : '';
      if (!startedUrl) {
        setState('error');
        setErrorMessage(t('settings.ohpichamber.tunnel.toast.startedButNoPublicUrl'));
        toast.error(t('settings.ohpichamber.tunnel.toast.startedButNoPublicUrl'));
        return;
      }

      setTunnelInfo({
        url: startedUrl,
        connectUrl: typeof data.connectUrl === 'string' ? data.connectUrl : null,
        bootstrapExpiresAt: typeof data.bootstrapExpiresAt === 'number' ? data.bootstrapExpiresAt : null,
      });
      setActiveTunnelMode(
        data.activeTunnelMode
          ? toUiTunnelMode(data.activeTunnelMode)
          : (data.mode ? toUiTunnelMode(data.mode) : tunnelMode)
      );
      setSessionRecords(Array.isArray(data.activeSessions) ? data.activeSessions : []);
      if (Array.isArray(data.managedRemoteTunnelTokenPresetIds)) {
        setSavedTokenPresetIds(new Set(data.managedRemoteTunnelTokenPresetIds));
      }
      if (typeof data.localPort === 'number') {
        setLocalPort(data.localPort);
      }
      if (typeof data.mode === 'string') {
        setTunnelMode(toUiTunnelMode(data.mode));
      }
      setState('active');
      if (data.replacedTunnel) {
        const revokedBootstrapCount = typeof data.revokedBootstrapCount === 'number' ? data.revokedBootstrapCount : 0;
        const invalidatedSessionCount = typeof data.invalidatedSessionCount === 'number' ? data.invalidatedSessionCount : 0;
        if (revokedBootstrapCount === 1 && invalidatedSessionCount === 1) {
          toast.warning(t('settings.ohpichamber.tunnel.toast.replacedTunnelSingleSingle'));
        } else if (revokedBootstrapCount === 1) {
          toast.warning(t('settings.ohpichamber.tunnel.toast.replacedTunnelSingleManySessions', { invalidatedSessionCount }));
        } else if (invalidatedSessionCount === 1) {
          toast.warning(t('settings.ohpichamber.tunnel.toast.replacedTunnelManyLinksSingleSession', { revokedBootstrapCount }));
        } else {
          toast.warning(t('settings.ohpichamber.tunnel.toast.replacedTunnelManyMany', { revokedBootstrapCount, invalidatedSessionCount }));
        }
      } else {
        toast.success(t('settings.ohpichamber.tunnel.toast.linkReady'));
      }
    } catch (error) {
      const message = problemMessage(error, t('settings.ohpichamber.tunnel.toast.startFailed'));
      setState('error');
      setErrorMessage(message);
      toast.error(message);
    }
  }, [
    managedLocalConfigExtensionError,
    saveTunnelSettings,
    selectedPreset,
    sessionTokensByPresetId,
    t,
    tunnelProvider,
    tunnelMode,
    managedLocalConfigPath,
    selectedHttpsPort,
    setActiveTunnelMode, setLocalPort, setSavedTokenPresetIds, setSessionRecords, setState, setTunnelInfo, setTunnelMode,
  ]);

  const handleStop = React.useCallback(async () => {
    setErrorMessage(null);
    setState('stopping');

    try {
      const response = await runtimeFetch('/api/ohpichamber/tunnel/stop', { method: 'POST' });
      if (!response.ok) throw await readHostError(response);
      setSessionRecords([]);
      retryRefresh();
      setTunnelInfo(null);
      setActiveTunnelMode(null);
      setQrDataUrl(null);
      setState('idle');
      toast.success(t('settings.ohpichamber.tunnel.toast.stopped'));
    } catch (error) {
      setState('active');
      const key = error instanceof HostRequestError ? tunnelErrorKey(error.problem) : null;
      const message = t(key ?? 'settings.ohpichamber.tunnel.toast.stopFailed');
      setErrorMessage(message);
      toast.error(message);
    }
  }, [retryRefresh, setActiveTunnelMode, setSessionRecords, setState, setTunnelInfo, t]);

  const handleCopyUrl = React.useCallback(async () => {
    if (!tunnelInfo?.connectUrl) {
      return;
    }

    try {
      await navigator.clipboard.writeText(tunnelInfo.connectUrl);
      setCopied(true);
      toast.success(t('settings.ohpichamber.tunnel.toast.connectLinkCopied'));
      setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      toast.error(problemMessage(error, t('settings.ohpichamber.tunnel.toast.copyUrlFailed')));
    }
  }, [t, tunnelInfo?.connectUrl]);

  if (readError || state === 'checking') {
    return <TunnelReadStatus readError={readError} retryRead={retryRead} />;
  }

  const modeLabel = t(TUNNEL_MODE_OPTIONS.find((option) => option.value === tunnelMode)?.labelKey ?? 'settings.ohpichamber.tunnel.option.mode.quick.label');

  return (
    <>
      <TunnelProviderFields {...providerFields}>
        {tunnelMode === 'managed-remote' && (
          <div data-settings-item="tunnel.managed-remote" className="oc-tile flex flex-col gap-2 rounded-lg p-3">
            <ManagedTunnelPresets
              managedRemoteTunnelPresets={managedRemoteTunnelPresets}
              selectedPresetId={selectedPresetId}
              setSelectedPresetId={setSelectedPresetId}
              savedTokenPresetIds={savedTokenPresetIds}
              setSavedTokenPresetIds={setSavedTokenPresetIds}
              sessionTokensByPresetId={sessionTokensByPresetId}
              setSessionTokensByPresetId={setSessionTokensByPresetId}
              setManagedRemoteValidationError={setManagedRemoteValidationError}
              handleSelectPreset={handleSelectPreset}
              saveTunnelSettings={saveTunnelSettings}
              suggestedConnectorPort={localPort}
              busy={controlsBusy}
            />
            {!selectedPreset && managedRemoteValidationError && (
              <p className="typography-meta text-[var(--status-error)]">{managedRemoteValidationError}</p>
            )}
          </div>
        )}

        {tunnelMode === 'managed-local' && (
          <ManagedLocalConfig
            managedLocalConfigPath={managedLocalConfigPath}
            setManagedLocalConfigPath={setManagedLocalConfigPath}
            managedLocalConfigExtensionError={managedLocalConfigExtensionError}
            isManagedLocalConfigPathInvalid={isManagedLocalConfigPathInvalid}
            saveTunnelSettings={saveTunnelSettings}
            disabled={state === 'starting' || state === 'stopping' || isSavingMode}
          />
        )}
      </TunnelProviderFields>

      <SettingsSection
        title={t('settings.layout.tunnel.section.connection')}
        settingsItem="tunnel.start"
        contentClassName={SETTINGS_SPACE_ROW_CLASS}
      >
        {!isSelectedModeTunnelReady && (
          <>
            <p className={SETTINGS_HELPER_CLASS}>
              {t('settings.ohpichamber.tunnel.note.startModeAndGenerateLink', { mode: modeLabel })}
            </p>

            <TunnelSelectionSummary
              presets={tunnelMode === 'managed-remote' ? managedRemoteTunnelPresets : null}
              selectedPresetId={selectedPresetId}
              selectedPresetName={selectedPreset?.name}
              onSelect={handleSelectPreset}
              controlsBusy={controlsBusy}
              willReplaceActiveTunnel={willReplaceActiveTunnel}
            />

            <Button
              size="sm"
              onClick={handleStart}
              disabled={
                controlsBusy
                || state === 'not-available'
                || Boolean(providerError || refreshError)
                || (tunnelMode === 'managed-remote' && !selectedPreset)
                || (tunnelMode === 'managed-local' && isManagedLocalConfigPathInvalid)
              }
            >
              {state === 'starting'
                ? <><Icon name="loader-4" className="size-3.5 animate-spin" /> {t('settings.ohpichamber.tunnel.actions.startingTunnel')}</>
                : t('settings.ohpichamber.tunnel.actions.startTunnel')}
            </Button>
          </>
        )}

        {isSelectedModeTunnelReady && tunnelInfo && (
          <>
            <div className="flex items-center gap-2">
              <div className="size-2 shrink-0 rounded-full bg-[var(--status-success)]" />
              <p className="typography-ui-label font-medium text-foreground">{t('settings.ohpichamber.tunnel.state.tunnelReady')}</p>
            </div>

            <SettingsStackedField
              label={t(activeTunnelMode === 'serve'
                ? 'settings.ohpichamber.tunnel.field.tailnetUrlHint'
                : 'settings.ohpichamber.tunnel.field.publicUrlHint')}
              controlClassName="max-w-none"
            >
              <code className="typography-code block min-w-0 truncate rounded-md oc-tile-inset px-2 py-1.5 text-xs text-foreground" title={tunnelInfo.url}>
                {tunnelInfo.url}
              </code>
            </SettingsStackedField>

            {isConnectLinkLive && tunnelInfo.connectUrl && (
              <div className="flex flex-col gap-4 @xl:flex-row @xl:items-start">
                <SettingsStackedField
                  label={t('settings.ohpichamber.tunnel.field.connectLink')}
                  description={`${t('settings.ohpichamber.tunnel.field.expires')}: ${tunnelInfo.bootstrapExpiresAt ? bootstrapRemainingText : t('settings.ohpichamber.tunnel.state.never')}`}
                  descriptionPlacement="after"
                  className="min-w-0 flex-1"
                  controlClassName="max-w-none"
                >
                  <code className="typography-code block min-w-0 flex-1 truncate rounded-md oc-tile-inset px-2 py-1.5 text-xs text-foreground" title={tunnelInfo.connectUrl}>
                    {tunnelInfo.connectUrl}
                  </code>
                  <Button size="sm" variant="ghost" onClick={handleCopyUrl} className="shrink-0 gap-1.5">
                    {copied
                      ? <Icon name="check" className="size-3.5 text-[var(--status-success)]" />
                      : <Icon name="file-copy" className="size-3.5" />}
                    {copied ? t('settings.ohpichamber.tunnel.actions.copied') : t('settings.common.actions.copyAll')}
                  </Button>
                </SettingsStackedField>

                <div className="flex shrink-0 flex-col items-center gap-2 oc-tile rounded-lg p-3">
                  {qrDataUrl
                    ? <img src={qrDataUrl} alt={t('settings.ohpichamber.tunnel.field.connectQrAlt')} className="size-40" />
                    : <div className="size-40 rounded bg-muted/30" />}
                  <p className="typography-micro text-muted-foreground">{t('settings.ohpichamber.tunnel.note.scanQrToConnect')}</p>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                onClick={handleStart}
                disabled={state === 'stopping' || isSavingMode || (tunnelMode === 'managed-local' && isManagedLocalConfigPathInvalid)}
              >
                <Icon name="restart" className="size-3.5" />
                {t('settings.ohpichamber.tunnel.actions.newConnectLink')}
              </Button>

              <Button
                size="sm"
                variant="ghost"
                onClick={handleStop}
                disabled={state === 'stopping' || isSavingMode}
                className="text-[var(--status-error)]"
              >
                {state === 'stopping'
                  ? <><Icon name="loader-4" className="size-3.5 animate-spin" /> {t('settings.ohpichamber.tunnel.actions.stopping')}</>
                  : t('settings.ohpichamber.tunnel.actions.stopTunnel')}
              </Button>
            </div>
          </>
        )}

        {errorMessage && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="typography-meta text-[var(--status-error)]">{errorMessage}</p>
            {approvalUrl && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void openExternalUrl(approvalUrl);
                }}
              >
                {t('settings.ohpichamber.tunnel.actions.openTailscaleApproval')}
                <Icon name="external-link" className="size-3.5" />
              </Button>
            )}
            {state === 'error' && needsPassword && (
              <SettingsInlineLink onClick={() => useUIStore.getState().openSettingsAt('general', 'sessions.desktop-ui-password')}>
                {t('settings.hostNetwork.entry')}
              </SettingsInlineLink>
            )}
          </div>
        )}
      </SettingsSection>

      <TunnelLifetime
        bootstrapTtlMs={status.bootstrapTtlMs}
        setBootstrapTtlMs={status.setBootstrapTtlMs}
        sessionTtlMs={status.sessionTtlMs}
        setSessionTtlMs={status.setSessionTtlMs}
        controlsBusy={controlsBusy}
      />
      <TunnelSessionHistory records={renderedSessionRecords} />
    </>
  );
};
