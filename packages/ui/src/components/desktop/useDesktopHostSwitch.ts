import * as React from 'react';
import { LOCAL_HOST_ID, runtimeKeyForDesktopHost } from '@/lib/desktopCurrentHost';
import {
  desktopHostProbe,
  desktopLocalClientTokenGet,
  desktopSwitchToLocal,
  getDesktopHostApiUrl,
  normalizeHostUrl,
  probeRelayDesktopHost,
  redactSensitiveUrl,
  type DesktopHost,
  type HostProbeResult,
} from '@/lib/desktopHosts';
import {
  getDesktopHostStatusSnapshot,
  isDesktopHostStatusPending,
  setDesktopHostStatus,
  type DesktopHostStatus,
} from '@/lib/desktopHostStatus';
import { scheduleDesktopHostCandidateRefresh } from '@/lib/desktopRelayRestore';
import { desktopSshDisconnect } from '@/lib/desktopSsh';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { adoptRelayTunnel } from '@/lib/relay/runtime-tunnel';
import type { RelayTunnelClient } from '@/lib/relay/tunnel-client';
import { captureRuntimeInstance, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import type { useDesktopHostList } from './useDesktopHostList';

type SwitchDialog = {
  hostId: string;
  label: string;
  phase: 'ssh' | 'checking' | 'failed' | 'closed';
  error?: I18nKey;
};

type SwitchProbe = {
  result: DesktopHostStatus;
  tunnel?: RelayTunnelClient;
};

const unreachable = (): HostProbeResult => ({ status: 'unreachable', latencyMs: 0 });

const checkHost = async (
  host: DesktopHost,
  apiOrigin: string,
  clientToken: string | null,
  current: () => boolean,
): Promise<SwitchProbe> => {
  const credentials = { clientToken, requestHeaders: host.requestHeaders || null };
  const direct = apiOrigin
    ? await desktopHostProbe(apiOrigin, { ...credentials, expectedServerId: host.relay?.serverId ?? null }).catch(unreachable)
    : unreachable();
  if (direct.status === 'ok' || direct.status === 'auth' || direct.status === 'update-recommended' || !host.relay || !current()) {
    return { result: direct };
  }
  const relay = await probeRelayDesktopHost(host.relay, { ...credentials, keepTunnel: true }).catch(unreachable);
  if (relay.status === 'ok') {
    return {
      result: { status: 'ok', latencyMs: relay.latencyMs, via: 'relay' },
      tunnel: 'tunnel' in relay ? relay.tunnel : undefined,
    };
  }
  return { result: relay.status === 'relay-limit' ? relay : direct };
};

export function useDesktopHostSwitch(
  list: ReturnType<typeof useDesktopHostList>,
  connectedId: string | null,
  onHostSwitched?: () => void,
) {
  const { t } = useI18n();
  const [switchingId, setSwitchingId] = React.useState<string | null>(null);
  const [dialog, setDialog] = React.useState<SwitchDialog>({ phase: 'closed', hostId: '', label: '' });
  const selection = React.useRef(0);
  React.useEffect(() => () => { selection.current += 1; }, []);

  const close = () => {
    selection.current += 1;
    setSwitchingId(null);
    setDialog((prev) => ({ ...prev, phase: 'closed' }));
  };

  const cancel = () => {
    close();
    if (dialog.phase === 'ssh') void desktopSshDisconnect(dialog.hostId).catch(() => {});
  };

  const select = async (selected: DesktopHost, useLocalFallback = false) => {
    const token = ++selection.current;
    const sameInstance = captureRuntimeInstance();
    const current = () => token === selection.current && sameInstance();
    const hostId = selected.id;
    const label = redactSensitiveUrl(selected.label);
    const local = hostId === LOCAL_HOST_ID;
    const ssh = !local && list.sshIds.has(hostId);
    setSwitchingId(hostId);
    const complete = () => {
      close();
      onHostSwitched?.();
    };
    const fail = (error: I18nKey) => {
      setSwitchingId(null);
      setDialog({ hostId, label, phase: 'failed', error });
    };

    let host = selected;
    if (ssh) {
      setDialog({ hostId, label, phase: 'ssh' });
      try {
        host = await list.connectSsh(host, current);
        if (!current()) return;
      } catch {
        if (current()) fail('desktopHostSwitcher.toast.sshFailedToConnect');
        return;
      }
    }

    const apiOrigin = local ? list.localOrigin : normalizeHostUrl(getDesktopHostApiUrl(host)) || '';
    if (!apiOrigin && !host.relay) {
      fail('desktopHostSwitcher.error.invalidUrl');
      return;
    }
    let clientToken = host.clientToken || null;
    if (local) {
      const switched = await desktopSwitchToLocal();
      if (!current()) return;
      if (switched) {
        complete();
        return;
      }
      clientToken = await desktopLocalClientTokenGet().catch(() => '') || null;
      if (!current()) return;
    }

    const recheck = ssh || (!local && hostId !== connectedId && isDesktopHostStatusPending(hostId));
    const cached = recheck ? undefined : getDesktopHostStatusSnapshot().byHostId[hostId];
    let viaRelay = cached?.via === 'relay' || !apiOrigin;
    let tunnel: RelayTunnelClient | undefined;
    if (!useLocalFallback && cached?.status !== 'ok') {
      setDialog({ hostId, label, phase: 'checking' });
      const probe = await checkHost(host, apiOrigin, clientToken, current);
      if (!current()) {
        probe.tunnel?.close();
        return;
      }
      const { result } = probe;
      setDesktopHostStatus(hostId, result);
      if (result.status === 'relay-limit') {
        fail('desktopHostSwitcher.toast.relayLimit');
        return;
      }
      if (result.status === 'unreachable' || result.status === 'wrong-service' || result.status === 'incompatible') {
        fail('desktopHostSwitcher.toast.instanceUnreachable');
        return;
      }
      viaRelay = result.via === 'relay';
      tunnel = probe.tunnel;
    }

    const runtimeKey = runtimeKeyForDesktopHost(host);
    if (viaRelay && host.relay) {
      const relay = host.relay;
      if (tunnel) {
        const { relayUrl, serverId, hostEncPubJwk } = relay;
        adoptRelayTunnel({ relayUrl, serverId, hostEncPubJwk }, tunnel);
      }
      switchRuntimeEndpoint({ apiBaseUrl: window.location.origin, clientToken, runtimeKey, relay });
      scheduleDesktopHostCandidateRefresh(hostId);
    } else {
      const status = list.sshStatuses.get(hostId);
      const sshForwarded = host.sshForwarded === true || (status?.phase === 'ready' && status.localUrl === apiOrigin);
      switchRuntimeEndpoint({ apiBaseUrl: apiOrigin, clientToken, requestHeaders: host.requestHeaders || null, runtimeKey, sshForwarded });
    }
    complete();
  };

  const retry = () => {
    const host = list.allHosts.find((item) => item.id === dialog.hostId);
    if (host) void select(host);
  };
  const switchToLocal = () => {
    const local = list.allHosts.find((host) => host.id === LOCAL_HOST_ID);
    if (local) void select(local, true);
  };
  const error = dialog.error ? t(dialog.error, { host: dialog.label }) : null;
  return { switchingId, dialog, error, select, retry, cancel, switchToLocal };
}
