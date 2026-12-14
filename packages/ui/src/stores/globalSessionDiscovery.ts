import type { Session } from '@ohpichamber/agent-contract';
import { SubagentSchema } from '@ohpichamber/agent-contract';
import { canonicalClient } from '@/api/canonicalClient';
import {
  registerWorkspaceDirectory,
  resolveWorkspaceDirectory,
  resolveWorkspaceDisplayPath,
} from '@/stores/globalSessions';
import { normalizePath } from '@/lib/pathNormalization';
import { mapWithConcurrency } from '@/lib/concurrency';
import { getChatsRoot } from '@/lib/chatDirectories';
import { buildSubagentChildSessionRecord } from './subagentSessionTitle';
import type { GlobalSessionsState } from './globalSessionStoreTypes';

const DIRECTORY_SESSION_REFRESH_CONCURRENCY = 2;
let directorySessionRefreshActive = 0;
const directorySessionRefreshWaiters: Array<() => void> = [];

const withDirectorySessionRefreshSlot = async <T>(task: () => Promise<T>): Promise<T> => {
  if (directorySessionRefreshActive >= DIRECTORY_SESSION_REFRESH_CONCURRENCY) {
    await new Promise<void>((resolve) => directorySessionRefreshWaiters.push(resolve));
  } else {
    directorySessionRefreshActive += 1;
  }
  try {
    return await task();
  } finally {
    const next = directorySessionRefreshWaiters.shift();
    if (next) next();
    else directorySessionRefreshActive = Math.max(0, directorySessionRefreshActive - 1);
  }
};

// Bumped on runtime switch: an in-flight load from the previous instance must
// not apply its (stale) snapshot after the reset.
export let loadGeneration = 0;

export const invalidateSessionDiscovery = (): void => {
  loadGeneration += 1;
};

type ChildDiscovery = { sessions: Session[]; succeededParents: Set<string>; failedParents: Set<string> };

// Concurrent discovery passes — the unscoped startup load and per-directory
// refreshes fire within the same window and would otherwise fetch the same
// parent's children twice. The in-flight read is shared per parent and per
// load generation: a runtime switch bumps the generation and orphans the
// previous runtime's entries, which delete themselves on settlement.
const inflightChildDiscovery = new Map<string, { generation: number; promise: Promise<unknown[]> }>();

const fetchChildRecordsShared = (parentSessionId: string, generation: number): Promise<unknown[]> => {
  const existing = inflightChildDiscovery.get(parentSessionId);
  if (existing && existing.generation === generation) return existing.promise;
  const promise = canonicalClient.listSubagents(parentSessionId) as Promise<unknown[]>;
  inflightChildDiscovery.set(parentSessionId, { generation, promise });
  const clear = () => {
    if (inflightChildDiscovery.get(parentSessionId)?.promise === promise) inflightChildDiscovery.delete(parentSessionId);
  };
  promise.then(clear, clear);
  return promise;
};

// Children have history, but no snapshot or Host metadata endpoint. These stable
// host records provide sidebar identity and routing, not a child event cursor.
export const discoverChildSessions = async (roots: readonly Session[], known: ReadonlyMap<string, Session>, generation: number): Promise<ChildDiscovery> => {
  const sessions: Session[] = [];
  const succeededParents = new Set<string>();
  const failedParents = new Set<string>();
  const rootIds = new Set(roots.map((root) => root.sessionId));
  const owners = new Map<string, string>();
  await mapWithConcurrency(roots.filter((root) => !root.parentSessionId && root.archivedAt === undefined), DIRECTORY_SESSION_REFRESH_CONCURRENCY, async (root) => {
    if (generation !== loadGeneration) return;
    try {
      const records = await withDirectorySessionRefreshSlot(() => {
        if (generation !== loadGeneration) throw new Error('Runtime changed before child discovery');
        return fetchChildRecordsShared(root.sessionId, generation);
      });
      if (generation !== loadGeneration) return;
      const children: Session[] = [];
      for (const record of records) {
        const child = SubagentSchema.parse(record);
        if (child.childSessionId === undefined) continue;
        const previous = known.get(child.childSessionId);
        const owner = owners.get(child.childSessionId);
        if (child.parentSessionId !== root.sessionId || rootIds.has(child.childSessionId)
          || owner !== undefined
          || (previous && previous.parentSessionId !== root.sessionId)) continue;
        children.push(buildSubagentChildSessionRecord(root, child));
        owners.set(child.childSessionId, root.sessionId);
      }
      sessions.push(...children);
      succeededParents.add(root.sessionId);
    } catch {
      failedParents.add(root.sessionId);
    }
  });
  return { sessions, succeededParents, failedParents };
};

export const bindKnownWorkspaceDirectories = async (generation: number): Promise<{
  projectRootsById: Map<string, string>;
  /** The store action itself, called once the discovery snapshot has committed. */
  adoptGuessedSession: () => void;
}> => {
  const [{ useProjectsStore }, { useSessionUIStore }, { useSessionWorktreeStore }, { useDirectoryStore }] = await Promise.all([
    import('@/stores/useProjectsStore'), import('@/sync/session-ui-store'), import('@/sync/session-worktree-store'), import('@/stores/useDirectoryStore'),
  ]);
  const projectRootsById = new Map<string, string>();
  const adoptGuessedSession = useSessionUIStore.getState().adoptAuthoritativeSessionDirectory;
  if (generation !== loadGeneration) return { projectRootsById, adoptGuessedSession };
  const directoryState = useDirectoryStore.getState();
  const worktreeState = useSessionWorktreeStore.getState();
  const chatsRoot = getChatsRoot();
  const projectPaths = normalizeDirectorySet(useProjectsStore.getState().projects.map((project) => project.path));
  const candidates = normalizeDirectorySet([
    directoryState.currentDirectory,
    ...directoryState.directoryHistory,
    ...projectPaths,
    ...[...worktreeState.availableWorktreesByProject.values()].flatMap((worktrees) => worktrees.map((worktree) => worktree.path)),
    ...[...worktreeState.worktreeMetadata.values()].map((worktree) => worktree.path),
    ...(chatsRoot ? [chatsRoot] : []),
  ]);
  // A failed workspace list only means no derived directories this pass; the
  // candidate loop below still admits every directory it can resolve.
  const listedWorkspacesPromise = canonicalClient.listWorkspaces().catch(() => null);
  await mapWithConcurrency([...candidates], DIRECTORY_SESSION_REFRESH_CONCURRENCY, async (directory) => {
    if (generation !== loadGeneration) return;
    try {
      const workspace = await withDirectorySessionRefreshSlot(() => {
        if (generation !== loadGeneration) throw new Error('Runtime changed before workspace resolution');
        return canonicalClient.resolveWorkspace(directory);
      });
      if (generation !== loadGeneration) return;
      if (resolveWorkspaceDirectory(workspace.workspaceId) === null) {
        registerWorkspaceDirectory(workspace.workspaceId, directory);
      }
      if (workspace.displayPath === '.' || (workspace.displayPath === undefined && (directory === chatsRoot || projectPaths.has(directory)))) {
        projectRootsById.set(workspace.projectId, directory);
      }
    } catch {
      // A candidate is only a hint. Failed admission grants no path binding;
      // independently successful native session discovery remains usable.
    }
  });
  const listedWorkspaces = await listedWorkspacesPromise;
  if (generation === loadGeneration && listedWorkspaces) {
    const derived = new Map<string, string>();
    for (const ws of listedWorkspaces.items) {
      if (resolveWorkspaceDirectory(ws.workspaceId) !== null) continue;
      if (!ws.displayPath || ws.displayPath === '.') continue;
      const root = projectRootsById.get(ws.projectId);
      if (!root) continue;
      const directory = resolveWorkspaceDisplayPath(root, ws.displayPath);
      if (directory && !candidates.has(directory)) derived.set(ws.workspaceId, directory);
    }
    if (derived.size > 0) {
      await mapWithConcurrency([...derived.entries()], DIRECTORY_SESSION_REFRESH_CONCURRENCY, async ([expectedWorkspaceId, directory]) => {
        if (generation !== loadGeneration) return;
        try {
          const workspace = await withDirectorySessionRefreshSlot(() => {
            if (generation !== loadGeneration) throw new Error('Runtime changed before workspace resolution');
            return canonicalClient.resolveWorkspace(directory);
          });
          if (generation === loadGeneration && workspace.workspaceId === expectedWorkspaceId && resolveWorkspaceDirectory(workspace.workspaceId) === null) {
            registerWorkspaceDirectory(workspace.workspaceId, directory);
          }
        } catch {
          // Unreachable derived workspace stays unbound without failing sibling workspaces.
        }
      });
    }
  }
  return { projectRootsById, adoptGuessedSession };
};

export const bindDerivedSessionWorkspaces = async (
  sessions: readonly Session[],
  projectRootsById: ReadonlyMap<string, string>,
  generation: number,
): Promise<void> => {
  if (generation !== loadGeneration || projectRootsById.size === 0) return;
  const derived = new Map<string, string>();
  for (const session of sessions) {
    if (resolveWorkspaceDirectory(session.workspaceId) !== null) continue;
    if (!session.displayPath || session.displayPath === '.' || session.displayPath === 'workspace') continue;
    const root = projectRootsById.get(session.projectId);
    if (!root) continue;
    const directory = resolveWorkspaceDisplayPath(root, session.displayPath);
    if (directory) derived.set(session.workspaceId, directory);
  }
  if (derived.size === 0) return;
  await mapWithConcurrency([...derived.entries()], DIRECTORY_SESSION_REFRESH_CONCURRENCY, async ([expectedWorkspaceId, directory]) => {
    if (generation !== loadGeneration) return;
    try {
      const workspace = await withDirectorySessionRefreshSlot(() => {
        if (generation !== loadGeneration) throw new Error('Runtime changed before workspace resolution');
        return canonicalClient.resolveWorkspace(directory);
      });
      if (generation === loadGeneration && workspace.workspaceId === expectedWorkspaceId && resolveWorkspaceDirectory(workspace.workspaceId) === null) {
        registerWorkspaceDirectory(workspace.workspaceId, directory);
      }
    } catch {
      // Unreachable derived session workspace stays unbound without failing discovery.
    }
  });
};

export const normalizeDirectorySet = (directories: Iterable<string>): Set<string> => {
  const next = new Set<string>();
  for (const directory of directories) {
    const normalized = normalizePath(directory);
    if (normalized && (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized))) next.add(normalized);
  }
  return next;
};

type DirectoryPageResult = {
  directories: Set<string>;
  sessions: Session[];
  errors: unknown[];
  failures: Record<string, string>;
};

export const fetchDirectoryPages = async (
  directories: Set<string>,
  clearWorkspaceDiscoveryErrors: GlobalSessionsState['clearWorkspaceDiscoveryErrors'],
): Promise<DirectoryPageResult> => {
  const generation = loadGeneration;
  const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
  const currentDirectory = normalizePath(useDirectoryStore.getState().currentDirectory);
  const orderedDirectories = [...directories].sort((left, right) => {
    if (left === currentDirectory) return -1;
    if (right === currentDirectory) return 1;
    return left.localeCompare(right);
  });
  const results = await mapWithConcurrency(orderedDirectories, DIRECTORY_SESSION_REFRESH_CONCURRENCY, async (directory) => {
    try {
      const workspace = await withDirectorySessionRefreshSlot(() => {
        if (generation !== loadGeneration) throw new Error('Runtime changed before workspace resolution');
        return canonicalClient.resolveWorkspace(directory);
      });
      if (generation !== loadGeneration) throw new Error('Runtime changed during workspace resolution');
      registerWorkspaceDirectory(workspace.workspaceId, directory);
      const result = await withDirectorySessionRefreshSlot(() => {
        if (generation !== loadGeneration) throw new Error('Runtime changed before session discovery');
        return canonicalClient.listSessions(workspace.workspaceId);
      });
      if (generation === loadGeneration && Object.keys(result.errors).length === 0) {
        clearWorkspaceDiscoveryErrors(workspace.workspaceId);
      }
      return { status: 'fulfilled' as const, value: { directory, ...result } };
    } catch (reason) {
      return { status: 'rejected' as const, reason };
    }
  });

  const fulfilledDirectories = new Set<string>();
  const sessions: Session[] = [];
  const errors: unknown[] = [];
  const failures: Record<string, string> = {};

  for (const result of results) {
    if (result.status === 'fulfilled') {
      fulfilledDirectories.add(result.value.directory);
      Object.assign(failures, result.value.errors);
      if (Object.keys(result.value.errors).length > 0) errors.push(result.value.errors);
      sessions.push(...result.value.items);
    } else {
      errors.push(result.reason);
    }
  }

  return { directories: fulfilledDirectories, sessions, errors, failures };
};
