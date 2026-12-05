import fs from 'fs';
import { canonicalPath, toCanonicalRepositoryDirectoryKey, toRepositoryDirectoryKey } from './mutation-queue.js';
import { errorField, hasErrorFields } from './git-exec.js';
import { isString } from '../shared/guards.js';
import type { WorktreeBootstrapState, BootstrapStore } from './service-contracts.js';

const fsp = fs.promises;

export const worktreeBootstrapState = new Map<string, WorktreeBootstrapState>();

const activeWorktreeBootstrapTasks = new Map<string, Set<Promise<unknown>>>();

export const worktreeSetupCancellations = new Map<string, AbortController>();

export const WORKTREE_BOOTSTRAP_PENDING = 'pending';

export const WORKTREE_BOOTSTRAP_READY = 'ready';

export const WORKTREE_BOOTSTRAP_FAILED = 'failed';

export const WORKTREE_BOOTSTRAP_PHASE_DIRECTORY_CREATED = 'directory-created';

export const WORKTREE_BOOTSTRAP_PHASE_GIT_READY = 'git-ready';

export const WORKTREE_BOOTSTRAP_PHASE_SETUP_READY = 'setup-ready';

export const WORKTREE_BOOTSTRAP_RECOVERY_ERROR = 'Worktree bootstrap completion is unknown. Inspect the checkout and repair setup before use.';

export const createWorktreeBootstrapState = <ErrorValue, Hydration, ErrorCode>(status: string, phase: string, error: ErrorValue | null = null, hydration?: Hydration, errorCode?: ErrorCode) => {
  const safeError = isString(error)
    ? error.trim().replace(/[\0\r\n]+/g, ' ').replace(/\s+/g, ' ').slice(0, 4096)
    : '';
  const state: WorktreeBootstrapState = {
    status,
    phase,
    error: safeError || null,
    updatedAt: Date.now(),
  };
  if (hydration) state.hydration = hydration;
  if (errorCode) state.errorCode = errorCode;
  return state;
};

export const setWorktreeBootstrapState = async <ErrorValue, Hydration, ErrorCode>(directory: string, status: string, phase: string, error: ErrorValue | null = null, hydration?: Hydration, errorCode?: ErrorCode, bootstrapStore?: BootstrapStore) => {
  const key = await toCanonicalRepositoryDirectoryKey(directory);
  if (!key) {
    return null;
  }
  let state = createWorktreeBootstrapState(status, phase, error, hydration, errorCode);
  worktreeBootstrapState.set(key, state);
  if (bootstrapStore) {
    try {
      state = await bootstrapStore.write(key, state);
      worktreeBootstrapState.set(key, state);
    } catch (cause) {
      const blocker = createWorktreeBootstrapState(
        WORKTREE_BOOTSTRAP_FAILED,
        phase === WORKTREE_BOOTSTRAP_PHASE_SETUP_READY ? WORKTREE_BOOTSTRAP_PHASE_GIT_READY : phase,
        WORKTREE_BOOTSTRAP_RECOVERY_ERROR,
        undefined,
        'OUTCOME_UNKNOWN',
      );
      worktreeBootstrapState.set(key, blocker);
      throw Object.assign(new Error(WORKTREE_BOOTSTRAP_RECOVERY_ERROR, { cause }), {
        code: 'WORKTREE_BOOTSTRAP_PERSISTENCE_FAILED',
        bootstrapStatus: blocker,
      });
    }
  }
  return state;
};

export const clearWorktreeBootstrapState = async (directory: string, bootstrapStore?: BootstrapStore) => {
  const key = await toCanonicalRepositoryDirectoryKey(directory);
  if (!key) {
    return;
  }
  if (bootstrapStore) await bootstrapStore.remove(key);
  worktreeBootstrapState.delete(key);
};

const rolledBackAttemptFailures = new WeakSet<WorktreeBootstrapState>();

export const isRolledBackAttemptFailure = (state: WorktreeBootstrapState | undefined) => state !== undefined && rolledBackAttemptFailures.has(state);

export const isReclaimableFailure = (state: WorktreeBootstrapState | undefined) => state?.status === WORKTREE_BOOTSTRAP_FAILED
  && !isRolledBackAttemptFailure(state);

export const isMissingPathError = <Failure>(error: Failure) => errorField(error, 'code') === 'ENOENT' || errorField(error, 'code') === 'ENOTDIR';

export const forgetMissingWorktreeFailure = async (key: string, bootstrapStore?: BootstrapStore) => {
  const current = worktreeBootstrapState.get(key);
  if (isRolledBackAttemptFailure(current)) return false;
  if (bootstrapStore) {
    if (!await bootstrapStore.remove(key, { ifMissingFailed: true })) return false;
  } else {
    if (current?.status !== WORKTREE_BOOTSTRAP_FAILED) return false;
    try {
      await fsp.lstat(key);
      return false;
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }
  }
  if (worktreeBootstrapState.get(key) === current) worktreeBootstrapState.delete(key);
  return true;
};

export const directoryIsGone = async (key: string) => {
  try {
    await fsp.lstat(key);
    return false;
  } catch (error) {
    return isMissingPathError(error);
  }
};

export const releaseRolledBackAttemptFailure = async (key: string, bootstrapStore?: BootstrapStore) => {
  const current = worktreeBootstrapState.get(key);
  if (current?.status !== WORKTREE_BOOTSTRAP_FAILED) return;
  rolledBackAttemptFailures.add(current);
  if (bootstrapStore) await bootstrapStore.remove(key, { ifMissingFailed: true });
};

export const trackWorktreeBootstrapTask = <Result>(directory: string, task: Promise<Result>) => {
  const key = toRepositoryDirectoryKey(directory);
  if (!key) {
    return task;
  }

  let tasks = activeWorktreeBootstrapTasks.get(key);
  if (!tasks) {
    tasks = new Set();
    activeWorktreeBootstrapTasks.set(key, tasks);
  }
  tasks.add(task);
  const clearTask = () => {
    tasks.delete(task);
    if (tasks.size === 0 && activeWorktreeBootstrapTasks.get(key) === tasks) {
      activeWorktreeBootstrapTasks.delete(key);
    }
  };
  void task.then(clearTask, clearTask);
  return task;
};

export const waitForActiveWorktreeBootstrap = async (directory: string) => {
  const key = toRepositoryDirectoryKey(directory);
  if (!key) {
    return;
  }

  while (true) {
    let tasks = activeWorktreeBootstrapTasks.get(key);
    if (!tasks) {
      const canonicalKey = await canonicalPath(key);
      for (const [trackedKey, trackedTasks] of activeWorktreeBootstrapTasks) {
        if (await canonicalPath(trackedKey) === canonicalKey) {
          tasks = trackedTasks;
          break;
        }
      }
    }
    if (!tasks) {
      return;
    }
    await Promise.allSettled([...tasks]);
  }
};

export const cancelWorktreeSetup = async (directory: string) => {
  const canonicalKey = await canonicalPath(toRepositoryDirectoryKey(directory));
  for (const [trackedKey, cancellation] of worktreeSetupCancellations) {
    if (await canonicalPath(trackedKey) === canonicalKey) cancellation.abort();
  }
};

export const hasActiveWorktreeBootstrap = async (directory: string) => {
  const key = toRepositoryDirectoryKey(directory);
  if (!key) {
    return false;
  }
  if (activeWorktreeBootstrapTasks.has(key)) {
    return true;
  }
  const canonicalKey = await toCanonicalRepositoryDirectoryKey(key);
  for (const trackedKey of activeWorktreeBootstrapTasks.keys()) {
    if (await toCanonicalRepositoryDirectoryKey(trackedKey) === canonicalKey) {
      return true;
    }
  }
  return false;
};

export const isBootstrapPersistenceFailure = (value: unknown): value is { code: string; bootstrapStatus: WorktreeBootstrapState } => {
  if (!hasErrorFields(value) || value.code !== 'WORKTREE_BOOTSTRAP_PERSISTENCE_FAILED') return false;
  const state = value.bootstrapStatus;
  return hasBootstrapStateFields(state)
    && typeof state.status === 'string' && typeof state.phase === 'string'
    && (state.error === null || typeof state.error === 'string') && typeof state.updatedAt === 'number'
    && state.hydration === undefined;
};

export const hasBootstrapStateFields = (value: unknown): value is {
  status?: unknown; phase?: unknown; error?: unknown; updatedAt?: unknown; hydration?: unknown;
} => value !== null && value !== undefined;
