import { HostRequestError, readHostError } from '@/lib/hostProblem';
import React from 'react';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { getDesktopPlatform } from '@/lib/desktop';
import { loadDesktopSettings } from '@/lib/persistence';
import {
  tunnelStatus,
  tunnelCheck,
  tunnelProviders,
  tunnelErrorKey,
  toUiTunnelMode,
  normalizePresetHostname,
  sanitizePresets,
  type TunnelMode,
  type TunnelReadError,
  type TunnelSessionRecord,
  type ManagedRemoteTunnelPreset,
  type TunnelCheckResponse,
  type TunnelProviderCapability,
  type TunnelState,
} from './tunnelRuntime';

interface TunnelInfo {
  url: string;
  connectUrl: string | null;
  bootstrapExpiresAt: number | null;
}

interface TunnelDependencyInstallInfo {
  provider: string;
  dependency: string;
  installCommand: string;
}

const getProviderDependencyName = (provider: string): string => {
  if (provider === 'ngrok' || provider === 'tailscale') {
    return provider;
  }
  return 'cloudflared';
};

const getClientInstallPlatform = (): string => {
  const injectedPlatform = getDesktopPlatform();
  if (injectedPlatform === 'win32' || injectedPlatform === 'darwin' || injectedPlatform === 'linux') {
    return injectedPlatform;
  }

  const browserPlatform = typeof navigator !== 'undefined'
    ? `${navigator.platform || ''} ${navigator.userAgent || ''}`.toLowerCase()
    : '';
  if (browserPlatform.includes('win')) {
    return 'win32';
  }
  if (browserPlatform.includes('mac')) {
    return 'darwin';
  }
  return 'linux';
};

const getFallbackInstallCommand = (provider: string, platform = getClientInstallPlatform()): string => {
  if (provider === 'ngrok') {
    if (platform === 'win32') {
      return 'winget install ngrok -s msstore';
    }
    if (platform === 'darwin') {
      return 'brew install ngrok';
    }
    return 'https://ngrok.com/download';
  }

  if (provider === 'tailscale') {
    return 'https://tailscale.com/download';
  }

  if (platform === 'win32') {
    return 'winget install --id Cloudflare.cloudflared';
  }
  if (platform === 'darwin') {
    return 'brew install cloudflared';
  }
  return 'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/';
};

const createTunnelDependencyInstallInfo = (provider: string, checkData?: TunnelCheckResponse): TunnelDependencyInstallInfo => {
  const responseProvider = typeof checkData?.provider === 'string' && checkData.provider.trim().length > 0
    ? checkData.provider.trim().toLowerCase()
    : provider;
  const dependency = typeof checkData?.dependency === 'string' && checkData.dependency.trim().length > 0
    ? checkData.dependency.trim()
    : getProviderDependencyName(responseProvider);
  const platform = typeof checkData?.platform === 'string' && checkData.platform.trim().length > 0
    ? checkData.platform.trim()
    : getClientInstallPlatform();
  const installCommand = typeof checkData?.installCommand === 'string' && checkData.installCommand.trim().length > 0
    ? checkData.installCommand.trim()
    : getFallbackInstallCommand(responseProvider, platform);

  return {
    provider: responseProvider,
    dependency,
    installCommand,
  };
};

const loadIssue = (cause: Error | null, fallback: TunnelReadError): TunnelReadError =>
  (cause instanceof HostRequestError && tunnelErrorKey(cause.problem)) || fallback;

export const useTunnelStatus = () => {
  const [state, setState] = React.useState<TunnelState>('checking');
  const [tunnelInfo, setTunnelInfo] = React.useState<TunnelInfo | null>(null);
  const [activeTunnelMode, setActiveTunnelMode] = React.useState<TunnelMode | null>(null);
  const [tunnelProvider, setTunnelProvider] = React.useState<string>('cloudflare');
  const [dependencyInstallInfo, setDependencyInstallInfo] = React.useState<TunnelDependencyInstallInfo>(() => createTunnelDependencyInstallInfo('cloudflare'));
  const [providerCapabilities, setProviderCapabilities] = React.useState<TunnelProviderCapability[]>([]);
  const [tunnelMode, setTunnelMode] = React.useState<TunnelMode>('quick');
  const [httpsPort, setHttpsPort] = React.useState<number | null>(null);
  const [managedLocalConfigPath, setManagedLocalConfigPath] = React.useState<string | null>(null);
  const [managedRemoteTunnelPresets, setManagedRemoteTunnelPresets] = React.useState<ManagedRemoteTunnelPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = React.useState<string>('');
  const [savedTokenPresetIds, setSavedTokenPresetIds] = React.useState<Set<string>>(new Set());
  const [bootstrapTtlMs, setBootstrapTtlMs] = React.useState<number | null>(30 * 60 * 1000);
  const [sessionTtlMs, setSessionTtlMs] = React.useState<number>(8 * 60 * 60 * 1000);
  const [sessionRecords, setSessionRecords] = React.useState<TunnelSessionRecord[]>([]);
  const [localPort, setLocalPort] = React.useState<number | null>(null);
  const [readError, setReadError] = React.useState<TunnelReadError | null>(null);
  const [refreshError, setRefreshError] = React.useState<TunnelReadError | null>(null);
  const [providerError, setProviderError] = React.useState<TunnelReadError | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const [refreshAttempt, setRefreshAttempt] = React.useState(0);
  const lastRefreshAttempt = React.useRef(0);
  const retryRefresh = React.useCallback(() => setRefreshAttempt((n) => n + 1), []);
  const [checkingProvider, setCheckingProvider] = React.useState(false);
  const providerCheck = React.useRef<AbortController | null>(null);

  const displayedDependencyInstallInfo = React.useMemo(() => {
    if (dependencyInstallInfo.provider === tunnelProvider) {
      return dependencyInstallInfo;
    }
    return createTunnelDependencyInstallInfo(tunnelProvider);
  }, [dependencyInstallInfo, tunnelProvider]);
  const applyDependencyCheck = React.useCallback((checkData: TunnelCheckResponse, fallbackProvider: string): boolean => {
    setDependencyInstallInfo(createTunnelDependencyInstallInfo(fallbackProvider, checkData));
    return checkData.available === true;
  }, []);

  const refreshTunnelDependencyCheck = React.useCallback(async (provider: string) => {
    providerCheck.current?.abort();
    const controller = new AbortController();
    providerCheck.current = controller;
    setCheckingProvider(true);
    try {
      const response = await runtimeFetch('/api/ohpichamber/tunnel/check', { query: { provider }, signal: controller.signal });
      if (!response.ok) throw await readHostError(response);
      const check = tunnelCheck.parse(await response.json());
      if (controller.signal.aborted) return;
      const available = applyDependencyCheck(check, provider);
      setProviderError(null);
      setState((current) => current === 'active' || current === 'stopping' || current === 'starting'
        ? current : available ? 'idle' : 'not-available');
    } catch (error) {
      if (!controller.signal.aborted) setProviderError(loadIssue(error instanceof Error ? error : null,
        'settings.ohpichamber.tunnel.toast.checkAvailabilityFailed'));
    } finally {
      if (!controller.signal.aborted) setCheckingProvider(false);
    }
  }, [applyDependencyCheck]);

  React.useEffect(() => () => providerCheck.current?.abort(), []);

  const checkAvailabilityAndStatus = React.useCallback(async (signal: AbortSignal) => {
    try {
      const [checkRes, statusRes, loadedSettings, providersRes] = await Promise.all([
        runtimeFetch('/api/ohpichamber/tunnel/check', { signal }),
        runtimeFetch('/api/ohpichamber/tunnel/status', { signal }),
        loadDesktopSettings(),
        runtimeFetch('/api/ohpichamber/tunnel/providers', { signal }),
      ]);

      for (const response of [statusRes, checkRes, providersRes]) {
        if (!response.ok) throw await readHostError(response);
      }
      if (!loadedSettings) throw new Error('Missing tunnel settings');
      const settingsData = loadedSettings;
      const checkData = tunnelCheck.parse(await checkRes.json());
      const statusData = tunnelStatus.parse(await statusRes.json());
      const providersData = tunnelProviders.parse(await providersRes.json());
      if (signal.aborted) return;

      const loadedBootstrapTtl = statusData.ttlConfig?.bootstrapTtlMs !== undefined
        ? statusData.ttlConfig.bootstrapTtlMs
        : settingsData.tunnelBootstrapTtlMs === undefined ? 30 * 60 * 1000 : settingsData.tunnelBootstrapTtlMs;
      const loadedSessionTtl = typeof statusData.ttlConfig?.sessionTtlMs === 'number'
        ? statusData.ttlConfig.sessionTtlMs
        : settingsData.tunnelSessionTtlMs ?? 8 * 60 * 60 * 1000;

      const loadedMode: TunnelMode = toUiTunnelMode(statusData.mode ?? settingsData.tunnelMode);
      const loadedProvider = checkData.provider ?? settingsData.tunnelProvider ?? 'cloudflare';
      const loadedManagedLocalConfigPath = settingsData.managedLocalTunnelConfigPath ?? null;
      const dependencyAvailable = applyDependencyCheck(checkData, loadedProvider);

      const loadedPresetsFromStatus = sanitizePresets(statusData?.managedRemoteTunnelPresets);
      const loadedHostname = typeof statusData.managedRemoteTunnelHostname === 'string'
        ? statusData.managedRemoteTunnelHostname
        : '';
      const presets = loadedPresetsFromStatus.length > 0
        ? loadedPresetsFromStatus
        : (loadedHostname
          ? [{
            id: `legacy-${normalizePresetHostname(loadedHostname)}`,
            name: loadedHostname,
            hostname: normalizePresetHostname(loadedHostname),
          }]
          : []);

      const selectedId = presets[0]?.id || '';

      setBootstrapTtlMs(loadedBootstrapTtl);
      setSessionTtlMs(loadedSessionTtl);
      setTunnelProvider(loadedProvider);
      setProviderCapabilities(providersData.providers);
      setTunnelMode(loadedMode);
      setHttpsPort(settingsData.tunnelHttpsPort ?? null);
      setManagedLocalConfigPath(loadedManagedLocalConfigPath);
      setManagedRemoteTunnelPresets(presets);
      setSelectedPresetId(selectedId);
      setSessionRecords(Array.isArray(statusData.activeSessions) ? statusData.activeSessions : []);
      setActiveTunnelMode(
        statusData.activeTunnelMode
          ? toUiTunnelMode(statusData.activeTunnelMode)
          : (statusData.active && statusData.mode ? toUiTunnelMode(statusData.mode) : null)
      );
      setSavedTokenPresetIds(new Set(Array.isArray(statusData.managedRemoteTunnelTokenPresetIds) ? statusData.managedRemoteTunnelTokenPresetIds : []));
      setLocalPort(typeof statusData.localPort === 'number' ? statusData.localPort : null);

      if (statusData.active && statusData.url) {
        setTunnelInfo({
          url: statusData.url,
          connectUrl: null,
          bootstrapExpiresAt: typeof statusData.bootstrapExpiresAt === 'number' ? statusData.bootstrapExpiresAt : null,
        });
        setState('active');
        return;
      }

      setState(dependencyAvailable ? 'idle' : 'not-available');
    } catch (error) {
      if (!signal.aborted) {
        setReadError(loadIssue(error instanceof Error ? error : null, 'settings.ohpichamber.tunnel.toast.checkAvailabilityFailed'));
      }
    }
  }, [applyDependencyCheck]);

  React.useEffect(() => {
    const controller = new AbortController();
    setReadError(null);
    setState('checking');
    void checkAvailabilityAndStatus(controller.signal);
    return () => controller.abort();
  }, [attempt, checkAvailabilityAndStatus]);

  React.useEffect(() => {
    if (readError || state === 'checking' || state === 'starting' || state === 'stopping') return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || document.visibilityState !== 'visible') return;
      pending = true;
      try {
        const response = await runtimeFetch('/api/ohpichamber/tunnel/status', { signal: controller.signal });
        if (!response.ok) throw await readHostError(response);
        const data = tunnelStatus.parse(await response.json());
        if (controller.signal.aborted) return;
        setRefreshError(null);
        setSessionRecords(data.activeSessions ?? []);
        setSavedTokenPresetIds(new Set(data.managedRemoteTunnelTokenPresetIds));
        setLocalPort(data.localPort ?? null);
        if (data.active && data.url) {
          const url = data.url;
          setTunnelInfo((previous) => ({
            url,
            connectUrl: previous?.url === url && previous.bootstrapExpiresAt === data.bootstrapExpiresAt
              ? previous.connectUrl : null,
            bootstrapExpiresAt: data.bootstrapExpiresAt ?? null,
          }));
          setActiveTunnelMode(toUiTunnelMode(data.activeTunnelMode ?? data.mode));
          if (state === 'idle') setState('active');
        } else if (state === 'active') {
          setTunnelInfo(null);
          setActiveTunnelMode(null);
          setState('idle');
        }
      } catch (error) {
        if (!controller.signal.aborted) setRefreshError(loadIssue(error instanceof Error ? error : null,
          'settings.ohpichamber.tunnel.state.refreshFailed'));
      } finally {
        pending = false;
      }
    };
    if (lastRefreshAttempt.current !== refreshAttempt) {
      lastRefreshAttempt.current = refreshAttempt;
      void refresh();
    }
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [readError, refreshAttempt, state]);

  return {
    state, setState, tunnelInfo, setTunnelInfo, activeTunnelMode, setActiveTunnelMode,
    tunnelProvider, setTunnelProvider, providerCapabilities, tunnelMode, setTunnelMode, httpsPort, setHttpsPort,
    managedLocalConfigPath, setManagedLocalConfigPath, managedRemoteTunnelPresets, setManagedRemoteTunnelPresets,
    selectedPresetId, setSelectedPresetId, savedTokenPresetIds, setSavedTokenPresetIds, bootstrapTtlMs, setBootstrapTtlMs,
    sessionTtlMs, setSessionTtlMs, sessionRecords, setSessionRecords, localPort, setLocalPort,
    readError, refreshError, providerError, checkingProvider, refreshTunnelDependencyCheck, displayedDependencyInstallInfo,
    retryRead: () => setAttempt((n) => n + 1),
    retryRefresh,
  };
};
