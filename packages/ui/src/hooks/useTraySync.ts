import React from 'react';
import { isChatDirectoryPath, subscribeChatsRoot } from '@/lib/chatDirectories';
import { useIdleDesktopUpdate } from '@/hooks/useIdleDesktopUpdate';
import type { Session, SessionRuntimeStatus } from '@ohpichamber/agent-contract';
import { canUseElectronDesktopIPC, getDesktopBridge, getDesktopPlatform, invokeDesktop, isDesktopLocalOriginActive, isElectronTrayEnabled } from '@/lib/desktop';
import { getRuntimeApiBaseUrl, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { desktopHostsGet, getDesktopHostApiUrl, locationMatchesHost, redactSensitiveUrl } from '@/lib/desktopHosts';
import { getLocalDesktopOrigin } from '@/lib/desktopCurrentHost';
import { getSyncChildStores } from '@/sync/sync-refs';
import type { ChildStoreManager } from '@/sync/child-store';
import { useGlobalSessionStatusStore } from '@/sync/global-session-status';
import {
  useGlobalBlockingRequestsStore,
  type BlockingFormRequest,
  type BlockingPermissionRequest,
} from '@/sync/global-blocking-requests';
import { compareSessionsByLifecycleOrder, useSessionOrderingStore } from '@/sync/session-ordering';
import { isSessionUnread, isSessionUnreadWithError, isUnreadTurn } from '@/sync/session-unread';
import { useNotificationStore } from '@/sync/notification-store';
import { readPinnedSessionIds, useSessionPinnedStore } from '@/stores/useSessionPinnedStore';
import { respondToPermission } from '@/sync/session-request-replies';
import {
  useGlobalSessionsStore,
  resolveGlobalSessionDirectory,
} from '@/stores/useGlobalSessionsStore';
import { subscribeWorkspaceDirectories } from '@/stores/globalSessions';
import { useQuotaStore } from '@/stores/useQuotaStore';
import { QUOTA_PROVIDERS, formatWindowLabel, formatQuotaValueLabel } from '@/lib/quota';
import { formatMessage, useI18nStore } from '@/lib/i18n/store';
import type { I18nKey, I18nParams } from '@/lib/i18n';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { useGitStore } from '@/stores/useGitStore';
import { useUIStore } from '@/stores/useUIStore';
import { resolveProjectForSessionDirectory, normalizeProjectPath } from '@/lib/projectResolution';
import type { ProjectEntry } from '@/lib/api/types';
import type { WorktreeMetadata } from '@/types/worktree';
import { toast } from '@/components/ui';

const TRAY_ACTION_EVENT = 'ohpichamber:tray-action';
const FLUSH_DEBOUNCE_MS = 500;
const MAX_SESSIONS = 20;

type TraySessionStatus = 'idle' | 'busy' | 'retry';

type TraySession = {
  id: string;
  title: string;
  status: TraySessionStatus;
  branch: string;
  unseen: number;
  hasError: boolean;
  directory: string;
  subtitle: string;
};

type TrayApproval = {
  kind: 'permission' | 'form';
  canSave?: boolean;
  id: string;
  sessionId: string;
  sessionTitle: string;
  label: string;
  directory: string;
};

type TrayUsageRow = { label: string; value: string };
type TrayUsageGroup = { provider: string; account: string | null; rows: TrayUsageRow[]; status: string | null };
type TrayUsage = { mode: 'usage' | 'remaining'; groups: TrayUsageGroup[] };

type TraySnapshot = {
  sessions: TraySession[];
  approvals: TrayApproval[];
  instanceName: string;
  usage: TrayUsage;
  dockBadgeCount: number;
};

type TrayAction =
  | { type: 'respond-permission'; sessionId: string; id: string; response: 'once' | 'always' | 'reject' };

const isTrayPlatform = (): boolean => {
  if (typeof window === 'undefined') return false;
  const platform = getDesktopPlatform();
  return platform === 'darwin' || platform === 'win32' || platform === 'linux';
};

const isTrayEnabled = (): boolean => isElectronTrayEnabled();

const permissionLabel = (request: BlockingPermissionRequest): string =>
  request.commandSummary.trim() || request.toolName.trim() || request.actionType;

const formLabel = (request: BlockingFormRequest): string => request.prompt.trim() || 'Question';

const trayStatus = (status: SessionRuntimeStatus | undefined): TraySessionStatus =>
  status === 'running' || status === 'awaiting_approval' || status === 'awaiting_input' ? 'busy' : 'idle';

const firstTraySessions = (sessions: readonly Session[]): Session[] => {
  const pinned = readPinnedSessionIds();
  const { rankById } = useSessionOrderingStore.getState();
  const first: Session[] = [];
  for (const session of sessions) {
    if (!session?.sessionId || session.parentSessionId) continue;
    if (first.length === MAX_SESSIONS
      && compareSessionsByLifecycleOrder(session, first[MAX_SESSIONS - 1], pinned, rankById) >= 0) continue;
    let low = 0;
    let high = first.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (compareSessionsByLifecycleOrder(session, first[middle], pinned, rankById) < 0) high = middle;
      else low = middle + 1;
    }
    first.splice(low, 0, session);
    if (first.length > MAX_SESSIONS) first.pop();
  }
  return first;
};

const basenameOf = (p: string): string => {
  const norm = p.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
};

const resolveSessionSubtitle = (
  directory: string,
  project: ProjectEntry | null,
  worktreesByProject: Map<string, WorktreeMetadata[]>,
): string => {
  if (!directory) return '';
  const projectName = project?.label?.trim() || basenameOf(directory);
  const normDir = normalizeProjectPath(directory);

  // Cached Git status and recorded worktree metadata remain independent of
  // canonical session DTOs; the runtime does not expose legacy VCS state.
  let branch = '';
  if (!branch) {
    for (const [dir, gitState] of useGitStore.getState().directories) {
      if (normalizeProjectPath(dir) === normDir) { branch = gitState.status?.current ?? ''; break; }
    }
  }
  if (!branch) {
    for (const worktrees of worktreesByProject.values()) {
      const match = worktrees.find((wt) => normalizeProjectPath(wt.path) === normDir);
      if (match?.branch) { branch = match.branch; break; }
    }
  }

  return branch ? `${projectName} · ${branch}` : projectName;
};

// Build the usage groups exactly like the header/mobile: only providers the
// user enabled for the dropdown AND that report as configured. Window rows only
// (the headline limits) — model breakdowns stay in the full UI.
const translateQuota = (key: I18nKey, params?: I18nParams): string =>
  formatMessage(useI18nStore.getState().dictionary, key, params);

const buildUsage = (): TrayUsage => {
  const { results, dropdownProviderIds, displayMode } = useQuotaStore.getState();
  const mode: TrayUsage['mode'] = displayMode === 'remaining' ? 'remaining' : 'usage';
  if (!dropdownProviderIds.length) return { mode, groups: [] };

  const byProvider = new Map(results.map((result) => [result.providerId, result]));
  const groups: TrayUsageGroup[] = [];
  for (const meta of QUOTA_PROVIDERS) {
    if (!dropdownProviderIds.includes(meta.id)) continue;
    const result = byProvider.get(meta.id);
    if (!result || result.configured !== true) continue;

    const rows: TrayUsageRow[] = [];
    for (const [label, window] of Object.entries(result.usage?.windows ?? {})) {
      const percent = mode === 'remaining' ? window.remainingPercent : window.usedPercent;
      rows.push({ label: formatWindowLabel(label), value: formatQuotaValueLabel(window, percent, translateQuota, mode) });
    }

    const status = !result.ok && result.error
      ? result.error
      : rows.length === 0
        ? translateQuota('header.services.noRateLimitsReported')
        : null;
    groups.push({ provider: meta.name, account: null, rows, status });
  }
  return { mode, groups };
};

const resolveInstanceName = async (): Promise<{ kind: 'local' | 'fallback' } | { kind: 'named'; name: string } | null> => {
  try {
    if (isDesktopLocalOriginActive()) return { kind: 'local' };
    const localOrigin = getLocalDesktopOrigin() || window.location.origin;
    const runtimeApiBaseUrl = getRuntimeApiBaseUrl();
    if (runtimeApiBaseUrl && locationMatchesHost(runtimeApiBaseUrl, localOrigin)) return { kind: 'local' };
    const cfg = await desktopHostsGet();
    const match = cfg.hosts.find((host) =>
      runtimeApiBaseUrl ? locationMatchesHost(runtimeApiBaseUrl, getDesktopHostApiUrl(host)) : false);
    if (match?.label?.trim()) return { kind: 'named', name: redactSensitiveUrl(match.label.trim()) };
    return { kind: 'fallback' };
  } catch {
    return null;
  }
};

type LiveData = {
  statusById: Map<string, TraySessionStatus>;
  approvals: TrayApproval[];
  sessionLists: Session[][];
};

const collectLiveData = (): LiveData => {
  const statusById = new Map<string, TraySessionStatus>();
  const approvals: TrayApproval[] = [];
  const sessionLists: Session[][] = [];

  let stores;
  try {
    stores = getSyncChildStores();
  } catch {
    return { statusById, approvals, sessionLists };
  }

  for (const [directory, store] of stores.children.entries()) {
    const state = store.getState();

    sessionLists.push(state.session);

    for (const [sessionId, status] of Object.entries(state.session_status ?? {})) {
      const mapped = trayStatus(status);
      const existing = statusById.get(sessionId);
      if (!existing || existing === 'idle') statusById.set(sessionId, mapped);
    }

    for (const [sessionId, requests] of Object.entries(state.permission ?? {})) {
      for (const request of requests ?? []) {
        const id = request.approvalId;
        const sid = request.sessionId || sessionId;
        approvals.push({ kind: 'permission', canSave: request.policyTarget !== undefined, id, sessionId: sid, sessionTitle: '', label: permissionLabel(request), directory });
      }
    }
    for (const [sessionId, requests] of Object.entries(state.form ?? {})) {
      for (const request of requests ?? []) {
        const id = request.questionId;
        const sid = request.sessionId || sessionId;
        approvals.push({ kind: 'form', id, sessionId: sid, sessionTitle: '', label: formLabel(request), directory });
      }
    }
  }

  return { statusById, approvals, sessionLists };
};

const buildSnapshot = (instanceName: string, includeTray: boolean): TraySnapshot => {
  const { activeSessions: allSessions, entityById } = useGlobalSessionsStore.getState();
  const childrenByParent = new Map<string, string[]>();
  for (const session of allSessions) {
    if (!session?.sessionId) continue;
    if (session.parentSessionId) {
      const siblings = childrenByParent.get(session.parentSessionId) ?? [];
      siblings.push(session.sessionId);
      childrenByParent.set(session.parentSessionId, siblings);
    }
  }

  const collectDescendants = (rootId: string): string[] => {
    const out: string[] = [];
    const stack = [...(childrenByParent.get(rootId) ?? [])];
    const seen = new Set<string>();
    while (stack.length) {
      const id = stack.pop() as string;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(id);
      stack.push(...(childrenByParent.get(id) ?? []));
    }
    return out;
  };

  // Count the full root list, independently of the tray's visibility and limit.
  const ui = useUIStore.getState();
  let dockBadgeCount = 0;
  if (ui.dockBadgeEnabled) {
    for (const session of allSessions) {
      if (!session?.sessionId || session.parentSessionId) continue;
      const isUnread = isSessionUnread(session);
      let familyUnseen = isUnread ? 1 : 0;
      if (familyUnseen === 0 && ui.notifyOnSubtasks) {
        familyUnseen = collectDescendants(session.sessionId)
          .reduce((sum, id) => sum + (isUnreadTurn(entityById.get(id)) ? 1 : 0), 0);
      }
      if (familyUnseen > 0) dockBadgeCount += 1;
    }
  }
  if (!includeTray) {
    return { sessions: [], approvals: [], instanceName, usage: { mode: 'usage', groups: [] }, dockBadgeCount };
  }

  const live = collectLiveData();
  for (const session of allSessions) {
    const status = trayStatus(session.runtimeStatus);
    if (!live.statusById.has(session.sessionId) || live.statusById.get(session.sessionId) === 'idle') {
      live.statusById.set(session.sessionId, status);
    }
  }

  const globalStatusById = useGlobalSessionStatusStore.getState().statusById;
  const resolveStatus = (id: string): TraySessionStatus => {
    const fromStores = live.statusById.get(id);
    if (fromStores && fromStores !== 'idle') return fromStores;
    return trayStatus(globalStatusById.get(id)?.status) === 'busy' ? 'busy' : fromStores ?? 'idle';
  };

  const rollupStatus = (family: string[]): TraySessionStatus => {
    const statuses = family.map((id) => resolveStatus(id));
    if (statuses.includes('busy')) return 'busy';
    if (statuses.includes('retry')) return 'retry';
    return 'idle';
  };

  const projects = useProjectsStore.getState().projects;
  const worktreesByProject = useSessionWorktreeStore.getState().availableWorktreesByProject;

  const byDirectory = new Map<string, { project: ProjectEntry | null; subtitle?: string }>();
  const directoryInfo = (directory: string) => {
    let info = byDirectory.get(directory);
    if (!info) {
      info = { project: resolveProjectForSessionDirectory(projects, worktreesByProject, directory) };
      byDirectory.set(directory, info);
    }
    return info;
  };

  const sessions: TraySession[] = firstTraySessions(allSessions)
    .map((session) => {
      const family = [session.sessionId, ...collectDescendants(session.sessionId)];
      const directory = resolveGlobalSessionDirectory(session) ?? '';
      const info = directoryInfo(directory);
      info.subtitle ??= resolveSessionSubtitle(directory, info.project, worktreesByProject);
      return {
        id: session.sessionId,
        title: session.title || 'Untitled session',
        status: rollupStatus(family),
        // Canonical directory state has no legacy VCS branch projection.
        branch: '',
        unseen: isSessionUnread(session) ? 1 : 0,
        hasError: isSessionUnreadWithError(session),
        directory,
        subtitle: info.subtitle,
      };
    });

  const approvals: TrayApproval[] = [];
  const seen = new Set<string>();
  const addApproval = (approval: TrayApproval) => {
    const key = JSON.stringify([approval.sessionId, approval.kind, approval.id]);
    if (seen.has(key)) return;
    const session = entityById.get(approval.sessionId);
    const directory = (session && resolveGlobalSessionDirectory(session)) ?? normalizeProjectPath(approval.directory);
    if (!directory || (!isChatDirectoryPath(directory) && !directoryInfo(directory).project)) return;
    seen.add(key);
    approvals.push({ ...approval, directory });
  };
  for (const approval of live.approvals) addApproval(approval);
  for (const pending of useGlobalBlockingRequestsStore.getState().bySession.values()) {
    for (const request of pending.permissions) {
      addApproval({ kind: 'permission', canSave: request.policyTarget !== undefined, id: request.approvalId,
        sessionId: request.sessionId, sessionTitle: '', label: permissionLabel(request), directory: pending.directory });
    }
    for (const request of pending.forms) {
      addApproval({ kind: 'form', id: request.questionId,
        sessionId: request.sessionId, sessionTitle: '', label: formLabel(request), directory: pending.directory });
    }
  }

  if (approvals.length) {
    const titles = new Map<string, string>();
    const missing = new Set<string>();
    for (const { sessionId } of approvals) {
      if (titles.has(sessionId) || missing.has(sessionId)) continue;
      const title = entityById.get(sessionId)?.title;
      if (title) titles.set(sessionId, title);
      else missing.add(sessionId);
    }
    if (missing.size) {
      for (const list of live.sessionLists) {
        for (const session of list) {
          if (missing.has(session.sessionId)) titles.set(session.sessionId, session.title ?? '');
        }
      }
    }
    for (const approval of approvals) approval.sessionTitle = titles.get(approval.sessionId) ?? '';
  }

  return { sessions, approvals, instanceName, usage: buildUsage(), dockBadgeCount };
};

export const useTraySync = (): void => {
  useIdleDesktopUpdate();
  React.useEffect(() => {
    if (!isTrayPlatform() || !canUseElectronDesktopIPC()) return;
    const trayEnabled = isTrayEnabled();

    let disposed = false;
    let lastSerialized = '';
    let flushTimer: number | null = null;
    let instance: Awaited<ReturnType<typeof resolveInstanceName>> = null;
    let boundChildren: ChildStoreManager | null = null;
    let unsubscribeChildren: (() => void) | null = null;
    const bindChildren = (children: ChildStoreManager) => {
      if (children === boundChildren) return;
      unsubscribeChildren?.();
      boundChildren = children;
      const slices = [
        children.subscribeAllSelected((state) => state.session, () => scheduleFlush()),
        children.subscribeAllSelected((state) => state.session_status, () => scheduleFlush()),
        children.subscribeAllSelected((state) => state.permission, () => scheduleFlush()),
        children.subscribeAllSelected((state) => state.form, () => scheduleFlush()),
      ];
      unsubscribeChildren = () => { for (const unsubscribe of slices) unsubscribe(); };
    };
    const syncChildrenBinding = () => {
      let children: ChildStoreManager | null = null;
      try {
        children = getSyncChildStores();
      } catch {
        children = null;
      }
      if (children === null) {
        unsubscribeChildren?.();
        unsubscribeChildren = null;
        boundChildren = null;
        return;
      }
      bindChildren(children);
    };
    const flushNow = () => {
      if (disposed) return;
      syncChildrenBinding();
      const { dictionary } = useI18nStore.getState();
      const instanceName = instance?.kind === 'named' ? instance.name
        : instance?.kind === 'local' ? formatMessage(dictionary, 'tray.instance.local')
          : instance?.kind === 'fallback' ? formatMessage(dictionary, 'tray.instance.fallback') : '';
      const snapshot = buildSnapshot(instanceName, trayEnabled);
      const serialized = JSON.stringify(snapshot);
      if (serialized === lastSerialized) return;
      lastSerialized = serialized;
      void invokeDesktop('desktop_tray_update', snapshot);
    };

    const scheduleFlush = () => {
      if (disposed || flushTimer !== null) return;
      flushTimer = window.setTimeout(() => {
        flushTimer = null;
        flushNow();
      }, FLUSH_DEBOUNCE_MS);
    };

    const unsubscribeNotif = useNotificationStore.subscribe(() => scheduleFlush());
    const unsubscribeGlobal = useGlobalSessionsStore.subscribe((state, previous) => {
      if (state.activeSessions !== previous.activeSessions || state.entityById !== previous.entityById) scheduleFlush();
    });
    const unsubscribeLocale = useI18nStore.subscribe((state, previous) => {
      if (state.dictionary !== previous.dictionary) scheduleFlush();
    });
    const unsubscribeUI = useUIStore.subscribe((state, previous) => {
      if (state.dockBadgeEnabled !== previous.dockBadgeEnabled || state.notifyOnSubtasks !== previous.notifyOnSubtasks) {
        scheduleFlush();
      }
    });
    const unsubscribeEndpointChanged = subscribeRuntimeEndpointChanged(() => scheduleFlush());
    const stopBadgeSync = () => {
      disposed = true;
      if (flushTimer !== null) window.clearTimeout(flushTimer);
      unsubscribeNotif();
      unsubscribeGlobal();
      unsubscribeLocale();
      unsubscribeUI();
      unsubscribeEndpointChanged();
    };

    if (!trayEnabled) {
      flushNow();
      return stopBadgeSync;
    }

    void resolveInstanceName().then((name) => {
      if (disposed) return;
      instance = name;
      flushNow();
    });
    // Project labels and discovered worktrees feed the "project · branch"
    // subtitle; refresh the tray when they change (deduped, so cheap).
    const unsubscribeProjects = useProjectsStore.subscribe((state, previous) => {
      if (state.projects !== previous.projects) scheduleFlush();
    });
    const unsubscribeWorktrees = useSessionWorktreeStore.subscribe((state, previous) => {
      if (state.availableWorktreesByProject !== previous.availableWorktreesByProject) scheduleFlush();
    });
    const unsubscribeGit = useGitStore.subscribe((state, previous) => {
      if (state.directories !== previous.directories) scheduleFlush();
    });
    // Cross-project status map: fed live by the sync dispatcher from the global
    // event stream and seeded from the host by the root global-sessions poll.
    // The tray used to poll `/session/status?directory=` for up to 20
    // directories every 5 seconds, which made OpenCode create an instance for
    // each of them; the host seed covers the same startup gap for free.
    const unsubscribeGlobalStatus = useGlobalSessionStatusStore.subscribe(() => scheduleFlush());
    const unsubscribeGlobalRequests = useGlobalBlockingRequestsStore.subscribe(() => scheduleFlush());
    const unsubscribeSessionOrder = useSessionOrderingStore.subscribe(() => scheduleFlush());
    const unsubscribePinnedSessions = useSessionPinnedStore.subscribe(() => scheduleFlush());
    const unsubscribeChatsRoot = subscribeChatsRoot(scheduleFlush);
    const unsubscribeWorkspaceDirectories = subscribeWorkspaceDirectories(() => scheduleFlush());

    const unsubscribeQuota = useQuotaStore.subscribe((state, previous) => {
      if (state.results !== previous.results
        || state.dropdownProviderIds !== previous.dropdownProviderIds
        || state.displayMode !== previous.displayMode) {
        scheduleFlush();
      }
    });

    flushNow();

    return () => {
      stopBadgeSync();
      unsubscribeProjects();
      unsubscribeWorktrees();
      unsubscribeGit();
      unsubscribeGlobalStatus();
      unsubscribeGlobalRequests();
      unsubscribeSessionOrder();
      unsubscribePinnedSessions();
      unsubscribeWorkspaceDirectories();
      unsubscribeChatsRoot();
      unsubscribeQuota();
      unsubscribeChildren?.();
    };
  }, []);

  React.useEffect(() => {
    if (!isTrayPlatform() || !isTrayEnabled() || !canUseElectronDesktopIPC()) return;
    const bridge = getDesktopBridge();
    const listen = bridge?.listen;
    if (typeof listen !== 'function') return;

    const handle = (action: TrayAction) => {
      switch (action.type) {
        case 'respond-permission':
          void respondToPermission(action.sessionId, action.id, action.response).catch(() => {
            toast.error('Failed to respond to permission request');
          });
          break;
      }
    };

    let unlisten: null | (() => void | Promise<void>) = null;
    listen(TRAY_ACTION_EVENT, (evt) => {
      const action = evt?.payload as TrayAction | undefined;
      if (!action || typeof action !== 'object' || typeof action.type !== 'string') return;
      handle(action);
    })
      .then((fn) => { unlisten = fn; })
      .catch(() => { /* ignore */ });

    return () => {
      try {
        const result = unlisten?.();
        if (result instanceof Promise) void result.catch(() => { });
      } catch {
        // ignore
      }
    };
  }, []);
};
