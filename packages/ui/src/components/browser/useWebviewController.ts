import React from 'react';
import { z } from 'zod';

import { invokeDesktopCommand } from '@/lib/desktopNative';
import { normalizeBrowserUrl } from '@/lib/browser/url';
import type { AnnotationHost } from '@/lib/browser/annotationSession';
import { registerBrowserController } from '@/lib/browser/controlClient';
import { toDisplayUrl } from '@/lib/browser/devTunnel';
import { createPageDriver, pageActionParametersSchema, type DriveStep } from '@/lib/browser/pageDriver';
import type { JsonObject } from '@ohpichamber/agent-contract';
import { stageBrowserUpload, type UploadTicket } from '@/lib/browser/uploads';
import {
  isViewportMode,
  viewportForMode,
  viewportSummary,
  type BrowserViewport,
} from '@/lib/browser/viewport';
import { useWebviewFocusGuard, type HoldPageFocus } from './useWebviewFocusGuard';
import { useAgentInputMark } from './useAgentInputMark';
import { readEventPayload } from './useWebviewNavigation';
import { revealStage, useWebviewReadiness, VIEW_READY_TIMEOUT_MS, waitForTwoFrames } from './useWebviewReadiness';
import { usePageDrawn } from './usePageDrawn';

const CONSOLE_PROBLEM_LIMIT = 20;
const CAPTURE_QUIET_MAX_MS = 3_000;
const answeredDialogsSchema = z.array(z.object({ answer: z.string() }).catchall(z.json()));
let keyboardTurn: Promise<void> = Promise.resolve();
const jsonObjectSchema = z.record(z.string(), z.json());

type Controller = Parameters<typeof registerBrowserController>[0];
type ActionParameters = Parameters<Controller['run']>[1];
type ControllerOptions = {
  agentBusy: React.RefObject<boolean>;
  isAuthPending: () => boolean;
  tabID: string;
  tabDirectory: string;
  ownerSessionId: string | null;
  webviewElement: WebviewElement | null;
  webviewRef: React.RefObject<WebviewElement | null>;
  stageRef: React.RefObject<HTMLElement | null>;
  viewport: BrowserViewport;
  setViewport: (viewport: BrowserViewport) => void;
  setShowDeviceBar: (open: boolean) => void;
  setAgentDriven: (driven: boolean) => void;
  annotationHost: AnnotationHost;
  driveStep: DriveStep;
  loadUrl: (url: string) => void;
};

export function useWebviewController({
  agentBusy, isAuthPending,
  tabID, tabDirectory, ownerSessionId, webviewElement, webviewRef, stageRef,
  viewport, setViewport, setShowDeviceBar, setAgentDriven, annotationHost, driveStep, loadUrl,
}: ControllerOptions) {
  const viewportRef = React.useRef(viewport);
  viewportRef.current = viewport;
  const consoleProblemsRef = React.useRef<Array<{ level: string; message: string; source: string }>>([]);
  const { waitForView, waitForIdle, waitForQuiet, settlePage } = useWebviewReadiness(webviewRef, webviewElement);
  const withPageDrawn = usePageDrawn(stageRef, webviewRef, revealStage, waitForTwoFrames);

  const pageDriver = React.useMemo(() => createPageDriver({ drive: driveStep, withInput: withPageDrawn }), [driveStep, withPageDrawn]);

  const stageUpload = React.useCallback((ticket: UploadTicket): Promise<string[]> => stageBrowserUpload(ticket, (files) => (
    invokeDesktopCommand<{ paths: string[] }>('desktop_browser_stage_upload', { files }).then((reply) => reply.paths)
  )), []);

  const performControlAction = React.useCallback(async (
    action: string,
    parameters: ActionParameters,
    holdPageFocus: HoldPageFocus,
  ) => {
    const webview = await waitForView();
    if (!webview) throw new Error('The browser panel is not ready');

    const applyViewportParameter = (): void => {
      if (!isViewportMode(parameters.viewport)) return;
      setViewport(viewportForMode(parameters.viewport));
      setShowDeviceBar(true);
    };

    if (action === 'browser.back' || action === 'browser.forward') {
      const goingBack = action === 'browser.back';
      const canMove = goingBack ? webview.canGoBack() : webview.canGoForward();
      if (!canMove) {
        throw new Error(goingBack
          ? 'There is nothing to go back to in this tab'
          : 'There is nothing to go forward to in this tab');
      }
      if (goingBack) webview.goBack();
      else webview.goForward();
      await new Promise((resolve) => setTimeout(resolve, 150));
      await waitForIdle();
      let title = '';
      try { title = webview.getTitle() || ''; } catch { title = ''; }
      return { url: toDisplayUrl(webview.getURL()), title };
    }

    if (action === 'browser.capture') {
      const restoreStage = revealStage(stageRef.current, 'capture');
      try {
        if (!await waitForTwoFrames()) {
          throw new Error('The OhPiChamber window is not being drawn (minimized, on a workspace or tab that is not shown, or the screen is locked or off), so nothing can be captured. browser.snapshot still reads the page.');
        }
        if (await waitForIdle()) await waitForQuiet(webview, CAPTURE_QUIET_MAX_MS);
        const capture = await annotationHost.capturePage();
        if (!capture) throw new Error('The page could not be captured');
        let title = '';
        try { title = webview.getTitle() || ''; } catch { title = ''; }
        return {
          ...capture,
          url: toDisplayUrl(webview.getURL()),
          title,
          viewport: viewportSummary(viewportRef.current),
        };
      } finally {
        restoreStage();
      }
    }

    if (action === 'browser.resize') {
      if (!isViewportMode(parameters.viewport)) throw new Error('viewport is required');
      applyViewportParameter();
      await new Promise((resolve) => setTimeout(resolve, 200));
      await waitForIdle();
      return { viewport: viewportSummary(viewportForMode(parameters.viewport)) };
    }

    if (action === 'browser.open') {
      const url = z.string().catch('').parse(parameters.url);
      if (!url) throw new Error('url is required');
      applyViewportParameter();
      loadUrl(url);
      await new Promise((resolve) => setTimeout(resolve, 150));
      return {
        url: normalizeBrowserUrl(url),
        ...await settlePage(webview),
        opened: true,
        viewport: viewportSummary(viewportRef.current),
      };
    }

    if (action === 'browser.settle') {
      const budget = z.number().safeParse(parameters.budgetMs);
      return settlePage(webview, budget.success ? budget.data : undefined);
    }

    await waitForIdle();

    const page = pageActionParametersSchema.parse(parameters);
    if (action === 'browser.dialog') return pageDriver.answerDialog(page);

    if (action !== 'browser.snapshot') await pageDriver.ensureNoDialog();

    const takesInput = ['browser.click', 'browser.type', 'browser.press', 'browser.hover', 'browser.drag'].includes(action);
    let releasePageFocus = (): void => { };
    if (takesInput) {
      const emulated = await invokeDesktopCommand<{ focused: boolean }>('desktop_browser_keep_page_focused', {
        webContentsId: webview.getWebContentsId(),
      }).then((reply) => reply.focused === true).catch(() => false);
      if (!emulated && action !== 'browser.type' && action !== 'browser.press') {
        releasePageFocus = holdPageFocus();
        webview.focus({ preventScroll: true });
      }
    }
    const keyboardAction = async (run: (expiresAt: number) => Promise<JsonObject>) => {
      const previousTurn = keyboardTurn;
      let endTurn = (): void => { };
      keyboardTurn = new Promise<void>((resolve) => { endTurn = resolve; });
      let release = (): void => { };
      try {
        return await withPageDrawn(async (expiresAt) => {
          await previousTurn;
          if (Date.now() >= expiresAt) throw new Error('The page did not take the input in time. Take a snapshot to see its state.');
          release = holdPageFocus();
          webview.focus({ preventScroll: true });
          try {
            return await run(expiresAt);
          } finally {
            release();
          }
        });
      } finally {
        release();
        endTurn();
      }
    };
    let result: JsonObject;
    try {
      switch (action) {
        case 'browser.snapshot': {
          const problems = consoleProblemsRef.current;
          const answer = await pageDriver.snapshot(page);
          answer.viewport = viewportSummary(viewportRef.current);
          if (problems.length > 0) answer.consoleProblems = [...problems];
          return answer;
        }
        case 'browser.click': result = await pageDriver.click(page); break;
        case 'browser.hover': result = await pageDriver.hover(page); break;
        case 'browser.drag': result = await pageDriver.drag(page); break;
        case 'browser.type': result = await keyboardAction((expiresAt) => pageDriver.type(page, expiresAt)); break;
        case 'browser.press': result = await keyboardAction((expiresAt) => pageDriver.press(page, expiresAt)); break;
        case 'browser.select': result = await pageDriver.select(page); break;
        case 'browser.scroll': return pageDriver.scroll(page);
        case 'browser.inspect': return pageDriver.inspect(page);
        case 'browser.upload': {
          if (!page.upload) throw new Error('The upload came without its files');
          return pageDriver.upload(page, await stageUpload(page.upload));
        }
        case 'browser.wait':
          return pageDriver.wait(page, (ms) => new Promise((resolve) => setTimeout(resolve, ms)), () => Date.now());
        default:
          throw new Error(`Unsupported browser action: ${action}`);
      }
    } finally {
      releasePageFocus();
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    await waitForIdle();
    return { url: toDisplayUrl(webview.getURL()), ...result };
  }, [annotationHost, loadUrl, pageDriver, setShowDeviceBar, setViewport, settlePage, stageRef, stageUpload, waitForIdle, waitForQuiet, waitForView, withPageDrawn]);

  React.useEffect(() => {
    if (!webviewElement || ownerSessionId === null) return;
    const answerOwnDialogs = () => { void driveStep('dialogPolicy', { auto: true }).catch(() => undefined); };
    webviewElement.addEventListener('did-attach', answerOwnDialogs);
    webviewElement.addEventListener('did-start-loading', answerOwnDialogs);
    webviewElement.addEventListener('dom-ready', answerOwnDialogs);
    return () => {
      webviewElement.removeEventListener('did-attach', answerOwnDialogs);
      webviewElement.removeEventListener('did-start-loading', answerOwnDialogs);
      webviewElement.removeEventListener('dom-ready', answerOwnDialogs);
    };
  }, [driveStep, ownerSessionId, webviewElement]);

  const guardAgentAction = useWebviewFocusGuard(webviewElement, stageRef);
  const markAgentInput = useAgentInputMark(webviewRef);
  const answeringOwnDialogs = React.useCallback(async <T,>(action: string, acceptDialogs: boolean, run: () => Promise<T>): Promise<T | JsonObject> => {
    if (ownerSessionId === null) return run();
    if (action === 'browser.dialog') {
      throw new Error('This tab answers its dialogs as they open, no by default. To answer yes, repeat the action that opened it with dialog: "accept".');
    }
    const deadline = Date.now() + VIEW_READY_TIMEOUT_MS;
    for (; ;) {
      try {
        await driveStep('dialogPolicy', { auto: true });
        break;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    await driveStep('armDialog', { accept: acceptDialogs });
    let outcome: T;
    try {
      outcome = await run();
    } finally {
      await driveStep('armDialog', { accept: false }).catch(() => null);
    }
    const answered = answeredDialogsSchema.safeParse(await driveStep('takeAnsweredDialogs').catch(() => []));
    const reported = jsonObjectSchema.safeParse(outcome);
    if (!answered.success || answered.data.length === 0 || !reported.success) return outcome;
    const answer: JsonObject = { ...reported.data, dialogs: answered.data };
    if (answered.data.some((dialog) => dialog.answer === 'dismissed')) {
      answer.note = 'The page showed a dialog and it was answered no. To answer yes, repeat the action with dialog: "accept".';
    }
    return answer;
  }, [driveStep, ownerSessionId]);

  const actionQueueRef = React.useRef<ReturnType<Controller['run']>>(Promise.resolve());
  const runControlAction = React.useCallback((action: string, parameters: ActionParameters, actingSessionId: string | null = null) => {
    const next = actionQueueRef.current.catch(() => undefined).then(async () => {
      if (isAuthPending()) throw new Error('The browser panel is busy. Try again later.');
      setAgentDriven(true);
      agentBusy.current = true;
      try {
        return await guardAgentAction((holdPageFocus) => markAgentInput(action, actingSessionId, () => (
          answeringOwnDialogs(action, parameters.dialog === 'accept', () => performControlAction(action, parameters, holdPageFocus))
        )));
      } finally {
        agentBusy.current = false;
      }
    });
    actionQueueRef.current = next;
    return next;
  }, [agentBusy, answeringOwnDialogs, guardAgentAction, isAuthPending, markAgentInput, performControlAction, setAgentDriven]);

  const describeTab = React.useCallback(() => {
    const webview = webviewRef.current;
    if (!webview) return { title: '', url: '' };
    let title = '';
    let url = '';
    try { title = webview.getTitle() || ''; } catch { title = ''; }
    try { url = toDisplayUrl(webview.getURL()); } catch { url = ''; }
    return { title, url };
  }, [webviewRef]);

  React.useEffect(
    () => registerBrowserController({
      tabId: tabID,
      directory: tabDirectory,
      ownerSessionId,
      describe: describeTab,
      run: runControlAction,
    }),
    [describeTab, ownerSessionId, runControlAction, tabDirectory, tabID],
  );

  React.useEffect(() => {
    if (!webviewElement) return;
    const onConsoleMessage = (event: Event) => {
      const detail = readEventPayload<{ level: number; message: string; sourceId: string; line: number }>(event);
      if (detail.level === undefined || detail.level < 2) return;
      const source = detail.sourceId ? `${detail.sourceId}${detail.line ? `:${detail.line}` : ''}` : '';
      consoleProblemsRef.current.push({
        level: detail.level >= 3 ? 'error' : 'warning',
        message: String(detail.message ?? '').slice(0, 400),
        source,
      });
      if (consoleProblemsRef.current.length > CONSOLE_PROBLEM_LIMIT) {
        consoleProblemsRef.current.splice(0, consoleProblemsRef.current.length - CONSOLE_PROBLEM_LIMIT);
      }
    };
    const onStartLoading = () => { consoleProblemsRef.current = []; };

    webviewElement.addEventListener('console-message', onConsoleMessage);
    webviewElement.addEventListener('did-start-loading', onStartLoading);
    return () => {
      webviewElement.removeEventListener('console-message', onConsoleMessage);
      webviewElement.removeEventListener('did-start-loading', onStartLoading);
    };
  }, [webviewElement]);
}
