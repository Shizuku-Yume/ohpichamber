import type { StateCreator } from 'zustand';
import type { Session, Subagent } from '@ohpichamber/agent-contract';
import type { GlobalSessionStructure } from './globalSessionStructure';

export type GlobalSessionsStatus = 'idle' | 'loading' | 'ready' | 'error';

export type LoadResult = {
  activeSessions: Session[];
  archivedSessions: Session[];
};

export type GlobalSessionMutation =
  | { type: 'upsert'; session: Session }
  | { type: 'remove'; sessionId: string };

export type GlobalSessionsState = {
  activeSessions: Session[];
  archivedSessions: Session[];
  entityById: ReadonlyMap<string, Session>;
  structure: GlobalSessionStructure;
  sessionsByDirectory: Map<string, Session[]>;
  reviewTransferBySessionId: Map<string, 'review-to-original' | 'original-to-review'>;
  mutationRevision: number;
  mutationRevisionBySessionId: Map<string, number>;
  hasLoaded: boolean;
  managedChatsHydrated: boolean;
  status: GlobalSessionsStatus;
  /** The global list request itself failed; partial per-scope errors do not set this. */
  globalRefreshFailed: boolean;
  discoveryErrors: ReadonlyMap<string, string>;
  failedChildDiscoveryParents: ReadonlySet<string>;
  clearWorkspaceDiscoveryErrors: (workspaceId: string) => void;
  /** Re-read the persisted managed-chats snapshot after the chats root is
      warm; retain newer mutations and stop after an authoritative load. */
  rehydrateManagedChatSessions: () => void;
  loadSessions: (fallbackActive?: Session[]) => Promise<LoadResult>;
  /**
   * The cheap pass between full loads: a fresh list, applied as mutations so a
   * reply that arrived elsewhere shows up without waiting for the next full
   * snapshot. It removes nothing, because a list that does not mention a
   * session is not the authority for a child's or an archived one's absence.
   */
  refreshSessionHead: () => Promise<boolean>;
  refreshSessionsForDirectories: (directories: Iterable<string>, fallbackActive?: Session[]) => Promise<LoadResult>;
  applySnapshot: (activeSessions: Session[], archivedSessions: Session[], status?: GlobalSessionsStatus) => void;
  applySessionMutations: (mutations: readonly GlobalSessionMutation[]) => void;
  noteDeferredSessionUpdate: (sessionId: string) => void;
  upsertSession: (session: Session) => void;
  upsertSessions: (sessions: Session[]) => void;
  upsertSubagents: (parent: Session, children: readonly Subagent[]) => void;
  removeSessions: (ids: Iterable<string>) => void;
  archiveSessions: (ids: Iterable<string>, archivedAt?: number) => void;
  resetForRuntimeSwitch: () => void;
};

export type GlobalSessionsStateSlice<Keys extends keyof GlobalSessionsState> = StateCreator<GlobalSessionsState, [], [], Pick<GlobalSessionsState, Keys>>;
