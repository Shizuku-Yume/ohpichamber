import { Capacitor } from '@capacitor/core';
import React from 'react';
import { z } from 'zod';

import type { PairingConnectionPayload } from '@/lib/connectionPayload';
import { useI18n } from '@/lib/i18n';
import { readPairingResponse } from '@/lib/pairingResponse';
import { isCapacitorApp } from '@/lib/platform';
import { isRelayModeActive } from '@/lib/relay/runtime-tunnel';
import { getRuntimeBearerTokenSync } from '@/lib/runtime-auth';
import { getRuntimeApiBaseUrl, getRuntimeKey } from '@/lib/runtime-switch';

import {
  buildCandidatesFromInput, candidateSetsMatch, connectionDisplayUrl, directCandidates, getConnectionLabel,
  isSameConnectionUrl, pairingCandidatesToMobile, relayCandidateOf, secureTokenKeyOf,
  type MobileConnectInput, type MobilePendingConnection, type MobileSavedConnection, type MobileTransportCandidate,
} from './mobileConnectionCandidates';
import {
  chosenTransport, directServerIdOf, establishLiveTransport, postOnLiveTransport, probeConnectionCandidates, releaseHeldRelayTunnel,
  releaseLiveTransport, type ConnectionFailure, type HeldRelayTunnel, type LiveTransport,
} from './mobileConnectionProbe';
import { logConnect, readMobileReply } from './mobileConnectionRequests';
import { isActiveRuntimeConnection, switchToTransport } from './mobileConnectionRuntime';
import {
  MobileConnectionStorageError, MobileHeaderStorageError, deleteMobileConnection, loadMobileConnections, persistMobileConnection,
  readConnections, resolveConnectionHeaders,
} from './mobileConnectionStorage';
import { mobileHeadersForUrl } from './mobileRequestHeaders';
import { readSecureToken, writeSecureToken } from './mobileSecureStorage';

export {
  connectionDisplayUrl, directCandidates, normalizeConnectionUrl, pushServerIdOf, relayCandidateOf,
  secureTokenKeyOf, type MobileRelayConfig, type MobileSavedConnection,
} from './mobileConnectionCandidates';
export { connectedRuntimeTunnelFor, validateMobileConnectionSession } from './mobileConnectionProbe';
export { RELAY_CONNECT_TIMEOUT_MS, logMobileConnectEvent, readHealthServerId, requestWithTimeout } from './mobileConnectionRequests';
export {
  autoConnectLastInstance, getAutoConnectTargetLabel, isActiveRuntimeConnection, reprobeActiveConnection,
  suppressAutoConnectUntilManualConnect, switchToSavedInstance, type AutoConnectOutcome, type SavedInstanceSwitchOutcome,
} from './mobileConnectionRuntime';
export {
  MOBILE_CONNECTIONS_CHANGED_EVENT, loadMobileConnectionHeaders, loadMobileConnections, migrateLegacyInlineTokenRecords,
  readConnectionHeaders, readConnections, upsertMobileConnection,
} from './mobileConnectionStorage';

const MOBILE_DEVICE_ID_STORAGE_KEY = 'ohpichamber.mobile.deviceId';

const getMobileDeviceId = (): string => {
  try {
    const existing = window.localStorage.getItem(MOBILE_DEVICE_ID_STORAGE_KEY);
    if (existing && existing.trim()) return existing.trim();
    const generated = crypto.randomUUID();
    window.localStorage.setItem(MOBILE_DEVICE_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return crypto.randomUUID();
  }
};

const mobileClientDedupeKey = (): string => `mobile:${getMobileDeviceId()}`;

const mobileDevicePlatform = (): string | undefined => {
  try {
    const platform = Capacitor.getPlatform();
    return platform === 'ios' || platform === 'android' ? platform : undefined;
  } catch {
    return undefined;
  }
};

export const createMobilePasswordOperationTracker = () => {
  let current = 0;
  return {
    begin: (): number => {
      current += 1;
      return current;
    },
    cancel: (): void => {
      current += 1;
    },
    isCurrent: (operation: number): boolean => operation === current,
  };
};

const connectionFailureMessage = (failure: ConnectionFailure, t: ReturnType<typeof useI18n>['t']): string => {
  switch (failure.status) {
    case 'unreachable': return t('mobile.connect.error.unreachable');
    case 'relay-limit': return t('mobile.connect.error.relayLimit');
    case 'tunnel-locked': return t('mobile.connect.error.tunnelLocked');
    case 'rate-limited': return failure.retryAfter
      ? t('mobile.connect.error.rateLimitedFor', { seconds: failure.retryAfter })
      : t('mobile.connect.error.rateLimited');
  }
};

const pairingLabelSchema = z.object({ server: z.object({ label: z.string() }) });
const loginSchema = z.object({
  authenticated: z.boolean().optional(),
  clientToken: z.string().trim().optional(),
});

type UseMobileConnection = {
  connections: MobileSavedConnection[];
  isBusy: boolean;
  isPasswordBusy: boolean;
  error: string | null;
  pendingConnection: MobilePendingConnection | null;
  connect: (input: MobileConnectInput) => Promise<void>;
  redeemPairingConnection: (payload: PairingConnectionPayload) => Promise<void>;
  submitPassword: (password: string) => Promise<void>;
  cancelPassword: () => void;
  saveConnection: (input: MobileConnectInput) => Promise<MobileSavedConnection | null>;
  removeConnection: (id: string) => Promise<MobileSavedConnection | null>;
  setError: (message: string | null) => void;
};

export const useMobileConnection = (onConnected: () => void): UseMobileConnection => {
  const { t } = useI18n();
  const [connections, setConnections] = React.useState<MobileSavedConnection[]>(() => readConnections());
  const [busyOperation, setBusyOperation] = React.useState<'connect' | 'password' | 'pairing' | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pendingConnection, setPendingConnection] = React.useState<MobilePendingConnection | null>(null);
  const connectionsRef = React.useRef(connections);
  const busyRef = React.useRef<'connect' | 'password' | 'pairing' | null>(null);
  const passwordOperationRef = React.useRef(createMobilePasswordOperationTracker());

  const applyConnections = React.useCallback((next: MobileSavedConnection[]) => {
    connectionsRef.current = next;
    setConnections(next);
  }, []);

  const beginBusy = React.useCallback((operation: 'connect' | 'password' | 'pairing') => {
    busyRef.current = operation;
    setBusyOperation(operation);
  }, []);

  const endBusy = React.useCallback((operation: 'connect' | 'password' | 'pairing') => {
    if (busyRef.current !== operation) return;
    busyRef.current = null;
    setBusyOperation(null);
  }, []);

  React.useEffect(() => {
    let disposed = false;
    void loadMobileConnections().then((loaded) => {
      if (!disposed) applyConnections(loaded);
    });
    return () => { disposed = true; };
  }, [applyConnections]);

  const persistMetadata = React.useCallback(async (draft: Parameters<typeof persistMobileConnection>[0]) => {
    const next = await persistMobileConnection(draft);
    applyConnections(next);
    return next;
  }, [applyConnections]);

  const connect = React.useCallback(async (input: MobileConnectInput) => {
    if (busyRef.current) return;
    setError(null);
    beginBusy('connect');
    let heldTunnel: HeldRelayTunnel | undefined;
    try {
      const candidates = buildCandidatesFromInput(input);
      if (candidates.length === 0) {
        setError(t('mobile.connect.error.urlRequired'));
        return;
      }
      const saved = input.id
        ? connectionsRef.current.find((c) => c.id === input.id)
        : connectionsRef.current.find((c) => candidateSetsMatch(c.candidates, candidates));
      const label = input.label?.trim() || saved?.label || getConnectionLabel(connectionDisplayUrl({ candidates }));
      const requestHeaders = await resolveConnectionHeaders(input, candidates, saved);
      const headerUpdate = input.requestHeaders === undefined ? undefined : requestHeaders ?? null;
      const grant = input.relayGrant;
      const tokenKey = secureTokenKeyOf({ candidates, serverId: saved?.serverId });

      let token = input.clientToken?.trim() || undefined;
      const tokenIsNew = Boolean(token);
      if (!token) {
        if (isCapacitorApp()) {
          if (saved?.hasToken) {
            token = await readSecureToken(tokenKey);
            if (!token) return setError(t('mobile.connect.error.secureStorage'));
          }
        } else {
          token = saved?.clientToken;
        }
      }

      logConnect('connect:start', { candidates: candidates.map((c) => c.kind), hasToken: Boolean(token) });
      const result = await probeConnectionCandidates(candidates, token, { requestHeaders });
      if (result.status === 'ok' && result.transport.kind === 'relay') heldTunnel = result.transport.tunnel;
      logConnect('connect:probe', { status: result.status });

      if (result.status !== 'ok' && result.status !== 'needs-login') {
        setError(connectionFailureMessage(result, t));
        return;
      }
      if (result.status === 'needs-login') {
        const next = await persistMetadata({ id: saved?.id, label, candidates, requestHeaders: headerUpdate });
        setPendingConnection({
          id: next[0].id,
          label,
          candidates,
          serverId: saved?.serverId,
          relay: relayCandidateOf({ candidates }) ?? undefined,
          relayGrant: grant,
          requestHeaders,
        });
        return;
      }

      // Persist newly supplied or bootstrapped credentials before switching.
      if (result.sessionToken) token = result.sessionToken;
      if (token && (tokenIsNew || result.sessionToken) && isCapacitorApp()) {
        if (!await writeSecureToken(tokenKey, token)) return setError(t('mobile.connect.error.secureStorageWrite'));
      }
      await persistMetadata({ id: saved?.id, label, candidates, clientToken: token, pushServerId: directServerIdOf(result.transport), requestHeaders: headerUpdate });
      switchToTransport(result.transport, token ?? null, { runtimeKey: tokenKey, grant, requestHeaders });
      heldTunnel = undefined;
      onConnected();
    } catch (error) {
      console.warn('[mobile-connect] connect threw', error);
      if (error instanceof MobileHeaderStorageError) setError(t('mobile.connect.headers.error'));
      else if (error instanceof MobileConnectionStorageError) setError(t('mobile.connect.error.connectionStorage'));
      else setError(t('mobile.connect.error.invalidUrl'));
    } finally {
      releaseHeldRelayTunnel(heldTunnel);
      endBusy('connect');
    }
  }, [beginBusy, endBusy, onConnected, persistMetadata, t]);

  const redeemPairingConnection = React.useCallback(async (payload: PairingConnectionPayload) => {
    if (busyRef.current) return;
    setError(null);
    beginBusy('pairing');
    let chosen: LiveTransport | null = null;
    let adopted = false;
    try {
      const deviceCandidates = pairingCandidatesToMobile(payload.candidates);
      if (!deviceCandidates.length) return setError(t('desktopHostSwitcher.error.pairingRejected'));
      const established = await establishLiveTransport(deviceCandidates);
      if (established.status !== 'ok') return setError(connectionFailureMessage(established, t));
      chosen = established.transport;

      const redeemBody = JSON.stringify({
        pairingId: payload.pairingId,
        secret: payload.secret,
        clientLabel: 'OhPiChamber Mobile',
        clientKind: 'mobile',
        deviceName: 'OhPiChamber Mobile',
        devicePlatform: mobileDevicePlatform(),
        dedupeKey: mobileClientDedupeKey(),
      });
      const { response, failure } = await postOnLiveTransport(chosen, '/api/client-auth/pairing/redeem', {
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        redirect: 'error',
        body: redeemBody,
      });
      logConnect('pairing:redeem', { transport: chosen.kind, ok: response?.ok === true, status: response?.status ?? null, error: failure });
      if (!response || response.status === 0) return setError(t('mobile.connect.error.pairingNoResponse'));
      const { body, block } = await readMobileReply(response);
      if (block) return setError(connectionFailureMessage(block, t));
      const pairingResult = await readPairingResponse(new Response(
        [204, 205, 304].includes(response.status) ? null : JSON.stringify(body),
        { status: response.status },
      ));
      if (pairingResult.kind !== 'success') {
        if (pairingResult.kind === 'rejected') {
          setError(t('desktopHostSwitcher.error.pairingRejected'));
        } else if (pairingResult.kind === 'http-error') {
          setError(t('desktopHostSwitcher.error.pairingFailed', { status: pairingResult.status }));
        } else {
          setError(t('desktopHostSwitcher.error.pairingInvalidResponse'));
        }
        return;
      }
      const issuedToken = pairingResult.token;
      const serverLabel = pairingLabelSchema.safeParse(body).data?.server.label;
      const label = payload.label || serverLabel || getConnectionLabel(connectionDisplayUrl({ candidates: deviceCandidates }));

      const serverId = chosen.kind === 'direct' ? chosen.serverId : undefined;
      const tokenKey = secureTokenKeyOf({ candidates: deviceCandidates, serverId });
      if (isCapacitorApp()) {
        const stored = await writeSecureToken(tokenKey, issuedToken);
        if (!stored) {
          setError(t('mobile.connect.error.pairingStorage'));
          return;
        }
      }
      await persistMetadata({ label, candidates: deviceCandidates, serverId, clientToken: issuedToken });
      switchToTransport(
        chosenTransport(chosen),
        issuedToken,
        { runtimeKey: tokenKey },
      );
      adopted = chosen.kind === 'relay';
      onConnected();
    } catch (error) {
      setError(t(error instanceof MobileConnectionStorageError
        ? 'mobile.connect.error.connectionStorage'
        : 'mobile.connect.error.pairingInterrupted'));
    } finally {
      releaseLiveTransport(chosen, adopted);
      endBusy('pairing');
    }
  }, [beginBusy, endBusy, onConnected, persistMetadata, t]);

  const submitPassword = React.useCallback(async (password: string) => {
    if (!pendingConnection || !password.trim() || busyRef.current) return;
    setError(null);
    beginBusy('password');
    const operation = passwordOperationRef.current.begin();
    const isCurrentOperation = () => passwordOperationRef.current.isCurrent(operation);
    const { id, label, candidates, serverId, requestHeaders } = pendingConnection;
    const tokenKey = secureTokenKeyOf({ candidates, serverId });
    let chosen: LiveTransport | null = null;
    let adopted = false;
    try {
      const established = await establishLiveTransport(candidates, requestHeaders);
      if (established.status !== 'ok') {
        if (!isCurrentOperation()) return;
        if (established.status === 'tunnel-locked') setPendingConnection(null);
        setError(connectionFailureMessage(established, t));
        return;
      }
      chosen = established.transport;
      if (!isCurrentOperation()) return;
      const loginHeaders: Record<string, string> = {};
      if (chosen.kind === 'direct') Object.assign(loginHeaders, mobileHeadersForUrl(chosen.url, requestHeaders));
      const redirect: RequestRedirect | undefined = Object.keys(loginHeaders).length ? 'error' : undefined;
      loginHeaders['Content-Type'] = 'application/json';
      loginHeaders.Accept = 'application/json';
      logConnect('password:start', { transport: chosen.kind });
      const { response, failure } = await postOnLiveTransport(chosen, '/auth/session', {
        credentials: 'include',
        headers: loginHeaders,
        redirect,
        body: JSON.stringify({ password, trustDevice: true, issueClientToken: true, clientLabel: 'OhPiChamber Mobile', clientKind: 'mobile', devicePlatform: mobileDevicePlatform(), dedupeKey: mobileClientDedupeKey() }),
      });
      if (!isCurrentOperation()) return;
      logConnect('password:done', { ok: response?.ok === true, status: response?.status ?? null, error: failure });
      if (!response || response.status === 0) return setError(t('mobile.connect.error.unreachable'));
      const { body, block } = await readMobileReply(response);
      if (!isCurrentOperation()) return;
      if (block) {
        if (block.status === 'tunnel-locked') setPendingConnection(null);
        setError(connectionFailureMessage(block, t));
        return;
      }
      if (!response.ok) {
        setError(response.status === 401
          ? t('mobile.connect.error.passwordFailed')
          : t('mobile.connect.error.loginFailed', { status: response.status }));
        return;
      }
      const loginResult = loginSchema.safeParse(body).data;
      if (!loginResult || loginResult.authenticated === false) return setError(t('mobile.connect.error.invalidLoginResponse'));
      const issuedToken = loginResult.clientToken;
      logConnect('password:token', { issued: Boolean(issuedToken) });

      if (!issuedToken) {
        if (loginResult.authenticated && chosen.kind === 'direct' && !isCapacitorApp()) {
          await persistMetadata({ id, label, candidates, pushServerId: chosen.serverId });
          if (!isCurrentOperation()) return;
          setPendingConnection(null);
          switchToTransport({ kind: 'direct', url: chosen.url }, null, { runtimeKey: tokenKey, requestHeaders });
          onConnected();
          return;
        }
        setError(t('mobile.connect.error.invalidLoginResponse'));
        return;
      }

      if (isCapacitorApp()) {
        const stored = await writeSecureToken(tokenKey, issuedToken);
        if (!isCurrentOperation()) return;
        if (!stored) return setError(t('mobile.connect.error.secureStorageWrite'));
      }
      await persistMetadata({ id, label, candidates, clientToken: issuedToken, pushServerId: chosen.kind === 'direct' ? chosen.serverId : undefined });
      if (!isCurrentOperation()) return;
      setPendingConnection(null);
      switchToTransport(
        chosenTransport(chosen),
        issuedToken,
        { runtimeKey: tokenKey, requestHeaders },
      );
      adopted = chosen.kind === 'relay';
      if (!isCurrentOperation()) return;
      onConnected();
    } catch (error) {
      if (!isCurrentOperation()) return;
      setError(t(error instanceof MobileConnectionStorageError ? 'mobile.connect.error.connectionStorage' : 'mobile.connect.error.loginInterrupted'));
    } finally {
      releaseLiveTransport(chosen, adopted);
      if (isCurrentOperation()) endBusy('password');
    }
  }, [beginBusy, endBusy, onConnected, pendingConnection, persistMetadata, t]);

  const cancelPassword = React.useCallback(() => {
    passwordOperationRef.current.cancel();
    endBusy('password');
    setPendingConnection(null);
    setError(null);
  }, [endBusy]);

  const saveConnection = React.useCallback(async (input: MobileConnectInput): Promise<MobileSavedConnection | null> => {
    setError(null);
    let candidates = buildCandidatesFromInput(input);
    const existing = input.id ? connectionsRef.current.find((connection) => connection.id === input.id) ?? null : null;
    if (existing) {
      const inputDirects = candidates.filter((c): c is Extract<MobileTransportCandidate, { kind: 'direct' }> => c.kind === 'direct');
      const preservedHttps = directCandidates(existing).filter(
        (c) => c.url.startsWith('https://') && !inputDirects.some((n) => isSameConnectionUrl(n.url, c.url)),
      );
      const relay = relayCandidateOf(existing);
      candidates = [...inputDirects, ...preservedHttps, ...(relay ? [{ kind: 'relay' as const, relay }] : [])];
    }
    if (candidates.length === 0) {
      setError(t('mobile.connect.error.urlRequired'));
      return null;
    }
    const clientToken = input.clientToken?.trim() || undefined;
    const fallbackLabel = directCandidates({ candidates }).length === 0 && existing
      ? existing.label
      : getConnectionLabel(connectionDisplayUrl({ candidates }));
    const label = input.label?.trim() || fallbackLabel;
    try {
      const requestHeaders = input.requestHeaders === undefined ? undefined : await resolveConnectionHeaders(input, candidates, existing ?? undefined) ?? null;
      const native = isCapacitorApp();
      const previousKey = native && existing?.hasToken ? secureTokenKeyOf(existing) : undefined;
      const nextKey = secureTokenKeyOf({ candidates, serverId: existing?.serverId });
      const copyFrom = previousKey !== nextKey ? previousKey : undefined;
      if (native && (clientToken || copyFrom)) {
        const token = clientToken ?? (copyFrom && await readSecureToken(copyFrom));
        if (!token || !await writeSecureToken(nextKey, token)) {
          setError(t('mobile.connect.error.secureStorage'));
          return null;
        }
      }
      const next = await persistMetadata({ id: input.id, label, candidates, clientToken, requestHeaders });
      if (existing && isActiveRuntimeConnection(existing) && !isRelayModeActive() && input.requestHeaders !== undefined) {
        switchToTransport({ kind: 'direct', url: getRuntimeApiBaseUrl() }, getRuntimeBearerTokenSync() || null, {
          runtimeKey: getRuntimeKey(), requestHeaders: requestHeaders ?? undefined,
        });
      }
      return next[0] ?? null;
    } catch {
      setError(t('mobile.connect.headers.error'));
      return null;
    }
  }, [persistMetadata, t]);

  const removeConnection = React.useCallback(async (id: string): Promise<MobileSavedConnection | null> => {
    const removed = connectionsRef.current.find((connection) => connection.id === id) ?? null;
    try {
      const next = await deleteMobileConnection(id);
      applyConnections(next);
      return removed;
    } catch {
      setError(t('mobile.connect.headers.error'));
      return null;
    }
  }, [applyConnections, t]);

  return {
    connections,
    isBusy: busyOperation !== null,
    isPasswordBusy: busyOperation === 'password',
    error,
    pendingConnection,
    connect,
    redeemPairingConnection,
    submitPassword,
    cancelPassword,
    saveConnection,
    removeConnection,
    setError,
  };
};
