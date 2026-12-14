import { fetchBypassingRuntimeBridge } from '@/lib/runtime-fetch';
import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SettingsSection, SettingsGroupTitle, SETTINGS_SPACE_ROW_CLASS } from '@/components/sections/shared/SettingsSection';
import { SettingsInfoHint } from '@/components/sections/shared/SettingsInfoHint';
import { Icon } from '@/components/icon/Icon';
import { cn } from '@/lib/utils';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { parsePairingConnectionPayload, type PairingEndpointCandidate } from '@/lib/connectionPayload';
import { readPairingResponse } from '@/lib/pairingResponse';
import {
  desktopHostProbe,
  desktopHostsGet,
  desktopHostsSet,
  desktopInstallIdGet,
  getDesktopHostApiUrl,
  normalizeHostUrl,
  probeRelayDesktopHost,
  redactSensitiveUrl,
  resolveDesktopHostUrl,
  relayHostDisplayUrl,
  type DesktopHost,
  type DesktopHostRelay,
  type HostProbeResult,
} from '@/lib/desktopHosts';
import { createRelayTunnelClient } from '@/lib/relay/tunnel-client';
import { problemMessage } from '@/lib/problemMessage';
import { Form } from '@base-ui/react/form';
import { StatusDot } from './StatusDot';

const createHostId = (): string => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : `host-${Date.now()}-${Math.random().toString(16).slice(2)}`);

const desktopPlatformName = (): string | undefined => {
  if (typeof navigator === 'undefined') return undefined;
  const ua = (navigator.userAgent || '').toLowerCase();
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('win')) return 'windows';
  if (ua.includes('linux')) return 'linux';
  return undefined;
};

const isRelayOnlyHost = (host: DesktopHost): boolean => Boolean(host.relay) && !normalizeHostUrl(host.url);

type HeaderDraft = {
  id: string;
  name: string;
  value: string;
};

const createHeaderDraft = (name = '', value = ''): HeaderDraft => ({
  id: typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `header-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  name,
  value,
});

const isReservedRequestHeaderName = (name: string): boolean => name.trim().toLowerCase() === 'authorization';

const buildRequestHeaders = (headers: HeaderDraft[]): Record<string, string> | undefined => {
  const next: Record<string, string> = {};
  for (const header of headers) {
    const name = header.name.trim();
    const value = header.value.trim();
    if (name && value && !isReservedRequestHeaderName(name)) next[name] = value;
  }
  return Object.keys(next).length > 0 ? next : undefined;
};

const readRequestHeaderDrafts = (headers: Record<string, string> | undefined): HeaderDraft[] => {
  return Object.entries(headers || {}).map(([name, value]) => createHeaderDraft(name, value));
};

const navigateToUrl = (rawUrl: string): void => {
  const target = rawUrl.trim();
  if (!target) {
    return;
  }
  try {
    window.location.assign(target);
  } catch {
    window.location.href = target;
  }
};

export const DirectHostSettings: React.FC = () => {
  const { t } = useI18n();
  const [directHosts, setDirectHosts] = React.useState<DesktopHost[]>([]);
  const [directHostStatus, setDirectHostStatus] = React.useState<Record<string, HostProbeResult>>({});
  const [directDefaultHostId, setDirectDefaultHostId] = React.useState<string | null>('local');
  const [directLoading, setDirectLoading] = React.useState(false);
  const [directSaving, setDirectSaving] = React.useState(false);
  const [directLabel, setDirectLabel] = React.useState('');
  const [directUrl, setDirectUrl] = React.useState('');
  const [directToken, setDirectToken] = React.useState('');
  const [directHeaders, setDirectHeaders] = React.useState<HeaderDraft[]>([]);
  const [directConnectLink, setDirectConnectLink] = React.useState('');
  const [directError, setDirectError] = React.useState<string | null>(null);
  const [directAddDialogOpen, setDirectAddDialogOpen] = React.useState(false);
  const [directImportDialogOpen, setDirectImportDialogOpen] = React.useState(false);
  const [directImporting, setDirectImporting] = React.useState(false);
  const [directEditingId, setDirectEditingId] = React.useState<string | null>(null);
  const directEditingHost = directEditingId ? directHosts.find((host) => host.id === directEditingId) ?? null : null;
  const directEditingRelayOnly = directEditingHost ? isRelayOnlyHost(directEditingHost) : false;

  const closeEditor = React.useCallback(() => {
    setDirectEditingId(null);
    setDirectAddDialogOpen(false);
    setDirectLabel('');
    setDirectUrl('');
    setDirectToken('');
    setDirectHeaders([]);
    setDirectError(null);
  }, []);

  const loadDirectHosts = React.useCallback(async () => {
    setDirectLoading(true);
    setDirectError(null);
    try {
      const config = await desktopHostsGet();
      setDirectHosts(config.hosts || []);
      setDirectDefaultHostId(config.defaultHostId || 'local');
    } catch (err) {
      setDirectError(err instanceof Error ? err.message : String(err));
    } finally {
      setDirectLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadDirectHosts();
  }, [loadDirectHosts]);

  const persistDirectHosts = React.useCallback(async (hosts: DesktopHost[], defaultHostId: string | null = directDefaultHostId) => {
    setDirectSaving(true);
    setDirectError(null);
    try {
      await desktopHostsSet({ hosts, defaultHostId, initialHostChoiceCompleted: true });
      setDirectHosts(hosts);
      setDirectDefaultHostId(defaultHostId);
      return true;
    } catch (err) {
      setDirectError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setDirectSaving(false);
    }
  }, [directDefaultHostId]);

  const importDirectConnectLink = React.useCallback(async () => {
    setDirectError(null);
    const payload = parsePairingConnectionPayload(directConnectLink);
    if (!payload) {
      setDirectError(t('settings.remoteInstances.direct.error.invalidConnectLink'));
      return;
    }
    const installId = await desktopInstallIdGet().catch(() => '');
    const redeemBody = JSON.stringify({
      pairingId: payload.pairingId,
      secret: payload.secret,
      clientLabel: payload.label || 'OhPiChamber Desktop',
      clientKind: 'desktop',
      deviceName: 'OhPiChamber Desktop',
      devicePlatform: desktopPlatformName(),
      ...(installId ? { dedupeKey: `desktop:${installId}` } : {}),
    });
    const redeemInit: RequestInit = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: redeemBody,
    };
    let pairingError: string | null = null;
    const tokenFromResponse = async (response: Response): Promise<string | null> => {
      const result = await readPairingResponse(response);
      switch (result.kind) {
        case 'success':
          return result.token;
        case 'rejected':
          pairingError = t('desktopHostSwitcher.error.pairingRejected');
          break;
        case 'http-error':
          pairingError ??= t('desktopHostSwitcher.error.pairingFailed', { status: result.status });
          break;
        case 'invalid-response':
          pairingError ??= t('desktopHostSwitcher.error.pairingInvalidResponse');
          break;
      }
      return null;
    };

    const ordered = [...payload.candidates].sort(
      (a, b) => (a.type === 'relay' ? 1 : 0) - (b.type === 'relay' ? 1 : 0),
    );

    let redeemed:
      | { kind: 'direct'; url: string; token: string }
      | { kind: 'relay'; relay: DesktopHostRelay; token: string }
      | null = null;

    for (const candidate of ordered) {
      if (candidate.type === 'relay') {
        const tunnel = createRelayTunnelClient({
          relayUrl: candidate.relayUrl,
          serverId: candidate.serverId,
          hostEncPubJwk: candidate.hostEncPubJwk,
          ...(candidate.grant ? { grant: candidate.grant } : {}),
        });
        try {
          const response = await tunnel.fetch('/api/client-auth/pairing/redeem', { ...redeemInit, signal: AbortSignal.timeout(15_000) });
          const token = await tokenFromResponse(response);
          if (token) {
            redeemed = {
              kind: 'relay',
              relay: { relayUrl: candidate.relayUrl, serverId: candidate.serverId, hostEncPubJwk: candidate.hostEncPubJwk },
              token,
            };
            break;
          }
        } catch {
          // Relay unreachable / handshake failed — try the next candidate.
        } finally {
          tunnel.close();
        }
        continue;
      }
      const candidateUrl = normalizeHostUrl(candidate.url);
      if (!candidateUrl) continue;
      try {
        const response = await fetchBypassingRuntimeBridge(`${candidateUrl}/api/client-auth/pairing/redeem`, { ...redeemInit, signal: AbortSignal.timeout(15_000) });
        const token = await tokenFromResponse(response);
        if (token) {
          redeemed = { kind: 'direct', url: candidateUrl, token };
          break;
        }
      } catch {
        // Unreachable candidate — try the next one.
      }
    }

    if (!redeemed) {
      setDirectError(pairingError || t('mobile.connect.error.unreachable'));
      return;
    }

    const linkRelayCandidate = payload.candidates.find(
      (candidate): candidate is Extract<PairingEndpointCandidate, { type: 'relay' }> => candidate.type === 'relay',
    );
    const relay: DesktopHostRelay | undefined = redeemed.kind === 'relay'
      ? redeemed.relay
      : linkRelayCandidate
        ? { relayUrl: linkRelayCandidate.relayUrl, serverId: linkRelayCandidate.serverId, hostEncPubJwk: linkRelayCandidate.hostEncPubJwk }
        : undefined;
    const firstDirectUrl = payload.candidates
      .filter((candidate): candidate is Extract<PairingEndpointCandidate, { type: 'lan' | 'tunnel' }> => candidate.type !== 'relay')
      .map((candidate) => normalizeHostUrl(candidate.url))
      .find((value): value is string => Boolean(value));
    const directUrl = redeemed.kind === 'direct' ? redeemed.url : firstDirectUrl;
    const { token } = redeemed;

    const url = directUrl || (relay ? relayHostDisplayUrl(relay.serverId) : null);
    if (!url) {
      setDirectError(t('settings.remoteInstances.direct.error.invalidConnectLink'));
      return;
    }
    const transportFields = {
      url,
      apiUrl: directUrl || undefined,
      clientToken: token,
      ...(relay ? { relay } : {}),
    };
    const existing = directHosts.find((host) => (
      relay ? host.relay?.serverId === relay.serverId : (!host.relay && normalizeHostUrl(host.apiUrl || host.url) === url)
    ));
    if (existing) {
      const nextHosts = directHosts.map((host) => host.id === existing.id
        ? { ...host, label: payload.label || host.label, ...transportFields }
        : host);
      if (!await persistDirectHosts(nextHosts, directDefaultHostId)) return;
    } else {
      if (!await persistDirectHosts([{ id: createHostId(), label: payload.label || redactSensitiveUrl(url), ...transportFields }, ...directHosts], directDefaultHostId)) return;
    }
    setDirectConnectLink('');
    setDirectError(null);
    setDirectImportDialogOpen(false);
  }, [directConnectLink, directDefaultHostId, directHosts, persistDirectHosts, t]);

  const handleRemoveDirectHost = React.useCallback(async (id: string) => {
    const nextHosts = directHosts.filter((host) => host.id !== id);
    const nextDefault = directDefaultHostId === id ? 'local' : directDefaultHostId;
    if (!await persistDirectHosts(nextHosts, nextDefault)) return;
    if (directEditingId === id) {
      setDirectEditingId(null);
    }
  }, [directDefaultHostId, directEditingId, directHosts, persistDirectHosts]);

  const beginEditDirectHost = React.useCallback((host: DesktopHost) => {
    setDirectEditingId(host.id);
    setDirectLabel(host.label);
    setDirectUrl(host.apiUrl || host.url);
    setDirectToken(host.clientToken || '');
    setDirectHeaders(readRequestHeaderDrafts(host.requestHeaders));
    setDirectError(null);
  }, []);

  const saveDirectHost = async () => {
    if (directSaving) return;
    if (directEditingHost && directEditingRelayOnly) {
      const label = directLabel.trim() || directEditingHost.label;
      const next = directHosts.map((host) => host.id === directEditingHost.id ? { ...host, label } : host);
      if (await persistDirectHosts(next)) closeEditor();
      return;
    }
    const resolved = resolveDesktopHostUrl(directUrl);
    if (!resolved) {
      setDirectError(t('desktopHostSwitcher.error.invalidUrl'));
      return;
    }
    const url = resolved.persistedUrl;
    const fields = {
      label: directLabel.trim() || redactSensitiveUrl(url),
      url,
      apiUrl: url,
      clientToken: directToken.trim() || undefined,
      requestHeaders: buildRequestHeaders(directHeaders),
    };
    const next = directEditingId
      ? directHosts.map((host) => host.id === directEditingId ? { ...host, ...fields } : host)
      : [{ id: createHostId(), ...fields }, ...directHosts];
    if (!await persistDirectHosts(next)) return;
    closeEditor();
    if (resolved.redeemUrl) navigateToUrl(resolved.redeemUrl);
  };

  const setDefaultDirectHost = React.useCallback(async (id: string) => {
    await persistDirectHosts(directHosts, id);
  }, [directHosts, persistDirectHosts]);

  React.useEffect(() => {
    if (directHosts.length === 0) return;
    let cancelled = false;
    void Promise.all(directHosts.map(async (host): Promise<[string, HostProbeResult]> => {
      const relayProbe = () => probeRelayDesktopHost(host.relay!, { clientToken: host.clientToken || null, requestHeaders: host.requestHeaders || null }).catch((): HostProbeResult => ({ status: 'unreachable', latencyMs: 0 }));
      if (host.relay && !host.apiUrl) {
        return [host.id, await relayProbe()];
      }
      const url = normalizeHostUrl(getDesktopHostApiUrl(host));
      if (!url) {
        return [host.id, host.relay ? await relayProbe() : { status: 'unreachable', latencyMs: 0 }];
      }
      const direct = await desktopHostProbe(url, {
        clientToken: host.clientToken || null,
        requestHeaders: host.requestHeaders || null,
        expectedServerId: host.relay?.serverId ?? null,
      })
        .catch((): HostProbeResult => ({ status: 'unreachable', latencyMs: 0 }));
      if ((direct.status === 'unreachable' || direct.status === 'wrong-service' || direct.status === 'incompatible') && host.relay) {
        const relayResult = await relayProbe();
        if (relayResult.status === 'ok' || relayResult.status === 'relay-limit') return [host.id, relayResult];
      }
      return [host.id, direct];
    })).then((entries) => {
      if (cancelled) return;
      setDirectHostStatus(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [directHosts]);

  return (
    <>
      <SettingsSection
        title={t('settings.remoteInstances.direct.title')}
        info={t('settings.remoteInstances.direct.description')}
        settingsItem="remote-instances.direct-hosts"
        contentClassName={SETTINGS_SPACE_ROW_CLASS}
        headerAction={(
          <div className="flex shrink-0 items-center gap-2">
            <Button type="button" size="xs" className="!font-normal" onClick={() => { setDirectError(null); setDirectImportDialogOpen(true); }} disabled={directSaving}>
              {t('settings.remoteInstances.direct.import.action')}
            </Button>
            <Button type="button" variant="outline" size="xs" className="!font-normal" onClick={() => { setDirectError(null); setDirectAddDialogOpen(true); }} disabled={directSaving}>
              <Icon name="add" className="h-3.5 w-3.5" />
              {t('settings.remoteInstances.direct.actions.add')}
            </Button>
          </div>
        )}
      >
        <div>
          {directLoading ? (
            <p className="typography-meta text-muted-foreground">{t('settings.remoteInstances.direct.state.loading')}</p>
          ) : directHosts.length === 0 ? (
            <p className="typography-meta text-muted-foreground">{t('settings.remoteInstances.direct.state.empty')}</p>
          ) : directHosts.map((host) => {
            const probe = directHostStatus[host.id];
            const statusKey: I18nKey = !probe
              ? 'desktopHostSwitcher.status.checking'
              : probe.status === 'ok'
                ? 'desktopHostSwitcher.status.connected'
                : probe.status === 'auth'
                  ? 'desktopHostSwitcher.status.authRequired'
                  : probe.status === 'update-recommended'
                    ? 'desktopHostSwitcher.status.updateRecommended'
                    : probe.status === 'incompatible'
                      ? 'desktopHostSwitcher.status.incompatible'
                      : probe.status === 'wrong-service'
                        ? 'desktopHostSwitcher.status.wrongService'
                        : probe.status === 'relay-limit'
                          ? 'desktopHostSwitcher.status.relayLimit'
                          : 'desktopHostSwitcher.status.unreachable';
            const isOnline = probe?.status === 'ok';
            return (
              <div key={host.id} className="py-1.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <StatusDot
                        className={cn(
                          !probe ? 'bg-muted-foreground/30' : isOnline ? 'bg-[var(--status-success)]' : 'bg-[var(--status-error)]',
                        )}
                        waiting={!probe}
                      />
                      <p className="typography-ui-label text-foreground truncate">{redactSensitiveUrl(host.label)}</p>
                      {directDefaultHostId === host.id ? <span className="typography-micro text-muted-foreground shrink-0">{t('desktopHostSwitcher.header.default')}</span> : null}
                      <span className={cn('typography-micro shrink-0', isOnline ? 'text-[var(--status-success)]' : 'text-muted-foreground')}>
                        {t(statusKey)}
                        {isOnline && typeof probe?.latencyMs === 'number'
                          ? t('desktopHostSwitcher.status.ping', { ms: Math.max(0, Math.round(probe.latencyMs)) })
                          : ''}
                      </span>
                    </div>
                    <p className={cn('typography-micro text-muted-foreground truncate', host.apiUrl && 'font-mono')}>
                      {isRelayOnlyHost(host) ? t('mobile.connect.relay.badge') : redactSensitiveUrl(host.apiUrl || host.url)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => void setDefaultDirectHost(host.id)} disabled={directSaving || directDefaultHostId === host.id} aria-label={t('desktopHostSwitcher.actions.setAsDefaultAria')}>
                      {directDefaultHostId === host.id ? <Icon name="star-fill" className="h-3.5 w-3.5" /> : <Icon name="star" className="h-3.5 w-3.5" />}
                    </Button>
                    {/* Relay-only hosts edit just their name; their transport comes
                          from a fresh pairing link. Multi-transport hosts keep their
                          relay leg through the edit (object spread preserves it). */}
                    <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => beginEditDirectHost(host)} disabled={directSaving}>
                      <Icon name="pencil" className="h-3.5 w-3.5" />
                      {t('desktopHostSwitcher.actions.edit')}
                    </Button>
                    <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => void handleRemoveDirectHost(host.id)} disabled={directSaving}>
                      <Icon name="delete-bin" className="h-3.5 w-3.5" />
                      {t('settings.common.actions.delete')}
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {directError && !directImportDialogOpen && !directAddDialogOpen && !directEditingId ? <p className="typography-meta text-[var(--status-error)]">{directError}</p> : null}
      </SettingsSection>

      <Dialog open={directAddDialogOpen || Boolean(directEditingId)} onOpenChange={(open) => { if (!open && !directSaving) closeEditor(); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t(directEditingId ? 'desktopHostSwitcher.actions.edit' : 'settings.remoteInstances.direct.actions.add')}</DialogTitle>
            <DialogDescription>{t(directEditingId ? 'settings.remoteInstances.direct.description' : 'settings.remoteInstances.direct.addDialog.description')}</DialogDescription>
          </DialogHeader>
          <Form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void saveDirectHost(); }}>
            <Input inputSize="compact" value={directLabel} onChange={(event) => setDirectLabel(event.target.value)}
              placeholder={t('settings.remoteInstances.direct.field.labelPlaceholder')} autoFocus={Boolean(directEditingId)} disabled={directSaving} />
            {!directEditingRelayOnly && (
              <>
                <Input inputSize="compact" value={directUrl} onChange={(event) => setDirectUrl(event.target.value)}
                  placeholder={t('settings.remoteInstances.direct.field.urlPlaceholder')} disabled={directSaving} autoFocus={!directEditingId} />
                <div className="space-y-1">
                  <Input inputSize="compact" value={directToken} onChange={(event) => setDirectToken(event.target.value)}
                    placeholder={t('settings.remoteInstances.direct.field.tokenPlaceholder')} type="password" autoComplete="off" disabled={directSaving} />
                  <p className="typography-micro text-muted-foreground">{t('settings.remoteInstances.direct.note')}</p>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5">
                    <SettingsGroupTitle>{t('settings.remoteInstances.direct.headers.title')}</SettingsGroupTitle>
                    <SettingsInfoHint>{t('settings.remoteInstances.direct.headers.description')}</SettingsInfoHint>
                  </div>
                  {directHeaders.map((header) => (
                    <div key={header.id} className="flex w-full gap-2">
                      <Input inputSize="compact" className="font-mono" value={header.name} onChange={(event) => setDirectHeaders((headers) => headers.map((item) => item.id === header.id ? { ...item, name: event.target.value } : item))} placeholder={t('settings.remoteInstances.direct.headers.field.namePlaceholder')} disabled={directSaving} />
                      <Input inputSize="compact" className="font-mono" value={header.value} onChange={(event) => setDirectHeaders((headers) => headers.map((item) => item.id === header.id ? { ...item, value: event.target.value } : item))} placeholder={t('settings.remoteInstances.direct.headers.field.valuePlaceholder')} type="password" disabled={directSaving} />
                      <Button type="button" variant="ghost" size="xs" onClick={() => setDirectHeaders((headers) => headers.filter((item) => item.id !== header.id))} className="shrink-0 text-muted-foreground hover:text-[var(--status-error)]" aria-label={t('settings.remoteInstances.direct.headers.removeAria')} disabled={directSaving}>
                        <Icon name="close" className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                  <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => setDirectHeaders((headers) => [...headers, createHeaderDraft()])} disabled={directSaving}>
                    <Icon name="add" className="h-3.5 w-3.5" />
                    {t('settings.remoteInstances.direct.headers.actions.add')}
                  </Button>
                </div>
              </>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" size="xs" className="!font-normal" onClick={closeEditor} disabled={directSaving}>{t('settings.common.actions.cancel')}</Button>
              <Button type="submit" size="xs" className="!font-normal" disabled={directSaving || (!directEditingRelayOnly && !directUrl.trim())}>
                {t(directEditingId ? 'settings.common.actions.saveChanges' : 'settings.remoteInstances.direct.actions.add')}
              </Button>
            </div>
            {directError ? <p role="alert" className="typography-meta text-[var(--status-error)]">{directError}</p> : null}
          </Form>
        </DialogContent>
      </Dialog>
      <Dialog open={directImportDialogOpen} onOpenChange={(open) => { if (!directImporting) setDirectImportDialogOpen(open); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('settings.remoteInstances.direct.import.action')}</DialogTitle>
            <DialogDescription>{t('settings.remoteInstances.direct.import.description')}</DialogDescription>
          </DialogHeader>
          <Form className="space-y-3" aria-busy={directImporting} onSubmit={async (event) => {
            event.preventDefault();
            if (directImporting || directSaving) return;
            setDirectImporting(true);
            try {
              await importDirectConnectLink();
            } catch (error) {
              setDirectError(problemMessage(error, t('mobile.connect.error.unreachable')));
            } finally {
              setDirectImporting(false);
            }
          }}>
            <Input inputSize="compact" type="password" autoComplete="off" value={directConnectLink} onChange={(event) => { setDirectConnectLink(event.target.value); setDirectError(null); }} placeholder={t('settings.remoteInstances.direct.import.placeholder')} disabled={directSaving || directImporting} aria-describedby={directError ? 'direct-import-error' : undefined} autoFocus />
            {directError ? <p id="direct-import-error" role="alert" className="typography-meta text-[var(--status-error)]">{directError}</p> : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" size="xs" className="!font-normal" onClick={() => setDirectImportDialogOpen(false)} disabled={directSaving || directImporting}>{t('settings.common.actions.cancel')}</Button>
              <Button type="submit" size="xs" className="!font-normal" disabled={directSaving || directImporting || !directConnectLink.trim()}>{t('settings.remoteInstances.direct.import.action')}</Button>
            </div>
          </Form>
        </DialogContent>
      </Dialog>
    </>
  );
};
