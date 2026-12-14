import { problemMessage } from '@/lib/problemMessage';
import { HostRequestError, hostProblemDetailString, readHostProblem, readHostError } from '@/lib/hostProblem';
import React from 'react';
import QRCode from 'qrcode';
import { toast } from '@/components/ui';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Icon } from '@/components/icon/Icon';
import { requestFileAccess } from '@/lib/desktop';
import { updateDesktopSettings } from '@/lib/persistence';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { openExternalUrl } from '@/lib/url';
import { formatTimeForPreference } from '@/lib/timeFormat';
import { useUIStore, type TimeFormatPreference } from '@/stores/useUIStore';
import { useDurationTickerNow, useWaitingBlink } from '@/hooks/useDurationTicker';
import {
  SettingsChipGroup,
  SettingsFieldRow,
  SettingsSection,
  SettingsStackedField,
  SETTINGS_FIELD_LABEL_CLASS,
  SETTINGS_CALLOUT_TITLE_CLASS,
  SETTINGS_HELPER_CLASS,
  SETTINGS_WIDTH_SELECT_CLASS,
  SETTINGS_SPACE_ROW_CLASS,
  SETTINGS_SPACE_CHECKBOX_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { SETTINGS_LINK_CLASS, SettingsInlineLink } from '@/components/sections/shared/SettingsInlineLink';
import {
  tunnelStart,
  tunnelErrorKey,
  toUiTunnelMode,
  TUNNEL_MODE_OPTIONS,
  type TunnelMode,
  type ManagedRemoteTunnelPreset,
} from './tunnelRuntime';
import { ManagedTunnelPresets } from './ManagedTunnelPresets';
import { useTunnelStatus } from './useTunnelStatus';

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

const MANAGED_REMOTE_TUNNEL_DOC_URL = 'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/';
const MANAGED_LOCAL_TUNNEL_DOC_URL = 'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/';

const FALLBACK_TUNNEL_MODES: TunnelMode[] = ['quick', 'managed-remote', 'managed-local'];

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

const isTunnelMode = (value: string): value is TunnelMode => TUNNEL_MODE_OPTIONS.some((option) => option.value === value);

const MANAGED_LOCAL_CONFIG_ALLOWED_EXTENSIONS = ['.yml', '.yaml', '.json'];
const MANAGED_LOCAL_CONFIG_EXTENSION_ERROR_KEY = 'settings.ohpichamber.tunnel.error.invalidConfigExtension';

const hasAllowedManagedLocalConfigExtension = (filePath: string): boolean => {
  const normalized = filePath.trim().toLowerCase();
  return MANAGED_LOCAL_CONFIG_ALLOWED_EXTENSIONS.some((extension) => normalized.endsWith(extension));
};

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

const httpsPortOfUrl = (url: string | undefined): number | null => {
  try {
    return url ? Number(new URL(url).port || 443) : null;
  } catch {
    return null;
  }
};

const ttlOptionValue = (options: TtlOption[], ttlMs: number | null, fallback: string) => {
  const matched = options.find((entry) => entry.ms === ttlMs);
  return matched?.value || fallback;
};

const ttlOptionLabel = (options: TtlOption[], ttlMs: number | null, fallback: string) => {
  const value = ttlOptionValue(options, ttlMs, fallback);
  return options.find((entry) => entry.value === value)?.label || value;
};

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

export const TunnelSettings: React.FC = () => {
  const { t } = useI18n();
  const timeFormatPreference = useUIStore((state) => state.timeFormatPreference);
  const {
    state, setState, tunnelInfo, setTunnelInfo, activeTunnelMode, setActiveTunnelMode,
    tunnelProvider, setTunnelProvider, providerCapabilities, tunnelMode, setTunnelMode, httpsPort, setHttpsPort,
    managedLocalConfigPath, setManagedLocalConfigPath, managedRemoteTunnelPresets, setManagedRemoteTunnelPresets,
    selectedPresetId, setSelectedPresetId, savedTokenPresetIds, setSavedTokenPresetIds, bootstrapTtlMs, setBootstrapTtlMs,
    sessionTtlMs, setSessionTtlMs, sessionRecords, setSessionRecords, localPort, setLocalPort,
    readError, refreshError, providerError, checkingProvider, refreshTunnelDependencyCheck, displayedDependencyInstallInfo,
    retryRead, retryRefresh,
  } = useTunnelStatus();
  const checkingBlink = useWaitingBlink(state === 'checking');
  const [qrDataUrl, setQrDataUrl] = React.useState<string | null>(null);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [managedRemoteValidationError, setManagedRemoteValidationError] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);
  const [isSavingTtl, setIsSavingTtl] = React.useState(false);
  const [isSavingMode, setIsSavingMode] = React.useState(false);
  const [needsPassword, setNeedsPassword] = React.useState(false);
  const [approvalUrl, setApprovalUrl] = React.useState<string | null>(null);
  const [sessionTokensByPresetId, setSessionTokensByPresetId] = React.useState<Record<string, string>>({});
  const nowTs = useDurationTickerNow(Boolean(tunnelInfo?.bootstrapExpiresAt) || sessionRecords.length > 0);
  const managedLocalConfigExtensionError = t(MANAGED_LOCAL_CONFIG_EXTENSION_ERROR_KEY);
  const managedLocalConfigFileInputRef = React.useRef<HTMLInputElement>(null);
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
        ...record,
        isActive,
        mode,
        remainingTextForSession,
        inactiveLabel,
      };
    });
  }, [nowTs, sessionRecords, t]);
  const bootstrapRemainingText = tunnelInfo?.bootstrapExpiresAt && tunnelInfo.bootstrapExpiresAt > nowTs
    ? formatRemaining(tunnelInfo.bootstrapExpiresAt - nowTs)
    : t('settings.ohpichamber.tunnel.state.expired');
  const isConnectLinkLive = React.useMemo(() => {
    if (!tunnelInfo?.connectUrl) {
      return false;
    }
    if (tunnelInfo.bootstrapExpiresAt === null) {
      return true;
    }
    return tunnelInfo.bootstrapExpiresAt > nowTs;
  }, [nowTs, tunnelInfo?.bootstrapExpiresAt, tunnelInfo?.connectUrl]);
  const suggestedConnectorPort = localPort;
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
  const openExternal = React.useCallback(async (url: string) => {
    await openExternalUrl(url);
  }, []);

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
  }, [providerCapabilities, refreshTunnelDependencyCheck, saveTunnelSettings, tunnelMode]);

  const handleBrowseManagedLocalConfig = React.useCallback(async () => {
    const result = await requestFileAccess({
      filters: [{ name: 'Config', extensions: ['yml', 'yaml', 'json'] }],
    });

    if (result.success && typeof result.path === 'string' && result.path.trim().length > 0) {
      const nextPath = result.path.trim();
      if (!hasAllowedManagedLocalConfigExtension(nextPath)) {
        toast.error(managedLocalConfigExtensionError);
        return;
      }
      setManagedLocalConfigPath(nextPath);
      await saveTunnelSettings({ managedLocalTunnelConfigPath: nextPath });
      return;
    }

    managedLocalConfigFileInputRef.current?.click();
  }, [managedLocalConfigExtensionError, saveTunnelSettings, setManagedLocalConfigPath]);

  const handleManagedLocalConfigInputChange = React.useCallback((value: string) => {
    const trimmed = value.trim();
    setManagedLocalConfigPath(trimmed.length > 0 ? trimmed : null);
  }, [setManagedLocalConfigPath]);

  const handleManagedLocalConfigInputBlur = React.useCallback(async () => {
    if (managedLocalConfigPath && !hasAllowedManagedLocalConfigExtension(managedLocalConfigPath)) {
      toast.error(managedLocalConfigExtensionError);
      return;
    }
    await saveTunnelSettings({ managedLocalTunnelConfigPath: managedLocalConfigPath });
  }, [managedLocalConfigExtensionError, managedLocalConfigPath, saveTunnelSettings]);

  const handleManagedLocalConfigClear = React.useCallback(async () => {
    setManagedLocalConfigPath(null);
    await saveTunnelSettings({ managedLocalTunnelConfigPath: null });
  }, [saveTunnelSettings, setManagedLocalConfigPath]);

  const handleManagedLocalConfigFileSelected = React.useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0];
    if (!selected) {
      return;
    }

    const fallbackPath = selected.name.trim();
    if (fallbackPath.length === 0) {
      return;
    }
    if (!hasAllowedManagedLocalConfigExtension(fallbackPath)) {
      toast.error(managedLocalConfigExtensionError);
      return;
    }

    setManagedLocalConfigPath(fallbackPath);
    await saveTunnelSettings({ managedLocalTunnelConfigPath: fallbackPath });
    event.target.value = '';
  }, [managedLocalConfigExtensionError, saveTunnelSettings, setManagedLocalConfigPath]);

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

        if (!await saveTunnelSettings({ tunnelMode: 'managed-remote', managedRemoteTunnelPresets })) {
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
    managedRemoteTunnelPresets,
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

  const handleModeChange = React.useCallback(async (value: TunnelMode) => {
    setManagedRemoteValidationError(null);
    setErrorMessage(null);
    if (state === 'error') {
      setState('idle');
    }

    await saveTunnelSettings({
      tunnelMode: value,
      managedRemoteTunnelPresets,
    });
  }, [managedRemoteTunnelPresets, saveTunnelSettings, setState, state]);

  const handleSelectPreset = React.useCallback((presetId: string) => {
    const preset = managedRemoteTunnelPresets.find((entry) => entry.id === presetId);
    if (!preset) {
      return;
    }

    setSelectedPresetId(preset.id);
    setManagedRemoteValidationError(null);
  }, [managedRemoteTunnelPresets, setSelectedPresetId]);

  if (readError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2">
        <span className="typography-meta text-[var(--status-error)]">{t(readError)}</span>
        <Button size="xs" variant="outline" onClick={retryRead}>{t('settings.ohpichamber.tunnel.actions.retry')}</Button>
      </div>
    );
  }

  if (state === 'checking') {
    return (
      <div className="flex items-center justify-center py-12">
        <span className={cn('h-1.5 w-1.5 rounded-full bg-current', checkingBlink)} aria-label={t('settings.ohpichamber.tunnel.state.loading')} />
      </div>
    );
  }

  const controlsBusy = checkingProvider || isSavingMode || state === 'starting' || state === 'stopping';
  const modeLabel = t(TUNNEL_MODE_OPTIONS.find((option) => option.value === tunnelMode)?.labelKey ?? 'settings.ohpichamber.tunnel.option.mode.quick.label');

  return (
    <>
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
                {t('settings.ohpichamber.tunnel.notAvailable.dependencyNotFound', { dependency: displayedDependencyInstallInfo.dependency })}
              </p>
              <p className="typography-meta text-muted-foreground">{t('settings.ohpichamber.tunnel.notAvailable.installHint')}</p>
              <code className="typography-code block rounded bg-muted/50 px-2 py-1 text-xs text-foreground">
                {displayedDependencyInstallInfo.installCommand}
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
                  void saveTunnelSettings({ tunnelHttpsPort: Number(value) });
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
            <button
              type="button"
              className={cn('inline-flex items-center gap-1', SETTINGS_LINK_CLASS)}
              onClick={() => {
                void openExternal(MANAGED_REMOTE_TUNNEL_DOC_URL);
              }}
            >
              {t('settings.ohpichamber.tunnel.actions.openManagedRemoteDocs')}
              <Icon name="external-link" className="size-3.5" />
            </button>
          </p>
        )}

        {tunnelMode === 'managed-local' && (
          <p className={SETTINGS_HELPER_CLASS}>
            {t('settings.ohpichamber.tunnel.note.managedLocalUsesConfig')}
            {' '}
            <button
              type="button"
              className={cn('inline-flex items-center gap-1', SETTINGS_LINK_CLASS)}
              onClick={() => {
                void openExternal(MANAGED_LOCAL_TUNNEL_DOC_URL);
              }}
            >
              {t('settings.ohpichamber.tunnel.actions.openManagedLocalDocs')}
              <Icon name="external-link" className="size-3.5" />
            </button>
          </p>
        )}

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
              suggestedConnectorPort={suggestedConnectorPort}
              busy={controlsBusy}
            />
            {!selectedPreset && managedRemoteValidationError && (
              <p className="typography-meta text-[var(--status-error)]">{managedRemoteValidationError}</p>
            )}
          </div>
        )}

        {tunnelMode === 'managed-local' && (
          <div data-settings-item="tunnel.managed-local-config" className="oc-tile flex flex-col gap-2 rounded-lg p-3">
            <div className="space-y-1.5">
              <p className={SETTINGS_FIELD_LABEL_CLASS}>{t('settings.ohpichamber.tunnel.field.configurationFile')}</p>
              <input
                ref={managedLocalConfigFileInputRef}
                type="file"
                accept=".yml,.yaml,.json"
                className="hidden"
                onChange={(event) => {
                  void handleManagedLocalConfigFileSelected(event);
                }}
              />
              <div className="flex items-center gap-2">
                <Input
                  value={managedLocalConfigPath || ''}
                  onChange={(event) => {
                    handleManagedLocalConfigInputChange(event.target.value);
                  }}
                  onBlur={() => {
                    void handleManagedLocalConfigInputBlur();
                  }}
                  placeholder={t('settings.ohpichamber.tunnel.field.configurationFilePlaceholder')}
                  className="h-7"
                  disabled={state === 'starting' || state === 'stopping' || isSavingMode}
                />
                <Button
                  variant="outline"
                  size="xs"
                  className="h-7 w-7 p-0"
                  aria-label={t('settings.ohpichamber.tunnel.actions.browseConfigFileAria')}
                  onClick={() => {
                    void handleBrowseManagedLocalConfig();
                  }}
                  disabled={state === 'starting' || state === 'stopping' || isSavingMode}
                >
                  <Icon name="folder" className="size-3.5" />
                </Button>
                {managedLocalConfigPath && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-7 w-7 p-0"
                    aria-label={t('settings.ohpichamber.tunnel.actions.clearConfigFileAria')}
                    onClick={() => {
                      void handleManagedLocalConfigClear();
                    }}
                    disabled={state === 'starting' || state === 'stopping' || isSavingMode}
                  >
                    <Icon name="close" className="size-3.5" />
                  </Button>
                )}
              </div>
              <p className="typography-meta text-muted-foreground">
                {managedLocalConfigPath
                  ? t('settings.ohpichamber.tunnel.note.customConfigUsed')
                  : t('settings.ohpichamber.tunnel.note.defaultConfigUsed')}
              </p>
              {isManagedLocalConfigPathInvalid && (
                <p className="typography-meta text-[var(--status-error)]">{managedLocalConfigExtensionError}</p>
              )}
            </div>
          </div>
        )}

      </SettingsSection>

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

            {tunnelMode === 'managed-remote' && (
              <SettingsFieldRow label={t('settings.ohpichamber.tunnel.field.managedRemoteTunnelToConnect')}>
                <Select
                  value={selectedPresetId || (managedRemoteTunnelPresets[0]?.id ?? '')}
                  onValueChange={(presetId) => {
                    void handleSelectPreset(presetId);
                  }}
                  disabled={controlsBusy || managedRemoteTunnelPresets.length <= 1}
                >
                  <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS}>
                    <SelectValue placeholder={t('settings.ohpichamber.tunnel.field.selectSavedTunnelPlaceholder')}>
                      {selectedPreset?.name}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent fitContent>
                    {managedRemoteTunnelPresets.map((preset) => (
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
                  void openExternal(approvalUrl);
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

      {renderedSessionRecords.length > 0 && (
        <SettingsSection title={t('settings.ohpichamber.tunnel.section.redeemedAccessLinks')} contentClassName={SETTINGS_SPACE_CHECKBOX_CLASS}>
          {renderedSessionRecords.map((record) => {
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
                  {t('settings.ohpichamber.tunnel.session.redeemedAt', { time: formatAbsoluteTime(record.createdAt, timeFormatPreference) })}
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
      )}
    </>
  );
};
