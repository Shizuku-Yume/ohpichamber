import { create } from 'zustand';
import type { SessionWorktreeAttachment } from '@/stores/types/sessionTypes';
import type { WorktreeMetadata } from '@/types/worktree';
import type { NestedSessionAssociation } from '@/lib/worktrees/nestedSessionAssociation';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { persistWorktreeTopology, readPersistedWorktreeTopology } from './worktree-topology-cache';

interface SessionWorktreeState {
  attachments: Map<string, SessionWorktreeAttachment>;
  worktreeMetadata: Map<string, WorktreeMetadata>;
  availableWorktrees: WorktreeMetadata[];
  availableWorktreesByProject: Map<string, WorktreeMetadata[]>;
  worktreeDiscoveryByProject: ReadonlyMap<string, 'loading' | 'ready' | 'error'>;
  nestedSessionOwners: ReadonlyMap<string, NestedSessionAssociation>;
}

interface SessionWorktreeActions {
  setAttachment(sessionId: string, attachment: SessionWorktreeAttachment): void;
  getAttachment(sessionId: string): SessionWorktreeAttachment | undefined;
  clearAttachment(sessionId: string): void;
  setWorktreeMetadata(sessionId: string, metadata: WorktreeMetadata | null, cwd?: string): void;
  getWorktreeMetadata(sessionId: string): WorktreeMetadata | undefined;
}

type SessionWorktreeStore = SessionWorktreeState & SessionWorktreeActions;

const worktreeMemoryKey = (value?: string | null): string => {
  const key = (value ?? getRuntimeKey()).trim();
  return key || 'default';
};

const flattenWorktreeMap = (map: Map<string, WorktreeMetadata[]>): WorktreeMetadata[] => {
  const out: WorktreeMetadata[] = [];
  for (const list of map.values()) out.push(...list);
  return out;
};

const PERSISTED_WORKTREE_MAP = readPersistedWorktreeTopology(worktreeMemoryKey());

export const useSessionWorktreeStore = create<SessionWorktreeStore>((set, get) => ({
  attachments: new Map(),
  worktreeMetadata: new Map(),
  availableWorktrees: flattenWorktreeMap(PERSISTED_WORKTREE_MAP),
  availableWorktreesByProject: PERSISTED_WORKTREE_MAP,
  worktreeDiscoveryByProject: new Map(),
  nestedSessionOwners: new Map(),

  setAttachment: (sessionId, attachment) =>
    set((s) => {
      const next = new Map(s.attachments);
      next.set(sessionId, attachment);
      return { attachments: next };
    }),

  getAttachment: (sessionId) => get().attachments.get(sessionId),

  clearAttachment: (sessionId) =>
    set((s) => {
      const next = new Map(s.attachments);
      next.delete(sessionId);
      return { attachments: next };
    }),

  // The dual write is intentional state, not duplication: `attachments` is the
  // canonicalized per-session worktree binding (cwd, head state, degradation)
  // that directory resolution reads, while `worktreeMetadata` is the topology
  // record (project, branch, path) the sidebar and palette read. Both derive
  // from the same `setWorktreeMetadata` call so they cannot drift.
  setWorktreeMetadata: (sessionId, metadata, cwd) => {
    if (metadata) {
      get().setAttachment(sessionId, {
        worktreeRoot: metadata.worktreeRoot ?? metadata.path ?? null,
        cwd: cwd ?? metadata.path ?? null,
        branch: metadata.branch ?? null,
        headState: metadata.headState ?? (metadata.branch ? 'branch' : 'detached'),
        worktreeStatus: metadata.worktreeStatus ?? 'ready',
        worktreeSource: metadata.worktreeSource ?? null,
        legacy: false,
        degraded: false,
      });
    } else {
      get().clearAttachment(sessionId);
    }
    set((s) => {
      const map = new Map(s.worktreeMetadata);
      if (metadata) map.set(sessionId, metadata);
      else map.delete(sessionId);
      return { worktreeMetadata: map };
    });
  },

  getWorktreeMetadata: (sessionId) => get().worktreeMetadata.get(sessionId),
}));

type WorktreeTopologyMemory = {
  worktreeMetadata: Map<string, WorktreeMetadata>;
  availableWorktreesByProject: Map<string, WorktreeMetadata[]>;
};

const worktreeTopologyMemory = new Map<string, WorktreeTopologyMemory>();

export function prepareWorktreeTopologyForRuntimeSwitch(apiBaseUrl?: string | null): void {
  const key = worktreeMemoryKey(apiBaseUrl);
  const state = useSessionWorktreeStore.getState();
  worktreeTopologyMemory.set(key, {
    worktreeMetadata: new Map(state.worktreeMetadata),
    availableWorktreesByProject: new Map(state.availableWorktreesByProject),
  });
}

export function restoreWorktreeTopologyForRuntimeSwitch(apiBaseUrl?: string | null): void {
  const key = worktreeMemoryKey(apiBaseUrl);
  const memory = worktreeTopologyMemory.get(key);
  const availableWorktreesByProject = memory?.availableWorktreesByProject
    ?? readPersistedWorktreeTopology(key);
  useSessionWorktreeStore.setState({
    worktreeMetadata: memory?.worktreeMetadata ?? new Map(),
    availableWorktrees: flattenWorktreeMap(availableWorktreesByProject),
    availableWorktreesByProject,
  });
}

const lastPersistedWorktreeSerializedByRuntime = new Map<string, string>();
useSessionWorktreeStore.subscribe((state, prev) => {
  if (state.availableWorktreesByProject !== prev.availableWorktreesByProject) {
    const runtimeKey = worktreeMemoryKey();
    const serialized = JSON.stringify([...state.availableWorktreesByProject.entries()]);
    if (serialized !== lastPersistedWorktreeSerializedByRuntime.get(runtimeKey)) {
      lastPersistedWorktreeSerializedByRuntime.set(runtimeKey, serialized);
      persistWorktreeTopology(runtimeKey, state.availableWorktreesByProject);
    }
  }
});
