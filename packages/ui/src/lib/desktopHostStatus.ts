import { isDesktopShell, isElectronShell } from '@/lib/desktop';
import {
  desktopHostProbe,
  desktopHostsGet,
  desktopLocalClientTokenGet,
  getDesktopHostApiUrl,
  normalizeHostUrl,
  probeRelayDesktopHost,
  type DesktopHost,
  type HostProbeResult,
} from '@/lib/desktopHosts';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { LOCAL_HOST_ID, withLocalDesktopHost } from '@/lib/desktopCurrentHost';

export type DesktopHostStatus = {
  status: HostProbeResult['status'];
  latencyMs: number;
  via?: 'relay';
};

type DesktopHostStatusMap = Record<string, DesktopHostStatus>;

type DesktopHostStatusSnapshot = {
  byHostId: Readonly<DesktopHostStatusMap>;
  pendingHostIds: ReadonlySet<string>;
  isProbing: boolean;
};

const statuses = new Map<string, DesktopHostStatus>();
const pending = new Map<string, { background: boolean }>();
const readSnapshot = (): DesktopHostStatusSnapshot => ({
  byHostId: Object.fromEntries(statuses),
  pendingHostIds: new Set(pending.keys()),
  isProbing: Array.from(pending.values()).some((run) => !run.background),
});
let snapshot = readSnapshot();
const listeners = new Set<() => void>();

const publishSnapshot = (): void => {
  snapshot = readSnapshot();
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A subscriber throwing must not stop the others.
    }
  }
};

export const subscribeDesktopHostStatuses = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const getDesktopHostStatusSnapshot = (): DesktopHostStatusSnapshot => snapshot;

export const setDesktopHostStatus = (hostId: string, status: DesktopHostStatus): void => {
  pending.delete(hostId);
  statuses.set(hostId, status);
  publishSnapshot();
};

export const isDesktopHostStatusPending = (hostId: string): boolean => pending.get(hostId)?.background === false;

export const pruneDesktopHostStatuses = (configuredHostIds: readonly string[]): void => {
  const keep = new Set([LOCAL_HOST_ID, ...configuredHostIds]);
  let changed = false;
  for (const hostId of new Set([...statuses.keys(), ...pending.keys()])) {
    if (keep.has(hostId)) continue;
    statuses.delete(hostId);
    pending.delete(hostId);
    changed = true;
  }
  if (changed) publishSnapshot();
};

const isBlockedProbeStatus = (status: HostProbeResult['status']): boolean =>
  status === 'unreachable' || status === 'wrong-service' || status === 'incompatible';

const getLocalClientToken = async (): Promise<string> => {
  if (!isElectronShell()) return '';
  return desktopLocalClientTokenGet().catch(() => '');
};

const probeHost = async (host: DesktopHost, localClientToken: string, isCurrent: () => boolean): Promise<DesktopHostStatus> => {
  const clientToken = host.id === LOCAL_HOST_ID ? localClientToken : (host.clientToken || '');
  const probeRelayLeg = async (): Promise<DesktopHostStatus> => {
    const res = await probeRelayDesktopHost(host.relay!, { clientToken, requestHeaders: host.requestHeaders || null })
      .catch((): HostProbeResult => ({ status: 'unreachable', latencyMs: 0 }));
    const status: DesktopHostStatus = { status: res.status, latencyMs: res.latencyMs };
    if (res.status === 'ok') status.via = 'relay';
    return status;
  };

  if (host.relay && !host.apiUrl) return probeRelayLeg();

  const url = normalizeHostUrl(isElectronShell() ? getDesktopHostApiUrl(host) : host.url);
  if (!url) return { status: 'unreachable', latencyMs: 0 };

  const res = await desktopHostProbe(url, {
    clientToken: clientToken || null,
    requestHeaders: host.requestHeaders || null,
    expectedServerId: host.relay?.serverId ?? null,
  })
    .catch((): HostProbeResult => ({ status: 'unreachable', latencyMs: 0 }));
  if (isBlockedProbeStatus(res.status) && host.relay && isCurrent()) {
    const relayStatus = await probeRelayLeg();
    if (relayStatus.status === 'ok' || relayStatus.status === 'relay-limit') return relayStatus;
  }
  return { status: res.status, latencyMs: res.latencyMs };
};

export const probeDesktopHosts = async (
  hosts: readonly DesktopHost[],
  { background = false }: { background?: boolean } = {},
): Promise<void> => {
  if (!isDesktopShell()) return;
  const targets = background ? hosts.filter((host) => !pending.has(host.id)) : hosts;
  if (!targets.length) return;

  const sameInstance = captureRuntimeInstance();
  const run = { background };
  for (const host of targets) pending.set(host.id, run);
  publishSnapshot();
  const localClientToken = targets.some((host) => host.id === LOCAL_HOST_ID) ? await getLocalClientToken() : '';
  await Promise.all(targets.map(async (host) => {
    const isCurrent = () => sameInstance() && pending.get(host.id) === run;
    try {
      if (!isCurrent()) return;
      const status = await probeHost(host, localClientToken, isCurrent);
      if (isCurrent()) statuses.set(host.id, status);
    } finally {
      if (pending.get(host.id) === run) {
        pending.delete(host.id);
        publishSnapshot();
      }
    }
  }));
};

let warmUpStarted = false;

export const warmDesktopHostStatuses = async (): Promise<void> => {
  if (warmUpStarted || !isDesktopShell()) return;
  warmUpStarted = true;
  const sameInstance = captureRuntimeInstance();
  const config = await desktopHostsGet().catch(() => null);
  if (!config || !sameInstance()) return;
  pruneDesktopHostStatuses(config.hosts.map((host) => host.id));
  await probeDesktopHosts(withLocalDesktopHost(config.hosts, config.localOrigin));
};
