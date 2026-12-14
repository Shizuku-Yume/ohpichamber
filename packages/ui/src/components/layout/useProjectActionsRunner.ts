import React from 'react';
import { useDeviceInfo } from '@/lib/device';
import { isDesktopShell } from '@/lib/desktop';
import { useUIStore } from '@/stores/useUIStore';
import { useDesktopSshStore } from '@/stores/useDesktopSshStore';
import { useI18n } from '@/lib/i18n';
import {
  getProjectSetup,
  type OhPiChamberProjectAction,
  type ProjectSetup,
  type ProjectRef,
} from '@/lib/ohpichamberConfig';
import { AUTO_DISCOVER_ACTION_ID, isProjectActionForPlatform, toProjectActionRunKey } from '@/lib/projectActions';
import { getSelectedProjectActionId, setSelectedProjectActionId } from '@/lib/projectActionSelection';
import { useProjectActionTerminals } from './useProjectActionTerminals';
import { useProjectActionStreams } from './useProjectActionStreams';
import { useProjectActionLaunch } from './useProjectActionLaunch';

export type ProjectActionRunStatus = 'running' | 'waiting-for-preview' | 'stopping';

export interface ProjectActionRun {
  directory: string;
  actionId: string;
  tabId: string;
  sessionId: string;
  executionId: string;
  status: ProjectActionRunStatus;
}

export interface ProjectActionsRunnerOptions {
  projectRef: ProjectRef | null;
  directory: string;
  allowMobile?: boolean;
}

export interface ProjectActionsRunner {
  available: boolean;
  actions: OhPiChamberProjectAction[];
  shown: OhPiChamberProjectAction | null;
  isLoading: boolean;
  observe: () => () => void;
  runOf: (action: OhPiChamberProjectAction) => ProjectActionRun | null;
  select: (action: OhPiChamberProjectAction) => void;
  run: (action: OhPiChamberProjectAction) => void;
  stop: (action: OhPiChamberProjectAction) => void;
  toggle: (action: OhPiChamberProjectAction) => void;
  openSettings: () => void;
}

export const useProjectActionsRunner = ({
  projectRef,
  directory,
  allowMobile = false,
}: ProjectActionsRunnerOptions): ProjectActionsRunner => {
  const { t } = useI18n();
  const { isMobile } = useDeviceInfo();
  const isDesktopShellApp = React.useMemo(() => isDesktopShell(), []);
  const loadDesktopSsh = useDesktopSshStore((state) => state.load);

  const setSettingsPage = useUIStore((state) => state.setSettingsPage);
  const setSettingsDialogOpen = useUIStore((state) => state.setSettingsDialogOpen);
  const setSettingsProjectsSelectedId = useUIStore((state) => state.setSettingsProjectsSelectedId);

  const [actions, setActions] = React.useState<OhPiChamberProjectAction[]>([]);
  const setupRef = React.useRef<ProjectSetup | null>(null);
  const [selectedActionId, setSelectedActionId] = React.useState<string | null>(
    () => (projectRef?.id ? getSelectedProjectActionId(projectRef.id) : null),
  );
  const [isLoading, setIsLoading] = React.useState(false);
  const loadRequestIdRef = React.useRef(0);

  const projectId = projectRef?.id ?? null;
  const projectPath = projectRef?.path ?? '';

  React.useEffect(() => {
    setSelectedActionId(projectId ? getSelectedProjectActionId(projectId) : null);
  }, [projectId]);

  const stableProjectRef = React.useMemo(() => {
    if (!projectId) {
      return null;
    }
    return { id: projectId, path: projectPath };
  }, [projectId, projectPath]);

  React.useEffect(() => {
    if (!isDesktopShellApp) {
      return;
    }
    void loadDesktopSsh().catch(() => undefined);
  }, [isDesktopShellApp, loadDesktopSsh]);

  const loadActions = React.useCallback(async () => {
    if (!stableProjectRef) {
      return;
    }

    const requestId = loadRequestIdRef.current + 1;
    loadRequestIdRef.current = requestId;

    setIsLoading(true);
    try {
      const setup = await getProjectSetup(stableProjectRef);
      if (loadRequestIdRef.current !== requestId) {
        return;
      }
      setupRef.current = setup;
      setActions(setup.projectActions.filter((action) => isProjectActionForPlatform(action, setup.platform)));
    } catch {
      if (loadRequestIdRef.current !== requestId) {
        return;
      }
    } finally {
      if (loadRequestIdRef.current === requestId) {
        setIsLoading(false);
      }
    }
  }, [stableProjectRef]);

  const terminals = useProjectActionTerminals(directory, stableProjectRef, t);
  const { normalizedDirectory, executionDirectoryFor, projectActionRuns, stopAction } = terminals;

  const autoDiscoverAction = React.useMemo<OhPiChamberProjectAction>(() => ({
    id: AUTO_DISCOVER_ACTION_ID,
    name: t('projectActions.actions.autoDiscover'),
    command: '',
    icon: 'scan-2',
    autoOpenUrl: true,
  }), [t]);

  const canUseAutoDiscover = !isMobile;
  const displayActions = React.useMemo(
    () => canUseAutoDiscover ? [...actions, autoDiscoverAction] : actions,
    [actions, autoDiscoverAction, canUseAutoDiscover]
  );

  const selectedAction = React.useMemo(
    () => (selectedActionId ? displayActions.find((entry) => entry.id === selectedActionId) ?? null : null),
    [displayActions, selectedActionId]
  );

  React.useEffect(() => {
    void loadActions();
  }, [loadActions]);

  const [observerCount, setObserverCount] = React.useState(0);
  const observe = React.useCallback(() => {
    setObserverCount((count) => count + 1);
    return () => setObserverCount((count) => count - 1);
  }, []);
  const observed = observerCount > 0;
  useProjectActionStreams({ terminals, displayActions, observed, projectId, loadActions, t });
  const runActionWithTrust = useProjectActionLaunch({
    terminals,
    setupRef,
    stableProjectRef,
    allowMobile,
    isMobile,
    isDesktopShellApp,
    t,
  });

  const runOf = React.useCallback((entry: OhPiChamberProjectAction): ProjectActionRun | null => (
    projectActionRuns[toProjectActionRunKey(executionDirectoryFor(entry), entry.id)] ?? null
  ), [executionDirectoryFor, projectActionRuns]);
  const shown = (selectedAction && runOf(selectedAction) ? selectedAction : null)
    ?? displayActions.find((entry) => runOf(entry) !== null)
    ?? selectedAction
    ?? displayActions[0]
    ?? null;

  const toggle = React.useCallback((action: OhPiChamberProjectAction) => {
    const runningEntry = runOf(action);
    if (runningEntry?.status === 'stopping') {
      return;
    }
    if (runningEntry) {
      void stopAction(action);
      return;
    }
    void runActionWithTrust(action);
  }, [runActionWithTrust, runOf, stopAction]);

  const run = React.useCallback((action: OhPiChamberProjectAction) => {
    void runActionWithTrust(action);
  }, [runActionWithTrust]);

  const stop = React.useCallback((action: OhPiChamberProjectAction) => {
    void stopAction(action);
  }, [stopAction]);

  const select = React.useCallback((action: OhPiChamberProjectAction) => {
    setSelectedActionId(action.id);
    if (projectId) setSelectedProjectActionId(projectId, action.id);
  }, [projectId]);

  const openSettings = React.useCallback(() => {
    if (!stableProjectRef?.id) {
      return;
    }
    setSettingsProjectsSelectedId(stableProjectRef.id);
    setSettingsPage('projects');
    setSettingsDialogOpen(true);
  }, [setSettingsDialogOpen, setSettingsPage, setSettingsProjectsSelectedId, stableProjectRef?.id]);

  const available = (allowMobile || !isMobile) && Boolean(stableProjectRef) && Boolean(normalizedDirectory);

  return React.useMemo<ProjectActionsRunner>(() => ({
    available,
    actions: available ? displayActions : [],
    shown: available ? shown : null,
    isLoading,
    observe,
    runOf,
    select,
    run,
    stop,
    toggle,
    openSettings,
  }), [available, displayActions, isLoading, observe, openSettings, run, runOf, select, shown, stop, toggle]);
};
