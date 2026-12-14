import React from 'react';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useUIStore } from '@/stores/useUIStore';
import { useTerminalStore } from '@/stores/useTerminalStore';
import { openExternalUrl } from '@/lib/url';
import type { useI18n } from '@/lib/i18n';
import type { OhPiChamberProjectAction, ProjectRef } from '@/lib/ohpichamberConfig';
import { AUTO_DISCOVER_ACTION_ID, normalizeProjectActionDirectory, toProjectActionRunKey } from '@/lib/projectActions';
import { stopProjectActionTerminalSession } from '@/lib/projectActionTerminal';
import type { TerminalTab } from '@/stores/useTerminalStore';
import type { ProjectActionRun } from './useProjectActionsRunner';

type UrlWatchEntry = {
  hostDirectory: string;
  directory: string;
  tabId: string;
  actionId: string;
  executionId: string;
  lastSeenChunkId: number | null;
  openedUrl: boolean;
  tail: string;
  openInPreview: boolean;
  announced: string[];
  offering: boolean;
  proxiedPorts: number[];
};

export const useProjectActionTerminals = (
  directory: string,
  stableProjectRef: ProjectRef | null,
  t: ReturnType<typeof useI18n>['t'],
) => {
  const { terminal, git } = useRuntimeAPIs();
  const effectiveDirectory = useEffectiveDirectory();
  const openContextPreview = useUIStore((state) => state.openContextPreview);

  const ensureDirectory = useTerminalStore((state) => state.ensureDirectory);
  const reconcileServerSessions = useTerminalStore((state) => state.reconcileServerSessions);
  const setTabLabel = useTerminalStore((state) => state.setTabLabel);
  const setTabIconKey = useTerminalStore((state) => state.setTabIconKey);
  const setActiveTab = useTerminalStore((state) => state.setActiveTab);
  const setTabSessionId = useTerminalStore((state) => state.setTabSessionId);
  const setTabPurpose = useTerminalStore((state) => state.setTabPurpose);
  const setTabLifecycle = useTerminalStore((state) => state.setTabLifecycle);
  const setTabPreviewUrl = useTerminalStore((state) => state.setTabPreviewUrl);
  const matchesActionExecution = useTerminalStore((state) => state.matchesActionExecution);
  const captureStartedActionMutationRevisions = useTerminalStore((state) => state.captureStartedActionMutationRevisions);

  const urlWatchByRunKeyRef = React.useRef<Record<string, UrlWatchEntry>>({});
  const streamCleanupByRunKeyRef = React.useRef<Record<string, () => void>>({});
  const previewWaitTimeoutByRunKeyRef = React.useRef<Record<string, number>>({});
  const [waitingForPreviewByExecution, setWaitingForPreviewByExecution] = React.useState<Record<string, true>>({});

  const openExternal = React.useCallback(async (url: string) => {
    await openExternalUrl(url);
  }, []);

  const normalizedDirectory = React.useMemo(() => {
    return normalizeProjectActionDirectory(directory || stableProjectRef?.path || '');
  }, [directory, stableProjectRef?.path]);

  const normalizedProjectDirectory = React.useMemo(() => {
    return normalizeProjectActionDirectory(stableProjectRef?.path || '');
  }, [stableProjectRef?.path]);

  const contextHostDirectory = React.useMemo(() => {
    return normalizeProjectActionDirectory(effectiveDirectory || '') || normalizedDirectory;
  }, [effectiveDirectory, normalizedDirectory]);
  const contextHostDirectoryRef = React.useRef(contextHostDirectory);
  React.useEffect(() => {
    contextHostDirectoryRef.current = contextHostDirectory;
  }, [contextHostDirectory]);

  const directoryTerminalState = useTerminalStore((state) => (
    normalizedDirectory ? state.getDirectoryState(normalizedDirectory) : undefined
  ));

  const projectTerminalState = useTerminalStore((state) => (
    normalizedProjectDirectory && normalizedProjectDirectory !== normalizedDirectory
      ? state.getDirectoryState(normalizedProjectDirectory)
      : undefined
  ));

  const watchedTerminalStates = React.useMemo(() => {
    const states = normalizedDirectory
      ? [{ directory: normalizedDirectory, state: directoryTerminalState }]
      : [];
    if (normalizedProjectDirectory && normalizedProjectDirectory !== normalizedDirectory) {
      states.push({ directory: normalizedProjectDirectory, state: projectTerminalState });
    }
    return states;
  }, [directoryTerminalState, normalizedDirectory, normalizedProjectDirectory, projectTerminalState]);

  const watchedTerminalDirectories = React.useMemo(() => {
    const directories = normalizedDirectory ? [normalizedDirectory] : [];
    if (normalizedProjectDirectory && normalizedProjectDirectory !== normalizedDirectory) {
      directories.push(normalizedProjectDirectory);
    }
    return directories;
  }, [normalizedDirectory, normalizedProjectDirectory]);

  const executionDirectoryFor = React.useCallback((action: OhPiChamberProjectAction): string => {
    if (action.id !== AUTO_DISCOVER_ACTION_ID && action.runIn === 'parent') {
      return normalizedProjectDirectory || normalizedDirectory;
    }
    return normalizedDirectory;
  }, [normalizedDirectory, normalizedProjectDirectory]);

  const executionKey = React.useCallback((executionDirectory: string, actionId: string, executionId: string) => (
    `${executionDirectory}::${actionId}::${executionId}`
  ), []);

  const getActionTab = React.useCallback((executionDirectory: string, actionId: string, state = useTerminalStore.getState()): TerminalTab | null => {
    if (!executionDirectory) return null;
    return state.getDirectoryState(executionDirectory)?.tabs.find((tab) => (
      tab.purpose.type === 'project-action' && tab.purpose.actionId === actionId
    )) ?? null;
  }, []);

  const projectActionRuns = React.useMemo(() => {
    const runs: Record<string, ProjectActionRun> = {};
    for (const { directory: tabDirectory, state } of watchedTerminalStates) {
      for (const tab of state?.tabs ?? []) {
        if (tab.purpose.type !== 'project-action' || !tab.purpose.executionId || !tab.terminalSessionId) continue;
        if (tab.lifecycle === 'idle' || tab.lifecycle === 'exited') continue;
        const runKey = toProjectActionRunKey(tabDirectory, tab.purpose.actionId);
        const execKey = executionKey(tabDirectory, tab.purpose.actionId, tab.purpose.executionId);
        runs[runKey] = {
          directory: tabDirectory,
          actionId: tab.purpose.actionId,
          tabId: tab.id,
          sessionId: tab.terminalSessionId,
          executionId: tab.purpose.executionId,
          status: tab.lifecycle === 'stopping'
            ? 'stopping'
            : waitingForPreviewByExecution[execKey]
              ? 'waiting-for-preview'
              : 'running',
        };
      }
    }
    return runs;
  }, [executionKey, waitingForPreviewByExecution, watchedTerminalStates]);

  const clearExecutionUi = React.useCallback((executionDirectory: string, actionId: string, executionId: string) => {
    const actionRunKey = toProjectActionRunKey(executionDirectory, actionId);
    const executionStateKey = executionKey(executionDirectory, actionId, executionId);
    const watch = urlWatchByRunKeyRef.current[actionRunKey];
    const ownsActionScopedUi = watch?.executionId === executionId;
    const browserWindow = globalThis.window;
    const clearPreviewWaitTimeout = (key: string) => {
      browserWindow?.clearTimeout(previewWaitTimeoutByRunKeyRef.current[key]);
      delete previewWaitTimeoutByRunKeyRef.current[key];
    };

    if (ownsActionScopedUi) {
      delete urlWatchByRunKeyRef.current[actionRunKey];
      clearPreviewWaitTimeout(actionRunKey);
    }
    streamCleanupByRunKeyRef.current[executionStateKey]?.();
    delete streamCleanupByRunKeyRef.current[executionStateKey];
    clearPreviewWaitTimeout(executionStateKey);
    setWaitingForPreviewByExecution((current) => {
      if (!current[executionStateKey]) return current;
      const next = { ...current };
      delete next[executionStateKey];
      return next;
    });
  }, [executionKey]);

  const closeTrackedSubscription = React.useCallback((executionStateKey: string) => {
    streamCleanupByRunKeyRef.current[executionStateKey]?.();
    delete streamCleanupByRunKeyRef.current[executionStateKey];
  }, []);

  const clearTrackedPreviewTimeout = React.useCallback((executionStateKey: string) => {
    window.clearTimeout(previewWaitTimeoutByRunKeyRef.current[executionStateKey]);
    delete previewWaitTimeoutByRunKeyRef.current[executionStateKey];
  }, []);

  React.useEffect(() => {
    const trackedStreams = streamCleanupByRunKeyRef.current;
    const trackedTimeouts = previewWaitTimeoutByRunKeyRef.current;
    return () => {
      for (const executionStateKey of Object.keys(trackedStreams)) {
        closeTrackedSubscription(executionStateKey);
      }
      for (const executionStateKey of Object.keys(trackedTimeouts)) {
        clearTrackedPreviewTimeout(executionStateKey);
      }
    };
  }, [clearTrackedPreviewTimeout, closeTrackedSubscription]);

  React.useEffect(() => {
    const watchedDirectories = new Set(watchedTerminalDirectories);
    for (const watch of Object.values(urlWatchByRunKeyRef.current)) {
      if (!watchedDirectories.has(watch.directory)) clearExecutionUi(watch.directory, watch.actionId, watch.executionId);
    }
    for (const executionStateKey of Object.keys(streamCleanupByRunKeyRef.current)) {
      const executionDirectory = executionStateKey.split('::', 1)[0] ?? '';
      if (!watchedDirectories.has(executionDirectory)) {
        closeTrackedSubscription(executionStateKey);
      }
    }
  }, [clearExecutionUi, closeTrackedSubscription, watchedTerminalDirectories]);

  const getOrCreateActionTab = React.useCallback(async (action: OhPiChamberProjectAction) => {
    const executionDirectory = executionDirectoryFor(action);
    if (!executionDirectory) {
      throw new Error(t('projectActions.error.noActiveDirectory'));
    }

    const key = toProjectActionRunKey(executionDirectory, action.id);
    ensureDirectory(executionDirectory);

    const currentStore = useTerminalStore.getState();
    const existingTab = getActionTab(executionDirectory, action.id, currentStore);
    const tabId = existingTab?.id ?? currentStore.createTab(executionDirectory);

    setTabLabel(executionDirectory, tabId, action.name);
    setTabIconKey(executionDirectory, tabId, action.icon || 'play');
    if (!existingTab) {
      setTabPurpose(executionDirectory, tabId, { type: 'project-action', actionId: action.id, executionId: null });
    }
    setActiveTab(executionDirectory, tabId);

    const stateAfterTab = useTerminalStore.getState().getDirectoryState(executionDirectory);
    const tab = stateAfterTab?.tabs.find((entry) => entry.id === tabId);
    return {
      executionDirectory,
      key,
      tabId,
      sessionId: tab?.terminalSessionId ?? null,
      executionId: tab?.purpose.type === 'project-action' ? tab.purpose.executionId : null,
    };
  }, [
    ensureDirectory,
    executionDirectoryFor,
    getActionTab,
    setActiveTab,
    setTabIconKey,
    setTabLabel,
    setTabPurpose,
    t,
  ]);

  const stopAction = React.useCallback(async (action: OhPiChamberProjectAction) => {
    const runKey = toProjectActionRunKey(executionDirectoryFor(action), action.id);
    const activeRun = projectActionRuns[runKey];
    if (!activeRun) {
      return;
    }

    await stopProjectActionTerminalSession({
      terminal,
      sessionId: activeRun.sessionId,
      isExecutionStillCurrent: () => matchesActionExecution(activeRun.directory, activeRun.tabId, activeRun.executionId),
      markStopping: () => {
        setTabLifecycle(activeRun.directory, activeRun.tabId, 'stopping', { expectedExecutionId: activeRun.executionId });
      },
      restoreRunning: () => {
        setTabLifecycle(activeRun.directory, activeRun.tabId, 'running', { expectedExecutionId: activeRun.executionId });
      },
      clearSession: () => {
        setTabSessionId(activeRun.directory, activeRun.tabId, null, { expectedExecutionId: activeRun.executionId });
      },
      finalizeExit: () => {
        setTabLifecycle(activeRun.directory, activeRun.tabId, 'exited', { expectedExecutionId: activeRun.executionId });
        setTabPurpose(activeRun.directory, activeRun.tabId, { type: 'project-action', actionId: activeRun.actionId, executionId: null });
        clearExecutionUi(activeRun.directory, activeRun.actionId, activeRun.executionId);
      },
    });
  }, [clearExecutionUi, executionDirectoryFor, matchesActionExecution, projectActionRuns, setTabLifecycle, setTabPurpose, setTabSessionId, terminal]);

  return {
    terminal,
    git,
    openContextPreview,
    openExternal,
    reconcileServerSessions,
    captureStartedActionMutationRevisions,
    setTabLabel,
    setTabIconKey,
    setTabSessionId,
    setTabPurpose,
    setTabLifecycle,
    setTabPreviewUrl,
    matchesActionExecution,
    urlWatchByRunKeyRef,
    streamCleanupByRunKeyRef,
    previewWaitTimeoutByRunKeyRef,
    setWaitingForPreviewByExecution,
    normalizedDirectory,
    contextHostDirectoryRef,
    watchedTerminalStates,
    watchedTerminalDirectories,
    executionDirectoryFor,
    executionKey,
    getActionTab,
    projectActionRuns,
    clearExecutionUi,
    getOrCreateActionTab,
    stopAction,
  };
};
