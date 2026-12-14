import { isIMECompositionEvent } from '@/lib/ime';
import React from 'react';
import { z } from 'zod';

import { toast } from '@/components/ui';
import { useThemeSystem } from '@/contexts/useThemeSystem';
import { invokeDesktopCommand } from '@/lib/desktopNative';
import { useI18n } from '@/lib/i18n';
import {
  cancelAnnotationSession,
  runAnnotationSession,
  type AnnotationHost,
  type PageCapture,
} from '@/lib/browser/annotationSession';
import { resolveAnnotationOverlayTheme } from '@/lib/browser/overlayTheme';
import type { DriveStep } from '@/lib/browser/pageDriver';
import { useAnnotationAttach, useAnnotationOverlayLabels } from './useAnnotationAttach';
import { useAnnotationVoice } from './useAnnotationVoice';
import { useAnnotationVoiceRun, type AnnotationRun } from './useAnnotationVoiceRun';

const discardedReplySchema = z.object({ discarded: z.literal(true) });
const annotateReplySchema = z.object({ value: z.json().nullable() });

type AnnotationOptions = {
  webviewRef: React.RefObject<WebviewElement | null>;
  driveStep: DriveStep;
  tabsDirectory: string;
  tabID: string;
  panelOpen: boolean;
  pageUrl: string;
};

export function useWebviewAnnotation({
  webviewRef, driveStep, tabsDirectory, tabID, panelOpen, pageUrl,
}: AnnotationOptions) {
  const { t } = useI18n();
  const { currentTheme } = useThemeSystem();
  const [isAnnotating, setIsAnnotating] = React.useState(false);
  const attachAnnotation = useAnnotationAttach(tabsDirectory);
  const overlayLabels = useAnnotationOverlayLabels();
  const annotationVoice = useAnnotationVoice();
  const runOverlayIsolated = React.useCallback(async (script: string, sessionId: number) => (
    annotateReplySchema.parse(await driveStep('annotate', { expression: script, sessionId })).value
  ), [driveStep]);

  const annotationHost = React.useMemo<AnnotationHost>(() => ({
    executeJavaScript: async (code: string, userGesture?: boolean) => {
      const webview = webviewRef.current;
      if (!webview) throw new Error('Browser view is not available');
      return webview.executeJavaScript(code, userGesture);
    },
    capturePage: async (): Promise<PageCapture | null> => {
      const webview = webviewRef.current;
      if (!webview) return null;
      const webContentsId = webview.getWebContentsId();
      if (!Number.isFinite(webContentsId)) return null;
      return await invokeDesktopCommand<PageCapture>('desktop_browser_capture_page', { webContentsId });
    },
  }), [webviewRef]);

  const { channel: voiceChannel, open: openVoice, close: closeVoice, discard: discardVoice } = useAnnotationVoiceRun({
    driveStep, directory: tabsDirectory, tabID, panelOpen, pageUrl,
  });

  const annotationRunRef = React.useRef<AnnotationRun | null>(null);
  const annotationRunsRef = React.useRef(0);

  const cancelAnnotation = React.useCallback(() => {
    const run = annotationRunRef.current;
    annotationRunRef.current = null;
    setIsAnnotating(false);
    if (run) run.cancelled = true;
    discardVoice();
    if (run) {
      void driveStep('annotationCancel', { sessionId: run.id }).catch(() => undefined);
    }
    void cancelAnnotationSession(annotationHost);
  }, [annotationHost, discardVoice, driveStep]);

  const handleAnnotate = React.useCallback(() => {
    if (isAnnotating) {
      cancelAnnotation();
      return;
    }
    if (!pageUrl) {
      toast.error(t('contextPanel.browser.annotate.noPage'));
      return;
    }

    const theme = resolveAnnotationOverlayTheme(
      currentTheme.metadata.variant === 'light' ? 'light' : 'dark',
    );

    annotationRunsRef.current += 1;
    const run: AnnotationRun = { id: annotationRunsRef.current, done: false, cancelled: false };
    annotationRunRef.current = run;
    const owns = () => annotationRunRef.current === run;
    setIsAnnotating(true);

    let settleAttached: (attached: boolean) => void = () => { };
    const attached = new Promise<boolean>((resolve) => { settleAttached = resolve; });
    const listen = annotationVoice ? openVoice(run, attached) : null;
    const host: AnnotationHost = {
      ...annotationHost,
      runIsolated: async (script) => {
        listen?.();
        try {
          const reply = await runOverlayIsolated(script, run.id);
          if (!discardedReplySchema.safeParse(reply).success) return reply;
          run.cancelled = true;
          if (owns()) discardVoice();
          return null;
        } catch (error) {
          run.done = true;
          if (run.cancelled) return null;
          if (owns()) closeVoice();
          throw error;
        }
      },
    };
    void runAnnotationSession({
      host,
      theme,
      labels: overlayLabels,
      voice: annotationVoice,
    })
      .finally(() => {
        run.done = true;
        if (!owns()) return;
        annotationRunRef.current = null;
        closeVoice();
        setIsAnnotating(false);
      })
      .then(async (result) => {
        settleAttached(result !== null && !run.cancelled && await attachAnnotation(result, () => !run.cancelled));
      })
      .catch(() => {
        settleAttached(false);
        if (!run.cancelled) toast.error(t('contextPanel.browser.annotate.failed'));
      });
  }, [annotationHost, annotationVoice, attachAnnotation, cancelAnnotation, closeVoice, currentTheme, discardVoice, isAnnotating, pageUrl, openVoice, overlayLabels, runOverlayIsolated, t]);

  React.useEffect(() => {
    if (!isAnnotating) return;
    const handler = (event: KeyboardEvent) => {
      if (isIMECompositionEvent(event) || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelAnnotation();
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [cancelAnnotation, isAnnotating]);

  React.useEffect(() => {
    const host = annotationHost;
    return () => { void cancelAnnotationSession(host); };
  }, [annotationHost]);

  return { annotationHost, voiceChannel, isAnnotating, handleAnnotate };
}
