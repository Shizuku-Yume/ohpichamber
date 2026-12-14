import React from 'react';
import { generateUuid } from '@/lib/uuid';
import { isWebRuntime } from '@/lib/desktop';
import { getClientPlatform, isCapacitorApp } from '@/lib/platform';
import { getRegisteredRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';

const HEARTBEAT_MS = 20000;

let visibilityWindowId: string | undefined;

const resolveVisibilityState = (): 'visible' | 'hidden' => {
  if (typeof document === 'undefined') return 'visible';
  return document.visibilityState === 'visible' && document.hasFocus() ? 'visible' : 'hidden';
};

const sendVisibility = (visible: boolean) => {
  if (!isWebRuntime() && !isCapacitorApp()) {
    return;
  }

  const apis = getRegisteredRuntimeAPIs();
  if (!apis?.push?.setVisibility) {
    return;
  }

  visibilityWindowId ??= generateUuid();
  void apis.push.setVisibility({ visible, platform: getClientPlatform(), windowId: visibilityWindowId });
};

export const usePushVisibilityBeacon = (options?: { enabled?: boolean }) => {
  const enabled = options?.enabled ?? true;
  React.useEffect(() => {
    if (!enabled || (!isWebRuntime() && !isCapacitorApp()) || typeof window === 'undefined') {
      return;
    }

    if (isCapacitorApp()) {
      let active = true;
      let disposed = false;
      let removeListener: (() => void) | null = null;
      const reportActive = () => sendVisibility(active);

      void import('@capacitor/app')
        .then(async ({ App }) => {
          if (disposed) return;
          const state = await App.getState().catch(() => null);
          if (disposed) return;
          if (state) active = state.isActive === true;
          reportActive();
          const handle = await App.addListener('appStateChange', ({ isActive }) => {
            if (disposed) return;
            active = isActive === true;
            reportActive();
          });
          if (disposed) {
            void handle.remove();
            return;
          }
          removeListener = () => void handle.remove();
        })
        .catch(() => undefined);

      const interval = window.setInterval(() => {
        if (active) sendVisibility(true);
      }, HEARTBEAT_MS);

      return () => {
        disposed = true;
        window.clearInterval(interval);
        removeListener?.();
        if (active) sendVisibility(false);
      };
    }

    if (typeof document === 'undefined') {
      return;
    }

    let pageHidden = false;
    const report = () => {
      if (!pageHidden) sendVisibility(resolveVisibilityState() === 'visible');
    };

    const reportVisibleOnly = () => {
      if (!pageHidden && resolveVisibilityState() === 'visible') {
        sendVisibility(true);
      }
    };

    const reportPageShown = () => {
      pageHidden = false;
      report();
    };

    const reportPageHidden = () => {
      pageHidden = true;
      sendVisibility(false);
    };

    report();

    const interval = window.setInterval(reportVisibleOnly, HEARTBEAT_MS);

    document.addEventListener('visibilitychange', report);
    window.addEventListener('pagehide', reportPageHidden);
    window.addEventListener('pageshow', reportPageShown);
    window.addEventListener('focus', report);
    window.addEventListener('blur', report);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', report);
      window.removeEventListener('pagehide', reportPageHidden);
      window.removeEventListener('pageshow', reportPageShown);
      window.removeEventListener('focus', report);
      window.removeEventListener('blur', report);
      if (!pageHidden) sendVisibility(false);
    };
  }, [enabled]);
};
