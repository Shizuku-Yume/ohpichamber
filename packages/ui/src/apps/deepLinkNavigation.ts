import React from 'react';
import { z } from 'zod';
import { reportSkippedSharedFiles, subscribeToNativeSharedFiles, type RejectedSharedFile } from '@/lib/nativeSharedFiles';
import { subscribeToNativeShortcutRequests } from '@/lib/nativeShortcutRequests';
import { keepWorkDraftOwnSlot } from '@/lib/chatDraftPersistence';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { createSessionDraftId } from '@/stores/useSessionDraftsStore';
import { useInputStore } from '@/sync/input-store';

import { isCapacitorApp } from '@/lib/platform';
import type { PairingConnectionPayload } from '@/lib/connectionPayload';
import { useUsageStatsStore } from '@/components/views/usage/usageStatsStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { openSession } from '@/lib/router/openSessionFromRoute';

import { useFolderOfRepository } from '@/components/sourceBoard/boardRepository';
import { useShowTrackerItem } from '@/components/sourceBoard/openTrackerItem';
import { isLinkIdentifier } from '@/lib/router/messageFocus';
import { getDesktopBridge } from '@/lib/desktopBridge';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { isNotificationPullRequest, isReceivedPageId, parseDeepLink, type DeepLinkIntent, type SessionsFilter, type ViewTarget } from './deepLinks';
import type { SavedInstanceSwitchOutcome } from './mobileConnections';


interface DeepLinkHandlers {
  openPages?: (receivedId?: string) => void;
  openTrackerItem?: (url: string) => void;
  showChat?: () => void;
  openSessions?: (filter?: SessionsFilter) => void;
  openView?: (target: ViewTarget) => void;
  openChanges?: (options?: { path?: string; staged?: boolean }) => void;
  openSettings?: (section?: string) => void;
}

let handlers: DeepLinkHandlers = {};
type InstanceSwitcher = (serverId: string) => Promise<SavedInstanceSwitchOutcome>;
type SharedFilesIntent = { type: 'shared-files'; files: File[]; text: string | null; rejected: RejectedSharedFile[]; accept?: () => void };
type NavigationIntent = Exclude<DeepLinkIntent, { type: 'pairing' }> | ShortcutNewSessionIntent;

type ShortcutNewSessionIntent = { type: 'shortcut-new-session'; projectId?: string; text?: string; dictate?: boolean };

export const openShortcutSession = (intent: ShortcutNewSessionIntent): boolean => {
  const projects = useProjectsStore.getState();
  const project = intent.projectId
    ? projects.projects.find((entry) => entry.id === intent.projectId) ?? null
    : null;
  if (intent.projectId && !project && !projects.hasServerSnapshot && !projects.serverSnapshotFailed) return false;
  useSessionUIStore.getState().openNewSessionDraft(project ? { selectedProjectId: project.id } : undefined);
  if (intent.dictate) {
    useInputStore.getState().requestDraftDictation(useSessionUIStore.getState().newSessionDraft.draftId);
  }
  const text = intent.text?.trim();
  if (!text) return true;
  if (intent.projectId && !project) {
    useInputStore.getState().setPendingInputText(text, 'append');
    return true;
  }
  useInputStore.getState().requestDraftSubmit(useSessionUIStore.getState().newSessionDraft.draftId, text);
  return true;
};

export const openSharedFilesSession = (intent: SharedFilesIntent): boolean => {
  if (intent.files.length === 0 && !intent.text) {
    reportSkippedSharedFiles(intent.rejected);
    intent.accept?.();
    return true;
  }
  const projects = useProjectsStore.getState();
  const project = projects.getActiveProject() ?? projects.projects[0] ?? null;
  if (!project && !projects.hasServerSnapshot && !projects.serverSnapshotFailed) return false;
  const workDraftId = createSessionDraftId();
  keepWorkDraftOwnSlot(workDraftId);
  useSessionUIStore.getState().openNewSessionDraft(project
    ? { workDraftId, selectedProjectId: project.id }
    : { workDraftId, target: 'chat' });
  const draftId = useSessionUIStore.getState().newSessionDraft.draftId;
  useInputStore.getState().requestDraftContent(draftId, intent);
  return true;
};

const execute = (intent: NavigationIntent): boolean => {
  switch (intent.type) {
    case 'shortcut-new-session':
      if (!handlers.showChat) return false;
      handlers.showChat();
      return openShortcutSession(intent);

    case 'tracker-item':
      if (!handlers.openTrackerItem) return false;
      handlers.openTrackerItem(intent.url);
      return true;

    case 'session':
      void openSession(intent.sessionId, { directory: intent.directory ?? null, messageId: intent.messageId ?? null });
      return true;

    case 'new-session': {
      const store = useSessionUIStore.getState();
      store.openNewSessionDraft();
      if (intent.directory || intent.projectId) {
        store.setNewSessionDraftTarget({
          directoryOverride: intent.directory ?? null,
          projectId: intent.projectId ?? null,
          selectedProjectId: intent.projectId ?? null,
        });
      }
      return true;
    }

    case 'sessions':
      if (!handlers.openSessions) return false;
      handlers.openSessions(intent.filter);
      return true;

    case 'status':
      if (!handlers.openSessions) return false;
      handlers.openSessions();
      return true;

    case 'pages':
      if (!handlers.openPages) return false;
      handlers.openPages(intent.receivedId);
      return true;

    case 'view':
      if (!handlers.openView) return false;
      handlers.openView(intent.target);
      return true;

    case 'changes':
      if (!handlers.openChanges) return false;
      handlers.openChanges({ path: intent.path, staged: intent.staged });
      return true;

    case 'settings':
      if (!handlers.openSettings) return false;
      if (intent.section === 'usage' && intent.providerId) {
        useUsageStatsStore.getState().setSelectedProvider(intent.providerId);
      }
      handlers.openSettings(intent.section);
      return true;
  }
};

export const createDeepLinkQueue = <Intent extends { type: string; serverId?: string }>(
  run: (intent: Intent) => boolean,
  switchPageServer?: InstanceSwitcher,
) => {
  let ready = false;
  let pending: Intent | null = null;
  let switchToServer: InstanceSwitcher | null = null;
  let switching: Promise<void> | null = null;
  let waitingForSwitchedRuntime = false;

  const deliver = (intent: Intent) => {
    if (!ready) return;
    pending = null;
    if (!run(intent)) pending = intent;
  };

  const switchThenFlush = (switcher: InstanceSwitcher, serverId: string): Promise<void> => switcher(serverId).then((outcome) => {
    switching = null;
    if (!pending || pending.serverId !== serverId) return flush();
    if (outcome === 'unavailable') {
      pending = null;
      return undefined;
    }
    if (outcome === 'switched') {
      waitingForSwitchedRuntime = true;
      ready = false;
      return undefined;
    }
    if (pending.type === 'pages') {
      deliver(pending);
      return undefined;
    }
    pending.serverId = undefined;
    return flush();
  }, () => {
    switching = null;
    pending = null;
  });

  const flush = (): Promise<void> => {
    if (switching) return switching;
    if (!pending || waitingForSwitchedRuntime) return Promise.resolve();
    const intent = pending;
    if (intent.type === 'pages' && intent.serverId) {
      const switcher = switchToServer ?? switchPageServer;
      if (!switcher) return Promise.resolve();
      switching = switchThenFlush(switcher, intent.serverId);
      return switching;
    }
    if ((intent.type === 'session' || intent.type === 'tracker-item') && intent.serverId && switchToServer) {
      switching = switchThenFlush(switchToServer, intent.serverId);
      return switching;
    }
    deliver(intent);
    return Promise.resolve();
  };

  return {
    apply: (intent: Intent): Promise<void> => {
      pending = intent;
      return flush();
    },
    setReady: (value: boolean, switcher: InstanceSwitcher | null): Promise<void> => {
      ready = value;
      switchToServer = switcher;
      if (value) waitingForSwitchedRuntime = false;
      return flush();
    },
    flush,
  };
};

const queue = createDeepLinkQueue<NavigationIntent>(execute, async (serverId) => {
  const { switchToSavedInstance } = await import('./mobileConnectionRuntime');
  return switchToSavedInstance(serverId);
});
const shareQueue = createDeepLinkQueue<SharedFilesIntent>(openSharedFilesSession);
useProjectsStore.subscribe((state, previous) => {
  if (
    state.projects === previous.projects
    && state.hasServerSnapshot === previous.hasServerSnapshot
    && state.serverSnapshotFailed === previous.serverSnapshotFailed
  ) return;
  queueMicrotask(() => { void shareQueue.flush(); void queue.flush(); });
});

const applyDeepLinkIntent = (intent: NavigationIntent): void => {
  void queue.apply(intent);
};

const applyDeepLinkUrl = (raw: string | null | undefined, onPairing?: (payload: PairingConnectionPayload | null) => void): void => {
  const intent = parseDeepLink(raw);
  if (intent?.type === 'pairing') {
    onPairing?.(intent.payload);
  } else if (intent) {
    applyDeepLinkIntent(intent);
  }
};

const notificationTapDataSchema = z.object({
  serverId: z.string().min(1).optional().catch(undefined),
  sessionId: z.string().trim().refine(isLinkIdentifier).optional().catch(undefined),
  messageId: z.string().trim().refine(isLinkIdentifier).optional().catch(undefined),
  receivedId: z.string().refine(isReceivedPageId).optional().catch(undefined),
  itemUrl: z.string().trim().refine(isNotificationPullRequest).optional().catch(undefined),
  url: z.string().optional().catch(undefined),
  deeplink: z.string().optional().catch(undefined),
});

export type NotificationTapData = z.input<typeof notificationTapDataSchema>;

export const notificationTapIntent = (data: NotificationTapData | null | undefined): DeepLinkIntent | null => {
  const parsed = notificationTapDataSchema.safeParse(data ?? {});
  if (!parsed.success) return null;
  const { serverId, sessionId, messageId, itemUrl, receivedId, url, deeplink } = parsed.data;
  const fromUrl = parseDeepLink(url ?? deeplink);
  if (fromUrl?.type === 'session' && !isLinkIdentifier(fromUrl.sessionId)) return null;
  const intent: DeepLinkIntent | null = fromUrl ?? (itemUrl ? { type: 'tracker-item', url: itemUrl }
    : sessionId ? { type: 'session', sessionId }
    : receivedId && !url && !deeplink ? { type: 'pages', receivedId } : null);
  if (intent?.type === 'pages') {
    if (data?.serverId !== undefined && (!serverId || !isLinkIdentifier(serverId))) return null;
    if (serverId) intent.serverId = serverId;
    if (!intent.receivedId && receivedId) intent.receivedId = receivedId;
  }
  if (intent?.type === 'session' && !intent.messageId && messageId && (!sessionId || sessionId === intent.sessionId)) {
    intent.messageId = messageId;
  }
  if ((intent?.type === 'session' || intent?.type === 'tracker-item') && serverId) intent.serverId = serverId;
  return intent;
};

// Match the repository in this runtime's own project list. A notification
// never supplies a filesystem directory to repository discovery.
const useNotificationItem = () => {
  const [item, setItem] = React.useState<{ url: string; runtimeKey: string } | null>(null);
  const projects = useProjectsStore((state) => state.projects);
  const candidates = React.useMemo(() => item ? projects.map((project) => project.path) : [], [item, projects]);
  const resolveFolder = useFolderOfRepository(candidates);
  const show = useShowTrackerItem();
  React.useEffect(() => {
    if (!item) return;
    if (item.runtimeKey !== getRuntimeKey() || !isNotificationPullRequest(item.url)) {
      setItem(null);
      return;
    }
    const folder = resolveFolder(item.url.split('/').slice(0, 5).join('/').toLowerCase());
    if (folder && folder !== 'none' && show(item.url, folder)) setItem(null);
  }, [item, resolveFolder, show]);
  return React.useCallback((url: string) => setItem({ url, runtimeKey: getRuntimeKey() }), []);
};

const desktopItem = z.object({ url: z.string().refine(isNotificationPullRequest), runtimeKey: z.string().min(1) });

export const DesktopNotificationTargets = (): null => {
  const open = useNotificationItem();
  React.useEffect(() => {
    const listener = getDesktopBridge()?.listen?.('ohpichamber:open-tracker-item', ({ payload }) => {
      const parsed = desktopItem.safeParse(payload);
      if (parsed.success && parsed.data.runtimeKey === getRuntimeKey()) open(parsed.data.url);
    });
    return () => { void listener?.then((remove) => remove()); };
  }, [open]);
  return null;
};

export const useDeepLinkHandlers = (next: DeepLinkHandlers): void => {
  const openTrackerItem = useNotificationItem();
  React.useEffect(() => {
    const active = { ...next, openTrackerItem };
    handlers = active;
    void queue.flush();
    void shareQueue.flush();
    return () => {
      if (handlers === active) {
        handlers = {};
      }
    };
  }, [next, openTrackerItem]);
};

export const useDeepLinkSource = ({ ready: isReady, onPairing, switchToServer }: {
 ready: boolean;
 onPairing?: (payload: PairingConnectionPayload | null) => void;
 switchToServer?: InstanceSwitcher;
}): void => {
  const onPairingRef = React.useRef(onPairing);
  React.useEffect(() => {
    onPairingRef.current = onPairing;
  }, [onPairing]);

  React.useEffect(() => {
    void queue.setReady(isReady, switchToServer ?? null);
    void shareQueue.setReady(isReady, null);
  }, [isReady, switchToServer]);

  React.useEffect(() => {
    if (!isCapacitorApp()) return;
    let disposed = false;
    let receivedAppUrl = false;
    let receivedPush = false;
    const cleanup: Array<() => void> = [];

    cleanup.push(subscribeToNativeShortcutRequests((request) => {
      applyDeepLinkIntent({ type: 'shortcut-new-session', projectId: request.projectId, text: request.text, dictate: request.dictate });
    }));

    cleanup.push(subscribeToNativeSharedFiles((payload, accept) => {
      void shareQueue.apply({ type: 'shared-files', files: payload.files, text: payload.text, rejected: payload.rejected, accept });
    }));

    void import('@capacitor/app')
      .then(async ({ App }) => {
        if (disposed) return;
        const handle = await App.addListener('appUrlOpen', (event) => {
          if (disposed) return;
          receivedAppUrl = true;
          applyDeepLinkUrl(event?.url, onPairingRef.current);
        });
        if (disposed) {
          void handle.remove();
          return;
        }
        cleanup.push(() => void handle.remove());
        const launch = await App.getLaunchUrl();
        if (!disposed && !receivedAppUrl) {
          const intent = parseDeepLink(launch?.url);
          if (intent?.type === 'pairing') onPairingRef.current?.(intent.payload);
          else if (!receivedPush && intent?.type === 'pages') applyDeepLinkIntent(intent);
        }
      })
      .catch(() => undefined);

    void import('@capacitor/push-notifications')
      .then(async ({ PushNotifications }) => {
        if (disposed) return;
        const handle = await PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
          if (disposed) return;
          const intent = notificationTapIntent(action?.notification?.data);
          if (intent && intent.type !== 'pairing') {
            receivedPush = true;
            applyDeepLinkIntent(intent);
          }
        });
        if (disposed) {
          void handle.remove();
          return;
        }
        cleanup.push(() => void handle.remove());
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      cleanup.forEach((remove) => remove());
    };
  }, []);
};
