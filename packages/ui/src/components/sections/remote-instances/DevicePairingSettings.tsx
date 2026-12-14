import { SettingsInlineLink } from '@/components/sections/shared/SettingsInlineLink';
import { problemMessage } from '@/lib/problemMessage';
import React from 'react';
import QRCode from 'qrcode';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SettingsSection, SettingsCheckboxRow, SETTINGS_SPACE_ROW_CLASS } from '@/components/sections/shared/SettingsSection';
import { useUIStore } from '@/stores/useUIStore';
import { toast } from '@/components/ui';
import { Radio } from '@/components/ui/radio';
import { Icon } from '@/components/icon/Icon';
import { cn } from '@/lib/utils';
import { formatDateTimeForPreference } from '@/lib/timeFormat';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { PendingPairingRecord, RemoteClientRecord } from '@/lib/api/types';
import {
  buildPairingConnectionPayload,
  encodePairingConnectionPayload,
  type PairingEndpointCandidate,
} from '@/lib/connectionPayload';
import { RelayConflictNotice } from './RelayConflictNotice';
import { desktopHostsGet, desktopHostsSet, normalizeHostUrl } from '@/lib/desktopHosts';
import { getDesktopLanAddress, isDesktopLocalOriginActive, isDesktopShell } from '@/lib/desktop';
import { loadDesktopSettings } from '@/lib/persistence';
import { getRuntimeApiBaseUrl, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { Form } from '@base-ui/react/form';
import { StatusDot } from './StatusDot';

const devicePlatformLabel = (platform?: string | null): string | null => {
  switch ((platform || '').toLowerCase()) {
    case 'ios': return 'iOS';
    case 'android': return 'Android';
    case 'macos':
    case 'darwin': return 'macOS';
    case 'windows':
    case 'win32': return 'Windows';
    case 'linux': return 'Linux';
    default: return null;
  }
};

const getRuntimePort = (): number | null => {
  if (typeof window === 'undefined') {
    return null;
  }

  const runtimeApiBaseUrl = getRuntimeApiBaseUrl();
  const portSource = runtimeApiBaseUrl || window.location.href;
  try {
    const port = Number(new URL(portSource).port || window.location.port);
    return Number.isFinite(port) && port > 0 ? port : null;
  } catch {
    const port = Number(window.location.port);
    return Number.isFinite(port) && port > 0 ? port : null;
  }
};

const isLoopbackUrl = (value: string): boolean => {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
};

const resolvePairingServerUrl = async (): Promise<string> => {
  const fallback = normalizeHostUrl(getRuntimeApiBaseUrl()) || window.location.origin;
  if (!isDesktopShell() || !isDesktopLocalOriginActive()) {
    return fallback;
  }

  const settings = await loadDesktopSettings();
  if (settings?.desktopLanAccessActive !== true) {
    return fallback;
  }

  const address = await getDesktopLanAddress();
  const port = getRuntimePort();
  if (!address || !port) {
    return fallback;
  }

  return `http://${address}:${port}`;
};

export const DevicePairingSettings: React.FC = () => {
  const { t } = useI18n();
  const timeFormatPreference = useUIStore((state) => state.timeFormatPreference);
  const { clientAuth } = useRuntimeAPIs();
  const [remoteClients, setRemoteClients] = React.useState<RemoteClientRecord[]>([]);
  const [pendingPairings, setPendingPairings] = React.useState<PendingPairingRecord[]>([]);
  const [remoteClientsLoading, setRemoteClientsLoading] = React.useState(false);
  const [remoteClientLabel, setRemoteClientLabel] = React.useState('');
  const [remoteClientError, setRemoteClientError] = React.useState<string | null>(null);
  const [pairingUrl, setPairingUrl] = React.useState<string | null>(null);
  const [createdPairingId, setCreatedPairingId] = React.useState<string | null>(null);
  const [pairingQrDataUrl, setPairingQrDataUrl] = React.useState<string | null>(null);
  const [pairingCopied, setPairingCopied] = React.useState(false);
  const [addDeviceOpen, setAddDeviceOpen] = React.useState(false);
  const [addDevicePhase, setAddDevicePhase] = React.useState<'configure' | 'result'>('configure');
  const [addDeviceCreating, setAddDeviceCreating] = React.useState(false);
  const [addDeviceTransport, setAddDeviceTransport] = React.useState<'local' | 'lan' | 'relay'>('relay');
  const [addDeviceFallback, setAddDeviceFallback] = React.useState(true);
  const [transportOptions, setTransportOptions] = React.useState<{ localUrl: string | null; lanUrl: string | null; relayAvailable: boolean } | null>(null);
  const lanTransportHint = (() => {
    if (!transportOptions || transportOptions.lanUrl) {
      return t('settings.remoteInstances.clientAuth.addDevice.transport.lanHint');
    }
    return (
      <>
        {t('settings.hostNetwork.lanUnavailable')}
        {' '}
        <SettingsInlineLink
          onClick={() => {
            setAddDeviceOpen(false);
            useUIStore.getState().openSettingsAt('general', 'sessions.desktop-ui-password');
          }}
        >
          {t('settings.hostNetwork.entry')}
        </SettingsInlineLink>
      </>
    );
  })();
  // The Paired Devices list is for devices someone else paired. The desktop
  // shell's own loopback record (`desktop-local`) is the operator's own token,
  // not a remote device, so it is filtered out of the user-facing list. The raw
  // records still drive pairing and revocation handling below.
  const pairedDevices = React.useMemo(
    () => remoteClients.filter((client) => client.clientKind !== 'desktop-local'),
    [remoteClients],
  );
  const revokedClientCount = React.useMemo(
    () => pairedDevices.filter((client) => Boolean(client.revokedAt)).length,
    [pairedDevices],
  );
  const loadRemoteClients = React.useCallback(async (options?: { silent?: boolean }) => {
    if (!clientAuth) return;
    if (!options?.silent) setRemoteClientsLoading(true);
    if (!options?.silent) setRemoteClientError(null);
    try {
      const [clients, pending] = await Promise.all([
        clientAuth.listClients(),
        clientAuth.listPendingPairings().catch(() => null),
      ]);
      setRemoteClients(clients);
      if (pending) setPendingPairings(pending);
    } catch (err) {
      if (!options?.silent) setRemoteClientError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!options?.silent) setRemoteClientsLoading(false);
    }
  }, [clientAuth]);

  const pairingSeenPendingRef = React.useRef(false);
  React.useEffect(() => {
    if (!addDeviceOpen || addDevicePhase !== 'result' || !createdPairingId) return;
    if (pendingPairings.some((pending) => pending.id === createdPairingId)) {
      pairingSeenPendingRef.current = true;
      return;
    }
    if (!pairingSeenPendingRef.current) return;
    setCreatedPairingId(null);
    setAddDeviceOpen(false);
    if (remoteClients.some((client) => client.pairingId === createdPairingId)) {
      toast.success(t('settings.remoteInstances.clientAuth.addDevice.connectedToast'));
    }
  }, [addDeviceOpen, addDevicePhase, createdPairingId, pendingPairings, remoteClients, t]);

  const cancelPendingPairing = React.useCallback(async (id: string) => {
    if (!clientAuth) return;
    try {
      await clientAuth.cancelPairing(id);
      setPendingPairings((prev) => prev.filter((entry) => entry.id !== id));
      await loadRemoteClients({ silent: true });
    } catch (err) {
      setRemoteClientError(err instanceof Error ? err.message : String(err));
    }
  }, [clientAuth, loadRemoteClients]);

  React.useEffect(() => {
    if (!clientAuth) return;
    void loadRemoteClients();
    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void loadRemoteClients({ silent: true });
    }, 5_000);
    return () => window.clearInterval(interval);
  }, [clientAuth, loadRemoteClients]);

  const resolveTransportOptions = React.useCallback(async (): Promise<{ localUrl: string | null; lanUrl: string | null; relayAvailable: boolean }> => {
    if (clientAuth?.getPairingTransports) {
      const transports = await clientAuth.getPairingTransports();
      return { localUrl: transports.local, lanUrl: transports.lan, relayAvailable: transports.relayAvailable };
    }
    const port = getRuntimePort();
    const localUrl = port ? `http://127.0.0.1:${port}` : (isLoopbackUrl(window.location.origin) ? window.location.origin : null);
    let lanUrl: string | null = null;
    try {
      const resolved = normalizeHostUrl(await resolvePairingServerUrl());
      lanUrl = resolved && !isLoopbackUrl(resolved) ? resolved : null;
    } catch {
      // keep null
    }
    return { localUrl, lanUrl, relayAvailable: false };
  }, [clientAuth]);

  const openAddDevice = React.useCallback(async () => {
    setRemoteClientError(null);
    setPairingUrl(null);
    setPairingQrDataUrl(null);
    setPairingCopied(false);
    setCreatedPairingId(null);
    setAddDevicePhase('configure');
    setAddDeviceFallback(true);
    setTransportOptions(null);
    setAddDeviceOpen(true);
    try {
      const opts = await resolveTransportOptions();
      setTransportOptions(opts);
      setAddDeviceTransport(opts.relayAvailable ? 'relay' : opts.lanUrl ? 'lan' : 'local');
    } catch (error) {
      setRemoteClientError(problemMessage(error, t('settings.hostNetwork.transportFailed')));
    }
  }, [resolveTransportOptions, t]);

  const createPairingLink = React.useCallback(async () => {
    if (!clientAuth?.createPairingSession || !transportOptions) return;
    setRemoteClientError(null);
    setAddDeviceCreating(true);
    try {
      const label = remoteClientLabel.trim() || undefined;
      let serverUrl: string | undefined;
      let includeRelay: boolean;
      let includeDirect = true;
      if (addDeviceTransport === 'local') {
        serverUrl = transportOptions.localUrl ?? undefined;
        includeRelay = false;
      } else if (addDeviceTransport === 'lan') {
        serverUrl = transportOptions.lanUrl ?? undefined;
        includeRelay = addDeviceFallback && Boolean(transportOptions.relayAvailable);
      } else if (addDeviceFallback && transportOptions.lanUrl) {
        serverUrl = transportOptions.lanUrl;
        includeRelay = true;
      } else {
        includeDirect = false;
        includeRelay = true;
      }
      const { pairing, server } = await clientAuth.createPairingSession({
        label,
        allowedClientKinds: ['mobile', 'desktop'],
        serverUrl,
        includeRelay,
        includeDirect,
      });
      const payload = buildPairingConnectionPayload({
        pairingId: pairing.id,
        secret: pairing.secret,
        label: server.label,
        fingerprint: pairing.fingerprint ?? undefined,
        expiresAt: pairing.expiresAt,
        candidates: server.candidates as unknown as PairingEndpointCandidate[],
      });
      const encoded = encodePairingConnectionPayload(payload);
      setPairingUrl(encoded);
      setPairingQrDataUrl(await QRCode.toDataURL(encoded, { width: 1024, margin: 2, errorCorrectionLevel: 'L' }));
      setPairingCopied(false);
      pairingSeenPendingRef.current = false;
      setCreatedPairingId(pairing.id);
      setAddDevicePhase('result');
      await loadRemoteClients({ silent: true });
    } catch (err) {
      setRemoteClientError(err instanceof Error ? err.message : String(err));
    } finally {
      setAddDeviceCreating(false);
    }
  }, [clientAuth, transportOptions, addDeviceTransport, addDeviceFallback, remoteClientLabel, loadRemoteClients]);

  const handleCopyPairing = React.useCallback(() => {
    if (!pairingUrl) return;
    void copyTextToClipboard(pairingUrl).then((result) => {
      if (!result.ok) return;
      setPairingCopied(true);
      window.setTimeout(() => setPairingCopied(false), 2000);
    });
  }, [pairingUrl]);

  const revokeRemoteClient = React.useCallback(async (client: RemoteClientRecord) => {
    if (!clientAuth) return;
    const isLocalDesktopClient = client.clientKind === 'desktop-local';
    setRemoteClientError(null);
    try {
      await clientAuth.revokeClient(client.id);
      if (isLocalDesktopClient && isDesktopShell()) {
        const config = await desktopHostsGet();
        await desktopHostsSet({
          hosts: config.hosts,
          defaultHostId: config.defaultHostId,
          initialHostChoiceCompleted: config.initialHostChoiceCompleted,
          localClientToken: null,
        });
        setRemoteClients((clients) => clients.map((entry) => entry.id === client.id
          ? { ...entry, revokedAt: new Date().toISOString() }
          : entry));
        switchRuntimeEndpoint({ apiBaseUrl: getRuntimeApiBaseUrl(), clientToken: null, runtimeKey: 'local' });
        return;
      }
      await loadRemoteClients();
    } catch (err) {
      setRemoteClientError(err instanceof Error ? err.message : String(err));
    }
  }, [clientAuth, loadRemoteClients]);

  const purgeRevokedRemoteClients = React.useCallback(async () => {
    if (!clientAuth) return;
    setRemoteClientError(null);
    try {
      await clientAuth.purgeRevokedClients();
      await loadRemoteClients();
    } catch (err) {
      setRemoteClientError(err instanceof Error ? err.message : String(err));
    }
  }, [clientAuth, loadRemoteClients]);

  if (!clientAuth) return null;
  return (
    <>
      <SettingsSection
        title={t('settings.remoteInstances.clientAuth.title')}
        info={t('settings.remoteInstances.clientAuth.description')}
        settingsItem="remote-instances.client-auth"
        contentClassName={SETTINGS_SPACE_ROW_CLASS}
      >
        <RelayConflictNotice clientAuth={clientAuth} />
        <div>
          <Button type="button" size="xs" className="!font-normal" onClick={() => void openAddDevice()}>
            <Icon name="add" className="h-3.5 w-3.5" />
            {t('settings.remoteInstances.clientAuth.actions.addDevice')}
          </Button>
        </div>
        <div className="flex flex-col gap-1">
          {revokedClientCount > 0 ? (
            <div className="flex justify-end">
              <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => void purgeRevokedRemoteClients()}>
                {t('settings.remoteInstances.clientAuth.actions.clearRevoked')}
              </Button>
            </div>
          ) : null}
          {remoteClientsLoading && pairedDevices.length === 0 && pendingPairings.length === 0 ? (
            <p className="typography-meta text-muted-foreground">{t('settings.remoteInstances.clientAuth.state.loading')}</p>
          ) : pairedDevices.length === 0 && pendingPairings.length === 0 ? (
            <p className="typography-meta text-muted-foreground">{t('settings.remoteInstances.clientAuth.state.empty')}</p>
          ) : (
            <>
              {pendingPairings.map((pending) => (
                <div key={`pending-${pending.id}`} className="flex items-center justify-between gap-3 py-1.5">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <StatusDot className="bg-[var(--status-warning)]" waiting />
                      <p className="typography-ui-label text-foreground truncate">{pending.label || t('settings.remoteInstances.clientAuth.field.labelPlaceholder')}</p>
                      {pending.usesRelay ? (
                        <span className="typography-micro text-muted-foreground oc-tile-inset px-1 rounded shrink-0 leading-none pb-px">{t('settings.remoteInstances.clientAuth.state.viaRelay')}</span>
                      ) : null}
                    </div>
                    <p className="typography-micro text-muted-foreground truncate">{t('settings.remoteInstances.clientAuth.state.pending')}</p>
                  </div>
                  <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => void cancelPendingPairing(pending.id)}>
                    {t('settings.common.actions.cancel')}
                  </Button>
                </div>
              ))}
              {pairedDevices.map((client) => {
                // Live presence: the server refreshes lastUsedAt on every
                // authenticated request (writes throttled to 60s), so a
                // device with activity in the last 90s is connected NOW.
                // The list polls every 5s, keeping this fresh.
                const lastUsedMs = client.lastUsedAt ? Date.parse(client.lastUsedAt) : Number.NaN;
                const isOnline = !client.revokedAt
                  && Number.isFinite(lastUsedMs) && Date.now() - lastUsedMs < 90_000;
                const statusText = client.revokedAt
                  ? t('settings.remoteInstances.clientAuth.state.revoked')
                  : isOnline
                    ? (client.lastTransport === 'relay'
                      ? t('settings.remoteInstances.clientAuth.state.connectedRelay')
                      : t('settings.remoteInstances.clientAuth.state.connectedDirect'))
                    : Number.isFinite(lastUsedMs)
                      ? t('settings.remoteInstances.clientAuth.lastUsed', {
                        date: formatDateTimeForPreference(lastUsedMs, timeFormatPreference, {
                          month: 'short',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                        }),
                      })
                      : t('settings.remoteInstances.clientAuth.neverUsed');
                return (
                  <div key={client.id} className="flex items-center justify-between gap-3 py-1.5">
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className={cn(
                          'size-1.5 shrink-0 rounded-full',
                          client.revokedAt ? 'bg-muted-foreground/20' : isOnline ? 'bg-[var(--status-success)]' : 'bg-muted-foreground/30',
                        )} />
                        <p className="typography-ui-label text-foreground truncate">{client.label}</p>
                        {devicePlatformLabel(client.devicePlatform) ? (
                          <span className="typography-micro text-muted-foreground oc-tile-inset px-1 rounded shrink-0 leading-none pb-px">
                            {devicePlatformLabel(client.devicePlatform)}
                          </span>
                        ) : null}
                        <span className={cn('typography-micro truncate', isOnline && !client.revokedAt ? 'text-[var(--status-success)]' : 'text-muted-foreground')}>{statusText}</span>
                      </div>
                    </div>
                    <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => void revokeRemoteClient(client)} disabled={Boolean(client.revokedAt)}>
                      {t('settings.remoteInstances.clientAuth.actions.revoke')}
                    </Button>
                  </div>
                );
              })}
            </>
          )}
        </div>
        {remoteClientError ? <p dir="auto" className="typography-meta text-[var(--status-error)]">{remoteClientError}</p> : null}
      </SettingsSection>
      <Dialog open={addDeviceOpen} onOpenChange={setAddDeviceOpen}>
        <DialogContent className={addDevicePhase === 'result' ? 'sm:max-w-lg' : 'sm:max-w-md'}>
          <DialogHeader>
            <DialogTitle>{addDevicePhase === 'result' ? t('settings.remoteInstances.clientAuth.qrDialogTitle') : t('settings.remoteInstances.clientAuth.actions.addDevice')}</DialogTitle>
            <DialogDescription>{addDevicePhase === 'result' ? t('settings.remoteInstances.clientAuth.qrScanHint') : t('settings.remoteInstances.clientAuth.addDevice.subtitle')}</DialogDescription>
          </DialogHeader>
          {addDevicePhase === 'configure' ? (
            <Form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void createPairingLink(); }}>
              <Input
                className="h-8"
                value={remoteClientLabel}
                onChange={(event) => setRemoteClientLabel(event.target.value)}
                placeholder={t('settings.remoteInstances.clientAuth.field.labelPlaceholder')}
                autoFocus
              />
              <div className="space-y-1.5">
                <p className="typography-ui-label text-foreground">{t('settings.remoteInstances.clientAuth.addDevice.transportLabel')}</p>
                <div role="radiogroup" aria-label={t('settings.remoteInstances.clientAuth.addDevice.transportLabel')} className="space-y-1.5">
                  {([
                    { key: 'relay' as const, label: t('settings.remoteInstances.clientAuth.addDevice.transport.relay'), hint: t('settings.remoteInstances.clientAuth.addDevice.transport.relayHint'), available: Boolean(transportOptions?.relayAvailable) },
                    { key: 'lan' as const, label: t('settings.remoteInstances.clientAuth.addDevice.transport.lan'), hint: lanTransportHint, available: Boolean(transportOptions?.lanUrl) },
                    { key: 'local' as const, label: t('settings.remoteInstances.clientAuth.addDevice.transport.local'), hint: t('settings.remoteInstances.clientAuth.addDevice.transport.localHint'), available: Boolean(transportOptions?.localUrl) },
                  ]).map((option) => {
                    const selected = addDeviceTransport === option.key;
                    return (
                      <div
                        key={option.key}
                        className={cn('flex items-start gap-2 py-0.5', option.available ? 'cursor-pointer' : 'opacity-45')}
                        onClick={() => { if (option.available) setAddDeviceTransport(option.key); }}
                        role="presentation"
                      >
                        <Radio
                          checked={selected}
                          disabled={!option.available}
                          onChange={() => setAddDeviceTransport(option.key)}
                          ariaLabel={option.label}
                          className="mt-0.5"
                        />
                        <div className="min-w-0">
                          <p className={cn('typography-ui-label font-normal', selected ? 'text-foreground' : 'oc-title-rest')}>{option.label}</p>
                          <p className="typography-meta text-muted-foreground">{option.hint}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {(addDeviceTransport === 'lan' && transportOptions?.relayAvailable
                  || addDeviceTransport === 'relay' && transportOptions?.lanUrl) ? (
                  <SettingsCheckboxRow
                    checked={addDeviceFallback}
                    onChange={setAddDeviceFallback}
                    label={t(addDeviceTransport === 'lan'
                      ? 'settings.remoteInstances.clientAuth.addDevice.fallback.relay'
                      : 'settings.remoteInstances.clientAuth.addDevice.fallback.preferLocal')}
                  />
                ) : null}
              </div>
              {remoteClientError && (
                <div role="alert" className="flex flex-wrap items-center gap-2">
                  <p dir="auto" className="typography-meta text-[var(--status-error)]">{remoteClientError}</p>
                  {!transportOptions && (
                    <Button size="xs" type="button" variant="outline" onClick={() => void openAddDevice()}>
                      {t('settings.hostNetwork.retry')}
                    </Button>
                  )}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" size="xs" className="!font-normal" onClick={() => setAddDeviceOpen(false)} disabled={addDeviceCreating}>{t('settings.common.actions.cancel')}</Button>
                <Button type="submit" size="xs" className="!font-normal" disabled={addDeviceCreating || !transportOptions}>{t('settings.remoteInstances.clientAuth.addDevice.create')}</Button>
              </div>
            </Form>
          ) : (
            <div className="space-y-3">
              {pairingQrDataUrl ? (
                <div className="flex justify-center">
                  <img src={pairingQrDataUrl} alt={t('settings.remoteInstances.clientAuth.qrAlt')} className="w-full max-w-[420px] rounded-md bg-white p-4" />
                </div>
              ) : null}
              {pairingUrl ? (
                <div className="oc-tile-inset flex items-center gap-2 rounded-md p-2">
                  <code dir="ltr" className="min-w-0 flex-1 truncate typography-code text-muted-foreground">{pairingUrl}</code>
                  <Button type="button" variant="outline" size="xs" className="!font-normal shrink-0" onClick={handleCopyPairing}>
                    <Icon name={pairingCopied ? 'check' : 'file-copy'} className={cn('h-3.5 w-3.5', pairingCopied && 'text-[var(--status-success)]')} />
                    {pairingCopied ? t('settings.remoteInstances.clientAuth.actions.copied') : t('settings.common.actions.copyAll')}
                  </Button>
                </div>
              ) : null}
              <div className="flex justify-end">
                <Button type="button" size="xs" className="!font-normal" onClick={() => setAddDeviceOpen(false)}>{t('settings.remoteInstances.clientAuth.addDevice.done')}</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
};
