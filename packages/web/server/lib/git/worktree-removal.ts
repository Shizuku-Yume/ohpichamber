import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { canonicalPath, normalizeDirectoryPath, toCanonicalRepositoryDirectoryKey, toRepositoryDirectoryKey } from './mutation-queue.js';
import { errorField, gitMutationTimeoutMs, hasErrorFields, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { isInsideOrSameDirectory, toGitPath, withGitRepositoryMutationQueue } from './repository-context.js';
import { WORKTREE_BOOTSTRAP_FAILED, cancelWorktreeSetup, clearWorktreeBootstrapState, waitForActiveWorktreeBootstrap, worktreeBootstrapState } from './worktree-bootstrap-state.js';
import { listWorktreeEntries, worktreeRegistry } from './worktree-registry-server.js';
import { directoryReachability } from '../directory-reachability/index.js';
import { checkPathExists } from './path-exists.js';
import { resolveWorktreeProjectContext } from './worktree-project.js';
import { isBranchKeptOnWorktreeRemoval } from './worktree-naming.js';
import { readWorktreeCreatedByCommand, removeCreateCommandLink, runWorktreeStartCommand, shownCommandFailure } from './worktree-start-command.js';
import { disposeWorktreeInstanceBestEffort } from './worktree-bootstrap-status.js';
import { publishWorktreeTopologyChange } from './worktree-topology.js';
import { getFileIdentity } from './worktree-populate.js';
import { cleanBranchName } from './existing-branch-refs.js';
import type { BootstrapOptions, WorktreeLeaseControl, WorktreeRemovalInput } from './service-contracts.js';

const fsp = fs.promises;

const wait = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

export const findRegisteredWorktree = async (primaryWorktree: string, targetCanonical: string) => {
  const entries = await listWorktreeEntries(primaryWorktree);
  const registered = await Promise.all(entries.map(async (entry) => (entry?.worktree ? canonicalPath(entry.worktree) : null)));
  return entries[registered.indexOf(targetCanonical)] ?? null;
};

const worktreeRemovalsInProgress = new Set<{ root: string; settled: Promise<void> }>();

const canonicalPathOfExistingAncestor = async (input: string) => {
  const absolutePath = path.resolve(input);
  for (let current = absolutePath; ; current = path.dirname(current)) {
    const realPath = await fsp.realpath(current).catch(() => null);
    if (realPath !== null || path.dirname(current) === current) {
      const normalized = path.normalize(path.join(realPath ?? current, path.relative(current, absolutePath)));
      return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    }
  }
};

const trackWorktreeRemoval = (canonicalDirectory: string) => {
  let settle: (() => void) | undefined;
  const removal = { root: canonicalDirectory, settled: new Promise<void>((resolve) => { settle = resolve; }) };
  worktreeRemovalsInProgress.add(removal);
  return () => {
    worktreeRemovalsInProgress.delete(removal);
    settle?.();
  };
};

export async function waitForWorktreeRemoval(directory: string) {
  if (worktreeRemovalsInProgress.size === 0) return;
  const key = toRepositoryDirectoryKey(directory);
  if (!key) return;
  const target = await canonicalPathOfExistingAncestor(key);
  const pending = [...worktreeRemovalsInProgress]
    .filter((removal) => isInsideOrSameDirectory(removal.root, target))
    .map((removal) => removal.settled);
  await Promise.all(pending);
}

const WORKTREE_BUSY_RETRY_DELAYS_MS = [250, 500, 1000, 2000];

export const WORKTREE_BUSY_MESSAGE = 'The worktree folder is still in use by another process (a running session, terminal or editor). Stop it and try again.';

const isWorktreeBusyError = <Text>(text: Text) => process.platform === 'win32'
  && /Permission denied|EBUSY|EPERM|resource busy|being used by another process/i.test(String(text || ''));

const removeBusyDirectory = async (targetDirectory: string) => {
  try {
    await fsp.rm(targetDirectory, { recursive: true, force: true, maxRetries: WORKTREE_BUSY_RETRY_DELAYS_MS.length, retryDelay: WORKTREE_BUSY_RETRY_DELAYS_MS[0] });
  } catch (error) {
    if (isWorktreeBusyError(errorField(error, 'code')) || isWorktreeBusyError(errorField(error, 'message'))) {
      throw new Error(WORKTREE_BUSY_MESSAGE);
    }
    throw error;
  }
};

const isSameFilesystemEntry = (current: fs.Stats | null, original: fs.Stats) => current?.dev === original.dev && current?.ino === original.ino;

const replaceWorktreeGitDirectoryLink = async (primaryWorktree: string, worktreePath: string) => {
  const gitEntry = path.join(worktreePath, '.git');
  const linkStat = await fsp.lstat(gitEntry).catch((error) => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
  if (!linkStat?.isSymbolicLink() || !(await fsp.stat(gitEntry)).isDirectory()) return null;

  const linkTarget = await fsp.readlink(gitEntry, { encoding: 'buffer' });
  const metadataDirectory = await fsp.realpath(gitEntry);
  const commonResult = await runGitCommandOrThrow(primaryWorktree, ['rev-parse', '--git-common-dir']);
  const commonDirectory = await canonicalPath(path.resolve(primaryWorktree, commonResult.stdout.trim()));
  const metadataRoot = await canonicalPath(path.join(commonDirectory, 'worktrees'));
  if (await canonicalPath(path.dirname(metadataDirectory)) !== metadataRoot) {
    throw new Error('Worktree .git symlink target is outside this repository\'s worktree metadata');
  }

  const commonDir = (await fsp.readFile(path.join(metadataDirectory, 'commondir'), 'utf8')).trim();
  if (!commonDir || await canonicalPath(path.resolve(metadataDirectory, commonDir)) !== commonDirectory) {
    throw new Error('Worktree .git symlink metadata has a different common directory');
  }

  const backlink = (await fsp.readFile(path.join(metadataDirectory, 'gitdir'), 'utf8')).trim();
  const backlinkPath = path.resolve(metadataDirectory, backlink);
  if (!backlink || path.basename(backlinkPath) !== '.git'
    || await canonicalPath(path.dirname(backlinkPath)) !== await canonicalPath(worktreePath)) {
    throw new Error('Worktree .git symlink metadata backlink does not name this worktree');
  }

  const worktreeStat = await fsp.stat(worktreePath);
  const metadataStat = await fsp.stat(metadataDirectory);
  const sameDirectoriesExist = async () => {
    const [currentWorktree, currentMetadata] = await Promise.all([
      fsp.stat(worktreePath).catch(() => null),
      fsp.stat(metadataDirectory).catch(() => null),
    ]);
    return currentWorktree?.isDirectory() && isSameFilesystemEntry(currentWorktree, worktreeStat)
      && currentMetadata?.isDirectory() && isSameFilesystemEntry(currentMetadata, metadataStat);
  };
  const restoreClaimedEntry = async (claimedEntry: string) => {
    const claimedStat = await fsp.lstat(claimedEntry);
    if (claimedStat.isSymbolicLink()) {
      const claimedTarget = await fsp.readlink(claimedEntry, { encoding: 'buffer' });
      await fsp.symlink(claimedTarget, gitEntry);
      const currentLink = await fsp.lstat(claimedEntry).catch(() => null);
      return currentLink?.isSymbolicLink() && isSameFilesystemEntry(currentLink, claimedStat)
        && (await fsp.readlink(claimedEntry, { encoding: 'buffer' })).equals(claimedTarget);
    }
    if (claimedStat.isFile()) {
      await fsp.link(claimedEntry, gitEntry);
      return true;
    }
    return false;
  };
  const contents = `gitdir: ${process.platform === 'win32' ? toGitPath(metadataDirectory) : metadataDirectory}\n`;
  const temporaryEntry = `${gitEntry}.ohpichamber-${randomUUID()}`;
  const claimedLinkEntry = `${gitEntry}.ohpichamber-${randomUUID()}`;
  let temporaryIdentity;
  let claimedLink = false;
  let releaseLinkClaim: boolean | undefined = false;
  try {
    await fsp.writeFile(temporaryEntry, contents, { flag: 'wx', mode: 0o600 });
    temporaryIdentity = await getFileIdentity(temporaryEntry);
    const currentLink = await fsp.lstat(gitEntry);
    if (!currentLink.isSymbolicLink() || !isSameFilesystemEntry(currentLink, linkStat)
      || !(await fsp.readlink(gitEntry, { encoding: 'buffer' })).equals(linkTarget)) {
      throw new Error('Worktree .git entry changed before removal');
    }
    await fsp.rename(gitEntry, claimedLinkEntry);
    claimedLink = true;
    const capturedLink = await fsp.lstat(claimedLinkEntry);
    if (!capturedLink.isSymbolicLink() || !isSameFilesystemEntry(capturedLink, linkStat)
      || !(await fsp.readlink(claimedLinkEntry, { encoding: 'buffer' })).equals(linkTarget)
      || !await sameDirectoriesExist()) {
      throw new Error('Worktree .git entry changed before removal');
    }
    await fsp.link(temporaryEntry, gitEntry);
    releaseLinkClaim = true;
  } catch (error) {
    if (claimedLink && await sameDirectoriesExist()) {
      try {
        releaseLinkClaim = await restoreClaimedEntry(claimedLinkEntry);
      } catch (restoreError) {
        if (errorField(restoreError, 'code') !== 'EEXIST') {
          console.warn('Failed to restore claimed worktree .git entry before removal:', restoreError);
        }
      }
    }
    throw error;
  } finally {
    if (claimedLink) {
      if (releaseLinkClaim) {
        await fsp.unlink(claimedLinkEntry).catch((error) => {
          if (error?.code !== 'ENOENT') {
            console.warn(`Failed to clean up worktree .git recovery entry: ${claimedLinkEntry}`, error);
          }
        });
      } else {
        console.warn(`Check worktree .git recovery entry: ${claimedLinkEntry}`);
      }
    }
    await fsp.rm(temporaryEntry, { force: true }).catch((error) => {
      console.warn('Failed to clean up temporary worktree gitdir file:', error);
    });
  }

  return async () => {
    const isTemporaryFile = async (entry: string) => {
      const stat = await fsp.lstat(entry).catch(() => null);
      return stat?.isFile() && await getFileIdentity(entry) === temporaryIdentity
        && await fsp.readFile(entry, 'utf8') === contents;
    };
    if (!await sameDirectoriesExist() || !await isTemporaryFile(gitEntry)) return;

    const claimedEntry = `${gitEntry}.ohpichamber-${randomUUID()}`;
    try {
      await fsp.rename(gitEntry, claimedEntry);
    } catch (error) {
      if (errorField(error, 'code') === 'ENOENT') return;
      throw error;
    }

    let releaseClaim: boolean | undefined = false;
    try {
      if (!await sameDirectoriesExist()) return;
      if (!await isTemporaryFile(claimedEntry)) {
        releaseClaim = await restoreClaimedEntry(claimedEntry);
        return;
      }
      try {
        await fsp.symlink(linkTarget, gitEntry, 'dir');
        releaseClaim = true;
      } catch (error) {
        if (errorField(error, 'code') === 'EEXIST') {
          releaseClaim = await isTemporaryFile(claimedEntry);
          return;
        }
        if (await sameDirectoriesExist()) {
          await fsp.link(claimedEntry, gitEntry);
          releaseClaim = true;
        }
        throw error;
      }
    } finally {
      if (releaseClaim) {
        await fsp.unlink(claimedEntry);
      } else {
        console.warn(`Check worktree .git recovery entry: ${claimedEntry}`);
      }
    }
  };
};

const removeGitWorktreeWhenFree = async (primaryWorktree: string, worktreePath: string, targetCanonical: string, releaseInstance: () => Promise<void>, overrideLock = false) => {
  const removeArgs = ['-c', 'core.longpaths=true', 'worktree', 'remove', '--force', ...(overrideLock ? ['--force'] : []), worktreePath];
  for (let attempt = 0; ; attempt += 1) {
    await directoryReachability.assertReachable(worktreePath);
    await worktreeRegistry.assertEnumerable(primaryWorktree);
    const result = await withGitRepositoryMutationQueue(primaryWorktree, () => runGitCommand(primaryWorktree, removeArgs, { timeoutMs: gitMutationTimeoutMs() }));
    if (result.success) return true;
    const busy = isWorktreeBusyError(result.message);
    if (!busy && result.exitCode === 128) {
      throw new Error(result.message || 'Failed to remove git worktree');
    }
    const stillRegistered = await (async () => {
      for (const entry of await listWorktreeEntries(primaryWorktree)) {
        if (entry?.worktree && await canonicalPath(entry.worktree) === targetCanonical) return true;
      }
      return false;
    })();
    if (!stillRegistered) {
      await releaseInstance();
      return false;
    }
    if (!busy) {
      throw new Error(result.message || 'Failed to remove git worktree');
    }
    const delay = WORKTREE_BUSY_RETRY_DELAYS_MS[attempt];
    if (delay === undefined) throw new Error(WORKTREE_BUSY_MESSAGE);
    await releaseInstance();
    await wait(delay);
  }
};

const WORKTREE_TEARDOWN_TIMEOUT_MS = 5 * 60 * 1000;

const WORKTREE_TEARDOWN_OUTPUT_MAX_CHARS = 2000;

const WORKTREE_TEARDOWN_FAILED = 'WORKTREE_TEARDOWN_FAILED';

const runWorktreeTeardown = async (worktreeDirectory: string, command: string | undefined, isContributorCheckout: WorktreeRemovalInput['isContributorCheckout']) => {
  if (!String(command || '').trim()) return;
  if (!(await checkPathExists(worktreeDirectory))) return;
  const bootstrap = worktreeBootstrapState.get(await toCanonicalRepositoryDirectoryKey(worktreeDirectory));
  if (bootstrap?.status === WORKTREE_BOOTSTRAP_FAILED) return;
  if (isContributorCheckout instanceof Function) {
    const contributor = await isContributorCheckout(worktreeDirectory).catch((error) => {
      throw Object.assign(new Error(`Could not tell whether this checkout holds a contributor's code, so no teardown command ran and the worktree was kept: ${error?.message || error}`), { code: WORKTREE_TEARDOWN_FAILED });
    });
    if (contributor) return;
  }
  const result = await runWorktreeStartCommand(worktreeDirectory, command, { timeoutMs: WORKTREE_TEARDOWN_TIMEOUT_MS });
  if (!result.success) {
    const shown = shownCommandFailure(result, WORKTREE_TEARDOWN_OUTPUT_MAX_CHARS);
    throw Object.assign(new Error(`Worktree teardown command failed, so the worktree was kept: ${shown}`), { code: WORKTREE_TEARDOWN_FAILED });
  }
};

export async function teardownWorktree(directory: string, input: WorktreeRemovalInput = {}) {
  const targetDirectory = input?.directory === undefined ? undefined : normalizeDirectoryPath(input.directory);
  if (!targetDirectory) throw new Error('Worktree directory is required');
  await directoryReachability.assertReachable(targetDirectory);
  const targetCanonical = await canonicalPath(targetDirectory);
  await waitForActiveWorktreeBootstrap(targetDirectory);
  await waitForActiveWorktreeBootstrap(targetCanonical);
  const context = await resolveWorktreeProjectContext(directory, { tolerateWorktreeRootConfigError: true });
  if (targetCanonical === await canonicalPath(context.primaryWorktree)) {
    throw new Error('Cannot tear down the primary workspace');
  }
  const entry = await findRegisteredWorktree(context.primaryWorktree, targetCanonical);
  if (entry?.worktree) await runWorktreeTeardown(entry.worktree, input?.teardownCommand, input?.isContributorCheckout);
  return true;
}

export async function removeWorktree(
  directory: string,
  input: WorktreeRemovalInput = {},
  { bootstrapStore, removalWorkers }: BootstrapOptions & { removalWorkers?: WorktreeLeaseControl } = {},
) {
  const targetDirectory = input?.directory === undefined ? undefined : normalizeDirectoryPath(input.directory);

  if (!targetDirectory) {
    throw new Error('Worktree directory is required');
  }
  await directoryReachability.assertReachable(targetDirectory);
  await worktreeRegistry.assertEnumerable(directory);

  const targetCanonical = await canonicalPath(targetDirectory);

  if (input?.cancelSetup === true) await cancelWorktreeSetup(targetDirectory);

  await waitForActiveWorktreeBootstrap(targetDirectory);

  await waitForActiveWorktreeBootstrap(targetCanonical);

  const context = await resolveWorktreeProjectContext(directory, { tolerateWorktreeRootConfigError: true });

  const deleteLocalBranch = input?.deleteLocalBranch === true;

  const primaryCanonical = await canonicalPath(context.primaryWorktree);

  if (targetCanonical === primaryCanonical) {
    throw new Error('Cannot remove the primary workspace');
  }

  const worktreeRootCanonical = await canonicalPath(context.worktreeRoot);

  const defaultWorktreeRootCanonical = context.defaultWorktreeRoot
    ? await canonicalPath(context.defaultWorktreeRoot)
    : null;

  const entries = await listWorktreeEntries(context.primaryWorktree);

  const matchedEntry = await (async () => {
    for (const entry of entries) {
      if (!entry?.worktree) {
        continue;
      }
      const entryCanonical = await canonicalPath(entry.worktree);
      if (entryCanonical === targetCanonical) {
        return entry;
      }
    }
    return null;
  })();

  const removeManagedOrphan = async ({ registered }: { registered: boolean }) => {
    const insideDefaultRoot = defaultWorktreeRootCanonical !== null
      && targetCanonical !== defaultWorktreeRootCanonical
      && isInsideOrSameDirectory(defaultWorktreeRootCanonical, targetCanonical);
    const insideConfiguredRoot = targetCanonical !== worktreeRootCanonical
      && isInsideOrSameDirectory(worktreeRootCanonical, targetCanonical);
    const isManagedOrphan = insideDefaultRoot || (registered && insideConfiguredRoot);

    await clearWorktreeBootstrapState(targetDirectory, bootstrapStore);
    const targetExists = await checkPathExists(targetDirectory);
    if (targetExists && isManagedOrphan) {
      await removeBusyDirectory(targetDirectory);
    }
    await worktreeRegistry.forget(context.primaryWorktree, targetDirectory).catch((error) => console.warn('Failed to forget the worktree:', error));
  };

  if (!matchedEntry?.worktree) {
    await removeManagedOrphan({ registered: false });
    return true;
  }

  await runWorktreeTeardown(matchedEntry.worktree, input?.teardownCommand, input?.isContributorCheckout);

  const leaseId = process.platform === 'win32' && removalWorkers && await checkPathExists(matchedEntry.worktree) ? randomUUID() : null;
  const settleRemoval = trackWorktreeRemoval(targetCanonical);

  const releaseInstance = () => disposeWorktreeInstanceBestEffort(input?.disposeInstance, matchedEntry.worktree);
  let releaseLease = leaseId !== null;

  try {
    if (leaseId && removalWorkers) {
      try {
        await removalWorkers.acquire(matchedEntry.worktree, leaseId);
      } catch (error) {
        if (hasErrorFields(error) && 'releaseNotNeeded' in error && error.releaseNotNeeded === true) releaseLease = false;
        throw error;
      }
    }
    await clearWorktreeBootstrapState(matchedEntry.worktree, bootstrapStore);
    const createdByCommand = await readWorktreeCreatedByCommand(matchedEntry.worktree);
    await releaseInstance();

    const restoreGitDirectoryLink = await replaceWorktreeGitDirectoryLink(context.primaryWorktree, matchedEntry.worktree);
    try {
      const overrideLock = matchedEntry.locked === true && createdByCommand !== null;
      const removedByGit = await removeGitWorktreeWhenFree(context.primaryWorktree, matchedEntry.worktree, targetCanonical, releaseInstance, overrideLock);
      if (!removedByGit) {
        try {
          await removeManagedOrphan({ registered: true });
        } catch (error) {
          await publishWorktreeTopologyChange(context.primaryWorktree);
          throw Object.assign(new Error(error instanceof Error ? error.message : String(error), { cause: error }), {
            code: 'WORKTREE_UNREGISTERED',
          });
        }
      }
      await removeCreateCommandLink(createdByCommand?.link, matchedEntry.worktree);
    } catch (error) {
      if (restoreGitDirectoryLink) {
        await restoreGitDirectoryLink().catch((restoreError) => {
          console.warn('Failed to restore worktree .git symlink after removal failed:', restoreError);
        });
      }
      throw error;
    }
  } finally {
    if (releaseLease && leaseId && removalWorkers) await removalWorkers.release(leaseId).catch(() => undefined);
    settleRemoval();
  }

  await publishWorktreeTopologyChange(context.primaryWorktree);

  if (deleteLocalBranch) {
    const branchName = cleanBranchName(String(matchedEntry.branchRef || matchedEntry.branch || '').trim());
    if (branchName && !(await isBranchKeptOnWorktreeRemoval(context.primaryWorktree, branchName))) {
      await withGitRepositoryMutationQueue(context.primaryWorktree, () => runGitCommandOrThrow(
        context.primaryWorktree,
        ['branch', '-D', branchName],
        `Failed to delete local branch ${branchName}`
      ));
    }
  }

  return true;
}
