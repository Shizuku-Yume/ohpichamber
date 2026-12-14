import * as gitWorktrees from '@/lib/api/git-worktrees';
import { normalizePath as normalizePathImpl } from '@/lib/pathNormalization';
import type { GitWorktreeBootstrapStatus } from '@/lib/api/types';
import { captureRuntimeInstance, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { getRegisteredRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import { toast } from '@/components/ui';
import { formatMessage, useI18nStore, type I18nKey, type I18nParams } from '@/lib/i18n';

type WorktreeBootstrapState = GitWorktreeBootstrapStatus;
type WorktreeBootstrapFailureHandler = (status: GitWorktreeBootstrapStatus) => void;
type WorktreeBootstrapReadyHandler = (status: GitWorktreeBootstrapStatus) => void;

const CHECKOUT_TIMEOUT_MS = 5 * 60 * 1000;
const POLL_INTERVAL_MS = 250;

const normalizePath = (value: string | null | undefined): string => normalizePathImpl(value) ?? '';

const state = new Map<string, WorktreeBootstrapState>();
type WorktreeBootstrapTarget = 'git-ready' | 'setup-ready';

const waiters = new Map<string, Promise<void>>();
type BootstrapProbe = { read: Promise<GitWorktreeBootstrapStatus>; subscribers: Set<() => boolean> };
const probes = new Map<string, BootstrapProbe>();
const lifecycleVersions = new Map<string, number>();
let nextLifecycleVersion = 0;
const watchers = new Map<string, { cancelled: boolean; lifecycleVersion: number }>();

const getKey = (directory: string): string => normalizePath(directory);
const getWaiterKey = (key: string, target: WorktreeBootstrapTarget): string => `${key}\n${target}`;

const bootstrapListeners = new Set<() => void>();

const notifyBootstrapListeners = (): void => {
  for (const listener of bootstrapListeners) {
    listener();
  }
};

export const subscribeWorktreeBootstrapState = (listener: () => void): (() => void) => {
  bootstrapListeners.add(listener);
  return () => {
    bootstrapListeners.delete(listener);
  };
};

const startLifecycle = (key: string): void => {
  probes.delete(key);
  const watcher = watchers.get(key);
  if (watcher) {
    watcher.cancelled = true;
    watchers.delete(key);
  }

  waiters.delete(getWaiterKey(key, 'git-ready'));
  waiters.delete(getWaiterKey(key, 'setup-ready'));

  const version = ++nextLifecycleVersion;
  lifecycleVersions.set(key, version);
};

subscribeRuntimeEndpointChanged(() => {
  for (const watcher of watchers.values()) watcher.cancelled = true;
  watchers.clear();
  waiters.clear();
  probes.clear();
  lifecycleVersions.clear();
  state.clear();
  notifyBootstrapListeners();
});

const isCurrentLifecycle = (key: string, version: number): boolean => lifecycleVersions.get(key) === version;

const phaseRank = (phase: GitWorktreeBootstrapStatus['phase']): number => {
  switch (phase) {
    case 'setup-ready':
      return 2;
    case 'git-ready':
      return 1;
    case 'directory-created':
    default:
      return 0;
  }
};

const isWithinCheckoutDeadline = (key: string, startedAt: number, checkoutTimeoutMs: number): boolean =>
  phaseRank(state.get(key)?.phase) >= phaseRank('git-ready') || Date.now() - startedAt < checkoutTimeoutMs;

const storePolledState = (
  key: string,
  next: WorktreeBootstrapState,
  lifecycleVersion: number,
): WorktreeBootstrapState | null => {
  if (!isCurrentLifecycle(key, lifecycleVersion)) {
    return null;
  }

  const current = state.get(key);
  // A waiter and a watcher may poll concurrently. A late pending/ready
  // response must not erase the failure that settled this attempt.
  if (current?.status === 'failed' || current?.status === 'ready') return current;
  const wouldRegressPendingPhase = current?.status === 'pending'
    && next.status === 'pending'
    && phaseRank(next.phase) < phaseRank(current.phase);

  if (wouldRegressPendingPhase) {
    return current;
  }

  state.set(key, next);
  notifyBootstrapListeners();
  if (next.status === 'failed') reportFailure(next);
  return next;
};

const getGitWorktreeBootstrapStatus = async (directory: string): Promise<GitWorktreeBootstrapStatus> => {
  const runtimeGit = getRegisteredRuntimeAPIs()?.git;
  if (runtimeGit?.worktree?.bootstrapStatus) {
    return runtimeGit.worktree.bootstrapStatus(directory);
  }
  if (runtimeGit?.getGitWorktreeBootstrapStatus) {
    return runtimeGit.getGitWorktreeBootstrapStatus(directory);
  }
  return gitWorktrees.getGitWorktreeBootstrapStatus(directory);
};

export const markWorktreeBootstrapPending = (directory: string): void => {
  const key = getKey(directory);
  if (!key) {
    return;
  }
  startLifecycle(key);
  state.set(key, {
    status: 'pending',
    phase: 'directory-created',
    error: null,
    updatedAt: Date.now(),
  });
  notifyBootstrapListeners();
};

export const clearWorktreeBootstrapState = (directory: string): void => {
  const key = getKey(directory);
  if (!key) {
    return;
  }
  startLifecycle(key);
  state.delete(key);
  lifecycleVersions.delete(key);
  notifyBootstrapListeners();
};

export const setWorktreeBootstrapState = (directory: string, next: WorktreeBootstrapState): void => {
  const key = getKey(directory);
  if (!key) {
    return;
  }
  startLifecycle(key);
  state.set(key, next);
  notifyBootstrapListeners();
  if (next.status === 'failed') reportFailure(next);
};

export const getWorktreeBootstrapState = (directory: string): WorktreeBootstrapState | null => {
  const key = getKey(directory);
  if (!key) {
    return null;
  }
  return state.get(key) ?? null;
};

const t = (key: I18nKey, params?: I18nParams): string => {
  const dictionary = useI18nStore.getState().dictionary;
  return formatMessage(dictionary, key, params);
};

const createFailedStatus = (error: string): GitWorktreeBootstrapStatus => ({
  status: 'failed',
  error,
  updatedAt: Date.now(),
});

const bootstrapFailureDescription = (status: GitWorktreeBootstrapStatus): string => {
  switch (status.errorCode) {
    case 'AUTHENTICATION_REQUIRED':
      return t('worktree.bootstrap.toast.authorizationRequired');
    case 'GIT_LFS_CLIENT_MISSING':
      return t('worktree.bootstrap.toast.lfsClientMissing');
    case 'INVALID_REQUEST':
      return t('worktree.bootstrap.toast.invalidConfiguration');
    case 'CHECKOUT_TOO_LARGE':
      return t('worktree.bootstrap.toast.repositoryTooManyFiles');
    case 'BRANCH_NAME_CONFLICT':
      return t('worktree.bootstrap.toast.branchNameConflict');
    case 'SUBMODULE_SOURCE_LOCAL':
      return t('worktree.bootstrap.toast.submoduleSourceLocal');
    case 'LFS_SOURCE_LOCAL':
      return t('worktree.bootstrap.toast.lfsSourceLocal');
    case 'CANCELLED':
      return t('worktree.bootstrap.toast.cancelled');
    case 'TIMEOUT':
      return t('worktree.bootstrap.toast.timeoutDescription');
    case 'TRANSPORT_FAILED':
      return t('worktree.bootstrap.toast.transportFailed');
    default:
      return status.error || t('worktree.bootstrap.toast.failedDescription');
  }
};

function reportFailure(status: GitWorktreeBootstrapStatus): void {
  toast.error(t('worktree.bootstrap.toast.failed'), { description: bootstrapFailureDescription(status) });
}

// On reload no local creation watcher exists. Probe known checkouts only;
// a read failure is not itself proof that setup failed.
export const adoptFailedWorktreeBootstrap = async (directory: string, isCurrent: () => boolean): Promise<boolean> => {
  const key = getKey(directory);
  if (!key || !isCurrent()) return false;
  const known = state.get(key);
  if (known) return known.status === 'failed';
  const sameRuntime = captureRuntimeInstance();
  const probe = probes.get(key) ?? { read: getGitWorktreeBootstrapStatus(directory), subscribers: new Set<() => boolean>() };
  probes.set(key, probe);
  probe.subscribers.add(isCurrent);
  const result = await probe.read.catch(() => null);
  if (probes.get(key) === probe) {
    probes.delete(key);
    if (result && sameRuntime() && Array.from(probe.subscribers).some((active) => active())) {
      if (result.status === 'failed') setWorktreeBootstrapState(key, result);
      if (result.status === 'pending') {
        setWorktreeBootstrapState(key, result);
        startWorktreeBootstrapWatcher(key);
      }
    }
  }
  return isCurrent() && sameRuntime() && state.get(key)?.status === 'failed';
};

const markBootstrapFailed = (
  directory: string,
  error: string,
  onFailed?: WorktreeBootstrapFailureHandler,
): GitWorktreeBootstrapStatus => {
  const failed = createFailedStatus(error);
  setWorktreeBootstrapState(directory, failed);
  onFailed?.(failed);
  return failed;
};

const hasReachedTarget = (status: GitWorktreeBootstrapStatus, target: WorktreeBootstrapTarget): boolean => {
  if (status.status === 'ready') return true;
  if (target === 'git-ready' && (status.phase === 'git-ready' || status.phase === 'setup-ready')) return true;
  return false;
};

const readPendingBootstrap = async (directory: string, key: string): Promise<WorktreeBootstrapState> => {
  const known = state.get(key);
  if (known && known.status !== 'pending') return known;
  try {
    return await getGitWorktreeBootstrapStatus(directory);
  } catch (error) {
    return createFailedStatus(error instanceof Error ? error.message : String(error));
  }
};

const pollWorktreeBootstrapUntilSettled = async (
  directory: string,
  key: string,
  lifecycleVersion: number,
  target: WorktreeBootstrapTarget,
): Promise<void> => {
  const startedAt = Date.now();

  while (isCurrentLifecycle(key, lifecycleVersion) && isWithinCheckoutDeadline(key, startedAt, CHECKOUT_TIMEOUT_MS)) {
    const result = await readPendingBootstrap(directory, key);
    const current = storePolledState(key, result, lifecycleVersion);
    if (!current) {
      throw new Error('Worktree bootstrap wait was cancelled');
    }

    if (hasReachedTarget(current, target)) {
      return;
    }

    if (current.status === 'failed') {
      throw new Error(bootstrapFailureDescription(current));
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  if (!isCurrentLifecycle(key, lifecycleVersion)) throw new Error('Worktree bootstrap wait was cancelled');
  const failed = markBootstrapFailed(directory, t('worktree.bootstrap.toast.timeoutDescription'));
  throw new Error(failed.error || 'Timed out waiting for worktree bootstrap');
};

const pollWorktreeBootstrapInBackground = async (
  directory: string,
  key: string,
  watcher: { cancelled: boolean; lifecycleVersion: number },
  checkoutTimeoutMs: number,
  pollIntervalMs: number,
  onFailed?: WorktreeBootstrapFailureHandler,
  onReady?: WorktreeBootstrapReadyHandler,
): Promise<void> => {
  const startedAt = Date.now();

  while (!watcher.cancelled && isWithinCheckoutDeadline(key, startedAt, checkoutTimeoutMs)) {
    const result = await readPendingBootstrap(directory, key);
    if (watcher.cancelled) {
      return;
    }
    const current = storePolledState(key, result, watcher.lifecycleVersion);
    if (!current) {
      return;
    }

    if (current.status === 'ready') {
      onReady?.(current);
      return;
    }

    if (current.status === 'failed') {
      onFailed?.(current);
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  if (!watcher.cancelled) {
    markBootstrapFailed(directory, t('worktree.bootstrap.toast.timeoutDescription'), onFailed);
  }
};

export const startWorktreeBootstrapWatcher = (
  directory: string,
  options?: {
    checkoutTimeoutMs?: number;
    pollIntervalMs?: number;
    onFailed?: WorktreeBootstrapFailureHandler;
    onReady?: WorktreeBootstrapReadyHandler;
  },
): void => {
  const key = getKey(directory);
  if (!key) {
    return;
  }

  const current = state.get(key);
  if (current?.status !== 'pending') {
    return;
  }

  if (watchers.has(key)) {
    return;
  }

  const watcher = {
    cancelled: false,
    lifecycleVersion: lifecycleVersions.get(key) ?? 0,
  };
  void pollWorktreeBootstrapInBackground(
    directory,
    key,
    watcher,
    options?.checkoutTimeoutMs ?? CHECKOUT_TIMEOUT_MS,
    options?.pollIntervalMs ?? POLL_INTERVAL_MS,
    options?.onFailed,
    options?.onReady,
  ).catch((error) => {
    if (watcher.cancelled) {
      return;
    }
    markBootstrapFailed(
      directory,
      error instanceof Error ? error.message : String(error),
      options?.onFailed,
    );
  }).finally(() => {
    if (watchers.get(key) === watcher) {
      watchers.delete(key);
    }
  });
  watchers.set(key, watcher);
};

const waitForWorktreePhase = async (
  directory: string,
  target: WorktreeBootstrapTarget,
): Promise<void> => {
  const key = getKey(directory);
  if (!key) {
    return;
  }

  const current = state.get(key);
  if (!current) {
    return;
  }

  if (hasReachedTarget(current, target)) {
    return;
  }
  if (current?.status === 'failed') {
    throw new Error(bootstrapFailureDescription(current));
  }

  const waiterKey = getWaiterKey(key, target);
  const existing = waiters.get(waiterKey);
  if (existing) {
    return existing;
  }

  const lifecycleVersion = lifecycleVersions.get(key) ?? 0;
  const pending = pollWorktreeBootstrapUntilSettled(directory, key, lifecycleVersion, target).finally(() => {
    if (waiters.get(waiterKey) === pending) {
      waiters.delete(waiterKey);
    }
  });
  waiters.set(waiterKey, pending);
  return pending;
};

export const waitForWorktreeGitReady = (directory: string): Promise<void> =>
  waitForWorktreePhase(directory, 'git-ready');

export const waitForWorktreeBootstrap = (directory: string): Promise<void> =>
  waitForWorktreePhase(directory, 'setup-ready');
