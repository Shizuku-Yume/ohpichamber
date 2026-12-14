import React from 'react';

import { registerRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import type { RuntimeAPIs } from '@/lib/api/types';
import { markOhpichamberEventsUnreachable } from '@/lib/ohpichamberEvents';
import { subscribeActiveRelayTunnelStatus } from '@/lib/relay/runtime-tunnel';
import { isRelayLimitReached } from '@/lib/relay/tunnel-client';
import { useAuthSessionStore } from '@/lib/runtime-auth-expiry';
import {
  getRuntimeApiBaseUrl,
  getRuntimeKey,
  MOBILE_DISCONNECTED_RUNTIME_KEY,
  subscribeRuntimeEndpointChanged,
  switchRuntimeEndpoint,
} from '@/lib/runtime-switch';
import { useConfigStore } from '@/stores/useConfigStore';

import type { MobileConnectionNotice } from './MobileConnectionWelcome';
import {
  autoConnectLastInstance,
  getAutoConnectTargetLabel,
  logMobileConnectEvent,
  reprobeActiveConnection,
  suppressAutoConnectUntilManualConnect,
  type AutoConnectOutcome,
} from './mobileConnections';
import { useNativeMobileChrome, useNativeMobileLifecycle } from './mobileNativeChrome';
import { retryNativeResumeConnection } from './mobileResumeRetry';
import { reconnectAppForTransportSwitch, resetAppForRuntimeEndpointChange } from './runtimeEndpointReset';

const NATIVE_RESUME_SYNC_EVENT_THROTTLE_MS = 1_000;

function useNativeResume(
  isNativeMobileApp: boolean,
  refreshInPlace: () => void,
  disconnect: (notice?: MobileConnectionNotice | null) => void,
) {
  const lastNativeResumeSyncEventAtRef = React.useRef(0);
  const nativeResumeValidationSeqRef = React.useRef(0);

  const handleNativeResume = React.useCallback(() => {
    const apiBaseUrl = getRuntimeApiBaseUrl();
    const runtimeKey = getRuntimeKey();
    const validationSeq = nativeResumeValidationSeqRef.current + 1;
    nativeResumeValidationSeqRef.current = validationSeq;
    const isCurrentValidation = () => nativeResumeValidationSeqRef.current === validationSeq
      && getRuntimeKey() === runtimeKey && getRuntimeApiBaseUrl() === apiBaseUrl;

    if (!apiBaseUrl) {
      logMobileConnectEvent('resume:auto-connect', {});
      void autoConnectLastInstance();
      return;
    }
    logMobileConnectEvent('resume:reprobe', {});

    const dropConnection = (reason: string, noticeKind?: MobileConnectionNotice['kind']) => {
      logMobileConnectEvent('resume:disconnect', { reason });
      disconnect(noticeKind ? { kind: noticeKind, label: getAutoConnectTargetLabel() ?? '' } : null);
    };

    void reprobeActiveConnection().then((outcome) => {
      if (!isCurrentValidation()) return;
      if (outcome === 'no-connection') {
        dropConnection('no-connection');
        return;
      }
      if (outcome === 'needs-login') {
        // Token explicitly rejected (revoked/expired) — tell the user why they
        // land back on the connect screen instead of silently bouncing them.
        dropConnection('needs-login', 'auth-expired');
        return;
      }
      if (outcome === 'relay-limit') {
        // The relay refused this device over its limits. The parked tunnel
        // makes no attempt of its own, so the grace ladder below would only
        // keep the user on a frozen session. The connect screen says why;
        // tapping the instance, or the next resume/online, tries again.
        dropConnection('relay-limit', 'relay-limit');
        return;
      }
      if (outcome === 'unreachable') {
        markOhpichamberEventsUnreachable();
        void retryNativeResumeConnection({ reprobe: reprobeActiveConnection, isCurrent: isCurrentValidation, refreshInPlace, disconnect: dropConnection });
        return;
      }
      if (outcome === 'switched') return;

      refreshInPlace();
    });

    const now = Date.now();
    if (now - lastNativeResumeSyncEventAtRef.current >= NATIVE_RESUME_SYNC_EVENT_THROTTLE_MS) {
      lastNativeResumeSyncEventAtRef.current = now;
      window.dispatchEvent(new Event('ohpichamber:system-resume'));
    }
  }, [disconnect, refreshInPlace]);

  useNativeMobileChrome();
  useNativeMobileLifecycle(handleNativeResume);

  // The runtime tunnel can be refused over the relay's limits on a reconnect
  // while the app is in the foreground. It then parks without a resume to
  // wake it, and the shell would sit on "reconnecting" over a frozen session.
  // The resume re-probe settles it: a reachable LAN takes over, otherwise the
  // connect screen explains the refusal.
  React.useEffect(() => {
    if (!isNativeMobileApp) return;
    return subscribeActiveRelayTunnelStatus((status) => {
      if (isRelayLimitReached(status)) handleNativeResume();
    });
  }, [isNativeMobileApp, handleNativeResume]);

  // Network-change re-probe. The resume hook only fires on background→foreground,
  // but on Android switching Wi-Fi (quick-settings tile) does NOT background the
  // app — no visibility/appState event ever fires, so the app would sit on a dead
  // LAN transport instead of hot-switching to relay. The webview's `online` event
  // fires on connectivity changes (new Wi-Fi, cellular back, airplane off), so
  // run the same re-probe then. Debounced: the first seconds after `online` the
  // route is often not usable yet, and rapid offline/online flaps must collapse
  // into one probe. iOS also gets this (harmless — same seq-guarded operation the
  // resume path runs; a concurrent duplicate supersedes via the seq ref).
  React.useEffect(() => {
    if (!isNativeMobileApp) return;
    let timer: number | undefined;
    const handleOnline = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => handleNativeResume(), 1500);
    };
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.clearTimeout(timer);
    };
  }, [isNativeMobileApp, handleNativeResume]);

  React.useEffect(() => {
    if (!isNativeMobileApp) return;
    return useAuthSessionStore.subscribe((store, previous) => {
      if (store.state === 'expired' && previous.state !== 'expired') {
        handleNativeResume();
        useAuthSessionStore.getState().markAuthenticated();
      }
    });
  }, [isNativeMobileApp, handleNativeResume]);
}

function coldLaunchNotice(outcome: AutoConnectOutcome): MobileConnectionNotice | null {
  if (outcome.status === 'connected' || outcome.status === 'no-candidate') return null;
  return { kind: outcome.status === 'needs-login' ? 'auth-expired' : outcome.status, label: outcome.label };
}

const retryInBackground = () => {
  void autoConnectLastInstance({ fast: false, skipIfConnected: true }).catch(() => null);
};

export function useMobileConnectionRecovery({
  apis, isNativeMobileApp, onConnectionChanged, refreshInPlace,
}: {
  apis: RuntimeAPIs;
  isNativeMobileApp: boolean;
  onConnectionChanged: () => void;
  refreshInPlace: () => void;
}) {
  const [runtimeEndpointEpoch, setRuntimeEndpointEpoch] = React.useState(0);
  const [, bumpTransportSwitch] = React.useReducer((count: number) => count + 1, 0);
  const [autoConnectDone, setAutoConnectDone] = React.useState(false);
  const [notice, setNotice] = React.useState<MobileConnectionNotice | null>(null);
  const autoConnectLabel = React.useMemo(() => getAutoConnectTargetLabel(), []);

  const disconnect = React.useCallback((reason?: MobileConnectionNotice | null) => {
    if (reason) setNotice(reason);
    switchRuntimeEndpoint({ apiBaseUrl: '', clientToken: null, runtimeKey: MOBILE_DISCONNECTED_RUNTIME_KEY });
    onConnectionChanged();
  }, [onConnectionChanged]);

  useNativeResume(isNativeMobileApp, refreshInPlace, disconnect);

  React.useEffect(() => {
    registerRuntimeAPIs(apis);
    return () => registerRuntimeAPIs(null);
  }, [apis]);

  React.useEffect(() => {
    return subscribeRuntimeEndpointChanged((detail) => {
      logMobileConnectEvent('endpoint:changed', {
        runtimeKey: detail.runtimeKey || 'none',
        previousRuntimeKey: detail.previousRuntimeKey || 'none',
        connected: Boolean(detail.apiBaseUrl),
      });
      const sameDevice = Boolean(detail.runtimeKey) && detail.runtimeKey === detail.previousRuntimeKey;
      if (sameDevice) {
        reconnectAppForTransportSwitch();
        bumpTransportSwitch();
        return;
      }
      resetAppForRuntimeEndpointChange(detail);
      setRuntimeEndpointEpoch((epoch) => epoch + 1);
      onConnectionChanged();
    });
  }, [onConnectionChanged]);

  React.useEffect(() => {
    if (!isNativeMobileApp || useConfigStore.getState().isConnected || getRuntimeApiBaseUrl()) {
      setAutoConnectDone(true);
      return;
    }
    let cancelled = false;
    void autoConnectLastInstance().catch((): AutoConnectOutcome => ({ status: 'no-candidate' })).then((outcome) => {
      if (cancelled) return;
      setNotice(coldLaunchNotice(outcome));
      setAutoConnectDone(true);
      if (outcome.status === 'unreachable') retryInBackground();
    });
    return () => { cancelled = true; };
  }, [isNativeMobileApp]);

  React.useEffect(() => {
    if (!isNativeMobileApp || !getRuntimeApiBaseUrl()) return;
    let cancelled = false;
    const dropToConnectScreen = (notice: MobileConnectionNotice | null) => {
      logMobileConnectEvent('cold-launch:drop', { kind: notice?.kind ?? 'unknown' });
      disconnect(notice);
    };
    void reprobeActiveConnection().then(async (outcome) => {
      if (cancelled) return;
      if (outcome === 'switched' || outcome === 'unchanged') return;
      const label = getAutoConnectTargetLabel();
      if (outcome === 'needs-login') {
        dropToConnectScreen({ kind: 'auth-expired', label: label ?? '' });
        return;
      }
      if (outcome === 'unreachable') {
        dropToConnectScreen(label ? { kind: 'unreachable', label } : null);
        retryInBackground();
        return;
      }
      if (outcome === 'relay-limit') {
        dropToConnectScreen(label ? { kind: 'relay-limit', label } : null);
        return;
      }
      const fallback = await autoConnectLastInstance().catch((): AutoConnectOutcome => ({ status: 'no-candidate' }));
      if (cancelled || fallback.status === 'connected') return;
      dropToConnectScreen(coldLaunchNotice(fallback));
    });
    return () => { cancelled = true; };
  }, [isNativeMobileApp, disconnect]);

  const onActiveConnectionDeleted = () => {
    suppressAutoConnectUntilManualConnect();
    disconnect();
  };

  return { runtimeEndpointEpoch, autoConnectDone, autoConnectLabel, notice, disconnect, onActiveConnectionDeleted };
}
