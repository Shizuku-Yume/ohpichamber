import { resolveSequencerFailure } from './conflict-classification.js';
import { cleanBranchName } from './existing-branch-refs.js';
import { isValidCommitHash, normalizeUpstreamTarget } from './branch-support.js';
import { parseRemoteListing } from './repository-reads.js';
import { publishWorktreeTopologyChange } from './worktree-topology.js';
import { listWorktreeEntries } from './worktree-registry-server.js';
import { errorField, gitMutationTimeoutMs, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { createRepositoryGitContext, withGitRepositoryMutationQueue } from './repository-context.js';
import { isString } from '../shared/guards.js';

import type { SimpleGit, BranchSummary, RemoteWithRefs } from 'simple-git';

const GIT_PROBE_TIMEOUT_MS = 30_000;

const withoutDetachedHeadEntry = (summary: BranchSummary) => {
  if (!summary.detached) {
    return { all: summary.all, branches: summary.branches };
  }
  const index = summary.all.indexOf(summary.current);
  const all = summary.all.filter((_, entryIndex) => entryIndex !== index);
  const branches = { ...summary.branches };
  if (!all.includes(summary.current)) {
    delete branches[summary.current];
  }
  return { all, branches };
};

export async function getBranches(directory: string, { remote = 'local' } = {}) {
  const { git } = await createRepositoryGitContext(directory);

  try {
    const result = await git.branch();
    const { all: allBranches, branches } = withoutDetachedHeadEntry(result);
    const remoteBranches = allBranches.filter(branch => branch.startsWith('remotes/'));
    const activeRemoteBranches = remote === 'local'
      ? remoteBranches
      : await filterActiveRemoteBranches(git, directory, remoteBranches);
    const defaultBranches = await getRemoteDefaultBranches(git);

    return {
      all: [
        ...allBranches.filter(branch => !branch.startsWith('remotes/')),
        ...activeRemoteBranches,
      ],
      current: result.current,
      branches,
      defaultBranches,
    };
  } catch (error) {
    console.error('Failed to get branches:', error);
    throw error;
  }
}

export async function getUnpushedBranchCounts(directory: string, branchNames: string[]) {
  const { git } = await createRepositoryGitContext(directory);
  const requested = [...new Set(Array.isArray(branchNames) ? branchNames : [])]
    .filter((name) => isString(name) && name.length > 0)
    .slice(0, 5);
  if (requested.length === 0) return { counts: {} };

  const local = new Set((await git.branchLocal()).all);
  const counts: Record<string, number> = {};
  await Promise.all(requested.map(async (branch) => {
    if (!local.has(branch)) return;
    const upstream = await git.raw(['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch}@{upstream}`])
      .then((value) => value.trim())
      .catch(() => '');
    if (!upstream) return;
    const count = await git.raw(['rev-list', '--count', `${upstream}..${branch}`])
      .then((value) => Number.parseInt(value.trim(), 10))
      .catch(() => 0);
    if (Number.isFinite(count) && count > 0) counts[branch] = count;
  }));
  return { counts };
}

export async function getRemoteDefaultBranches(git: SimpleGit) {
  let defaults: Record<string, string> = {};

  try {
    const refs = await git.raw([
      'for-each-ref',
      '--format=%(refname) %(symref)',
      'refs/remotes',
    ]);
    defaults = Object.fromEntries(
      refs.trim().split('\n').flatMap((line): [string, string][] => {
        const [ref = '', symbolicRef] = line.split(' ');
        const match = ref.match(/^refs\/remotes\/([^/]+)\/HEAD$/);
        const prefix = match ? `refs/remotes/${match[1]}/` : '';
        return match && symbolicRef !== undefined && symbolicRef.startsWith(prefix)
          ? [[match[1] ?? '', symbolicRef.slice(prefix.length)]]
          : [];
      })
    );
  } catch {
    defaults = {};
  }

  return defaults;
}

const REMOTE_HEADS_TTL_MS = 30_000;

const remoteHeadsCache = new Map<string, { at: number; localKey: string; heads: Promise<Set<string>> }>();

const readRemoteHeads = (git: SimpleGit, directory: string, remote: RemoteWithRefs, localRefs: string[]) => {
  const key = `${directory}\0${remote.name}\0${remote.refs?.fetch ?? ''}`;
  const localKey = localRefs.join('\n');
  const cached = remoteHeadsCache.get(key);
  if (cached && cached.localKey === localKey && Date.now() - cached.at < REMOTE_HEADS_TTL_MS) return cached.heads;
  const heads = git.raw(['ls-remote', '--heads', '--', remote.name]).then((output) => {
    const names = new Set<string>();
    for (const line of output.trim().split('\n')) {
      if (line.includes('\trefs/heads/')) names.add((line.split('\t')[1] ?? '').replace('refs/heads/', ''));
    }
    return names;
  });
  const entry = { at: Date.now(), localKey, heads };
  remoteHeadsCache.set(key, entry);
  heads.catch(() => { if (remoteHeadsCache.get(key) === entry) remoteHeadsCache.delete(key); });
  return heads;
};

async function filterActiveRemoteBranches(git: SimpleGit, directory: string, remoteBranches: string[]) {
  try {
    const remotes = await git.getRemotes(true);
    const branchesByRemote = new Map<string, Set<string>>();

    const unreachableRemotes = new Set<string>();

    await Promise.all(remotes.map(async (remote) => {
      try {
        const localRefs = remoteBranches.filter((branch) => branch.startsWith(`remotes/${remote.name}/`));
        branchesByRemote.set(remote.name, await readRemoteHeads(git, directory, remote, localRefs));
      } catch {
        unreachableRemotes.add(remote.name);
      }
    }));

    const activeBranches = remoteBranches.filter(remoteBranch => {
      const match = remoteBranch.match(/^remotes\/[^/]+\/(.+)$/);
      if (!match) return false;
      const remoteName = remoteBranch.split('/')[1] ?? '';
      const branchName = match[1] ?? '';
      if (unreachableRemotes.has(remoteName)) return true;
      return branchesByRemote.get(remoteName)?.has(branchName) ?? false;
    });

    const seenBranches = new Set(activeBranches);
    for (const [remoteName, actualRemoteBranches] of branchesByRemote) {
      for (const branchName of actualRemoteBranches) {
        const qualifiedBranch = `remotes/${remoteName}/${branchName}`;
        if (!seenBranches.has(qualifiedBranch)) {
          seenBranches.add(qualifiedBranch);
          activeBranches.push(qualifiedBranch);
        }
      }
    }

    return activeBranches;
  } catch (error) {
    console.warn('Failed to filter active remote branches, returning all:', errorField(error, 'message'));
    return remoteBranches;
  }
}

export async function createBranch(directory: string, branchName: string, options: { startPoint?: string } = {}) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });

    try {
      await git.checkoutBranch(branchName, options.startPoint || 'HEAD');
      return { success: true, branch: branchName };
    } catch (error) {
      console.error('Failed to create branch:', error);
      throw error;
    }
  });
}

const gitRefExists = async (git: SimpleGit, ref: string) => {
  try {
    const output = await git.raw(['show-ref', '--verify', ref]);
    return String(output).trim().length > 0;
  } catch {
    return false;
  }
};

const resolveBranchCheckoutTarget = async (git: SimpleGit, branchName: string) => {
  const requested = String(branchName || '').trim();
  if (!requested) {
    throw new Error('Branch name is required');
  }

  const explicitLocal = requested.startsWith('refs/heads/');
  const explicitRemote = requested.startsWith('refs/remotes/');
  const branch = explicitLocal ? cleanBranchName(requested) : requested;
  if (!branch || branch.startsWith('-') || (requested.startsWith('refs/') && !explicitLocal && !explicitRemote)) {
    throw new Error(`Invalid branch name: ${requested}`);
  }
  await git.raw(['check-ref-format', `refs/heads/${branch}`]);
  if (explicitLocal || (!explicitRemote && await gitRefExists(git, `refs/heads/${branch}`))) {
    return { branch, remoteRef: null, guess: false };
  }

  const remoteRef = requested.replace(/^(?:refs\/)?remotes\//, '');
  const remotes = await git.getRemotes();
  const remote = remotes.find((entry) => entry?.name && remoteRef.startsWith(`${entry.name}/`));
  if (!remote) {
    if (explicitRemote || requested.startsWith('remotes/')) throw new Error(`Unknown remote branch: ${requested}`);
    return { branch, remoteRef: null, guess: true };
  }

  const localBranch = remoteRef.slice(remote.name.length + 1);
  if (!localBranch || localBranch === 'HEAD' || localBranch.startsWith('-') || remote.name.startsWith('-')) {
    throw new Error(`Invalid branch name: ${requested}`);
  }

  if (!(await gitRefExists(git, `refs/remotes/${remoteRef}`))) {
    try {
      await git.fetch(remote.name, `refs/heads/${localBranch}`);
    } catch (error) {
      throw new Error(`Failed to fetch ${localBranch} from ${remote.name}: ${errorField(error, 'message') || error}`);
    }
    if (!(await gitRefExists(git, `refs/remotes/${remoteRef}`))) {
      throw new Error(`Branch ${localBranch} no longer exists on remote ${remote.name}`);
    }
  }

  const localExists = await gitRefExists(git, `refs/heads/${localBranch}`);
  return { branch: localBranch, remoteRef: localExists ? null : `refs/remotes/${remoteRef}`, guess: false };
};

export async function checkoutBranch(directory: string, branchName: string) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });

    try {
      const target = await resolveBranchCheckoutTarget(git, branchName);
      if (target.remoteRef) {
        await git.raw(['switch', '-c', target.branch, '--track', '--', target.remoteRef]);
      } else {
        await git.raw(['switch', ...(target.guess ? [] : ['--no-guess']), '--', target.branch]);
      }
      return { success: true, branch: target.branch };
    } catch (error) {
      console.error('Failed to checkout branch:', error);
      throw error;
    }
  });
}

export async function checkoutCommit(directory: string, hash: string) {
  if (!isValidCommitHash(hash)) {
    throw new Error('Invalid commit hash');
  }
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    try {
      await git.checkout(hash);
      return { success: true };
    } catch (error) {
      console.error('Failed to checkout commit:', error);
      throw error;
    }
  });
}

export async function cherryPick(directory: string, hash: string) {
  if (!isValidCommitHash(hash)) {
    throw new Error('Invalid commit hash');
  }
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git, repoRoot } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    try {
      await git.raw(['cherry-pick', hash]);
      return { success: true, conflict: false };
    } catch (error) {
      const resolution = await resolveSequencerFailure(git, repoRoot, 'cherry-pick', error);
      if (resolution.outcome !== 'error') {
        return {
          success: false,
          conflict: true,
          conflictFiles: resolution.outcome === 'conflict' ? resolution.conflictFiles : [],
        };
      }

      console.error('Failed to cherry-pick:', error);
      throw error;
    }
  });
}

export async function revertCommit(directory: string, hash: string) {
  if (!isValidCommitHash(hash)) {
    throw new Error('Invalid commit hash');
  }
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git, repoRoot } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    try {
      await git.raw(['revert', '--no-commit', hash]);
      return { success: true, conflict: false };
    } catch (error) {
      const resolution = await resolveSequencerFailure(git, repoRoot, 'revert', error);
      if (resolution.outcome !== 'error') {
        return {
          success: false,
          conflict: true,
          conflictFiles: resolution.outcome === 'conflict' ? resolution.conflictFiles : [],
        };
      }

      console.error('Failed to revert commit:', error);
      throw error;
    }
  });
}

export async function resetToCommit(directory: string, hash: string, mode: string, force = false) {
  if (!isValidCommitHash(hash)) {
    throw new Error('Invalid commit hash');
  }
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });

    if (mode === 'hard' && !force) {
      const status = await git.status();
      const isDirty = !status.isClean();
      if (isDirty) {
        throw new Error('Cannot hard reset: uncommitted changes in working tree. Stash or commit first, or use force.');
      }
    }

    try {
      await git.raw(['reset', `--${mode}`, hash]);
      return { success: true };
    } catch (error) {
      console.error('Failed to reset to commit:', error);
      throw error;
    }
  });
}

export async function deleteBranch(directory: string, branch: string, options: { ifExists?: boolean; force?: unknown } = {}) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });

    try {
      const branchName = branch.startsWith('refs/heads/')
        ? branch.substring('refs/heads/'.length)
        : branch;
      if (options.ifExists) {
        const found = await runGitCommand(directory, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], { timeoutMs: GIT_PROBE_TIMEOUT_MS });
        if (!found.success) {
          if (found.exitCode === 1 && !found.stderr.trim()) return { success: true };
          throw new Error(found.message || 'Failed to check branch before deletion');
        }
      }
      const args = ['branch', options.force ? '-D' : '-d', branchName];
      await git.raw(args);
      return { success: true };
    } catch (error) {
      console.error('Failed to delete branch:', error);
      throw error;
    }
  });
}

export const renameBranchQueued = async (directory: string, oldName: string, newName: string) => {
  const { git, repoRoot } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });

  try {
    const normalizedOldName = cleanBranchName(String(oldName || '').trim());
    const normalizedNewName = cleanBranchName(String(newName || '').trim());

    const previousRemote = await git
      .raw(['config', '--get', `branch.${normalizedOldName}.remote`])
      .then((value) => String(value || '').trim())
      .catch(() => '');
    const previousMerge = await git
      .raw(['config', '--get', `branch.${normalizedOldName}.merge`])
      .then((value) => String(value || '').trim())
      .catch(() => '');

    const worktrees = await listWorktreeEntries(repoRoot);
    const takenBy = worktrees.find((entry) => entry.branch === normalizedNewName);
    if (takenBy) {
      const error: Error & { statusCode?: number } = new Error(`Branch ${normalizedNewName} is already checked out in ${takenBy.worktree}`);
      error.statusCode = 409;
      throw error;
    }
    const existing = await runGitCommand(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${normalizedNewName}`]);
    if (existing.success) {
      const error: Error & { statusCode?: number } = new Error(`A branch named ${normalizedNewName} already exists`);
      error.statusCode = 409;
      throw error;
    }

    await git.raw(['branch', '-m', oldName, newName]);

    if (worktrees.some((entry) => entry.branch === normalizedOldName)) {
      await publishWorktreeTopologyChange(repoRoot);
    }

    if (previousRemote && previousMerge && normalizedNewName) {
      const previousMergeBranch = cleanBranchName(previousMerge);
      const nextMergeBranch =
        previousMergeBranch === normalizedOldName
          ? normalizedNewName
          : previousMergeBranch;
      const upstream = normalizeUpstreamTarget(previousRemote, nextMergeBranch);

      if (upstream) {
        try {
          await runGitCommandOrThrow(
            repoRoot,
            ['branch', `--set-upstream-to=${upstream.full}`, normalizedNewName],
            `Failed to set upstream to ${upstream.full}`
          );
        } catch {
          void 0;
        }
      }
    }

    return { success: true, branch: newName };
  } catch (error) {
    if (errorField(error, 'statusCode') !== 409) console.error('Failed to rename branch:', error);
    throw error;
  }
};

export async function renameBranch(directory: string, oldName: string, newName: string) {
  return withGitRepositoryMutationQueue(directory, () => renameBranchQueued(directory, oldName, newName));
}

export async function getRemotes(directory: string) {
  const { repoRoot } = await createRepositoryGitContext(directory);
  const [namesResult, listResult] = await Promise.all([
    runGitCommand(repoRoot, ['remote']),
    runGitCommand(repoRoot, ['remote', '-v']),
  ]);

  const failed = [namesResult, listResult].find((result) => !result.success);
  if (failed) {
    const error = new Error(failed.message || 'Failed to read git remotes');
    console.error('Failed to get remotes:', error);
    throw error;
  }

  const names = String(namesResult.stdout || '').split(/\r?\n/).map((name) => name.trim()).filter(Boolean);
  return parseRemoteListing(names, listResult.stdout);
}

export async function removeRemote(directory: string, options: { remote?: string } = {}) {
  const remoteName = String(options.remote || '').trim();
  if (!remoteName) {
    throw new Error('remote is required to remove a remote');
  }
  if (remoteName === 'origin') {
    throw new Error('Cannot remove origin remote');
  }

  return withGitRepositoryMutationQueue(directory, async () => {
    const { git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });

    try {
      await git.raw(['remote', 'remove', '--', remoteName]);
      return { success: true };
    } catch (error) {
      console.error('Failed to remove remote:', error);
      throw error;
    }
  });
}

