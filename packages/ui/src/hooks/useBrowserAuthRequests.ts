import React from 'react';
import { z } from 'zod';

import { toast } from '@/components/ui';
import { getDesktopBridge } from '@/lib/desktopBridge';
import { useI18n } from '@/lib/i18n';

const authKey = z.object({ requestId: z.uuid(), webContentsId: z.number().int().positive() });
const authMessage = z.discriminatedUnion('kind', [
  authKey.extend({ kind: z.literal('dismiss') }),
  authKey.extend({
    kind: z.literal('request'),
    origin: z.string().refine((raw) => {
      if (!URL.canParse(raw)) return false;
      const url = new URL(raw);
      return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === raw;
    }),
    scheme: z.enum(['basic', 'digest']),
    retry: z.boolean(),
  }),
]);

export type BrowserAuthRequest = Extract<z.infer<typeof authMessage>, { kind: 'request' }>;
export type BrowserCredentials = { username: string; password: string };

type AuthView = Pick<WebviewElement, 'getWebContentsId' | 'addEventListener' | 'removeEventListener'>;
const ownsRequest = (view: AuthView | null, request: { webContentsId: number }) => {
  try {
    return view?.getWebContentsId() === request.webContentsId;
  } catch {
    return false; // A guest can detach before the local frame receives its dismissal.
  }
};

export const useBrowserAuthRequests = (
  view: AuthView | null,
  visibleUserTab: boolean,
  agentBusy: React.RefObject<boolean>,
) => {
  const { t } = useI18n();
  const [request, setRequest] = React.useState<BrowserAuthRequest | null>(null);
  const pending = React.useRef<BrowserAuthRequest | null>(null);
  const isAuthPending = React.useCallback(() => pending.current !== null, []);
  const bridge = getDesktopBridge()?.browserAuth;

  const respond = React.useCallback((entry: BrowserAuthRequest, credentials: BrowserCredentials | null) => {
    if (!bridge) return;
    const submitted = credentials !== null;
    const failed = () => { if (submitted) toast.error(t('contextPanel.browser.auth.failed')); };
    void bridge.answer(entry.webContentsId, entry.requestId, credentials).then(
      (accepted) => { if (!accepted) failed(); },
      failed,
    );
  }, [bridge, t]);

  const answer = React.useCallback((entry: BrowserAuthRequest, credentials: BrowserCredentials | null) => {
    // A delayed submit from a previous form must never answer a retry or another tab.
    if (entry !== pending.current) return;
    pending.current = null;
    setRequest(null);
    const valid = visibleUserTab && !document.hidden && !agentBusy.current && ownsRequest(view, entry);
    respond(entry, valid ? credentials : null);
  }, [agentBusy, respond, view, visibleUserTab]);

  React.useLayoutEffect(() => {
    if (!view || !bridge) return;
    const cancel = () => {
      if (pending.current) answer(pending.current, null);
    };
    const onVisibility = () => { if (document.hidden) cancel(); };
    const unsubscribe = bridge.listen((message) => {
      const result = authMessage.safeParse(message);
      if (!result.success) return;
      const entry = result.data;
      if (entry.kind === 'dismiss') {
        if (pending.current?.requestId === entry.requestId && pending.current.webContentsId === entry.webContentsId) {
          pending.current = null;
          setRequest(null);
        }
        return;
      }
      if (!ownsRequest(view, entry) || pending.current?.requestId === entry.requestId) return;
      cancel();
      if (!visibleUserTab || document.hidden || agentBusy.current) {
        respond(entry, null);
        return;
      }
      pending.current = entry;
      setRequest(entry);
    });
    view.addEventListener('did-navigate', cancel);
    view.addEventListener('render-process-gone', cancel);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', cancel);
    return () => {
      unsubscribe();
      view.removeEventListener('did-navigate', cancel);
      view.removeEventListener('render-process-gone', cancel);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', cancel);
      cancel();
    };
  }, [agentBusy, answer, bridge, respond, view, visibleUserTab]);

  return { request, answer, isAuthPending };
};
