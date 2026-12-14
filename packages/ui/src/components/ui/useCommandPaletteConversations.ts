import React from 'react';
import { resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { rankConversationMetadata } from '@/lib/search/conversationSearch';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { useGlobalSessionsStore, resolveGlobalSessionDirectory } from '@/stores/useGlobalSessionsStore';
import { orderVisibleRootSessions } from '@/lib/sessionListOrder';
import {
  EMPTY_SESSION_ORDER_RANKS,
  useSessionOrderingStore,
} from '@/sync/session-ordering';
import { useGitAllBranches, useGitStore } from '@/stores/useGitStore';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { Session } from '@ohpichamber/agent-contract';
import { isSessionDirectoryAdmitted } from '@/sync/session-admission-rule';
import { useI18n } from '@/lib/i18n';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { openSessionLink } from '@/lib/router/openSessionFromRoute';
import { useMessageSearch } from '@/hooks/useMessageSearch';
import { readMessageSearchStatus, type MessageSearchHit, type MessageSearchServerStatus } from '@/lib/messageSearch';
import { requestReasoningReveal } from '@/components/chat/search/reasoningReveal';
import { normalizePath, NO_RANGES } from './commandPaletteSearch';

const EMPTY_PINNED_SESSION_IDS = new Set<string>();
const EMPTY_SESSIONS: Session[] = [];
const MESSAGE_PREVIEW_LIMIT = 3;
const MESSAGE_PAGE_SIZE = 30;
const ARCHIVED_SESSION_LIMIT = 3;

interface ConversationSearchOptions {
  isCommandPaletteOpen: boolean;
  liveTrimmed: string;
  debouncedQuery: string;
  view: 'all' | 'messages';
  close: () => void;
}

export function useCommandPaletteConversations({
  isCommandPaletteOpen, liveTrimmed, debouncedQuery, view, close,
}: ConversationSearchOptions) {
  const { t } = useI18n();
  const trimmedQuery = debouncedQuery.trim();
  const hasQuery = liveTrimmed.length > 0;
  const setCurrentSession = useSessionUIStore((s) => s.setCurrentSession);
  const activeSessions = useGlobalSessionsStore(React.useCallback(
    (state) => isCommandPaletteOpen ? state.activeSessions : EMPTY_SESSIONS,
    [isCommandPaletteOpen],
  ));
  const pinnedSessionIds = EMPTY_PINNED_SESSION_IDS;
  const archivedSessions = useGlobalSessionsStore(React.useCallback(
    (state) => isCommandPaletteOpen ? state.archivedSessions : EMPTY_SESSIONS,
    [isCommandPaletteOpen],
  ));
  const sessionOrderRanks = useSessionOrderingStore(React.useCallback(
    (state) => isCommandPaletteOpen ? state.rankById : EMPTY_SESSION_ORDER_RANKS,
    [isCommandPaletteOpen],
  ));
  const projects = useProjectsStore((s) => s.projects);
  const { git: gitApi } = useRuntimeAPIs();
  const ensureGitStatus = useGitStore((s) => s.ensureStatus);

  React.useEffect(() => {
    if (!isCommandPaletteOpen || !gitApi) return;
    const handle = setTimeout(() => {
      const seen = new Set<string>();
      for (const session of activeSessions) {
        const dir = resolveGlobalSessionDirectory(session);
        if (!dir || seen.has(dir)) continue;
        seen.add(dir);
        void ensureGitStatus(dir, gitApi);
      }
    }, 0);
    return () => clearTimeout(handle);
  }, [isCommandPaletteOpen, activeSessions, gitApi, ensureGitStatus]);

  const worktreesByProject = useSessionWorktreeStore((state) => state.availableWorktreesByProject);
  const archivedSessionIds = React.useMemo(() => new Set(archivedSessions.map((session) => session.sessionId)), [archivedSessions]);
  const activeSessionIds = React.useMemo(() => new Set(activeSessions.map((session) => session.sessionId)), [activeSessions]);
  const orderedActiveSessions = React.useMemo(
    () => orderVisibleRootSessions(activeSessions.filter((session) => (
      isSessionDirectoryAdmitted(resolveGlobalSessionDirectory(session) ?? session.displayPath, projects, worktreesByProject)
    )), pinnedSessionIds, sessionOrderRanks),
    [activeSessions, pinnedSessionIds, projects, sessionOrderRanks, worktreesByProject],
  );
  const orderedArchivedSessions = React.useMemo(
    () => orderVisibleRootSessions(archivedSessions.filter((session) => (
      isSessionDirectoryAdmitted(resolveGlobalSessionDirectory(session) ?? session.displayPath, projects, worktreesByProject)
    )), pinnedSessionIds, sessionOrderRanks),
    [archivedSessions, pinnedSessionIds, projects, sessionOrderRanks, worktreesByProject],
  );

  const allBranches = useGitAllBranches();
  const worktreeMetadata = useSessionWorktreeStore((s) => s.worktreeMetadata);

  const branchForSession = React.useCallback(
    (sessionId: string, dir: string | null): string | null => {
      const meta = worktreeMetadata.get(sessionId);
      if (meta?.branch) return meta.branch.trim() || null;
      if (dir) return allBranches.get(dir)?.trim() || null;
      return null;
    },
    [worktreeMetadata, allBranches],
  );

  const registeredWorktreeText = React.useCallback((directory: string | null): string => {
    if (!directory) return '';
    const normalized = normalizePath(directory);
    let best: { path: string; branch: string; label: string } | null = null;
    for (const worktrees of worktreesByProject.values()) {
      for (const worktree of worktrees) {
        const path = normalizePath(worktree.path);
        if (normalized !== path && !normalized.startsWith(`${path}/`)) continue;
        if (best && best.path.length >= path.length) continue;
        best = { path, branch: worktree.branch, label: worktree.label };
      }
    }
    return best ? `${best.branch} ${best.label}` : '';
  }, [worktreesByProject]);

  const projectLabelForDirectory = React.useCallback((directory: string | null): string | null => {
    if (!directory) return null;
    const normalized = normalizePath(directory);
    const project = resolveProjectForSessionDirectory(projects, worktreesByProject, normalized);
    if (!project) return null;
    const root = normalizePath(project.path);
    return project.label || root.split('/').pop() || root;
  }, [projects, worktreesByProject]);

  const sessionMetadata = React.useCallback((session: Session, archived: boolean) => {
    const directory = resolveGlobalSessionDirectory(session) ?? session.displayPath;
    return {
      sessionId: session.sessionId,
      title: session.title ?? '',
      projectLabel: projectLabelForDirectory(directory),
      worktreeLabel: branchForSession(session.sessionId, directory) ?? registeredWorktreeText(directory),
      directory,
      archived,
      updatedAt: (archived ? session.archivedAt : undefined) ?? session.updatedAt,
    };
  }, [projectLabelForDirectory, branchForSession, registeredWorktreeText]);
  const activeSessionMetadata = React.useMemo(
    () => orderedActiveSessions.map((session) => sessionMetadata(session, false)),
    [orderedActiveSessions, sessionMetadata],
  );
  const archivedSessionMetadata = React.useMemo(
    () => orderedArchivedSessions.map((session) => sessionMetadata(session, true)),
    [orderedArchivedSessions, sessionMetadata],
  );
  const sessionsById = React.useMemo(
    () => new Map([...orderedActiveSessions, ...orderedArchivedSessions].map((session) => [session.sessionId, session])),
    [orderedActiveSessions, orderedArchivedSessions],
  );

  const rankSessions = React.useCallback((metadata: Parameters<typeof rankConversationMetadata>[0], options: { limit: number; titlesOnly?: boolean }) => (
    rankConversationMetadata(metadata, liveTrimmed, options).flatMap((match) => {
      const item = sessionsById.get(match.sessionId);
      return item ? [{ item, score: -match.score, ranges: match.titleRanges }] : [];
    })
  ), [liveTrimmed, sessionsById]);

  const scoredSessions = React.useMemo(() => {
    if (!hasQuery) return orderedActiveSessions.slice(0, 5).map((item) => ({ item, score: 0, ranges: NO_RANGES }));
    return rankSessions(activeSessionMetadata, { limit: 7 });
  }, [hasQuery, orderedActiveSessions, activeSessionMetadata, rankSessions]);

  const scoredArchivedSessions = React.useMemo(
    () => (hasQuery ? rankSessions(archivedSessionMetadata, { limit: ARCHIVED_SESSION_LIMIT, titlesOnly: true }) : []),
    [hasQuery, archivedSessionMetadata, rankSessions],
  );

  const messageSearchEnabled = useUIStore((state) => state.messageSearchEnabled);
  const messageSearchSupported = messageSearchEnabled;
  // Reasoning hits only while it is indexed and shown in the chat: a hit in
  // hidden reasoning would lead nowhere visible.
  const reasoningIndexed = useUIStore((state) => state.messageSearchReasoningEnabled);
  const showReasoningTraces = useUIStore((state) => state.showReasoningTraces);
  const reasoningSearchable = reasoningIndexed && showReasoningTraces;
  const { state: messageSearch, loadMore: loadMoreMessages } = useMessageSearch({
    query: trimmedQuery,
    enabled: isCommandPaletteOpen && messageSearchSupported,
    limit: view === 'messages' ? MESSAGE_PAGE_SIZE : MESSAGE_PREVIEW_LIMIT,
    includeReasoning: showReasoningTraces,
    lifecycle: 'all',
  });
  const { state: archivedMessageSearch, loadMore: loadMoreArchivedMessages } = useMessageSearch({
    query: trimmedQuery,
    enabled: isCommandPaletteOpen && messageSearchSupported,
    limit: view === 'messages' ? MESSAGE_PAGE_SIZE : MESSAGE_PREVIEW_LIMIT,
    includeReasoning: showReasoningTraces,
    lifecycle: 'archived',
  });
  const [unavailableStatus, setUnavailableStatus] = React.useState<MessageSearchServerStatus['state'] | null>(null);
  const [runtimeGeneration, setRuntimeGeneration] = React.useState(0);
  React.useEffect(() => subscribeRuntimeEndpointChanged(() => setRuntimeGeneration((generation) => generation + 1)), []);
  const runtimeKey = getRuntimeKey();
  const unavailableProbeKey = `${runtimeKey}\u0000${runtimeGeneration}\u0000${debouncedQuery}\u0000${showReasoningTraces}`;
  const unavailableProbeKeyRef = React.useRef(unavailableProbeKey);
  unavailableProbeKeyRef.current = unavailableProbeKey;
  React.useEffect(() => {
    if (!isCommandPaletteOpen || !messageSearchSupported || messageSearch.status !== 'unavailable') {
      setUnavailableStatus(null);
      return;
    }
    const controller = new AbortController();
    const probeKey = unavailableProbeKey;
    setUnavailableStatus(null);
    void readMessageSearchStatus(controller.signal)
      .then((status) => {
        if (!controller.signal.aborted && unavailableProbeKeyRef.current === probeKey) setUnavailableStatus(status.state);
      })
      .catch(() => {
        if (!controller.signal.aborted && unavailableProbeKeyRef.current === probeKey) setUnavailableStatus('unsupported');
      });
    return () => controller.abort();
  }, [isCommandPaletteOpen, messageSearch.status, messageSearchSupported, unavailableProbeKey]);
  const messageHits = ('hits' in messageSearch ? messageSearch.hits : []).flatMap((hit) => {
    if (!isSessionDirectoryAdmitted(hit.directory, projects, worktreesByProject)) return [];
    if (hit.role === 'reasoning' && !reasoningSearchable) return [];
    if (archivedSessionIds.has(hit.sessionId)) return [{ ...hit, archived: true }];
    if (activeSessionIds.has(hit.sessionId)) return [{ ...hit, archived: false }];
    return [hit];
  });
  const archivedAnswer = 'hits' in archivedMessageSearch ? archivedMessageSearch.hits : [];
  const archivedAnswerUsable = archivedAnswer.every((hit) => hit.archived === true);
  const listedMessageKeys = new Set(messageHits.map((hit) => `${hit.role}:${hit.id}`));
  const archivedMessageHits = archivedAnswerUsable ? archivedAnswer.filter((hit) => (
    !listedMessageKeys.has(`${hit.role}:${hit.id}`)
    && !activeSessionIds.has(hit.sessionId)
    && isSessionDirectoryAdmitted(hit.directory, projects, worktreesByProject)
    && (hit.role !== 'reasoning' || reasoningSearchable)
  )) : [];
  const moreArchivedMessages = archivedAnswerUsable && archivedMessageSearch.status === 'ready' && archivedMessageSearch.next !== null;

  const messageSearchOff = !messageSearchEnabled || (messageSearch.status === 'unavailable' && unavailableStatus === 'off');
  const messageUnavailableStatus = messageSearchOff
    ? null
    : messageSearch.status === 'idle' || messageSearch.status === 'too-short'
      ? t('search.omni.status.tooShort')
      : messageSearch.status === 'loading' && messageHits.length === 0
        ? t('search.omni.status.searching')
        : messageSearch.status === 'error' || (messageSearch.status === 'ready' && messageSearch.pageError)
          || archivedMessageSearch.status === 'error' || (archivedMessageSearch.status === 'ready' && archivedMessageSearch.pageError)
          ? t('search.omni.status.error')
          : messageSearch.status === 'unavailable'
            ? unavailableStatus === 'failed'
              ? t('search.omni.status.failed')
              : t('search.omni.status.unsupported')
            : null;
  const messageIndexing = messageSearch.status === 'ready' && messageSearch.index?.backfill.state === 'running'
    ? t('commandPalette.messages.indexing', { done: messageSearch.index.backfill.done, total: messageSearch.index.backfill.total })
    : null;
  const noMessageHits = messageSearch.status === 'ready' && messageHits.length === 0 && archivedMessageHits.length === 0;
  const messageContentBlocksGlobalEmpty = hasQuery
    && !messageSearchOff
    && (messageSearch.status === 'loading'
      || messageSearch.status === 'error'
      || messageSearch.status === 'unavailable'
      || messageIndexing !== null);

  const handleOpenMessage = React.useCallback(
    (hit: MessageSearchHit) => {
      close();
      requestReasoningReveal(hit.role === 'reasoning' ? hit.id : null);
      void openSessionLink(hit.sessionId, hit.id);
    },
    [close],
  );

  const handleOpenSession = React.useCallback(
    (session: Session) => {
      close();
      setCurrentSession(session.sessionId, resolveGlobalSessionDirectory(session));
    },
    [close, setCurrentSession],
  );

  return {
    projects, projectLabelForDirectory, branchForSession,
    scoredSessions, scoredArchivedSessions, handleOpenSession,
    messageSearch, messageHits, loadMoreMessages, handleOpenMessage,
    archivedMessageSearch, archivedMessageHits, moreArchivedMessages, loadMoreArchivedMessages,
    messageContentBlocksGlobalEmpty, messageUnavailableStatus, messageIndexing, noMessageHits,
  };
}
