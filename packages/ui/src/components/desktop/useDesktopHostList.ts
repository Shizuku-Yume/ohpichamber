import * as React from 'react';
import { toast } from '@/components/ui';
import { getLocalDesktopOrigin, LOCAL_HOST_ID, withLocalDesktopHost } from '@/lib/desktopCurrentHost';
import {
  desktopHostsGet,
  desktopHostsSet,
  desktopOpenNewWindowAtUrl,
  desktopOpenNewWindowForHost,
  getDesktopHostApiUrl,
  normalizeHostUrl,
  redactSensitiveUrl,
  type DesktopHost,
} from '@/lib/desktopHosts';
import { probeDesktopHosts, pruneDesktopHostStatuses } from '@/lib/desktopHostStatus';
import { desktopSshInstancesGet, desktopSshStatus, type DesktopSshInstanceStatus } from '@/lib/desktopSsh';
import { useI18n } from '@/lib/i18n';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { everyInterval } from '@/lib/timing/everyInterval';
import { connectDesktopSshHost } from './desktopSshConnection';
import {
  finishSshWindowConnect,
  finishWindowOpen,
  hasPendingSshWindowConnect,
  isWindowOpenPending,
  startWindowOpen,
  usePendingWindowOpens,
} from './desktopWindowOpens';

const SSH_STATUS_POLL_MS = 1_500;
const PLAIN_HOST_RECHECK_MS = 5_000;

const toNavigationUrl = (rawUrl: string): string => {
  const normalized = normalizeHostUrl(rawUrl);
  if (!normalized) return rawUrl.trim();
  const url = new URL(normalized);
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.toString();
};

export function useDesktopHostList() {
  const { t } = useI18n();
  const [hosts, setHosts] = React.useState<DesktopHost[]>([]);
  const [defaultId, setDefaultId] = React.useState(LOCAL_HOST_ID);
  const [localOrigin, setLocalOrigin] = React.useState(getLocalDesktopOrigin);
  const [sshIds, setSshIds] = React.useState(new Set<string>());
  const [sshStatuses, setSshStatuses] = React.useState(new Map<string, DesktopSshInstanceStatus>());
  const [loadState, setLoadState] = React.useState<'loading' | 'ready' | 'failed'>('loading');
  const [saving, setSaving] = React.useState(false);
  const [connectingId, setConnectingId] = React.useState<string | null>(null);
  const [saveFailed, setSaveFailed] = React.useState(false);
  const opening = usePendingWindowOpens(setHosts);
  const allHosts = React.useMemo(() => withLocalDesktopHost(hosts, localOrigin), [hosts, localOrigin]);

  React.useEffect(() => {
    const current = captureRuntimeInstance();
    let cancelled = false;
    const load = async () => {
      try {
        const [config, ssh, statuses] = await Promise.all([
          desktopHostsGet(),
          desktopSshInstancesGet().catch(() => null),
          desktopSshStatus().catch(() => []),
        ]);
        if (cancelled || !current()) return;
        setHosts(config.hosts);
        pruneDesktopHostStatuses(config.hosts.map((host) => host.id));
        setDefaultId(config.defaultHostId || LOCAL_HOST_ID);
        if (config.localOrigin) setLocalOrigin(config.localOrigin);
        setSshIds(new Set(ssh?.instances.map(({ id }) => id)));
        setSshStatuses(new Map(statuses.map((status) => [status.id, status])));
        setLoadState('ready');
      } catch {
        if (!cancelled && current()) setLoadState('failed');
      }
    };
    void load();
    return () => { cancelled = true; };
  }, []);

  React.useEffect(() => {
    if (loadState !== 'ready') return;
    void probeDesktopHosts(allHosts);
    const plain = allHosts.filter((host) => !sshIds.has(host.id) && !host.sshForwarded && !host.relay);
    if (!plain.length) return;
    const current = captureRuntimeInstance();
    return everyInterval(PLAIN_HOST_RECHECK_MS, () => {
      if (current() && document.visibilityState === 'visible') {
        void probeDesktopHosts(plain, { background: true });
      }
    });
  }, [allHosts, loadState, sshIds]);

  React.useEffect(() => {
    if (!sshIds.size) return;
    const current = captureRuntimeInstance();
    let cancelled = false;
    let running = false;
    const stop = everyInterval(SSH_STATUS_POLL_MS, async () => {
      if (running || !current() || document.visibilityState !== 'visible') return;
      running = true;
      const statuses = await desktopSshStatus().catch(() => null);
      running = false;
      if (statuses && !cancelled && current()) {
        setSshStatuses(new Map(statuses.map((status) => [status.id, status])));
      }
    });
    return () => { cancelled = true; stop(); };
  }, [sshIds]);

  const setDefault = async (id: string) => {
    if (loadState !== 'ready' || saving || connectingId || hasPendingSshWindowConnect()) return;
    const current = captureRuntimeInstance();
    setSaving(true);
    setSaveFailed(false);
    try {
      await desktopHostsSet({ hosts, defaultHostId: id });
      if (current()) setDefaultId(id);
    } catch {
      if (current()) setSaveFailed(true);
    } finally {
      if (current()) setSaving(false);
    }
  };

  const connectSsh = (host: DesktopHost, isCurrent: () => boolean) => connectDesktopSshHost(host, {
    ready: sshStatuses.get(host.id)?.phase === 'ready',
    shouldCancel: () => !isCurrent(),
    onStatus: (status) => {
      if (isCurrent()) setSshStatuses((prev) => new Map(prev).set(status.id, status));
    },
  });

  const connectInPlace = async (host: DesktopHost) => {
    const current = captureRuntimeInstance();
    setConnectingId(host.id);
    try {
      const refreshed = await connectSsh(host, current);
      if (!current()) return;
      setHosts((previous) => previous.map((entry) => entry.id === host.id ? refreshed : entry));
      toast.success(t('desktopHostSwitcher.toast.sshConnected', { host: redactSensitiveUrl(host.label) }));
    } catch (err) {
      if (current()) {
        toast.error(t('desktopHostSwitcher.toast.sshFailedToConnect', { host: redactSensitiveUrl(host.label) }), {
          description: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      if (current()) setConnectingId(null);
    }
  };

  const openInNewWindow = async (selected: DesktopHost) => {
    const { id } = selected;
    if (isWindowOpenPending(id)) return;
    const connectsSsh = id !== LOCAL_HOST_ID && sshIds.has(id);
    const current = captureRuntimeInstance();
    startWindowOpen(id, connectsSsh);
    try {
      let host = selected;
      if (connectsSsh) {
        try {
          host = await connectSsh(selected, current);
        } catch (err) {
          if (current()) {
            toast.error(t('desktopHostSwitcher.toast.sshFailedToConnect', { host: redactSensitiveUrl(host.label) }), {
              description: err instanceof Error ? err.message : String(err),
            });
          }
          return;
        }
        finishSshWindowConnect(host);
        if (!current()) return;
      }
      if (host.relay && id !== LOCAL_HOST_ID) {
        await desktopOpenNewWindowForHost(id);
        return;
      }
      const url = id === LOCAL_HOST_ID ? localOrigin : getDesktopHostApiUrl(host);
      if (url) {
        await desktopOpenNewWindowAtUrl(toNavigationUrl(url), {
          clientToken: host.clientToken || null,
          requestHeaders: host.requestHeaders || null,
        });
      }
    } catch (err) {
      if (current()) {
        toast.error(t('desktopHostSwitcher.error.failedToOpenNewWindow'), {
          description: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      finishWindowOpen(id);
    }
  };

  return {
    allHosts, defaultId, localOrigin, sshIds, sshStatuses, opening, connectingId,
    loading: loadState === 'loading',
    error: loadState === 'failed' ? t('desktopHostSwitcher.error.failedToLoad')
      : saveFailed ? t('desktopHostSwitcher.error.failedToSave') : '',
    saving: loadState !== 'ready' || saving || Boolean(connectingId) || hasPendingSshWindowConnect(opening),
    setDefault, connectSsh, connectInPlace, openInNewWindow,
  };
}
