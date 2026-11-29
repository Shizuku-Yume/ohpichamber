import { isCapacitorApp } from '@/lib/platform';
import { isRelayModeActive } from '@/lib/relay/runtime-tunnel';
import { getRuntimeApiBaseUrl, isSshForwardedRuntime } from '@/lib/runtime-switch';
import { isLoopbackHttpUrl } from '@/lib/url';

interface BrowserEnvironment {
  window?: { location?: { origin?: string } };
  navigator?: { onLine?: boolean };
}

const browserEnvironment = (): BrowserEnvironment => {
  const scope: BrowserEnvironment = globalThis;
  return scope;
};

const isServerOnThisMachine = (): boolean => {
  if (isRelayModeActive() || isSshForwardedRuntime()) return false;
  const pageOrigin = isCapacitorApp() ? '' : browserEnvironment().window?.location?.origin ?? '';
  return isLoopbackHttpUrl(getRuntimeApiBaseUrl() || pageOrigin);
};

export const isServerOffline = (): boolean => (
  browserEnvironment().navigator?.onLine === false && !isServerOnThisMachine()
);
