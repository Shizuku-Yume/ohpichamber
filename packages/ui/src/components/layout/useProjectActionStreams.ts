import React from 'react';
import { toast } from '@/components/ui';
import { useUIStore } from '@/stores/useUIStore';
import { useTerminalStore } from '@/stores/useTerminalStore';
import { terminalSnapshotSize } from '@/lib/terminalApi';
import { extractAnnouncedUrls, extractProjectActionUrl, extractProxiedPorts } from '@/lib/terminalPreview';
import { setAnnouncedDevServers } from '@/lib/browser/announcedServers';
import { reachesDevServersThroughTunnel } from '@/lib/browser/devTunnel';
import type { useI18n } from '@/lib/i18n';
import type { OhPiChamberProjectAction } from '@/lib/ohpichamberConfig';
import { PROJECT_ACTIONS_UPDATED_EVENT } from '@/lib/projectActions';
import { observeTerminalSessions } from '@/lib/terminalSessionObserver';
import type { useProjectActionTerminals } from './useProjectActionTerminals';

const AUTO_DISCOVER_SETTLE_MS = 3_000;

interface ProjectActionStreamsOptions {
  terminals: ReturnType<typeof useProjectActionTerminals>;
  displayActions: OhPiChamberProjectAction[];
  observed: boolean;
  projectId: string | null;
  loadActions: () => Promise<void>;
  t: ReturnType<typeof useI18n>['t'];
}

export const useProjectActionStreams = ({
  terminals,
  displayActions,
  observed,
  projectId,
  loadActions,
  t,
}: ProjectActionStreamsOptions) => {
  const {
    terminal,
    openContextPreview,
    openExternal,
    reconcileServerSessions,
    captureStartedActionMutationRevisions,
    setTabLabel,
    setTabIconKey,
    setTabPreviewUrl,
    matchesActionExecution,
    urlWatchByRunKeyRef,
    streamCleanupByRunKeyRef,
    previewWaitTimeoutByRunKeyRef,
    setWaitingForPreviewByExecution,
    contextHostDirectoryRef,
    watchedTerminalStates,
    watchedTerminalDirectories,
    executionKey,
    projectActionRuns,
    clearExecutionUi,
  } = terminals;

  React.useEffect(() => {
    if (!observed) return;
    const cleanups = watchedTerminalDirectories.map(executionDirectory => observeTerminalSessions(
      terminal, executionDirectory, captureStartedActionMutationRevisions,
      result => reconcileServerSessions(executionDirectory, result.sessions, {
        startedActionMutationRevisions: result.startedActionMutationRevisions,
      }),
    ));
    return () => { for (const close of cleanups) close(); };
  }, [captureStartedActionMutationRevisions, observed, reconcileServerSessions, terminal, watchedTerminalDirectories]);

  React.useEffect(() => {
    for (const { directory: tabDirectory, state } of watchedTerminalStates) {
      if (!tabDirectory) {
        continue;
      }
      for (const tab of state?.tabs ?? []) {
        if (tab.purpose.type !== 'project-action') continue;
        const actionId = tab.purpose.actionId;
        const action = displayActions.find((entry) => entry.id === actionId);
        const nextLabel = action?.name ?? actionId;
        const nextIcon = action?.icon || 'play';
        if (tab.label !== nextLabel) {
          setTabLabel(tabDirectory, tab.id, nextLabel);
        }
        if (tab.iconKey !== nextIcon) {
          setTabIconKey(tabDirectory, tab.id, nextIcon);
        }
      }
    }
  }, [displayActions, setTabIconKey, setTabLabel, watchedTerminalStates]);

  React.useEffect(() => {
    const browserWindow = globalThis.window;
    if (!browserWindow) {
      return;
    }

    const handler = (event: Event) => {
      // SAFETY: this event name is only dispatched by our own project-actions update helper with this detail payload.
      const detail = (event as CustomEvent<{ projectId?: string }>).detail;
      if (!projectId) {
        return;
      }
      if (detail?.projectId && detail.projectId !== projectId) {
        return;
      }
      void loadActions();
    };

    browserWindow.addEventListener(PROJECT_ACTIONS_UPDATED_EVENT, handler);
    return () => {
      browserWindow.removeEventListener(PROJECT_ACTIONS_UPDATED_EVENT, handler);
    };
  }, [loadActions, projectId]);

  React.useEffect(() => {
    const settleAutoDiscovery = (runKey: string) => {
      delete previewWaitTimeoutByRunKeyRef.current[runKey];
      const watch = urlWatchByRunKeyRef.current[runKey];
      if (!watch || watch.openedUrl) return;

      const executionStateKey = executionKey(watch.directory, watch.actionId, watch.executionId);

      const candidates = watch.announced;
      if (candidates.length === 0) return;
      window.clearTimeout(previewWaitTimeoutByRunKeyRef.current[executionStateKey]);
      delete previewWaitTimeoutByRunKeyRef.current[executionStateKey];
      watch.openedUrl = true;
      setWaitingForPreviewByExecution((current) => {
        if (!current[executionStateKey]) return current;
        const next = { ...current };
        delete next[executionStateKey];
        return next;
      });

      if (candidates.length === 1) {
        setAnnouncedDevServers(watch.directory, []);
        setTabPreviewUrl(watch.directory, watch.tabId, candidates[0], { locked: false, autoOpened: true });
        openContextPreview(watch.directory, candidates[0]);
        return;
      }

      watch.offering = true;
      setAnnouncedDevServers(watch.directory, candidates);
      useUIStore.getState().openContextSurface(watch.directory, 'browser');
      toast.info(t('projectActions.toast.multipleServers'));
    };

    const monitorRuns = () => {
      const terminalStore = useTerminalStore.getState();
      const terminalSessions = terminalStore.sessions;
      const currentRuns = projectActionRuns;
      for (const [runKey, entry] of Object.entries(currentRuns)) {
        const directoryState = terminalSessions.get(entry.directory);
        const tab = directoryState?.tabs.find((item) => item.id === entry.tabId);
        if (!tab || tab.terminalSessionId !== entry.sessionId) {
          clearExecutionUi(entry.directory, entry.actionId, entry.executionId);
          continue;
        }

        const existingWatch = urlWatchByRunKeyRef.current[runKey];
        const watch = existingWatch?.executionId === entry.executionId
          ? existingWatch
          : {
            hostDirectory: contextHostDirectoryRef.current || entry.directory,
            directory: entry.directory,
            tabId: entry.tabId,
            actionId: entry.actionId,
            executionId: entry.executionId,
            lastSeenChunkId: null,
            openedUrl: true,
            tail: '',
            openInPreview: false,
            announced: [],
            offering: false,
            proxiedPorts: [],
          };
        urlWatchByRunKeyRef.current[runKey] = watch;
        const action = displayActions.find((item) => item.id === entry.actionId);
        const bufferChunks = terminalStore.getBuffer(entry.directory, entry.tabId).chunks;
        if (!action || bufferChunks.length === 0) continue;

        const nextChunks = bufferChunks.filter((chunk) => watch.lastSeenChunkId === null || chunk.id > watch.lastSeenChunkId);
        if (nextChunks.length === 0) continue;

        const combined = nextChunks.map((chunk) => chunk.data).join('');
        const textForScan = `${watch.tail}${combined}`;
        for (const port of extractProxiedPorts(textForScan)) {
          if (!watch.proxiedPorts.includes(port)) watch.proxiedPorts.push(port);
        }
        if (watch.openInPreview && (!watch.openedUrl || watch.offering)) {
          const announced = extractAnnouncedUrls(textForScan, { proxiedPorts: watch.proxiedPorts, namedAddressesReachable: !reachesDevServersThroughTunnel() });
          const before = watch.announced.length;
          for (const url of announced) {
            if (!watch.announced.includes(url)) watch.announced.push(url);
          }
          const added = watch.announced.length - before;

          if (watch.offering && added > 0) {
            setAnnouncedDevServers(entry.directory, watch.announced);
          } else if (!watch.openedUrl && before === 0 && watch.announced.length > 0) {
            window.clearTimeout(previewWaitTimeoutByRunKeyRef.current[runKey]);
            previewWaitTimeoutByRunKeyRef.current[runKey] = window.setTimeout(
              () => settleAutoDiscovery(runKey),
              AUTO_DISCOVER_SETTLE_MS,
            );
          }
        }

        const maybeUrl = !watch.openedUrl && action.autoOpenUrl === true && !watch.openInPreview
          ? extractProjectActionUrl(textForScan, { proxiedPorts: watch.proxiedPorts, namedAddressesReachable: !reachesDevServersThroughTunnel() })
          : null;
        const lastChunkId = nextChunks[nextChunks.length - 1]?.id ?? watch.lastSeenChunkId;

        watch.lastSeenChunkId = lastChunkId;
        watch.tail = textForScan.slice(-512);

        if (maybeUrl) {
          watch.openedUrl = true;
          if (watch.openInPreview) {
            const run = currentRuns[runKey];
            if (run) {
              setTabPreviewUrl(run.directory, run.tabId, maybeUrl, { locked: false, autoOpened: false, expectedExecutionId: run.executionId });
              if (run.status === 'waiting-for-preview') {
                setWaitingForPreviewByExecution((current) => {
                  const executionStateKey = executionKey(run.directory, run.actionId, run.executionId);
                  if (!current[executionStateKey]) return current;
                  const next = { ...current };
                  delete next[executionStateKey];
                  return next;
                });
              }
              window.clearTimeout(previewWaitTimeoutByRunKeyRef.current[runKey]);
              delete previewWaitTimeoutByRunKeyRef.current[runKey];
              openContextPreview(run.directory, maybeUrl);
            }
          } else {
            void openExternal(maybeUrl);
            toast.success(t('projectActions.toast.openedUrlFromOutput'));
          }
        }
        urlWatchByRunKeyRef.current[runKey] = watch;
      }

      for (const runKey of Object.keys(urlWatchByRunKeyRef.current)) {
        if (!currentRuns[runKey]) {
          const watch = urlWatchByRunKeyRef.current[runKey];
          const currentTab = watch
            ? terminalSessions.get(watch.directory)?.tabs.find((tab) => tab.id === watch.tabId)
            : undefined;
          const watchStillOwnedByActiveExecution = currentTab?.purpose.type === 'project-action'
            && currentTab.purpose.executionId === watch?.executionId
            && Boolean(currentTab.terminalSessionId)
            && currentTab.lifecycle !== 'idle'
            && currentTab.lifecycle !== 'exited';
          if (watchStillOwnedByActiveExecution) {
            continue;
          }
          delete urlWatchByRunKeyRef.current[runKey];
          window.clearTimeout(previewWaitTimeoutByRunKeyRef.current[runKey]);
          delete previewWaitTimeoutByRunKeyRef.current[runKey];
        }
      }
    };

    monitorRuns();
    return useTerminalStore.subscribe((state, previousState) => {
      if (state.sessions !== previousState.sessions || state.buffers !== previousState.buffers) monitorRuns();
    });
  }, [
    clearExecutionUi,
    contextHostDirectoryRef,
    displayActions,
    executionKey,
    openContextPreview,
    openExternal,
    projectActionRuns,
    previewWaitTimeoutByRunKeyRef,
    setTabPreviewUrl,
    setWaitingForPreviewByExecution,
    t,
    urlWatchByRunKeyRef,
  ]);

  React.useEffect(() => {
    for (const { directory: tabDirectory, state } of watchedTerminalStates) {
      for (const tab of state?.tabs ?? []) {
        if (tab.purpose.type !== 'project-action' || !tab.purpose.executionId || !tab.terminalSessionId) continue;
        if (tab.lifecycle !== 'running') continue;
        const actionId = tab.purpose.actionId;
        const currentExecutionId = tab.purpose.executionId;
        const streamKey = executionKey(tabDirectory, actionId, currentExecutionId);
        if (streamCleanupByRunKeyRef.current[streamKey]) continue;
        const subscription = terminal.connect(tab.terminalSessionId, {
          onEvent: (event) => {
            if (!matchesActionExecution(tabDirectory, tab.id, currentExecutionId)) return;
            if (event.type === 'snapshot') {
              useTerminalStore.getState().replaceBuffer(tabDirectory, tab.id, event.data ?? '', event.sequence ?? 0, terminalSnapshotSize(event), event.sizes);
              if (event.status === 'running') {
                useTerminalStore.getState().setTabLifecycle(tabDirectory, tab.id, 'running', { expectedExecutionId: currentExecutionId });
              }
              if (event.status === 'exited') {
                useTerminalStore.getState().setTabLifecycle(tabDirectory, tab.id, 'exited', { expectedExecutionId: currentExecutionId });
                useTerminalStore.getState().setTabPurpose(tabDirectory, tab.id, { type: 'project-action', actionId, executionId: null });
                clearExecutionUi(tabDirectory, actionId, currentExecutionId);
              }
            }
            const output = event.type === 'data' ? (event.data ?? '') : '';
            if (output || event.type === 'resize') {
              useTerminalStore.getState().appendToBuffer(tabDirectory, tab.id, output, event.sequence, event.replayData, event.type === 'resize' ? terminalSnapshotSize(event) : undefined);
            }
            if (event.type === 'exit') {
              useTerminalStore.getState().setTabLifecycle(tabDirectory, tab.id, 'exited', { expectedExecutionId: currentExecutionId });
              useTerminalStore.getState().setTabPurpose(tabDirectory, tab.id, { type: 'project-action', actionId, executionId: null });
              clearExecutionUi(tabDirectory, actionId, currentExecutionId);
            }
          },
          onError: (_error, fatal) => {
            if (!fatal || !matchesActionExecution(tabDirectory, tab.id, currentExecutionId)) return;
            useTerminalStore.getState().setTabLifecycle(tabDirectory, tab.id, 'exited', { expectedExecutionId: currentExecutionId });
            useTerminalStore.getState().setTabSessionId(tabDirectory, tab.id, null, { expectedExecutionId: currentExecutionId });
            useTerminalStore.getState().setTabPurpose(tabDirectory, tab.id, { type: 'project-action', actionId, executionId: null });
            clearExecutionUi(tabDirectory, actionId, currentExecutionId);
          },
        }, tabDirectory);
        streamCleanupByRunKeyRef.current[streamKey] = subscription.close;
      }
    }
  }, [clearExecutionUi, executionKey, matchesActionExecution, streamCleanupByRunKeyRef, terminal, watchedTerminalStates]);

};
