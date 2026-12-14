import React from 'react';
import { useUIStore } from '@/stores/useUIStore';
import { closeTerminalTab } from '@/lib/terminalTabClose';
import { useI18n } from '@/lib/i18n';
import { observeTerminalSessions } from '@/lib/terminalSessionObserver';
import type { CreateTerminalOptions, TerminalAPI } from '@/lib/api/types';
import { useTerminalStore, type TerminalTab } from '@/stores/useTerminalStore';
import { useTerminalInput } from './useTerminalInput';
import { useTerminalStream } from './useTerminalStream';

type TerminalConnectionOptions = {
  terminal: TerminalAPI;
  terminalDirectory: string | null;
  activeTabId: string | null;
  activeTab: TerminalTab | undefined;
  hasActiveContext: boolean;
  hasExplicitTerminalTarget: boolean;
  isTerminalVisible: boolean;
  touchInput: boolean;
  showQuickKeys: boolean;
  onLastTabClosed?: () => void;
  appearance: Pick<CreateTerminalOptions, 'themeMode' | 'terminalBackground' | 'terminalForeground'>;
};

const FALLBACK_TERMINAL_SIZE = { cols: 80, rows: 24 } as const;

export const useTerminalConnection = ({
  terminal, terminalDirectory, activeTabId, activeTab, hasActiveContext, hasExplicitTerminalTarget,
  isTerminalVisible, touchInput, showQuickKeys, onLastTabClosed, appearance,
}: TerminalConnectionOptions) => {
  const { t } = useI18n();
  const terminalAppearanceRef = React.useRef(appearance);
  terminalAppearanceRef.current = appearance;
  const terminalShell = useUIStore(state => state.terminalShell);
  const terminalLoginShell = useUIStore(state => state.terminalLoginShells.includes(state.terminalShell));
  const terminalHydrated = useTerminalStore((s) => s.hasHydrated);
  const ensureDirectory = useTerminalStore((s) => s.ensureDirectory);
  const createTab = useTerminalStore((s) => s.createTab);
  const setActiveTab = useTerminalStore((s) => s.setActiveTab);
  const setTabSessionId = useTerminalStore((s) => s.setTabSessionId);
  const reconcileServerSessions = useTerminalStore((s) => s.reconcileServerSessions);
  const captureStartedActionMutationRevisions = useTerminalStore((s) => s.captureStartedActionMutationRevisions);
  const setTabLifecycle = useTerminalStore((s) => s.setTabLifecycle);
  const setConnecting = useTerminalStore((s) => s.setConnecting);

  const terminalSessionId = activeTab?.terminalSessionId ?? null;
  const terminalLifecycle = activeTab?.lifecycle ?? 'idle';
  const isActionTab = activeTab?.purpose.type === 'project-action';
  const [connectionError, setConnectionError] = React.useState<string | null>(null);
  const [isFatalError, setIsFatalError] = React.useState(false);
  const [isRestarting, setIsRestarting] = React.useState(false);
  const activeTabIdRef = React.useRef<string | null>(activeTabId);
  const terminalIdRef = React.useRef<string | null>(terminalSessionId);
  const directoryRef = React.useRef<string | null>(terminalDirectory);
  const lastViewportSizeRef = React.useRef<{ cols: number; rows: number } | null>(null);
  // The grid Ghostty actually fitted for a tab. A visible tab spawns its shell
  // at this size and not before: a shell started wider than the real grid
  // prints its first prompt for that width, and after the corrective resize
  // zsh only repaints the prompt row, leaving the `%` end-of-line mark above it.
  const fittedViewportRef = React.useRef<{ tabId: string; cols: number; rows: number } | null>(null);
  const isTerminalVisibleRef = React.useRef(false);
  const pendingTerminalCreatesRef = React.useRef(new Set<string>());
  isTerminalVisibleRef.current = isTerminalVisible;
  const [hasOpenedTerminalViewport, setHasOpenedTerminalViewport] = React.useState(isTerminalVisible);

  const input = useTerminalInput({
    terminal, terminalDirectory, activeTabId, activeTab, terminalIdRef, directoryRef, activeTabIdRef,
    isTerminalVisible, touchInput, showQuickKeys, setConnectionError,
  });
  const { startStream, disconnectStream, resetTerminalPreviewScan } = useTerminalStream({
    terminal, activeTab, activeTabIdRef, onLastTabClosed, setConnectionError, setIsFatalError,
    onAttached: input.onAttached,
    onDisconnected: input.onDisconnected,
    onReconnecting: input.onReconnecting,
  });

  React.useEffect(() => {
    if (isTerminalVisible) {
      setHasOpenedTerminalViewport(true);
    }
  }, [isTerminalVisible]);

  React.useEffect(() => {
    terminalIdRef.current = terminalSessionId;
  }, [terminalSessionId]);

  React.useEffect(() => {
    if (!terminalSessionId || !terminal.updateAppearance) return;
    void terminal.updateAppearance(terminalSessionId, terminalAppearanceRef.current, terminalDirectory).catch(() => { });
  }, [appearance.terminalBackground, appearance.terminalForeground, appearance.themeMode, terminal, terminalDirectory, terminalSessionId]);

  React.useEffect(() => {
    activeTabIdRef.current = activeTabId;
    resetTerminalPreviewScan();
  }, [activeTabId, resetTerminalPreviewScan]);

  React.useEffect(() => {
    directoryRef.current = terminalDirectory;
  }, [terminalDirectory]);

  // Only a visible panel requests discovery; failed reads preserve known state.
  React.useEffect(() => {
    if (!terminalHydrated || !terminalDirectory || !isTerminalVisible) return;
    return observeTerminalSessions(terminal, terminalDirectory, captureStartedActionMutationRevisions, result => {
      reconcileServerSessions(terminalDirectory, result.sessions, {
        startedActionMutationRevisions: result.startedActionMutationRevisions,
      });
    });
  }, [captureStartedActionMutationRevisions, isTerminalVisible, terminalHydrated, terminalDirectory, terminal, reconcileServerSessions]);

  React.useEffect(
    () => () => {
      disconnectStream();
      terminalIdRef.current = null;
    },
    [disconnectStream]
  );

  // Spawns the PTY for a tab. Pending creates are single-flight per tab;
  // the session effect and the first fitted-grid report both funnel here.
  const createTerminalSession = React.useCallback(
    async (directory: string, tabId: string, initialSize: { cols: number; rows: number }) => {
      const createKey = `${directory}\u0000${tabId}`;
      if (pendingTerminalCreatesRef.current.has(createKey)) {
        return;
      }
      pendingTerminalCreatesRef.current.add(createKey);

      setConnectionError(null);
      setIsFatalError(false);
      setConnecting(directory, tabId, true);
      try {
        const session = await terminal.createSession({
          cwd: directory,
          sessionId: tabId,
          cols: initialSize.cols,
          rows: initialSize.rows,
          shell: terminalShell,
          loginShell: terminalLoginShell,
          ...terminalAppearanceRef.current,
        });

        const stillActive =
          directoryRef.current === directory &&
          activeTabIdRef.current === tabId;

        const owningTab = useTerminalStore.getState().getDirectoryState(directory)?.tabs.find((entry) => entry.id === tabId);
        if (!owningTab) {
          try {
            await terminal.close(session.sessionId, directory);
          } catch { /* ignored */ }
          return;
        }

        setTabSessionId(directory, tabId, session.sessionId);
        if (!stillActive) return;

        const viewportSize = lastViewportSizeRef.current;
        if (
          viewportSize &&
          (viewportSize.cols !== initialSize.cols || viewportSize.rows !== initialSize.rows)
        ) {
          void terminal.resize({ sessionId: session.sessionId, ...viewportSize, directory }).catch(() => { });
        }
        // Storing the session ID reruns the session effect. Let that
        // effect own stream startup.
        return;
      } catch (error) {
        const owningTab = useTerminalStore.getState().getDirectoryState(directory)?.tabs.find((entry) => entry.id === tabId);
        if (!owningTab || owningTab.terminalSessionId) return;

        setConnecting(directory, tabId, false);
        // Use current store ownership so a rejected create cannot
        // leave a tab spinning that no longer owns the request.
        if (directoryRef.current !== directory || activeTabIdRef.current !== tabId) return;
        setConnectionError(
          error instanceof Error
            ? error.message
            : t('terminalView.error.startSessionFailed')
        );
        setIsFatalError(true);
        return;
      } finally {
        pendingTerminalCreatesRef.current.delete(createKey);
      }
    },
    [setConnecting, setTabSessionId, t, terminal, terminalLoginShell, terminalShell]
  );

  React.useEffect(() => {
    if (!terminalHydrated || !hasOpenedTerminalViewport) {
      return;
    }

    if (!terminalDirectory) {
      setConnectionError(
        hasActiveContext
          ? t('terminalView.empty.noWorkingDirectory')
          : t('terminalView.empty.selectSession')
      );
      disconnectStream();
      return;
    }

    const ensureSession = () => {
      const directory = terminalDirectory;
      if (!directoryRef.current || directoryRef.current !== directory) return;

      const state = useTerminalStore.getState().getDirectoryState(directory);
      if (!state) {
        if (!hasExplicitTerminalTarget) ensureDirectory(directory);
        return;
      }
      if (state.tabs.length === 0) return;

      const tabId = state.activeTabId ?? state.tabs[0]?.id ?? null;
      if (!tabId) {
        return;
      }

      const tab = state.tabs.find((t) => t.id === tabId) ?? state.tabs[0];
      const terminalId = tab?.terminalSessionId ?? null;
      const terminalLifecycle = tab?.lifecycle ?? 'idle';
      const tabIsActionTab = tab?.purpose.type === 'project-action';
      if (!terminalId) {
        if (terminalLifecycle === 'exited' || tabIsActionTab) {
          setConnecting(directory, tabId, false);
          return;
        }

        // A visible tab waits for Ghostty's fitted grid; the resize
        // handler spawns it the moment that grid arrives. A hidden tab
        // cannot be fitted, so it launches at the container estimate or
        // 80x24 and resizes once shown.
        const fitted = fittedViewportRef.current;
        const fittedSize = fitted && fitted.tabId === tabId ? { cols: fitted.cols, rows: fitted.rows } : null;
        if (isTerminalVisibleRef.current && !fittedSize) return;
        const initialSize = fittedSize ?? lastViewportSizeRef.current ?? FALLBACK_TERMINAL_SIZE;
        void createTerminalSession(directory, tabId, initialSize);
        return;
      }

      terminalIdRef.current = terminalId;
      startStream(directory, tabId, terminalId);
    };

    ensureSession();

    return () => {
      terminalIdRef.current = null;
      disconnectStream();
    };
  }, [
    hasActiveContext,
    terminalDirectory,
    hasExplicitTerminalTarget,
    terminalSessionId,
    terminalLifecycle,
    activeTabId,
    hasOpenedTerminalViewport,
    createTerminalSession,
    terminalHydrated,
    ensureDirectory,
    setConnecting,
    setTabLifecycle,
    setTabSessionId,
    startStream,
    disconnectStream,
    t,
    terminal,
    terminalLoginShell,
    terminalShell,
  ]);

  const handleRestart = React.useCallback(async () => {
    if (!terminalDirectory) return;
    if (isRestarting) return;
    if (isActionTab || activeTab?.mode === 'command') return;

    const state = useTerminalStore.getState().getDirectoryState(terminalDirectory);
    const tabId = activeTabId ?? state?.activeTabId ?? state?.tabs[0]?.id ?? null;
    if (!tabId) return;
    const originalSessionId = state?.tabs.find((tab) => tab.id === tabId)?.terminalSessionId ?? null;
    if (!originalSessionId || !terminal.restartSession) return;

    setIsRestarting(true);
    setConnectionError(null);
    setIsFatalError(false);

    disconnectStream();
    resetTerminalPreviewScan();

    try {
      const size = lastViewportSizeRef.current ?? FALLBACK_TERMINAL_SIZE;
      const restarted = await terminal.restartSession(originalSessionId, {
        cwd: terminalDirectory,
        shell: terminalShell,
        loginShell: terminalLoginShell,
        ...size,
        ...terminalAppearanceRef.current,
      });
      const owningTab = useTerminalStore.getState().getDirectoryState(terminalDirectory)?.tabs.find((tab) => tab.id === tabId);
      if (owningTab?.terminalSessionId !== originalSessionId) return;
      setTabSessionId(terminalDirectory, tabId, restarted.sessionId);
      setTabLifecycle(terminalDirectory, tabId, 'running');
      if (directoryRef.current !== terminalDirectory || activeTabIdRef.current !== tabId) return;
      terminalIdRef.current = restarted.sessionId;
      startStream(terminalDirectory, tabId, restarted.sessionId);
    } catch (error) {
      const owningTab = useTerminalStore.getState().getDirectoryState(terminalDirectory)?.tabs.find((tab) => tab.id === tabId);
      if (
        owningTab?.terminalSessionId !== originalSessionId
        || directoryRef.current !== terminalDirectory
        || activeTabIdRef.current !== tabId
      ) return;
      setConnectionError(
        error instanceof Error ? error.message : t('terminalView.error.restartFailed')
      );
      setIsFatalError(false);
      terminalIdRef.current = originalSessionId;
      startStream(terminalDirectory, tabId, originalSessionId);
    } finally {
      setIsRestarting(false);
    }
  }, [activeTabId, activeTab?.mode, disconnectStream, terminalDirectory, isActionTab, isRestarting, resetTerminalPreviewScan, setTabLifecycle, setTabSessionId, startStream, t, terminal, terminalLoginShell, terminalShell]);

  const handleCreateTab = React.useCallback(() => {
    if (!terminalDirectory) return;
    const tabId = createTab(terminalDirectory);
    setActiveTab(terminalDirectory, tabId);
    setConnectionError(null);
    setIsFatalError(false);
    disconnectStream();
  }, [createTab, disconnectStream, terminalDirectory, setActiveTab]);

  const handleSelectTab = React.useCallback(
    (tabId: string) => {
      if (!terminalDirectory) return;
      setActiveTab(terminalDirectory, tabId);
      setConnectionError(null);
      setIsFatalError(false);
      disconnectStream();
    },
    [disconnectStream, terminalDirectory, setActiveTab]
  );

  const handleCloseTab = React.useCallback(
    (tabId: string) => {
      if (!terminalDirectory) return;

      setConnectionError(null);
      setIsFatalError(false);
      void closeTerminalTab({
        terminal,
        directory: terminalDirectory,
        tabId,
        beforeClose: tabId === activeTabId ? disconnectStream : undefined,
        // Removing the surface in the same update unmounts this view
        // before the store's replacement tab could start a shell.
        onLastTab: onLastTabClosed,
      }).catch((error) => setConnectionError(error instanceof Error ? error.message : t('terminalView.error.sessionEnded')));
    },
    [activeTabId, disconnectStream, onLastTabClosed, terminalDirectory, t, terminal]
  );

  // The estimate only seeds the size a brand-new shell is spawned with. A
  // running PTY keeps its size until Ghostty has fitted the viewport for
  // real; resizing it to an estimate makes the shell redraw for a width the
  // emulator never shows.
  const handleProvisionalSize = React.useCallback((cols: number, rows: number) => {
    lastViewportSizeRef.current = { cols, rows };
  }, []);

  const handleViewportResize = React.useCallback(
    (cols: number, rows: number) => {
      const previous = lastViewportSizeRef.current;
      if (!previous || previous.cols !== cols || previous.rows !== rows) {
        lastViewportSizeRef.current = { cols, rows };
      }
      const tabId = activeTabIdRef.current;
      const directory = directoryRef.current;
      if (tabId) fittedViewportRef.current = { tabId, cols, rows };
      if (!isTerminalVisible) {
        return;
      }
      // The fitted grid is what a visible tab was waiting for to spawn.
      const tab = tabId && directory
        ? useTerminalStore.getState().getDirectoryState(directory)?.tabs.find((entry) => entry.id === tabId)
        : undefined;
      if (tab && directory && tabId && !tab.terminalSessionId && tab.lifecycle !== 'exited' && tab.purpose.type !== 'project-action') {
        void createTerminalSession(directory, tabId, { cols, rows });
        return;
      }
      const terminalId = terminalIdRef.current;
      if (!terminalId) return;
      void terminal.resize({ sessionId: terminalId, cols, rows, directory }).catch(() => { });
    },
    [createTerminalSession, isTerminalVisible, terminal]
  );

  return {
    input, connectionError, isFatalError, isRestarting, hasOpenedTerminalViewport,
    handleRestart, handleCreateTab, handleSelectTab, handleCloseTab,
    handleViewportResize, handleProvisionalSize,
  };
};
