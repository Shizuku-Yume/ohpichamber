import React from 'react';
import { toast } from '@/components/ui';
import { useUIStore } from '@/stores/useUIStore';
import { useTerminalStore } from '@/stores/useTerminalStore';
import { terminalSnapshotSize } from '@/lib/terminalApi';
import { useThemeSystem } from '@/contexts/useThemeSystem';
import { useDesktopSshStore } from '@/stores/useDesktopSshStore';
import type { useI18n } from '@/lib/i18n';
import { getProjectSetup, type OhPiChamberProjectAction, type ProjectRef, type ProjectSetup } from '@/lib/ohpichamberConfig';
import { ensureSharedSetupTrusted } from '@/lib/sharedTrustConfirmation';
import { AUTO_DISCOVER_ACTION_ID, isProjectActionForPlatform, resolveProjectActionDesktopForwardUrl, toProjectActionRunKey } from '@/lib/projectActions';
import { detectDevServerCommand, readPackageJsonScripts } from '@/lib/detectDevServer';
import { hasOpenUrlTemplate, resolveOpenUrl } from '@/lib/projectActionOpenUrl';
import { createProjectActionTerminalSession, normalizeProjectActionCommand, reconcileTerminalSessionAuthority } from '@/lib/projectActionTerminal';
import type { useProjectActionTerminals } from './useProjectActionTerminals';

const AUTO_DISCOVER_PREVIEW_WAIT_TIMEOUT_MS = 15_000;

const normalizeManualOpenUrl = (value: string | undefined): string | null => {
  const raw = (value || '').trim();
  if (!raw) {
    return null;
  }

  const candidate = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
};

interface ProjectActionLaunchOptions {
  terminals: ReturnType<typeof useProjectActionTerminals>;
  stableProjectRef: ProjectRef | null;
  setupRef: React.RefObject<ProjectSetup | null>;
  allowMobile: boolean;
  isMobile: boolean;
  isDesktopShellApp: boolean;
  t: ReturnType<typeof useI18n>['t'];
}

export const useProjectActionLaunch = ({
  terminals,
  stableProjectRef,
  setupRef,
  allowMobile,
  isMobile,
  isDesktopShellApp,
  t,
}: ProjectActionLaunchOptions) => {
  const { currentTheme } = useThemeSystem();
  const desktopSshInstances = useDesktopSshStore((state) => state.instances);
  const terminalShell = useUIStore((state) => state.terminalShell);
  const terminalLoginShell = useUIStore((state) => state.terminalLoginShells.includes(state.terminalShell));
  const setConnecting = useTerminalStore((state) => state.setConnecting);
  const allocateActionExecution = useTerminalStore((state) => state.allocateActionExecution);
  const startingRunKeysRef = React.useRef<Set<string>>(new Set());
  const {
    terminal,
    git,
    openContextPreview,
    openExternal,
    reconcileServerSessions,
    captureStartedActionMutationRevisions,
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
    executionDirectoryFor,
    executionKey,
    getActionTab,
    projectActionRuns,
    clearExecutionUi,
    getOrCreateActionTab,
  } = terminals;

  const revealProjectActionTerminal = React.useCallback((hostDirectory: string, executionDirectory: string) => {
    useUIStore.getState().openContextPanelTab(hostDirectory, {
      mode: 'terminal',
      targetDirectory: executionDirectory === hostDirectory ? null : executionDirectory,
    });
  }, []);

  const runAction = React.useCallback(async (action: OhPiChamberProjectAction) => {
    if (!allowMobile && isMobile) {
      return;
    }

    if (!normalizedDirectory) {
      toast.error(t('projectActions.error.noActiveDirectoryForAction'));
      return;
    }

    const runKey = toProjectActionRunKey(executionDirectoryFor(action), action.id);
    const existingRun = projectActionRuns[runKey];
    if (existingRun && existingRun.status === 'running') {
      return;
    }
    if (startingRunKeysRef.current.has(runKey)) return;
    startingRunKeysRef.current.add(runKey);
    let requestedExecution: { directory: string; tabId: string; id: string } | null = null;

    try {
      const discovered = action.id === AUTO_DISCOVER_ACTION_ID
        ? await (async (): Promise<OhPiChamberProjectAction | null> => {
          const setupTarget = stableProjectRef ?? { id: '', path: normalizedDirectory };
          const [setup, scripts] = await Promise.all([
            getProjectSetup(setupTarget),
            readPackageJsonScripts(normalizedDirectory),
          ]);
          const devServer = await detectDevServerCommand(normalizedDirectory, setup.projectActions.filter((entry) => isProjectActionForPlatform(entry, setup.platform)), scripts);
          if (!devServer) {
            throw new Error(t('contextPanel.preview.noDevServer'));
          }
          const savedAction = setup.projectActions.find((entry) => entry.id === devServer.actionId);
          if (savedAction?.source === 'shared'
            && !(await ensureSharedSetupTrusted(setupTarget, setup))) {
            return null;
          }
          return {
            id: AUTO_DISCOVER_ACTION_ID,
            name: t('projectActions.actions.autoDiscover'),
            command: devServer.command,
            icon: 'scan-2',
            autoOpenUrl: true,
            openUrl: devServer.previewUrlHint || '',
          };
        })()
        : action;
      if (!discovered) return;

      const hasCustomOpenUrl = discovered.autoOpenUrl === true && (discovered.openUrl || '').trim().length > 0;
      const revealTerminal = !hasCustomOpenUrl
        && action.id !== AUTO_DISCOVER_ACTION_ID
        && useUIStore.getState().terminalOpenOnProjectAction;
      const launchContextHostDirectory = contextHostDirectoryRef.current || normalizedDirectory;
      const { executionDirectory, key, tabId } = await getOrCreateActionTab(discovered);
      const normalizedCommand = normalizeProjectActionCommand(discovered.command);
      if (!normalizedCommand) {
        throw new Error(t('projectActions.error.failedToRunAction'));
      }

      const hasDesktopForwardSelection = discovered.autoOpenUrl === true
        && isDesktopShellApp
        && (discovered.desktopOpenSshForward || '').trim().length > 0;
      const openUrlTemplate = discovered.autoOpenUrl ? (discovered.openUrl || '') : '';
      let openUrlUnresolved = false;
      const resolvedOpenUrl = hasOpenUrlTemplate(openUrlTemplate)
        ? await resolveOpenUrl(git, openUrlTemplate, executionDirectory).catch(() => {
          openUrlUnresolved = true;
          return '';
        })
        : openUrlTemplate;
      const manualOpenUrl = discovered.autoOpenUrl ? normalizeManualOpenUrl(resolvedOpenUrl) : null;
      const desktopForwardUrl = discovered.autoOpenUrl && isDesktopShellApp
        ? resolveProjectActionDesktopForwardUrl(discovered.desktopOpenSshForward, desktopSshInstances)
        : null;

      if (terminal.listSessions) {
        const currentTab = getActionTab(executionDirectory, discovered.id);
        if (currentTab?.purpose.type === 'project-action' && currentTab.purpose.executionId === null) {
          const result = await reconcileTerminalSessionAuthority(terminal, executionDirectory, {
            captureStartedActionMutationRevisions,
          });
          if (result) {
            reconcileServerSessions(executionDirectory, result.sessions, {
              startedActionMutationRevisions: result.startedActionMutationRevisions,
            });
          }
        }
      }

      const priorTab = getActionTab(executionDirectory, discovered.id);
      let activeSessionId: string;
      let adoptedExecutionId: string;
      if (priorTab?.lifecycle === 'running' && priorTab.terminalSessionId
        && priorTab.purpose.type === 'project-action' && priorTab.purpose.executionId) {
        activeSessionId = priorTab.terminalSessionId;
        adoptedExecutionId = priorTab.purpose.executionId;
      } else {
        const priorExecutionId = priorTab?.purpose.type === 'project-action' ? priorTab.purpose.executionId : null;
        if (priorExecutionId) clearExecutionUi(executionDirectory, discovered.id, priorExecutionId);
        const requestedExecutionId = allocateActionExecution(executionDirectory, tabId, discovered.id);
        if (!requestedExecutionId) throw new Error(t('projectActions.error.failedToCreateTerminalSession'));
        requestedExecution = { directory: executionDirectory, tabId, id: requestedExecutionId };
        setConnecting(executionDirectory, tabId, true, { expectedExecutionId: requestedExecutionId });
        const created = await createProjectActionTerminalSession({
          terminal,
          createOptions: {
            cwd: executionDirectory,
            shell: terminalShell,
            loginShell: terminalLoginShell,
            themeMode: currentTheme.metadata.variant === 'light' ? 'light' : 'dark',
            terminalBackground: currentTheme.colors.surface.background,
            terminalForeground: currentTheme.colors.syntax.base.foreground,
          },
          command: normalizedCommand,
          isRunStillExpected: () => matchesActionExecution(executionDirectory, tabId, requestedExecutionId),
          purpose: { type: 'project-action', actionId: discovered.id, executionId: requestedExecutionId },
        });
        if (!matchesActionExecution(executionDirectory, tabId, requestedExecutionId)) {
          if (created.sessionId === requestedExecutionId) await terminal.close(created.sessionId).catch(() => undefined);
          return;
        }
        adoptedExecutionId = created.purpose?.type === 'project-action' ? created.purpose.executionId : requestedExecutionId;
        activeSessionId = created.sessionId;
        setTabPurpose(executionDirectory, tabId, created.purpose?.type === 'project-action' ? created.purpose : { type: 'project-action', actionId: discovered.id, executionId: adoptedExecutionId });
        setTabSessionId(executionDirectory, tabId, activeSessionId, { expectedExecutionId: adoptedExecutionId });
        setConnecting(executionDirectory, tabId, false, { expectedExecutionId: adoptedExecutionId });
      }

      if (revealTerminal && launchContextHostDirectory) {
        revealProjectActionTerminal(launchContextHostDirectory, executionDirectory);
      }

      urlWatchByRunKeyRef.current[key] = {
        hostDirectory: launchContextHostDirectory,
        directory: executionDirectory,
        tabId,
        actionId: discovered.id,
        executionId: adoptedExecutionId,
        lastSeenChunkId: null,
        openedUrl: Boolean(desktopForwardUrl) || Boolean(manualOpenUrl) || hasCustomOpenUrl,
        tail: '',
        openInPreview: discovered.id === AUTO_DISCOVER_ACTION_ID,
        announced: [],
        offering: false,
        proxiedPorts: [],
      };

      const executionStateKey = executionKey(executionDirectory, discovered.id, adoptedExecutionId);
      setConnecting(executionDirectory, tabId, true, { expectedExecutionId: adoptedExecutionId });
      const subscription = terminal.connect(
        activeSessionId,
        {
          onEvent: (event) => {
            if (!matchesActionExecution(executionDirectory, tabId, adoptedExecutionId)) return;
            if (event.purpose?.type === 'project-action' && event.purpose.executionId !== adoptedExecutionId) return;
            if (event.type === 'snapshot') {
              useTerminalStore.getState().replaceBuffer(executionDirectory, tabId, event.data ?? '', event.sequence ?? 0, terminalSnapshotSize(event), event.sizes);
              useTerminalStore.getState().setConnecting(executionDirectory, tabId, false, { expectedExecutionId: adoptedExecutionId });
              if (event.purpose?.type === 'project-action') {
                useTerminalStore.getState().setTabPurpose(executionDirectory, tabId, event.purpose);
              }
              if (event.status === 'running') {
                useTerminalStore.getState().setTabLifecycle(executionDirectory, tabId, 'running', { expectedExecutionId: adoptedExecutionId });
              }
              if (event.status === 'exited') {
                useTerminalStore.getState().setTabLifecycle(executionDirectory, tabId, 'exited', { expectedExecutionId: adoptedExecutionId });
                useTerminalStore.getState().setTabPurpose(executionDirectory, tabId, { type: 'project-action', actionId: discovered.id, executionId: null });
                clearExecutionUi(executionDirectory, discovered.id, adoptedExecutionId);
              }
            }
            const output = event.type === 'data' ? (event.data ?? '') : '';
            if (output || event.type === 'resize') {
              useTerminalStore.getState().appendToBuffer(executionDirectory, tabId, output, event.sequence, event.replayData, event.type === 'resize' ? terminalSnapshotSize(event) : undefined);
            }
            if (event.type === 'exit') {
              useTerminalStore.getState().setTabLifecycle(executionDirectory, tabId, 'exited', { expectedExecutionId: adoptedExecutionId });
              useTerminalStore.getState().setConnecting(executionDirectory, tabId, false, { expectedExecutionId: adoptedExecutionId });
              useTerminalStore.getState().setTabPurpose(executionDirectory, tabId, { type: 'project-action', actionId: discovered.id, executionId: null });
              clearExecutionUi(executionDirectory, discovered.id, adoptedExecutionId);
            }
          }, onError: (_error, fatal) => {
            if (!matchesActionExecution(executionDirectory, tabId, adoptedExecutionId)) return;
            useTerminalStore.getState().setConnecting(executionDirectory, tabId, false, { expectedExecutionId: adoptedExecutionId });
            if (fatal) {
              useTerminalStore.getState().setTabLifecycle(executionDirectory, tabId, 'exited', { expectedExecutionId: adoptedExecutionId });
              useTerminalStore.getState().setTabSessionId(executionDirectory, tabId, null, { expectedExecutionId: adoptedExecutionId });
              useTerminalStore.getState().setTabPurpose(executionDirectory, tabId, { type: 'project-action', actionId: discovered.id, executionId: null });
              clearExecutionUi(executionDirectory, discovered.id, adoptedExecutionId);
            }
          }
        },
        executionDirectory,
      );
      if (!matchesActionExecution(executionDirectory, tabId, adoptedExecutionId)) {
        subscription.close();
        return;
      }
      streamCleanupByRunKeyRef.current[executionStateKey]?.();
      streamCleanupByRunKeyRef.current[executionStateKey] = subscription.close;

      window.clearTimeout(previewWaitTimeoutByRunKeyRef.current[executionStateKey]);
      delete previewWaitTimeoutByRunKeyRef.current[executionStateKey];
      if (discovered.id === AUTO_DISCOVER_ACTION_ID && !manualOpenUrl) {
        setWaitingForPreviewByExecution((current) => ({ ...current, [executionStateKey]: true }));
        previewWaitTimeoutByRunKeyRef.current[executionStateKey] = window.setTimeout(() => {
          delete previewWaitTimeoutByRunKeyRef.current[executionStateKey];
          const watch = urlWatchByRunKeyRef.current[key];
          if (!watch || watch.executionId !== adoptedExecutionId || watch.openedUrl || watch.offering) {
            return;
          }
          if (!matchesActionExecution(executionDirectory, tabId, adoptedExecutionId)) {
            return;
          }
          setWaitingForPreviewByExecution((current) => {
            if (!current[executionStateKey]) return current;
            const next = { ...current };
            delete next[executionStateKey];
            return next;
          });
          useTerminalStore.getState().setActiveTab(executionDirectory, tabId);
          revealProjectActionTerminal(watch.hostDirectory, executionDirectory);
        }, AUTO_DISCOVER_PREVIEW_WAIT_TIMEOUT_MS);
      }

      if (desktopForwardUrl) {
        setTabPreviewUrl(executionDirectory, tabId, null, { locked: true, expectedExecutionId: adoptedExecutionId });
        void openExternal(desktopForwardUrl);
        toast.success(t('projectActions.toast.openedForwardedUrl'));
      } else if (manualOpenUrl) {
        setTabPreviewUrl(executionDirectory, tabId, manualOpenUrl, { locked: true, autoOpened: true, expectedExecutionId: adoptedExecutionId });
        openContextPreview(launchContextHostDirectory, manualOpenUrl);
        toast.success(t('projectActions.toast.openedActionUrl'));
      } else if (openUrlUnresolved) {
        setTabPreviewUrl(executionDirectory, tabId, null, { locked: true, expectedExecutionId: adoptedExecutionId });
        toast.error(t('projectActions.error.openUrlTemplateUnresolved'));
      } else if (hasCustomOpenUrl) {
        setTabPreviewUrl(executionDirectory, tabId, null, { locked: true, expectedExecutionId: adoptedExecutionId });
        toast.error(t('projectActions.error.invalidCustomUrlFormat'));
      } else if (hasDesktopForwardSelection) {
        setTabPreviewUrl(executionDirectory, tabId, null, { locked: true, expectedExecutionId: adoptedExecutionId });
        toast.error(t('projectActions.error.selectedDesktopSshForwardUnavailable'));
      } else {
        setTabPreviewUrl(executionDirectory, tabId, null, { locked: false, autoOpened: false, expectedExecutionId: adoptedExecutionId });
      }

    } catch (error) {
      if (requestedExecution && matchesActionExecution(requestedExecution.directory, requestedExecution.tabId, requestedExecution.id)) {
        const { directory: failedDirectory, tabId: failedTabId, id } = requestedExecution;
        clearExecutionUi(failedDirectory, action.id, id);
        setTabLifecycle(failedDirectory, failedTabId, 'exited', { expectedExecutionId: id });
        setTabPurpose(failedDirectory, failedTabId, { type: 'project-action', actionId: action.id, executionId: null });
      }
      if (error instanceof Error && error.message === 'PROJECT_ACTION_RUN_CANCELLED') {
        return;
      }
      if (error instanceof Error && (error.message === 'COMMAND_MODE_UNSUPPORTED' || error.message === 'PROJECT_ACTION_PURPOSE_UNSUPPORTED')) {
        toast.error(t('projectActions.error.failedToCreateTerminalSession'));
        return;
      }
      toast.error(error instanceof Error ? error.message : t('projectActions.error.failedToRunAction'));
    } finally {
      startingRunKeysRef.current.delete(runKey);
    }
  }, [
    currentTheme.colors.surface.background,
    currentTheme.colors.syntax.base.foreground,
    currentTheme.metadata.variant,
    contextHostDirectoryRef,
    desktopSshInstances,
    getOrCreateActionTab,
    git,
    allowMobile,
    isMobile,
    isDesktopShellApp,
    normalizedDirectory,
    terminalLoginShell,
    terminalShell,
    openExternal,
    openContextPreview,
    projectActionRuns,
    revealProjectActionTerminal,
    executionDirectoryFor,
    matchesActionExecution,
    clearExecutionUi,
    executionKey,
    getActionTab,
    reconcileServerSessions,
    allocateActionExecution,
    captureStartedActionMutationRevisions,
    setConnecting,
    setTabLifecycle,
    setTabPurpose,
    setTabPreviewUrl,
    setTabSessionId,
    previewWaitTimeoutByRunKeyRef,
    setWaitingForPreviewByExecution,
    stableProjectRef,
    streamCleanupByRunKeyRef,
    urlWatchByRunKeyRef,
    t,
    terminal,
  ]);

  const runActionWithTrust = React.useCallback(async (action: OhPiChamberProjectAction) => {
    if (action.source === 'shared' && stableProjectRef) {
      const setup = setupRef.current?.trust.trusted ? setupRef.current : await getProjectSetup(stableProjectRef);
      setupRef.current = setup;
      if (!(await ensureSharedSetupTrusted(stableProjectRef, setup))) {
        return;
      }
      setupRef.current = { ...setup, trust: { ...setup.trust, trusted: true } };
    }
    await runAction(action);
  }, [runAction, setupRef, stableProjectRef]);

  return runActionWithTrust;
};
