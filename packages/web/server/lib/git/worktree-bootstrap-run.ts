import fs from 'fs';
import path from 'path';
import type { BootstrapStore, UpstreamConfiguration, WorktreeBootstrapTask, WorktreeCandidate, WorktreeProjectContext } from './service-contracts.js';
import { bootstrapFailureCode, disposeWorktreeInstanceBestEffort } from './worktree-bootstrap-status.js';
import { ensureRemoteWithUrl } from './remote-provisioning-instance.js';
import { errorField, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { formatWorktreePopulateError, isFilenameTooLongError, populateWorktreeWithLockRecovery } from './worktree-populate.js';
import { isBootstrapPersistenceFailure, releaseRolledBackAttemptFailure, setWorktreeBootstrapState, trackWorktreeBootstrapTask, WORKTREE_BOOTSTRAP_FAILED, WORKTREE_BOOTSTRAP_PENDING, WORKTREE_BOOTSTRAP_PHASE_DIRECTORY_CREATED, WORKTREE_BOOTSTRAP_PHASE_GIT_READY, WORKTREE_BOOTSTRAP_PHASE_SETUP_READY, WORKTREE_BOOTSTRAP_READY, worktreeBootstrapState, worktreeSetupCancellations } from './worktree-bootstrap-state.js';
import { isInsideOrSameDirectory, withGitRepositoryMutationQueue } from './repository-context.js';
import { normalizeUpstreamTarget } from './branch-support.js';
import { runWorktreeStartScripts } from './worktree-start-command.js';
import { toCanonicalRepositoryDirectoryKey, toRepositoryDirectoryKey } from './mutation-queue.js';
import { worktreeBootstrapFailureMessage } from './worktree-bootstrap-storage.js';

const fsp = fs.promises;

const isAttachedGitWorktreeDirectory = async (directory: string) => {
  try {
    const result = await runGitCommand(directory, ['rev-parse', '--is-inside-work-tree']);
    return result.success && String(result.stdout || '').trim() === 'true';
  } catch {
    return false;
  }
};

export const cleanupFailedFastWorktreeCreate = async (context: WorktreeProjectContext, candidate: WorktreeCandidate, bootstrapStore?: BootstrapStore) => {
  const candidateDirectory = path.resolve(candidate.directory);
  const worktreeRoot = path.resolve(context.worktreeRoot);
  const isInsideWorktreeRoot = isInsideOrSameDirectory(worktreeRoot, candidateDirectory) && candidateDirectory !== worktreeRoot;
  const isAttached = await isAttachedGitWorktreeDirectory(candidateDirectory);

  if (!isInsideWorktreeRoot || isAttached) {
    return;
  }

  const key = await toCanonicalRepositoryDirectoryKey(candidateDirectory);
  let directoryGone = false;
  try {
    const entries = await fsp.readdir(candidateDirectory);
    if (entries.length === 0) {
      await fsp.rmdir(candidateDirectory);
      directoryGone = true;
    }
  } catch (error) {
    if (errorField(error, 'code') === 'ENOENT') {
      directoryGone = true;
    } else if (!['ENOTEMPTY', 'EEXIST'].some((code) => code === errorField(error, 'code'))) {
      console.warn('Failed to clean up empty worktree directory after creation failure:', error instanceof Error ? error.message : String(error));
    }
  }
  if (!directoryGone) return;
  await releaseRolledBackAttemptFailure(key, bootstrapStore).catch((error) => {
    console.warn('Failed to release the bootstrap record of a rolled-back worktree:', error instanceof Error ? error.message : String(error));
  });
};

const queueWorktreeBootstrap = (args: WorktreeBootstrapTask) => {
  const {
    directory,
    projectDirectory,
    primaryWorktree,
    localBranch,
    setUpstream,
    upstreamRemote,
    upstreamBranch,
    ensureRemoteName,
    ensureRemoteUrl,
    startCommand,
    contributorFork,
    hydrateCheckout,
    checkoutRemoteName,
    bootstrapStore,
    populated,
    resumed,
    disposeInstance,
  } = args;

  const setupKey = toRepositoryDirectoryKey(directory);

  const setupCancellation = new AbortController();

  worktreeSetupCancellations.set(setupKey, setupCancellation);

  const task = new Promise<void>((resolve) => setTimeout(resolve, 0))
    .then(async () => {
      if (!populated) await populateWorktreeWithLockRecovery(directory);
      const hydration = hydrateCheckout ? await hydrateCheckout({
        directory,
        parentRemoteName: checkoutRemoteName,
      }) : null;
      if (hydrateCheckout && !hydration) {
        throw new Error('Worktree checkout hydration returned no result');
      }
      if (hydration && !['succeeded', 'not-needed'].includes(hydration.status)) {
        const itemError = [...hydration.submodules, ...hydration.lfs]
          .find((item) => item.status === hydration.status)?.error;
        throw Object.assign(new Error(itemError?.message || 'Worktree checkout hydration did not complete'), {
          code: itemError?.code || 'TRANSPORT_FAILED', hydration,
        });
      }
      if (setUpstream) {
        await applyUpstreamConfiguration({
          primaryWorktree,
          worktreeDirectory: directory,
          localBranch,
          setUpstream,
          upstreamRemote,
          upstreamBranch,
          ensureRemoteName,
          ensureRemoteUrl,
        }).catch((error) => {
          console.warn('Worktree upstream configuration failed:', error instanceof Error ? error.message : String(error));
          throw Object.assign(new Error('Worktree upstream configuration failed'), { code: 'UPSTREAM_CONFIGURATION_FAILED' });
        });
      }
      if (resumed) await disposeWorktreeInstanceBestEffort(disposeInstance, directory);
      await setWorktreeBootstrapState(
        directory,
        WORKTREE_BOOTSTRAP_PENDING,
        WORKTREE_BOOTSTRAP_PHASE_GIT_READY,
        null,
        undefined,
        undefined,
        bootstrapStore,
      );
      if (!contributorFork) {
        await runWorktreeStartScripts(directory, projectDirectory, startCommand, setupCancellation.signal).catch((error) => {
          console.warn('Worktree start script task failed:', error instanceof Error ? error.message : String(error));
        });
      }
      await setWorktreeBootstrapState(
        directory,
        WORKTREE_BOOTSTRAP_READY,
        WORKTREE_BOOTSTRAP_PHASE_SETUP_READY,
        null,
        undefined,
        undefined,
        bootstrapStore,
      );
    })
    .catch(async <Failure>(error: Failure) => {
      const recordedPhase = worktreeBootstrapState.get(await toCanonicalRepositoryDirectoryKey(directory))?.phase;
      const hydration = errorField(error, 'hydration');
      const pathLengthFailure = !hydration
        && isFilenameTooLongError(error instanceof Error ? error.message : error);
      const failureCode = bootstrapFailureCode(error, pathLengthFailure);
      const publicMessage = hydration
        ? error instanceof Error ? error.message : 'Worktree checkout hydration did not complete'
        : pathLengthFailure
          ? formatWorktreePopulateError(error instanceof Error ? error.message : error)
          : worktreeBootstrapFailureMessage(failureCode)
          ?? 'Worktree bootstrap failed. Inspect the checkout and repair it before use.';
      try {
        await setWorktreeBootstrapState(
          directory,
          WORKTREE_BOOTSTRAP_FAILED,
          recordedPhase === WORKTREE_BOOTSTRAP_PHASE_GIT_READY
            ? WORKTREE_BOOTSTRAP_PHASE_GIT_READY
            : WORKTREE_BOOTSTRAP_PHASE_DIRECTORY_CREATED,
          publicMessage,
          hydration,
          failureCode,
          bootstrapStore,
        );
      } catch (persistenceError) {
        console.error('Failed to persist the worktree bootstrap failure state; the checkout may read as bootstrapping after a restart:', persistenceError);
      }
      console.warn('Worktree bootstrap task failed:', error instanceof Error ? error.message : String(error));
    });

  const forgetCancellation = () => worktreeSetupCancellations.delete(setupKey);

  void task.then(forgetCancellation, forgetCancellation);

  trackWorktreeBootstrapTask(directory, task);
};

export const startWorktreeBootstrap = async (task: WorktreeBootstrapTask) => {
  let bootstrapStatus;
  try {
    bootstrapStatus = await setWorktreeBootstrapState(
      task.directory,
      WORKTREE_BOOTSTRAP_PENDING,
      WORKTREE_BOOTSTRAP_PHASE_DIRECTORY_CREATED,
      null,
      undefined,
      undefined,
      task.bootstrapStore,
    );
  } catch (error) {
    if (!isBootstrapPersistenceFailure(error)) throw error;
    bootstrapStatus = error.bootstrapStatus;
  }
  if (bootstrapStatus === null) throw new TypeError('Missing worktree bootstrap state');
  if (bootstrapStatus.status === WORKTREE_BOOTSTRAP_PENDING) queueWorktreeBootstrap(task);
  return bootstrapStatus;
};

const applyUpstreamConfiguration = async (args: UpstreamConfiguration) => {
  const {
    primaryWorktree,
    worktreeDirectory,
    localBranch,
    setUpstream,
    upstreamRemote,
    upstreamBranch,
    ensureRemoteName,
    ensureRemoteUrl,
  } = args;

  if (!setUpstream) {
    return;
  }

  if (ensureRemoteName && ensureRemoteUrl) {
    await ensureRemoteWithUrl(primaryWorktree, ensureRemoteName, ensureRemoteUrl);
  }

  const upstream = normalizeUpstreamTarget(upstreamRemote, upstreamBranch);
  if (!upstream || !localBranch) {
    return;
  }

  const upstreamMissing = () => {
    throw Object.assign(
      new Error(`Worktree upstream configuration failed: refs/remotes/${upstream.remote}/${upstream.branch} is missing`),
      { code: 'UPSTREAM_CONFIGURATION_FAILED' },
    );
  };
  const upstreamRef = await runGitCommand(
    primaryWorktree,
    ['show-ref', '--verify', '--quiet', `refs/remotes/${upstream.remote}/${upstream.branch}`]
  );
  if (!upstreamRef.success) {
    upstreamMissing();
  }

  await withGitRepositoryMutationQueue(primaryWorktree, async () => {
    const stillThere = await runGitCommand(
      primaryWorktree,
      ['show-ref', '--verify', '--quiet', `refs/remotes/${upstream.remote}/${upstream.branch}`]
    );
    if (!stillThere.success) {
      upstreamMissing();
    }
    await runGitCommandOrThrow(
      worktreeDirectory,
      ['branch', `--set-upstream-to=${upstream.full}`, localBranch],
      `Failed to set upstream to ${upstream.full}`
    );
  });
};