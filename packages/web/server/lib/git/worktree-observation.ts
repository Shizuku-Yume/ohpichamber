import fs from 'fs';
import path from 'path';
import { canonicalPath, normalizeDirectoryPath } from './mutation-queue.js';
import { createGit, errorField, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { resolveGitInternalPath } from './repository-context.js';
import { listWorktreeEntries } from './worktree-registry-server.js';
import { directoryReachability } from '../directory-reachability/index.js';
import { assertLinkedRepositoryReachable, assertPathReachable, assertRepositoryReachable, directoryExists } from './reachable-disk.js';
import { resolveGitRepositoryRoot } from './repository-root.js';
import { readWorktreeTopologyFingerprint } from './worktree-fingerprint.js';
import { isGitRepository, isNotGitRepositoryError, asAbsentOnFsMiss } from './repository-probe.js';
import { resolveWorktreeProjectContext } from './worktree-project.js';
import { readBranchPins, readBranchTitles } from './worktree-metadata.js';
import { resolveWorktreeRepositoryKey, trackWorktreeTopologyDirectory, notifyWorktreeTopologyChanged } from './worktree-topology.js';
import { integration } from './integrate-service.js';
import { flagIntegrateCheckouts } from './integrate-checkouts.js';
import { cleanBranchName } from './existing-branch-refs.js';

const fsp = fs.promises;

const resolveWorktreeListingDirectory = async (directoryPath: string) => {
  try {
    const directoryGit = await createGit(directoryPath);
    return await resolveGitRepositoryRoot(directoryPath, directoryGit);
  } catch (error) {
    const probe = await runGitCommand(directoryPath, ['rev-parse', '--git-dir']);
    if (probe.success) {
      return directoryPath;
    }
    throw error;
  }
};

export async function getWorktrees(directory: string) {
  const directoryPath = normalizeDirectoryPath(directory);
  if (!directoryPath || !(await directoryExists(directoryPath))) {
    if (directoryPath) await assertPathReachable(directoryPath);
    return [];
  }
  await assertLinkedRepositoryReachable(directoryPath);
  try {
    const listingDirectory = await resolveWorktreeListingDirectory(directoryPath);
    const entries = await listWorktreeEntries(listingDirectory);
    const [titles, pins, commonDirectory] = await Promise.all([
      readBranchTitles(listingDirectory),
      readBranchPins(listingDirectory),
      runGitCommandOrThrow(listingDirectory, ['rev-parse', '--git-common-dir'], 'Failed to read the repository'),
    ]);
    const rows = entries
      .filter((entry) => entry.bare !== true)
      .map((entry) => {
        const title = entry.branch ? titles.get(entry.branch) : undefined;
        const pin = entry.branch ? pins.get(entry.branch) : undefined;
        return {
          head: entry.head || '',
          name: path.basename(entry.worktree || ''),
          branch: entry.branch || '',
          path: entry.worktree,
          prunable: entry.prunable === true,
          title: title || undefined,
          pinnedAt: pin?.pinnedAt,
          pinList: pin?.list,
        };
      });
    return await flagIntegrateCheckouts(listingDirectory, commonDirectory.stdout, rows, () => integration.resumeFinishing(listingDirectory));
  } catch (error) {
    if (isNotGitRepositoryError(error)) {
      await assertRepositoryReachable(directoryPath);
      return [];
    }
    throw error;
  }
}

export async function observeWorktreeTopology(directory: string) {
  const directoryPath = normalizeDirectoryPath(directory);
  if (!directoryPath || await directoryReachability.isUnreachable(directoryPath)) return;
  try {
    const repositoryKey = await resolveWorktreeRepositoryKey(directoryPath);
    if (!repositoryKey) return;
    const entry = trackWorktreeTopologyDirectory(repositoryKey, directoryPath);
    const fingerprint = await readWorktreeTopologyFingerprint(repositoryKey);
    const missedRead = await integration.takeMissedRead(directoryPath);
    if (entry.fingerprint === fingerprint && !missedRead) return;
    const hadBaseline = entry.fingerprint !== null || missedRead;
    entry.fingerprint = fingerprint;
    if (hadBaseline) notifyWorktreeTopologyChanged(entry);
  } catch (error) {
    console.warn('Failed to observe worktree topology:', errorField(error, 'message') || error);
  }
}

export async function isLinkedWorktree(directory: string) {
  const git = await createGit(directory);
  try {
    const [gitDir, gitCommonDir] = await Promise.all([
      git.raw(['rev-parse', '--git-dir']).then((output) => output.trim()),
      git.raw(['rev-parse', '--git-common-dir']).then((output) => output.trim())
    ]);
    return gitDir !== gitCommonDir;
  } catch (error) {
    console.error('Failed to determine worktree type:', error);
    return false;
  }
}

export async function validateWorktreeDirectory(directory: string, worktreeRoot: string) {
  const directoryPath = normalizeDirectoryPath(directory);
  const rootPath = normalizeDirectoryPath(worktreeRoot);

  if (!directoryPath || !rootPath) {
    return {
      valid: false,
      insideWorktreeRoot: false,
      resolvedWorktreeRoot: null,
      resolvedCwd: null,
    };
  }

  const isRepo = await isGitRepository(directoryPath);
  if (!isRepo) {
    return {
      valid: false,
      insideWorktreeRoot: false,
      resolvedWorktreeRoot: null,
      resolvedCwd: null,
    };
  }

  const resolvedCwd = await canonicalPath(directoryPath);
  const resolvedRoot = await canonicalPath(rootPath);

  const inside = resolvedCwd.startsWith(resolvedRoot + path.sep) || resolvedCwd === resolvedRoot;

  return {
    valid: true,
    insideWorktreeRoot: inside,
    resolvedWorktreeRoot: resolvedRoot,
    resolvedCwd,
  };
}

export async function canonicalizeWorktreeState(directory: string) {
  const directoryPath = normalizeDirectoryPath(directory);

  if (!directoryPath) {
    return {
      worktreeRoot: null,
      cwd: null,
      branch: null,
      headState: 'detached',
      worktreeStatus: 'not-a-repo',
      legacy: false,
      degraded: false,
      attentionReason: null,
    };
  }

  const isRepo = await isGitRepository(directoryPath);
  if (!isRepo) {
    return {
      worktreeRoot: null,
      cwd: null,
      branch: null,
      headState: 'detached',
      worktreeStatus: 'not-a-repo',
      legacy: false,
      degraded: false,
      attentionReason: null,
    };
  }

  const cwd = await canonicalPath(directoryPath);
  const git = await createGit(directoryPath);
  const repoRoot = await resolveGitRepositoryRoot(directoryPath, git).catch(() => directoryPath);

  let worktreeRoot = null;
  let worktreeStatus = 'ready';
  let headState: 'branch' | 'detached' | 'unborn' = 'branch';
  let branch = null;
  let degraded = false;
  let attentionReason: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect' | null = null;

  try {
    const context = await resolveWorktreeProjectContext(directoryPath, { tolerateWorktreeRootConfigError: true });
    worktreeRoot = await canonicalPath(context.worktreeRoot);
  } catch {
    worktreeStatus = 'invalid';
  }

  try {
    const symbolicRef = await git.raw(['symbolic-ref', '-q', 'HEAD']).then((value) => String(value || ''), () => '');
    if (symbolicRef.trim()) {
      headState = 'branch';
      branch = cleanBranchName(symbolicRef.trim());
    } else {
      const verified = String(await git.raw(['rev-parse', '--verify', '--quiet', 'HEAD']) || '').trim();
      if (!verified) {
        headState = 'unborn';
        branch = null;
      } else {
        headState = 'detached';
        branch = verified.slice(0, 7);
      }
    }
  } catch {
    headState = 'unborn';
    branch = null;
    degraded = true;
  }

  const probeStateFile = async (name: string) => {
    const target = await resolveGitInternalPath(repoRoot, git, name);
    return fsp.stat(target).then(() => true, asAbsentOnFsMiss(false));
  };

  try {
    const status = await git.status(['-unormal']);
    const mergeHeadPath = await resolveGitInternalPath(repoRoot, git, 'MERGE_HEAD');
    const mergeHeadExists = await fsp.stat(mergeHeadPath).then(() => true, asAbsentOnFsMiss(false));
    if (status.current && mergeHeadExists) {
      attentionReason = 'merge';
    } else {
      const rebaseMerge = await probeStateFile('rebase-merge');
      const rebaseApply = await probeStateFile('rebase-apply');
      if (rebaseMerge || rebaseApply) {
        attentionReason = 'rebase';
      } else if (status.conflicted && status.conflicted.length > 0) {
        const cherryPickHead = await probeStateFile('CHERRY_PICK_HEAD');
        const revertHead = await probeStateFile('REVERT_HEAD');
        if (cherryPickHead) attentionReason = 'cherry-pick';
        else if (revertHead) attentionReason = 'revert';
      }
    }
  } catch {
    degraded = true;
  }

  return {
    worktreeRoot,
    cwd,
    branch,
    headState,
    worktreeStatus,
    legacy: false,
    degraded,
    attentionReason,
  };
}
