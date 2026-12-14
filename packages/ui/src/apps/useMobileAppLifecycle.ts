import React from 'react';

import { useAuthoritativeSessionCleanup } from '@/components/session/sidebar/list/useAuthoritativeSessionCleanup';
import { useHostInvalidationSync } from '@/hooks/useHostInvalidationSync';
import { usePushVisibilityBeacon } from '@/hooks/usePushVisibilityBeacon';
import { useRouter } from '@/hooks/useRouter';
import { useSourceControlProviderSync } from '@/hooks/useSourceControlProviderSync';
import { useWindowTitle } from '@/hooks/useWindowTitle';
import type { RuntimeAPIs } from '@/lib/api/types';
import type { PairingConnectionPayload } from '@/lib/connectionPayload';
import { hostFilesystem } from '@/lib/host-filesystem';
import { isOhpichamberEventsReconnecting, retryOhpichamberEventsNow, subscribeOhpichamberEvents, subscribeOhpichamberEventsConnection } from '@/lib/ohpichamberEvents';
import { getRuntimeApiBaseUrl, getRuntimeKey } from '@/lib/runtime-switch';
import { useSourceControlProviderRegistry } from '@/lib/source-control/providers/registry';
import {
  listProjectWorktrees,
  partitionWorktreesByRegisteredProject,
  worktreeMapsEqual,
} from '@/lib/worktrees/worktreeManager';
import { refreshWorktreeTopologyForChange } from '@/lib/worktrees/worktreeTopologyRefresh';
import { bootServerStateStores, installServerStateBootEvents } from '@/stores/serverStateBoot';
import { useAgentsStore } from '@/stores/useAgentsStore';
import { useConfigStore } from '@/stores/useConfigStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useGitStore } from '@/stores/useGitStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSourceControlAuthStore } from '@/stores/useSourceControlAuthStore';
import { useUIStore } from '@/stores/useUIStore';
import { beginLastSessionRestore } from '@/sync/last-session-restore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';

import { isCapacitorMobileApp } from './mobileNativeChrome';
import { useAppFontEffects } from './useAppFontEffects';
import { useFontsReady } from './useFontsReady';
import { useMobileConnectionRecovery } from './useMobileConnectionRecovery';
import { useNativeShellIntegration } from './useNativeShellIntegration';

function useMobileSessionCleanup() {
  // The mobile shell has no layout-level session list sync, so a lost
  // `session.deleted` is reconciled here from the same complete global
  // active+archived snapshots, refreshed whenever the sessions sheet opens.
  const globalActiveSessions = useGlobalSessionsStore((state) => state.activeSessions);
  const globalArchivedSessions = useGlobalSessionsStore((state) => state.archivedSessions);
  const hasAuthoritativeGlobalSessions = useGlobalSessionsStore((state) => state.status === 'ready');
  const cleanupSessions = React.useMemo(
    () => [...globalActiveSessions, ...globalArchivedSessions],
    [globalActiveSessions, globalArchivedSessions],
  );
  useAuthoritativeSessionCleanup({ hasAuthoritativeGlobalSessions, sessions: cleanupSessions });
}

function useMobileWorktrees(isConnected: boolean) {
  const projects = useProjectsStore((state) => state.projects);
  // Discover all worktrees for every known project so the draft session's
  // worktree/branch dropdown can list every available branch — not only the
  // current one. Mirrors ElectronMiniChatApp + desktop SessionSidebar.
  // Gated on isConnected: running before the runtime is reachable made every
  // per-project probe fail silently, leaving the map empty until some later
  // projects-store update happened to re-run this effect (the "switch projects
  // back and forth to see worktrees" bug).
  React.useEffect(() => {
    if (!isConnected || projects.length === 0) return;
    let cancelled = false;

    const run = async () => {
      const worktreesByProject = new Map(useSessionWorktreeStore.getState().availableWorktreesByProject);

      await Promise.all(
        projects.map(async (project) => {
          const projectPath = project.path.replace(/\\/g, '/').replace(/\/+$/, '');
          if (!projectPath) return;
          try {
            const cachedIsGitRepo = useGitStore.getState().directories.get(projectPath)?.isGitRepo;
            const isGitRepo =
              cachedIsGitRepo ?? (await import('@/lib/gitApi').then((m) => m.checkIsGitRepository(projectPath)));
            if (!isGitRepo) return;
            const worktrees = await listProjectWorktrees({ id: project.id, path: projectPath });
            if (cancelled) return;
            worktreesByProject.set(projectPath, worktrees);
          } catch {
            // Worktree discovery is best-effort per project: a failed probe keeps
            // that project's previously known (persisted) worktrees instead of
            // wiping the whole map.
          }
        }),
      );

      if (cancelled) return;

      const partitionedWorktreesByProject = partitionWorktreesByRegisteredProject(projects, worktreesByProject);

      // Skip update if nothing changed — see worktreeMapsEqual JSDoc.
      const currentByProject = useSessionWorktreeStore.getState().availableWorktreesByProject;
      if (!worktreeMapsEqual(partitionedWorktreesByProject, currentByProject)) {
        useSessionWorktreeStore.setState({
          availableWorktrees: [...partitionedWorktreesByProject.values()].flat(),
          availableWorktreesByProject: partitionedWorktreesByProject,
        });
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [isConnected, projects]);

  // A worktree added or removed anywhere (another window, an agent, a
  // terminal) arrives as a server control event; refresh only the projects it
  // names so the draft's worktree picker stays current without polling.
  React.useEffect(() => {
    if (!isConnected) return;
    let cancelled = false;
    const unsubscribe = subscribeOhpichamberEvents((event) => {
      if (event.type !== 'worktree-changed') return;
      void refreshWorktreeTopologyForChange(projects, event.directories, () => cancelled);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [isConnected, projects]);
}

function useLaunchSessionRestore(isNativeMobileApp: boolean, isConnected: boolean, connectionEpoch: number) {
  const lastSessionRestoreDoneRef = React.useRef(false);
  const [lastSessionRestorePending, setLastSessionRestorePending] = React.useState(isNativeMobileApp);
  React.useEffect(() => {
    if (!isNativeMobileApp || !isConnected || lastSessionRestoreDoneRef.current) return;
    let cancelled = false;
    const overlayTimeoutId = window.setTimeout(() => setLastSessionRestorePending(false), 6000);
    const attempt = beginLastSessionRestore({ selectNow: true, refresh: true });
    const showSelectedSession = () => {
      if (useSessionUIStore.getState().currentSessionId) setLastSessionRestorePending(false);
    };
    const stopWatchingSelection = useSessionUIStore.subscribe(showSelectedSession);
    showSelectedSession();
    void (async () => {
      const result = await attempt();
      if (cancelled) return;
      if (result !== 'failed') lastSessionRestoreDoneRef.current = true;
      setLastSessionRestorePending(false);
    })();
    return () => {
      cancelled = true;
      stopWatchingSelection();
      window.clearTimeout(overlayTimeoutId);
    };
  }, [connectionEpoch, isConnected, isNativeMobileApp]);
  return lastSessionRestorePending;
}

export type MobileAppLifecycleProps = {
  apis: RuntimeAPIs;
  connectionEpoch: number;
  onConnectionChanged: () => void;
  onPairing?: (payload: PairingConnectionPayload | null) => void;
};

export function useMobileAppLifecycle({ apis, connectionEpoch, onConnectionChanged, onPairing }: MobileAppLifecycleProps) {
  const initializeApp = useConfigStore((state) => state.initializeApp);
  const isInitialized = useConfigStore((state) => state.isInitialized);
  const isConnected = useConfigStore((state) => state.isConnected);
  const connectionPhase = useConfigStore((state) => state.connectionPhase);
  const providersLoaded = useConfigStore((state) => state.providersLoaded);
  const loadProviders = useConfigStore((state) => state.loadProviders);
  const loadAgents = useAgentsStore((state) => state.loadAgents);
  const currentDirectory = useDirectoryStore((state) => state.currentDirectory);
  const error = useSessionUIStore((state) => state.error);
  const clearError = useSessionUIStore((state) => state.clearError);
  const setIsMobile = useUIStore((state) => state.setIsMobile);
  const refreshSourceControlAuth = useSourceControlAuthStore((state) => state.refreshAll);
  const refreshSourceControlProviders = useSourceControlProviderRegistry((state) => state.refresh);
  useMobileSessionCleanup();
  const [showConnectionRecovery, setShowConnectionRecovery] = React.useState(false);
  const isNativeMobileApp = React.useMemo(() => isCapacitorMobileApp(), []);
  const eventStreamReconnecting = React.useSyncExternalStore(subscribeOhpichamberEventsConnection, isOhpichamberEventsReconnecting, () => false);

  const refreshInPlace = React.useCallback(() => {
    retryOhpichamberEventsNow();
    void initializeApp();
    void refreshSourceControlProviders(apis.sourceControl);
    void refreshSourceControlAuth(apis.sourceControl, { force: true });
    if (!providersLoaded) void loadProviders({ source: 'mobileApp:nativeResume' });
    void loadAgents(useDirectoryStore.getState().currentDirectory);
  }, [apis.sourceControl, initializeApp, loadAgents, loadProviders, providersLoaded, refreshSourceControlAuth, refreshSourceControlProviders]);

  const { runtimeEndpointEpoch, autoConnectDone, autoConnectLabel, notice, disconnect, onActiveConnectionDeleted } =
    useMobileConnectionRecovery({ apis, isNativeMobileApp, onConnectionChanged, refreshInPlace });

  React.useEffect(() => {
    setIsMobile(true);
  }, [setIsMobile]);

  React.useEffect(() => {
    if (isNativeMobileApp && !getRuntimeApiBaseUrl()) return;
    void initializeApp();
  }, [connectionEpoch, initializeApp, isNativeMobileApp]);

  React.useEffect(() => {
    if (!isNativeMobileApp) return;
    let cancelled = false;
    const unsubscribe = subscribeOhpichamberEvents((event) => {
      if (event.type !== 'event-stream-ready') return;
      const { isConnected, isInitialized, lastInitFailure } = useConfigStore.getState();
      if (isConnected && isInitialized) return;
      const runtimeKey = getRuntimeKey();
      const apiBaseUrl = getRuntimeApiBaseUrl();
      if (!apiBaseUrl) return;
      void initializeApp().then(() => {
        if (cancelled || runtimeKey !== getRuntimeKey() || apiBaseUrl !== getRuntimeApiBaseUrl()) return;
        const failure = useConfigStore.getState().lastInitFailure;
        // A ready stream can arrive while an earlier startup attempt is still failing.
        if (failure !== lastInitFailure && failure?.step === 'serverUnreachable') void initializeApp();
      });
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [initializeApp, isNativeMobileApp]);

  React.useEffect(() => {
    if (!isConnected) return;
    if (!providersLoaded) void loadProviders({ source: 'mobileApp:recovery' });
    void loadAgents(currentDirectory);
  }, [currentDirectory, isConnected, loadAgents, loadProviders, providersLoaded]);

  const lastSessionRestorePending = useLaunchSessionRestore(isNativeMobileApp, isConnected, connectionEpoch);

  React.useEffect(() => {
    if (!isConnected) return;
    hostFilesystem.setDirectory(currentDirectory);
  }, [currentDirectory, isConnected]);

  React.useEffect(() => {
    if (!isConnected) return;
    void refreshSourceControlProviders(apis.sourceControl);
    void refreshSourceControlAuth(apis.sourceControl, { force: true });
  }, [apis.sourceControl, isConnected, refreshSourceControlAuth, refreshSourceControlProviders]);

  useMobileWorktrees(isConnected);

  React.useEffect(() => {
    if (!error) return;
    const timeout = window.setTimeout(() => clearError(), 5000);
    return () => window.clearTimeout(timeout);
  }, [clearError, error]);

  React.useEffect(() => {
    const waitingOnConnection = !isConnected && (isNativeMobileApp ? Boolean(getRuntimeApiBaseUrl()) : true);
    if (!waitingOnConnection) {
      setShowConnectionRecovery(false);
      return;
    }
    const timeout = window.setTimeout(() => {
      setShowConnectionRecovery(true);
    }, isNativeMobileApp ? 4000 : 8000);
    return () => window.clearTimeout(timeout);
  }, [isConnected, isNativeMobileApp, connectionEpoch, runtimeEndpointEpoch]);

  useAppFontEffects();
  usePushVisibilityBeacon({ enabled: true });
  useWindowTitle();
  // The phone mounts the same server-owned stores as the desktop app; without
  // this it read the previous instance's values until a page happened to load.
  React.useEffect(() => {
    if (!isInitialized) return;
    void bootServerStateStores();
  }, [isInitialized]);
  React.useEffect(() => installServerStateBootEvents(), []);
  useRouter();
  useSourceControlProviderSync(apis.sourceControl);
  useHostInvalidationSync();
  useNativeShellIntegration({ native: isNativeMobileApp, connected: isConnected, initialized: isInitialized, onPairing });
  const fontsReady = useFontsReady();

  const isReconnecting = !isConnected && connectionPhase === 'reconnecting';
  const showReconnectBanner = isNativeMobileApp && (isReconnecting || eventStreamReconnecting);

  if (!fontsReady) return { stage: 'splash', label: null } as const;
  if (isNativeMobileApp && !getRuntimeApiBaseUrl()) {
    if (!autoConnectDone) return { stage: 'splash', label: autoConnectLabel } as const;
    return { stage: 'welcome', notice } as const;
  }
  if (!isConnected && !isReconnecting) {
    if (!showConnectionRecovery) return { stage: 'splash', label: null } as const;
    return { stage: 'recovery', disconnect: isNativeMobileApp ? () => disconnect() : null } as const;
  }
  return {
    stage: 'ready',
    runtimeEndpointEpoch,
    currentDirectory,
    isInitialized,
    showReconnectBanner,
    startupReady: !isNativeMobileApp || !lastSessionRestorePending || showReconnectBanner,
    onActiveConnectionDeleted,
  } as const;
}
