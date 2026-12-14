import net from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';

const stripIpv6Brackets = (value: string) => {
  const trimmed = value.trim().toLowerCase();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
};

const normalizeIpv4MappedAddress = (host: string) => {
  const normalized = stripIpv6Brackets(host);
  const match = normalized.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  return match?.[1] ?? normalized;
};

const isLoopbackIpv4 = (host: string) => {
  if (net.isIP(host) !== 4) return false;
  const first = Number.parseInt(host.split('.')[0] || '', 10);
  return first === 127;
};

export const isLoopbackBindHost = (host: string) => {
  const normalized = normalizeIpv4MappedAddress(host);
  if (!normalized) return false;
  if (normalized === 'localhost') return true;
  if (isLoopbackIpv4(normalized)) return true;
  return net.isIP(normalized) === 6 && normalized === '::1';
};

export const isNetworkExposedBindHost = (host: string) => !isLoopbackBindHost(host);

export const resolveDirectLanCandidates = (
  host: string,
  port: number,
  readInterfaces: () => NodeJS.Dict<NetworkInterfaceInfo[]>,
  reachedAddress?: string | null,
): string[] => {
  if (isLoopbackBindHost(host) || port <= 0) return [];
  const boundAddress = stripIpv6Brackets(host);
  const wildcard = boundAddress === '0.0.0.0' || boundAddress === '::';
  const addresses = new Set<string>();
  if (wildcard) {
    if (reachedAddress) addresses.add(reachedAddress);
    for (const entries of Object.values(readInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry.family === 'IPv4' && !entry.internal) addresses.add(entry.address);
      }
    }
  } else {
    addresses.add(boundAddress);
  }
  return [...addresses].map((address) => `http://${address.includes(':') ? `[${address}]` : address}:${port}`);
};

export const isUnsafeUnauthenticatedLanAllowed = (env: NodeJS.ProcessEnv | null = process.env) =>
  env?.OHPICHAMBER_ALLOW_UNAUTHENTICATED_LAN === 'true';

export const getUnauthenticatedLanErrorMessage = (host: string) =>
  `OhPiChamber refuses to bind to ${host || 'a network-exposed host'} without UI authentication. `
  + 'Set --ui-password or OHPICHAMBER_UI_PASSWORD before exposing it over LAN, '
  + 'or set OHPICHAMBER_ALLOW_UNAUTHENTICATED_LAN=true to accept the risk.';

export const readAdvertisedLanUrl = (env: NodeJS.ProcessEnv | null = process.env, logger: Pick<Console, 'warn'> = console) => {
  const raw = String(env?.OHPICHAMBER_LAN_URL ?? '').trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.pathname !== '/' || url.search || url.hash) {
    logger.warn(`[config] Ignoring OHPICHAMBER_LAN_URL=${JSON.stringify(raw)}: expected an origin such as http://192.168.1.20:3000`);
    return null;
  }
  return url.origin;
};
