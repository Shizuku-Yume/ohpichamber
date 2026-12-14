import { problemMessage } from '@/lib/problemMessage';
import React from 'react';
import { toast } from '@/components/ui';
import { updateDesktopSettings } from '@/lib/persistence';
import { useI18n } from '@/lib/i18n';
import { toUiTunnelMode, TUNNEL_MODE_OPTIONS, type TunnelMode, type ManagedRemoteTunnelPreset } from './tunnelRuntime';
import type { useTunnelStatus } from './useTunnelStatus';

const httpsPortOfUrl = (url: string | undefined): number | null => {
  try {
    return url ? Number(new URL(url).port || 443) : null;
  } catch {
    return null;
  }
};

const FALLBACK_TUNNEL_MODES: TunnelMode[] = ['quick', 'managed-remote', 'managed-local'];

const isTunnelMode = (value: string): value is TunnelMode => TUNNEL_MODE_OPTIONS.some((option) => option.value === value);

const MANAGED_LOCAL_CONFIG_ALLOWED_EXTENSIONS = ['.yml', '.yaml', '.json'];
const MANAGED_LOCAL_CONFIG_EXTENSION_ERROR_KEY = 'settings.ohpichamber.tunnel.error.invalidConfigExtension';

export const hasAllowedManagedLocalConfigExtension = (filePath: string): boolean => {
  const normalized = filePath.trim().toLowerCase();
  return MANAGED_LOCAL_CONFIG_ALLOWED_EXTENSIONS.some((extension) => normalized.endsWith(extension));
};

export const useTunnelPreferences = (
  status: ReturnType<typeof useTunnelStatus>,
  setErrorMessage: (error: string | null) => void,
  setManagedRemoteValidationError: (error: string | null) => void,
) => {
  const { t } = useI18n();
  const {
    state, setState, activeTunnelMode, tunnelInfo, tunnelProvider, setTunnelProvider, tunnelMode, setTunnelMode, httpsPort, setHttpsPort,
    managedLocalConfigPath, setManagedLocalConfigPath, managedRemoteTunnelPresets, setManagedRemoteTunnelPresets,
    selectedPresetId, setSelectedPresetId, providerCapabilities, checkingProvider, refreshTunnelDependencyCheck,
    providerError, refreshError, retryRefresh, displayedDependencyInstallInfo,
  } = status;
  const [isSavingMode, setIsSavingMode] = React.useState(false);
  const managedLocalConfigExtensionError = t(MANAGED_LOCAL_CONFIG_EXTENSION_ERROR_KEY);
  const isManagedLocalConfigPathInvalid = React.useMemo(() => {
    if (!managedLocalConfigPath) {
      return false;
    }
    return !hasAllowedManagedLocalConfigExtension(managedLocalConfigPath);
  }, [managedLocalConfigPath]);

  const selectedPreset = React.useMemo(
    () => managedRemoteTunnelPresets.find((preset) => preset.id === selectedPresetId) || managedRemoteTunnelPresets[0] || null,
    [managedRemoteTunnelPresets, selectedPresetId]
  );
  const selectedProviderCapability = React.useMemo(() => {
    return providerCapabilities.find((capability) => capability.provider === tunnelProvider) ?? null;
  }, [providerCapabilities, tunnelProvider]);
  const tunnelModeOptions = React.useMemo(() => {
    const supportedModes = new Set<TunnelMode>(
      selectedProviderCapability?.modes
        ?.map((mode) => mode.key)
        .filter(isTunnelMode)
    );
    const visibleModes = supportedModes.size > 0 ? supportedModes : new Set(FALLBACK_TUNNEL_MODES);
    return TUNNEL_MODE_OPTIONS.filter((option) => visibleModes.has(option.value));
  }, [selectedProviderCapability]);
  const httpsPortOptions = selectedProviderCapability?.modes?.find((mode) => mode.key === tunnelMode)?.httpsPorts ?? null;
  const selectedHttpsPort = httpsPortOptions
    ? (httpsPort !== null && httpsPortOptions.includes(httpsPort) ? httpsPort : httpsPortOptions[0])
    : null;
  const runningTunnelMatchesSelection = Boolean(tunnelInfo)
    && activeTunnelMode === tunnelMode
    && (selectedHttpsPort === null || httpsPortOfUrl(tunnelInfo?.url) === selectedHttpsPort);
  const isSelectedModeTunnelReady = (state === 'active' || state === 'stopping') && runningTunnelMatchesSelection;
  const willReplaceActiveTunnel = state === 'active' && Boolean(tunnelInfo) && Boolean(activeTunnelMode) && !runningTunnelMatchesSelection;
  const providerSupportsManagedModes = React.useMemo(
    () => tunnelModeOptions.some((option) => option.value === 'managed-remote' || option.value === 'managed-local'),
    [tunnelModeOptions],
  );

  const saveTunnelSettings = React.useCallback(async (payload: {
    tunnelProvider?: string;
    tunnelMode?: TunnelMode;
    tunnelHttpsPort?: number;
    managedLocalTunnelConfigPath?: string | null;
    managedRemoteTunnelPresets?: ManagedRemoteTunnelPreset[];
    managedRemoteTunnelPresetTokens?: Record<string, string>;
    tunnelBootstrapTtlMs?: number | null;
    tunnelSessionTtlMs?: number;
  }) => {
    setIsSavingMode(true);
    try {
      const result = await updateDesktopSettings(payload);
      if (!result.ok) {
        toast.error(t('settings.ohpichamber.tunnel.toast.saveSettingsFailed'));
        return false;
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'tunnelMode') && payload.tunnelMode) {
        setTunnelMode(payload.tunnelMode);
      }
      if (payload.tunnelHttpsPort !== undefined) {
        setHttpsPort(payload.tunnelHttpsPort);
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'tunnelProvider') && typeof payload.tunnelProvider === 'string') {
        setTunnelProvider(payload.tunnelProvider);
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'managedLocalTunnelConfigPath')) {
        setManagedLocalConfigPath(payload.managedLocalTunnelConfigPath ?? null);
      }
      if (Object.prototype.hasOwnProperty.call(payload, 'managedRemoteTunnelPresets') && payload.managedRemoteTunnelPresets) {
        setManagedRemoteTunnelPresets(payload.managedRemoteTunnelPresets);
      }
      return true;
    } catch (error) {
      toast.error(problemMessage(error, t('settings.ohpichamber.tunnel.toast.saveSettingsFailed')));
      return false;
    } finally {
      setIsSavingMode(false);
    }
  }, [setHttpsPort, setManagedLocalConfigPath, setManagedRemoteTunnelPresets, setTunnelMode, setTunnelProvider, t]);

  const handleProviderChange = React.useCallback(async (provider: string) => {
    setManagedRemoteValidationError(null);
    setErrorMessage(null);
    const capability = providerCapabilities.find((entry) => entry.provider === provider);
    const defaultMode = capability?.modes?.some((mode) => mode.key === tunnelMode)
      ? tunnelMode
      : toUiTunnelMode(capability?.modes?.[0]?.key);
    if (await saveTunnelSettings({ tunnelProvider: provider, tunnelMode: defaultMode })) {
      void refreshTunnelDependencyCheck(provider);
    }
  }, [providerCapabilities, refreshTunnelDependencyCheck, saveTunnelSettings, setErrorMessage, setManagedRemoteValidationError, tunnelMode]);

  const handleModeChange = React.useCallback(async (value: TunnelMode) => {
    setManagedRemoteValidationError(null);
    setErrorMessage(null);
    if (state === 'error') {
      setState('idle');
    }

    await saveTunnelSettings({ tunnelMode: value });
  }, [saveTunnelSettings, setErrorMessage, setManagedRemoteValidationError, setState, state]);

  const handleSelectPreset = React.useCallback((presetId: string) => {
    const preset = managedRemoteTunnelPresets.find((entry) => entry.id === presetId);
    if (!preset) {
      return;
    }

    setSelectedPresetId(preset.id);
    setManagedRemoteValidationError(null);
  }, [managedRemoteTunnelPresets, setManagedRemoteValidationError, setSelectedPresetId]);

  const controlsBusy = checkingProvider || isSavingMode || state === 'starting' || state === 'stopping';
  return {
    isSavingMode, saveTunnelSettings, managedLocalConfigExtensionError, isManagedLocalConfigPathInvalid,
    selectedPreset, handleSelectPreset, selectedHttpsPort, controlsBusy, isSelectedModeTunnelReady, willReplaceActiveTunnel,
    providerFields: {
      state, providerError, refreshError, retryRefresh, refreshTunnelDependencyCheck,
      dependency: displayedDependencyInstallInfo.dependency, installCommand: displayedDependencyInstallInfo.installCommand,
      checkingProvider, tunnelProvider, providerCapabilities, tunnelMode, tunnelModeOptions, providerSupportsManagedModes,
      httpsPortOptions, selectedHttpsPort, controlsBusy, handleProviderChange, handleModeChange,
      onPortChange: (port: number) => saveTunnelSettings({ tunnelHttpsPort: port }),
    },
  };
};
