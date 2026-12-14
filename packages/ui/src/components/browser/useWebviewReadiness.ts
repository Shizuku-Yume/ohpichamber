import React from 'react';
import { z } from 'zod';

import { buildQuietScript } from '@/lib/browser/pageActions';
import { isStageShown } from './useWebviewFocusGuard';

export const VIEW_READY_TIMEOUT_MS = 15_000;
const PAGE_QUIET_MS = 500;
const OPEN_QUIET_MAX_MS = 5_000;
const OPEN_SETTLE_BUDGET_MS = 30_000;
const CAPTURE_FRAME_WAIT_MAX_MS = 1_000;
const CAPTURE_FRAME_TIMER_LATE_MS = 250;
const quietResultSchema = z.object({ quiet: z.boolean() });

// external: https://wayland.freedesktop.org/docs/html/apa.html#protocol-spec-wl_surface-request-frame A compositor may withhold frame callbacks for an invisible surface.
export const waitForTwoFrames = (): Promise<boolean> => new Promise((resolve) => {
  let frames = 0;
  let framesAtArm = 0;
  let due = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (drawn: boolean) => {
    clearTimeout(timer);
    resolve(drawn);
  };
  const onFrame = () => {
    frames += 1;
    if (frames >= 2) finish(true);
    else requestAnimationFrame(onFrame);
  };
  const arm = () => {
    framesAtArm = frames;
    due = performance.now() + CAPTURE_FRAME_WAIT_MAX_MS;
    timer = setTimeout(check, CAPTURE_FRAME_WAIT_MAX_MS);
  };
  const check = () => {
    if (frames > framesAtArm || performance.now() - due > CAPTURE_FRAME_TIMER_LATE_MS) arm();
    else finish(false);
  };
  requestAnimationFrame(onFrame);
  arm();
});

export const revealStage = (stage: HTMLElement | null, purpose: 'capture' | 'input'): (() => void) => {
  if (!stage || isStageShown(stage)) return () => { };
  const rect = stage.getBoundingClientRect();
  const previousStyle = stage.style.cssText;
  Object.assign(stage.style, {
    position: 'fixed',
    top: `${rect.top}px`,
    left: `${Math.max(0, Math.min(rect.left, window.innerWidth - rect.width))}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    visibility: 'visible',
    opacity: '0',
    ...(purpose === 'input' ? { pointerEvents: 'auto', zIndex: '-1' } : { pointerEvents: 'none' }),
  });
  return () => { stage.style.cssText = previousStyle; };
};

export function useWebviewReadiness(
  webviewRef: React.RefObject<WebviewElement | null>,
  webviewElement: WebviewElement | null,
) {
  const pageReachedRef = React.useRef(false);
  React.useEffect(() => {
    if (!webviewElement) return;
    const onSettled = () => { pageReachedRef.current = true; };
    webviewElement.addEventListener('dom-ready', onSettled);
    webviewElement.addEventListener('did-fail-load', onSettled);
    return () => {
      webviewElement.removeEventListener('dom-ready', onSettled);
      webviewElement.removeEventListener('did-fail-load', onSettled);
    };
  }, [webviewElement]);

  const waitForView = React.useCallback(async (): Promise<WebviewElement | null> => {
    const deadline = Date.now() + VIEW_READY_TIMEOUT_MS;
    while (!(webviewRef.current && pageReachedRef.current) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return webviewRef.current;
  }, [webviewRef]);

  const waitForIdle = React.useCallback(async (timeoutMs = 8_000): Promise<boolean> => {
    const startedAt = Date.now();
    for (; ;) {
      const webview = webviewRef.current;
      if (!webview) return false;
      let busy = false;
      try {
        busy = webview.isLoading();
      } catch {
        return false;
      }
      if (!busy) return true;
      if (Date.now() - startedAt > timeoutMs) return false;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }, [webviewRef]);

  const waitForQuiet = React.useCallback(async (webview: WebviewElement, maxMs: number): Promise<boolean> => {
    const script = buildQuietScript({ quietMs: PAGE_QUIET_MS, maxMs });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hostLimit = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), maxMs + 1_000); });
    try {
      const result = quietResultSchema.safeParse(await Promise.race([webview.executeJavaScript(script, false), hostLimit]));
      return result.success && result.data.quiet;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }, []);

  const settlePage = React.useCallback(async (webview: WebviewElement, budgetMs = OPEN_SETTLE_BUDGET_MS): Promise<{ title: string; settled: boolean }> => {
    const startedAt = Date.now();
    const loaded = await waitForIdle(Math.min(25_000, Math.max(0, budgetMs - OPEN_QUIET_MAX_MS)));
    const left = budgetMs - (Date.now() - startedAt);
    const settled = loaded && left > PAGE_QUIET_MS && await waitForQuiet(webview, Math.min(OPEN_QUIET_MAX_MS, left));
    let title = '';
    try {
      title = webview.getTitle() || '';
    } catch {
      title = '';
    }
    return { title, settled };
  }, [waitForIdle, waitForQuiet]);

  return { waitForView, waitForIdle, waitForQuiet, settlePage };
}
