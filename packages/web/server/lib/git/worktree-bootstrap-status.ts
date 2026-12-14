import { DIRECTORY_UNREACHABLE } from '../directory-reachability/index.js';
import { errorField, hasErrorFields, runGitCommand } from './git-exec.js';
import { toCanonicalRepositoryDirectoryKey } from './mutation-queue.js';
import { createWorktreeBootstrapState, directoryIsGone, forgetMissingWorktreeFailure, hasActiveWorktreeBootstrap, isReclaimableFailure, isRolledBackAttemptFailure, WORKTREE_BOOTSTRAP_FAILED, WORKTREE_BOOTSTRAP_PENDING, WORKTREE_BOOTSTRAP_PHASE_DIRECTORY_CREATED, WORKTREE_BOOTSTRAP_PHASE_GIT_READY, WORKTREE_BOOTSTRAP_PHASE_SETUP_READY, WORKTREE_BOOTSTRAP_READY, WORKTREE_BOOTSTRAP_RECOVERY_ERROR, worktreeBootstrapState } from './worktree-bootstrap-state.js';
import { knownWorktreeBootstrapFailureCode } from './worktree-bootstrap-storage.js';
import type { BootstrapOptions, BootstrapStore, WorktreeBootstrapState, WorktreeRemovalInput } from './service-contracts.js';

export const bootstrapFailureCode = <Failure>(error: Failure, pathLengthFailure: boolean) => {
  if (hasErrorFields(error) && error.hydration) return error.code;
  if (pathLengthFailure) return 'PATH_LENGTH_LIMIT';
  if (errorField(error, 'reason') === 'needs-attention' || errorField(error, 'code') === 'AUTHENTICATION_REQUIRED') return 'AUTHENTICATION_REQUIRED';
  return knownWorktreeBootstrapFailureCode(errorField(error, 'code')) ?? 'UNKNOWN';
};

export const inspectWorktreeBootstrapRecovery = async (directory: string) => {
  const attached = await runGitCommand(directory, ['rev-parse', '--is-inside-work-tree']);
  if (!attached.success || String(attached.stdout || '').trim() !== 'true') {
    return createWorktreeBootstrapState(
      WORKTREE_BOOTSTRAP_FAILED,
      WORKTREE_BOOTSTRAP_PHASE_DIRECTORY_CREATED,
      WORKTREE_BOOTSTRAP_RECOVERY_ERROR,
      undefined,
      'OUTCOME_UNKNOWN',
    );
  }
  const head = await runGitCommand(directory, ['rev-parse', '--verify', 'HEAD']);
  const indexMatchesHead = await runGitCommand(directory, ['diff', '--cached', '--quiet', 'HEAD', '--']);
  const deleted = await runGitCommand(directory, ['ls-files', '--deleted', '-z']);
  const checkoutPopulated = head.success && String(head.stdout || '').trim()
    && indexMatchesHead.success && deleted.success && !String(deleted.stdout || '');
  return createWorktreeBootstrapState(
    WORKTREE_BOOTSTRAP_FAILED,
    checkoutPopulated ? WORKTREE_BOOTSTRAP_PHASE_GIT_READY : WORKTREE_BOOTSTRAP_PHASE_DIRECTORY_CREATED,
    WORKTREE_BOOTSTRAP_RECOVERY_ERROR,
    undefined,
    'OUTCOME_UNKNOWN',
  );
};

const notBootstrappedHere = () => createWorktreeBootstrapState(
  WORKTREE_BOOTSTRAP_READY,
  WORKTREE_BOOTSTRAP_PHASE_SETUP_READY,
);

const adoptPersistedBootstrapState = async (key: string, persisted: WorktreeBootstrapState, bootstrapStore: BootstrapStore) => {
  const current = worktreeBootstrapState.get(key);
  if (persisted.status === WORKTREE_BOOTSTRAP_FAILED && isRolledBackAttemptFailure(current)) {
    return current ?? persisted;
  }
  const active = persisted.status === WORKTREE_BOOTSTRAP_PENDING && await hasActiveWorktreeBootstrap(key);
  const latest = worktreeBootstrapState.get(key);
  if (latest && latest !== current) return latest;
  if (persisted.status !== WORKTREE_BOOTSTRAP_PENDING || active) {
    worktreeBootstrapState.set(key, persisted);
    if (persisted.status === WORKTREE_BOOTSTRAP_FAILED && !await hasActiveWorktreeBootstrap(key)
      && await forgetMissingWorktreeFailure(key, bootstrapStore)) {
      return worktreeBootstrapState.get(key) ?? notBootstrappedHere();
    }
    return persisted;
  }
  const blocker = await inspectWorktreeBootstrapRecovery(key);
  const afterInspection = worktreeBootstrapState.get(key);
  if (afterInspection && afterInspection !== current) return afterInspection;
  worktreeBootstrapState.set(key, blocker);
  await bootstrapStore.write(key, blocker);
  return blocker;
};

export async function getWorktreeBootstrapStatus(directory: string, { bootstrapStore }: BootstrapOptions = {}) {
  const key = await toCanonicalRepositoryDirectoryKey(directory);
  if (!key) {
    throw new Error('Worktree directory is required');
  }

  if (bootstrapStore) {
    const beforeRead = worktreeBootstrapState.get(key);
    try {
      const persisted = await bootstrapStore.read(key);
      const latest = worktreeBootstrapState.get(key);
      if (latest && latest !== beforeRead) return latest;
      if (latest?.status === WORKTREE_BOOTSTRAP_FAILED && persisted?.status === WORKTREE_BOOTSTRAP_PENDING
        && latest.updatedAt >= persisted.updatedAt) return latest;
      if (!persisted) {
        if (isReclaimableFailure(worktreeBootstrapState.get(key)) && !await hasActiveWorktreeBootstrap(key)) {
          await forgetMissingWorktreeFailure(key, bootstrapStore);
        }
        return worktreeBootstrapState.get(key) ?? notBootstrappedHere();
      }
      return await adoptPersistedBootstrapState(key, persisted, bootstrapStore);
    } catch {
      const current = worktreeBootstrapState.get(key);
      if (current?.status === WORKTREE_BOOTSTRAP_FAILED) return current;
      const blocker = await inspectWorktreeBootstrapRecovery(key);
      worktreeBootstrapState.set(key, blocker);
      return blocker;
    }
  }
  if (isReclaimableFailure(worktreeBootstrapState.get(key)) && !await hasActiveWorktreeBootstrap(key)) {
    await forgetMissingWorktreeFailure(key);
  }
  return worktreeBootstrapState.get(key) ?? notBootstrappedHere();
}

const worktreeBootstrapGateLoads = new Map<string, Promise<void>>();

export async function getWorktreeBootstrapGateStatus(directory: string, { bootstrapStore }: BootstrapOptions = {}) {
  const key = await toCanonicalRepositoryDirectoryKey(directory);
  if (!key) {
    throw new Error('Worktree directory is required');
  }
  if (bootstrapStore && !worktreeBootstrapState.has(key)) {
    let load = worktreeBootstrapGateLoads.get(key);
    if (!load) {
      load = (async () => {
        try {
          const persisted = await bootstrapStore.read(key);
          if (persisted && !worktreeBootstrapState.has(key)) {
            await adoptPersistedBootstrapState(key, persisted, bootstrapStore);
          }
        } catch (error) {
          if (errorField(error, 'code') === DIRECTORY_UNREACHABLE) worktreeBootstrapGateLoads.delete(key);
          console.warn(`[git] Could not read the saved setup state of ${key}:`, errorField(error, 'message') ?? error);
        }
      })();
      worktreeBootstrapGateLoads.set(key, load);
    }
    await load;
  }
  const current = worktreeBootstrapState.get(key);
  if (isReclaimableFailure(current) && !await hasActiveWorktreeBootstrap(key)
    && await directoryIsGone(key)) {
    try {
      await forgetMissingWorktreeFailure(key, bootstrapStore);
    } catch {
      void 0;
    }
    return worktreeBootstrapState.get(key) ?? notBootstrappedHere();
  }
  return current ?? notBootstrappedHere();
}

export async function completeWorktreeCheckoutHydration(directory: string, { bootstrapStore, disposeInstance }: BootstrapOptions & Pick<WorktreeRemovalInput, 'disposeInstance'> = {}) {
  const key = await toCanonicalRepositoryDirectoryKey(directory);
  if (!key) throw new Error('Worktree directory is required');
  const recorded = bootstrapStore ? await bootstrapStore.read(key) : worktreeBootstrapState.get(key);
  if (recorded?.status === WORKTREE_BOOTSTRAP_FAILED && recorded.hydration) {
    await disposeWorktreeInstanceBestEffort(disposeInstance, directory);
  }
  if (bootstrapStore) {
    const completed = await bootstrapStore.completeHydration(key);
    if (completed) worktreeBootstrapState.set(key, completed);
    return completed;
  }
  const current = worktreeBootstrapState.get(key);
  if (current?.status !== WORKTREE_BOOTSTRAP_FAILED || !current.hydration
    || ['succeeded', 'not-needed'].some((status) => status === errorField(current.hydration, 'status'))) return null;
  const completed = createWorktreeBootstrapState(
    WORKTREE_BOOTSTRAP_READY,
    WORKTREE_BOOTSTRAP_PHASE_SETUP_READY,
  );
  worktreeBootstrapState.set(key, completed);
  return completed;
}

export const disposeWorktreeInstanceBestEffort = async (disposeInstance: WorktreeRemovalInput['disposeInstance'], worktreeDirectory: string) => {
  if (!disposeInstance) {
    return;
  }
  try {
    await disposeInstance(worktreeDirectory);
  } catch (error) {
    console.warn(
      `Failed to dispose the OpenCode instance for worktree ${worktreeDirectory}:`,
      error instanceof Error ? error.message : String(error)
    );
  }
};

