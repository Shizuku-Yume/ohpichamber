import React from 'react';
import { useUIStore } from '@/stores/useUIStore';
import { terminalSnapshotSize } from '@/lib/terminalApi';
import { closeTerminalTab } from '@/lib/terminalTabClose';
import { extractProxiedPorts, extractTerminalPreviewUrl, isTerminalPreviewUrlAvailable } from '@/lib/terminalPreview';
import { reachesDevServersThroughTunnel } from '@/lib/browser/devTunnel';
import { useI18n } from '@/lib/i18n';
import type { TerminalAPI, TerminalStreamEvent } from '@/lib/api/types';
import { useTerminalStore, type TerminalTab } from '@/stores/useTerminalStore';

type TerminalStreamOptions = {
  terminal: TerminalAPI;
  activeTab: TerminalTab | undefined;
  activeTabIdRef: React.RefObject<string | null>;
  onLastTabClosed?: () => void;
  onAttached: (terminalId: string, running: boolean) => void;
  onDisconnected: () => void;
  onReconnecting: () => void;
  setConnectionError: (error: string | null) => void;
  setIsFatalError: (fatal: boolean) => void;
};

export const useTerminalStream = ({
  terminal, activeTab, activeTabIdRef, onLastTabClosed,
  onAttached, onDisconnected, onReconnecting, setConnectionError, setIsFatalError,
}: TerminalStreamOptions) => {
  const { t } = useI18n();
  const isActionTab = activeTab?.purpose.type === 'project-action';
  const setTabSessionId = useTerminalStore((s) => s.setTabSessionId);
  const setTabLifecycle = useTerminalStore((s) => s.setTabLifecycle);
  const setConnecting = useTerminalStore((s) => s.setConnecting);
  const appendToBuffer = useTerminalStore((s) => s.appendToBuffer);
  const replaceBuffer = useTerminalStore((s) => s.replaceBuffer);
  const setTabPreviewUrl = useTerminalStore((s) => s.setTabPreviewUrl);
  const streamCleanupRef = React.useRef<(() => void) | null>(null);
  const activeTerminalIdRef = React.useRef<string | null>(null);
  const previewScanTailRef = React.useRef('');
  const pendingPreviewProbeUrlsRef = React.useRef<Set<string>>(new Set());
  const previewProbeGenerationRef = React.useRef(0);
  // Loopback ports portless announced a named address for; the server's own
  // announcement of that port must not replace the name.
  const previewProxiedPortsRef = React.useRef<number[]>([]);

  const resetTerminalPreviewScan = React.useCallback(() => {
    previewScanTailRef.current = '';
    previewProxiedPortsRef.current = [];
    pendingPreviewProbeUrlsRef.current.clear();
    previewProbeGenerationRef.current += 1;
  }, []);

  const disconnectStream = React.useCallback(() => {
    streamCleanupRef.current?.();
    streamCleanupRef.current = null;
    activeTerminalIdRef.current = null;
    onDisconnected();
  }, [onDisconnected]);

  const scanTerminalPreviewOutput = React.useCallback(
    (directory: string, tabId: string, data: string) => {
      if (!data) {
        return;
      }

      const combined = `${previewScanTailRef.current}${data}`.replace(/\r\n|\r/g, '\n');
      const lines = combined.split('\n');
      const completeText = combined.endsWith('\n')
        ? lines.join('\n')
        : lines.slice(0, -1).join('\n');
      previewScanTailRef.current = combined.endsWith('\n') ? '' : (lines[lines.length - 1] ?? '').slice(-1024);

      if (!completeText) {
        return;
      }

      for (const port of extractProxiedPorts(completeText)) {
        if (!previewProxiedPortsRef.current.includes(port)) previewProxiedPortsRef.current.push(port);
      }
      const candidate = extractTerminalPreviewUrl(completeText, {
        proxiedPorts: previewProxiedPortsRef.current,
        namedAddressesReachable: !reachesDevServersThroughTunnel(),
      });
      if (!candidate || pendingPreviewProbeUrlsRef.current.has(candidate)) {
        return;
      }

      const probeGeneration = previewProbeGenerationRef.current;
      pendingPreviewProbeUrlsRef.current.add(candidate);
      void isTerminalPreviewUrlAvailable(candidate).then((available) => {
        pendingPreviewProbeUrlsRef.current.delete(candidate);
        if (!available || previewProbeGenerationRef.current !== probeGeneration) {
          return;
        }

        const currentTab = useTerminalStore.getState().getDirectoryState(directory)?.tabs.find((tab) => tab.id === tabId);
        if (!currentTab || currentTab.previewUrlLocked || currentTab.previewUrl === candidate) {
          return;
        }

        setTabPreviewUrl(directory, tabId, candidate, { locked: false, autoOpened: false });
      });
    },
    [setTabPreviewUrl]
  );

  const onLastTabClosedRef = React.useRef(onLastTabClosed);
  onLastTabClosedRef.current = onLastTabClosed;

  const closesOnExit = React.useCallback(
    () => (isActionTab || activeTab?.mode !== 'command') && useUIStore.getState().terminalCloseOnExit,
    [activeTab?.mode, isActionTab],
  );

  const startStream = React.useCallback(
    (
      directory: string,
      tabId: string,
      terminalId: string
    ) => {
      if (activeTerminalIdRef.current === terminalId) {
        return;
      }

      disconnectStream();

      // Mark active before connect so early events aren't dropped.
      activeTerminalIdRef.current = terminalId;
      const ownsStream = () => activeTerminalIdRef.current === terminalId
        && useTerminalStore.getState().getDirectoryState(directory)?.tabs
          .some(tab => tab.id === tabId && tab.terminalSessionId === terminalId);

      const closeExitedTab = () => closeTerminalTab({
        terminal,
        directory,
        tabId,
        beforeClose: tabId === activeTabIdRef.current ? disconnectStream : undefined,
        onLastTab: onLastTabClosedRef.current,
        processExited: true,
      });

      const subscription = terminal.connect(
        terminalId,
        {
          onEvent: (event: TerminalStreamEvent) => {
            if (!ownsStream()) {
              return;
            }

            switch (event.type) {
              case 'snapshot': {
                if (event.attached !== false) {
                  setConnecting(directory, tabId, false);
                  setConnectionError(null);
                  setIsFatalError(false);
                  onAttached(terminalId, event.status === 'running');
                }

                replaceBuffer(directory, tabId, event.data ?? '', event.sequence ?? 0, terminalSnapshotSize(event), event.sizes);
                scanTerminalPreviewOutput(directory, tabId, event.data ?? '');
                if (event.attached !== false && event.status === 'exited') {
                  if (closesOnExit()) {
                    void closeExitedTab();
                    break;
                  }
                  setTabLifecycle(directory, tabId, 'exited');
                }
                break;
              }
              case 'reconnecting': {
                setConnectionError(null);
                setIsFatalError(false);
                onReconnecting();
                break;
              }
              case 'resize': {
                appendToBuffer(directory, tabId, '', event.sequence, undefined, terminalSnapshotSize(event));
                break;
              }
              case 'data': {
                if (event.data) {
                  appendToBuffer(directory, tabId, event.data, event.sequence, event.replayData);
                  scanTerminalPreviewOutput(directory, tabId, event.data);
                }
                break;
              }
              case 'exit': {
                if (closesOnExit()) {
                  void closeExitedTab();
                  break;
                }
                const exitCode =
                  typeof event.exitCode === 'number' ? event.exitCode : null;
                const signal = typeof event.signal === 'number' ? event.signal : null;
                const currentTab = useTerminalStore.getState()
                  .getDirectoryState(directory)
                  ?.tabs.find((t) => t.id === tabId);
                const isActionTab = currentTab?.purpose.type === 'project-action';
                appendToBuffer(
                  directory,
                  tabId,
                  t('terminalView.stream.processExitedMessage', {
                    exitCodeSegment:
                      exitCode !== null
                        ? t('terminalView.stream.processExitedWithCode', { exitCode })
                        : '',
                    signalSegment:
                      signal !== null
                        ? t('terminalView.stream.processExitedWithSignal', { signal })
                        : '',
                  })
                );
                setTabLifecycle(directory, tabId, 'exited');
                setConnecting(directory, tabId, false);
                setConnectionError(isActionTab ? null : t('terminalView.error.sessionEnded'));
                setIsFatalError(false);
                disconnectStream();
                break;
              }
            }
          },
          onError: (error, fatal) => {
            if (error.code === 'KILLED' && activeTerminalIdRef.current === terminalId && closesOnExit()) {
              const killedTab = useTerminalStore.getState().getDirectoryState(directory)?.tabs.find((tab) => tab.id === tabId);
              if (killedTab && (killedTab.terminalSessionId === terminalId || killedTab.terminalSessionId === null)) {
                setTabSessionId(directory, tabId, null);
                void closeExitedTab();
                return;
              }
            }
            if (!ownsStream()) {
              return;
            }

            if (!fatal) {
              setConnectionError(null);
              setIsFatalError(false);
              return;
            }

            if (error.code === 'SESSION_NOT_FOUND') {
              const currentTab = useTerminalStore.getState().getDirectoryState(directory)?.tabs.find((tab) => tab.id === tabId);
              if (currentTab?.purpose.type !== 'project-action') {
                setConnectionError(null);
                setIsFatalError(false);
                setConnecting(directory, tabId, false);
                setTabSessionId(directory, tabId, null);
                if (currentTab?.mode !== 'command') setTabLifecycle(directory, tabId, 'idle');
                disconnectStream();
                return;
              }
            }
            const superseded = error.code === 'SUPERSEDED';
            setConnectionError(superseded ? null : t('terminalView.error.connectionFailed', { message: error.message }));
            setIsFatalError(!superseded);
            setConnecting(directory, tabId, false);
            setTabLifecycle(directory, tabId, 'exited');
            setTabSessionId(directory, tabId, null);
            disconnectStream();
          },
        },
        directory,
      );

      streamCleanupRef.current = () => {
        subscription.close();
        activeTerminalIdRef.current = null;
      };
    },
    [
      activeTabIdRef,
      onAttached,
      onReconnecting,
      setConnectionError,
      setIsFatalError,
      appendToBuffer,
      replaceBuffer,
      disconnectStream,
      closesOnExit,
      scanTerminalPreviewOutput,
      setConnecting,
      setTabLifecycle,
      setTabSessionId,
      t,
      terminal,
    ]
  );

  return { startStream, disconnectStream, resetTerminalPreviewScan };
};
