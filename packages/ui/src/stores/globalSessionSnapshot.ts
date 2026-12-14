import type { Session } from '@ohpichamber/agent-contract';
import { isSessionDiscoveryFailed } from '@/stores/globalSessions';
import { mergeHostSession } from '@/sync/event-reducer';
import { readGlobalSessionSnapshot, readManagedChatSessions } from '@/sync/persist-cache';
import {
  buildGlobalSessionStructure,
  mergeSessionDirectoryMetadata,
  resolveGlobalSessionDirectory,
} from './globalSessionStructure';
import type { GlobalSessionsStatus, LoadResult, GlobalSessionsState } from './globalSessionStoreTypes';

export const buildSessionsByDirectory = (sessions: Session[]): Map<string, Session[]> => {
  const next = new Map<string, Session[]>();
  for (const session of sessions) {
    const directory = resolveGlobalSessionDirectory(session);
    if (!directory) {
      continue;
    }
    const existing = next.get(directory);
    if (existing) {
      existing.push(session);
      continue;
    }
    next.set(directory, [session]);
  }
  return next;
};

const getSessionSignature = (session: Session): string => JSON.stringify(session);

export const readPersistedSessionSeed = (): Session[] => {
  const chats = readManagedChatSessions();
  const chatIds = new Set(chats.map((session) => session.sessionId));
  const others = readGlobalSessionSnapshot().filter((session) => !chatIds.has(session.sessionId));
  return sortSessionsByUpdated([...chats, ...others]);
};

export const isSameSessionRecord = (existing: Session, incoming: Session): boolean => (
  existing === incoming || getSessionSignature(existing) === getSessionSignature(incoming)
);

export const sameSessionList = (prev: Session[], next: Session[]): boolean => {
  if (prev === next) {
    return true;
  }
  if (prev.length !== next.length) {
    return false;
  }
  for (let index = 0; index < prev.length; index += 1) {
    if (!isSameSessionRecord(prev[index], next[index])) {
      return false;
    }
  }
  return true;
};

const getSessionUpdatedAt = (session: Session): number => {
  const updatedAt = session.updatedAt;
  if (Number.isFinite(updatedAt)) {
    return updatedAt;
  }
  const createdAt = session.createdAt;
  return Number.isFinite(createdAt) ? createdAt : 0;
};

const sortSessionsByUpdated = (sessions: Session[]): Session[] => {
  return [...sessions].sort((left, right) => {
    const timeDelta = getSessionUpdatedAt(right) - getSessionUpdatedAt(left);
    if (timeDelta !== 0) return timeDelta;
    return right.sessionId.localeCompare(left.sessionId);
  });
};

export const replaceSessionsForDirectories = (
  existing: Session[],
  incoming: Session[],
  directories: Set<string>,
  failures: Readonly<Record<string, string>>,
): Session[] => {
  const existingById = new Map(existing.map((session) => [session.sessionId, session]));
  const incomingById = new Map<string, Session>();

  for (const session of incoming) {
    incomingById.set(session.sessionId, mergeHostSession(session, existingById.get(session.sessionId)));
  }

  const kept = existing.filter((session) => {
    if (incomingById.has(session.sessionId)) return false;
    const directory = resolveGlobalSessionDirectory(session);
    return !directory || !directories.has(directory) || isSessionDiscoveryFailed(session, failures);
  });

  return sortSessionsByUpdated([...incomingById.values(), ...kept]);
};

const upsertSessionIntoList = (sessions: Session[], session: Session): Session[] => {
  const index = sessions.findIndex((candidate) => candidate.sessionId === session.sessionId);
  if (index === -1) {
    return [session, ...sessions];
  }
  const mergedSession = mergeSessionDirectoryMetadata(session, sessions[index]);
  if (isSameSessionRecord(sessions[index], mergedSession)) {
    return sessions;
  }
  const next = [...sessions];
  next[index] = mergedSession;
  return next;
};

export const addUnlistedLiveSessions = (active: Session[], archived: Session[], live?: Session[]): Session[] => {
  if (!live || live.length === 0) return active;
  const listed = new Set([...active, ...archived].map((session) => session.sessionId));
  const unlisted = live.filter((session) => {
    if (session.archivedAt !== undefined) return false;
    if (listed.has(session.sessionId)) return false;
    listed.add(session.sessionId);
    return true;
  });
  return unlisted.length > 0 ? [...active, ...unlisted] : active;
};

export const applySnapshot = (
  state: GlobalSessionsState,
  activeSessions: Session[],
  archivedSessions: Session[],
  status: GlobalSessionsStatus,
  markLoaded = status === 'ready',
  discoveryErrors = state.discoveryErrors,
): Partial<GlobalSessionsState> | GlobalSessionsState => {
  activeSessions = activeSessions.map((session) => {
    const previous = state.entityById.get(session.sessionId);
    return previous && isSameSessionRecord(previous, session) ? previous : session;
  });
  archivedSessions = archivedSessions.map((session) => {
    const previous = state.entityById.get(session.sessionId);
    return previous && isSameSessionRecord(previous, session) ? previous : session;
  });
  const nextActiveSessions = sameSessionList(state.activeSessions, activeSessions)
    ? state.activeSessions
    : activeSessions;
  const nextArchivedSessions = sameSessionList(state.archivedSessions, archivedSessions)
    ? state.archivedSessions
    : archivedSessions;
  const sessionsChanged = nextActiveSessions !== state.activeSessions
    || nextArchivedSessions !== state.archivedSessions;
  const nextEntityById = sessionsChanged
    ? new Map([...nextActiveSessions, ...nextArchivedSessions].map((session) => [session.sessionId, session]))
    : state.entityById;
  const nextStructure = nextActiveSessions !== state.activeSessions
    ? buildGlobalSessionStructure(nextActiveSessions)
    : state.structure;
  const nextSessionsByDirectory = nextActiveSessions === state.activeSessions
    ? state.sessionsByDirectory
    : buildSessionsByDirectory(nextActiveSessions);
  const nextReviewTransferMap = nextActiveSessions === state.activeSessions
    ? state.reviewTransferBySessionId
    : buildReviewTransferMap(nextActiveSessions);

  if (
    nextActiveSessions === state.activeSessions
    && nextArchivedSessions === state.archivedSessions
    && nextSessionsByDirectory === state.sessionsByDirectory
    && nextReviewTransferMap === state.reviewTransferBySessionId
    && (state.hasLoaded || !markLoaded)
    && state.status === status
    && state.discoveryErrors === discoveryErrors
  ) {
    return state;
  }

  return {
    activeSessions: nextActiveSessions,
    archivedSessions: nextArchivedSessions,
    entityById: nextEntityById,
    structure: nextStructure,
    sessionsByDirectory: nextSessionsByDirectory,
    reviewTransferBySessionId: nextReviewTransferMap,
    hasLoaded: markLoaded ? true : state.hasLoaded,
    status,
    discoveryErrors,
  };
};

export const overlayMutationsSince = (
  state: GlobalSessionsState,
  activeSessions: Session[],
  archivedSessions: Session[],
  baselineRevision: number,
): LoadResult => {
  const affectedIds = new Set<string>();
  for (const [sessionId, revision] of state.mutationRevisionBySessionId) {
    if (revision > baselineRevision) affectedIds.add(sessionId);
  }
  if (affectedIds.size === 0) return { activeSessions, archivedSessions };

  const currentActive = new Map(state.activeSessions.map((session) => [session.sessionId, session]));
  const currentArchived = new Map(state.archivedSessions.map((session) => [session.sessionId, session]));
  const incoming = new Map([...activeSessions, ...archivedSessions].map((session) => [session.sessionId, session]));
  let nextActive = activeSessions.filter((session) => !affectedIds.has(session.sessionId));
  let nextArchived = archivedSessions.filter((session) => !affectedIds.has(session.sessionId));
  for (const sessionId of affectedIds) {
    const current = currentActive.get(sessionId) ?? currentArchived.get(sessionId);
    if (!current) continue;
    const merged = mergeSessionDirectoryMetadata(current, incoming.get(sessionId));
    if (merged.archivedAt === undefined) nextActive = upsertSessionIntoList(nextActive, merged);
    else nextArchived = upsertSessionIntoList(nextArchived, merged);
  }
  return { activeSessions: nextActive, archivedSessions: nextArchived };
};

export const buildReviewTransferMap = (sessions: Session[]): GlobalSessionsState['reviewTransferBySessionId'] => {
  const next: GlobalSessionsState['reviewTransferBySessionId'] = new Map();
  const activeIds = new Set(sessions.map((session) => session.sessionId));
  for (const session of sessions) {
    const metadata = session.metadata?.ohpichamber;
    const target = metadata?.kind === 'review' ? metadata.originalSessionID : metadata?.reviewSessionID;
    if (!target || !activeIds.has(target)) continue;
    next.set(session.sessionId, metadata?.kind === 'review' ? 'review-to-original' : 'original-to-review');
  }
  return next;
};

export const buildManagedChatSessionsState = (sessions: Session[], archivedSessions: Session[] = []) => ({
  activeSessions: sessions,
  archivedSessions,
  entityById: new Map([...sessions, ...archivedSessions].map((session) => [session.sessionId, session])),
  structure: buildGlobalSessionStructure(sessions),
  sessionsByDirectory: buildSessionsByDirectory(sessions),
  reviewTransferBySessionId: buildReviewTransferMap(sessions),
});
