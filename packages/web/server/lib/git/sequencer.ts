import type { HostGitSequencerResult } from '@ohpichamber/agent-contract';

import fs from 'fs';
import path from 'path';

import { resolveSequencerFailure } from './conflict-classification.js';
import { isOwnRemoteCopy } from './branch-restack.js';
import { asAbsentOnFsMiss } from './repository-probe.js';
import { localBranchNameOf, recordBranchParent } from './branch-base.js';
import { readConflictedFiles } from './status.js';
import { errorField, gitMutationTimeoutMs, runGitCommand, runGitCommandWithoutEditor } from './git-exec.js';
import { createRepositoryGitContext, resolveGitInternalPath, withGitRepositoryMutationQueue } from './repository-context.js';

import type { SimpleGit } from 'simple-git';

const fsp = fs.promises;

async function readRebaseParent(git: SimpleGit, repoRoot: string, onto: string) {
  const branch = await localBranchNameOf(repoRoot, 'HEAD');
  if (!branch) return null;
  const fullName = String(await git.raw(['rev-parse', '--symbolic-full-name', onto])).trim();
  if (fullName.startsWith('refs/heads/')) return { branch, parent: fullName.slice('refs/heads/'.length) };
  if (!fullName.startsWith('refs/remotes/') || await isOwnRemoteCopy(git, fullName, branch)) return null;
  const remoteRef = fullName.slice('refs/remotes/'.length);
  const remotes = String(await git.raw(['remote'])).split('\n').map((name) => name.trim()).filter(Boolean);
  const remote = remotes.filter((name) => remoteRef.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0];
  return remote ? { branch, parent: remoteRef.slice(remote.length + 1) } : null;
}

const REBASE_PARENT_FILE = 'ohpichamber-parent.json';

async function rebaseStateDirectory(git: SimpleGit, repoRoot: string) {
  for (const name of ['rebase-merge', 'rebase-apply']) {
    const directory = await resolveGitInternalPath(repoRoot, git, name);
    if (await fsp.stat(directory).then(() => true, asAbsentOnFsMiss(false))) return directory;
  }
  return null;
}

export async function rebase(directory: string, options: { onto?: string } = {}) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git, repoRoot } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    const { onto } = options;
    const parentRecord = onto ? await readRebaseParent(git, repoRoot, onto).catch(() => null) : null;

    try {
      if (!onto) {
        throw new Error('onto parameter is required for rebase');
      }

      await git.rebase([onto]);
      if (parentRecord) await recordBranchParent(repoRoot, parentRecord.branch, parentRecord.parent);

      return {
        success: true,
        conflict: false
      };
    } catch (error) {
      const resolution = await resolveSequencerFailure(git, repoRoot, 'rebase', error);
      if (resolution.outcome !== 'error') {
        if (resolution.outcome === 'conflict') {
          const stateDirectory = parentRecord ? await rebaseStateDirectory(git, repoRoot) : null;
          if (stateDirectory) {
            try {
              await fsp.writeFile(path.join(stateDirectory, REBASE_PARENT_FILE), JSON.stringify(parentRecord));
            } catch (writeError) {
              console.warn('Failed to persist the rebase parent record; branch parent bookkeeping after rebase --continue is lost:', writeError);
              throw writeError;
            }
          }
        }
        return {
          success: false,
          conflict: true,
          conflictFiles: resolution.outcome === 'conflict' ? resolution.conflictFiles : []
        };
      }

      console.error('Failed to rebase:', error);
      throw error;
    }
  });
}

export async function abortRebase(directory: string) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });

    try {
      await git.rebase(['--abort']);
      return { success: true };
    } catch (error) {
      console.error('Failed to abort rebase:', error);
      throw error;
    }
  });
}

export async function merge(directory: string, options: { branch?: string } = {}) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git, repoRoot } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });

    try {
      const { branch } = options;
      if (!branch) {
        throw new Error('branch parameter is required for merge');
      }

      await git.merge([branch]);

      return {
        success: true,
        conflict: false
      };
    } catch (error) {
      const resolution = await resolveSequencerFailure(git, repoRoot, 'merge', error);
      if (resolution.outcome !== 'error') {
        return {
          success: false,
          conflict: true,
          conflictFiles: resolution.outcome === 'conflict' ? resolution.conflictFiles : []
        };
      }

      console.error('Failed to merge:', error);
      throw error;
    }
  });
}

export async function abortMerge(directory: string) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });

    try {
      await git.merge(['--abort']);
      return { success: true };
    } catch (error) {
      console.error('Failed to abort merge:', error);
      throw error;
    }
  });
}

async function readRebaseParentRecord(stateDirectory: string): Promise<{ record: unknown; unreadable: boolean }> {
  try {
    return { record: JSON.parse(await fsp.readFile(path.join(stateDirectory, REBASE_PARENT_FILE), 'utf8')), unreadable: false };
  } catch (error) {
    if (errorField(error, 'code') === 'ENOENT' || errorField(error, 'code') === 'ENOTDIR') {
      return { record: null, unreadable: false };
    }
    console.warn('Failed to read the rebase parent record; branch parent bookkeeping after rebase --continue is lost:', error);
    return { record: null, unreadable: true };
  }
}

export async function continueRebase(directory: string): Promise<HostGitSequencerResult> {
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git, repoRoot } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    const stateDirectory = await rebaseStateDirectory(git, repoRoot);
    const pendingRecord = stateDirectory
      ? await readRebaseParentRecord(stateDirectory)
      : { record: null, unreadable: false };
    const pending = pendingRecord.record;
    const result = await continueRebaseSteps(git, repoRoot);
    if (result.success && errorField(pending, 'branch') && errorField(pending, 'parent') && !(await rebaseStateDirectory(git, repoRoot))) {
      await recordBranchParent(repoRoot, String(errorField(pending, 'branch')), String(errorField(pending, 'parent')));
    }
    return pendingRecord.unreadable ? { ...result, parentRecordUnreadable: true } : result;
  });
}

async function continueRebaseSteps(git: SimpleGit, repoRoot: string) {
  const headBefore = (await git.raw(['rev-parse', '--verify', '--quiet', 'HEAD'])).trim();
  try {
    await runGitCommandWithoutEditor(repoRoot, ['rebase', '--continue']);
    return { success: true, conflict: false };
  } catch (error) {
    const resolution = await resolveSequencerFailure(git, repoRoot, 'rebase', error, headBefore || null);
    if (resolution.outcome !== 'error') {
      return {
        success: false,
        conflict: true,
        conflictFiles: resolution.outcome === 'conflict' ? resolution.conflictFiles : []
      };
    }

    if (await rebaseStateDirectory(git, repoRoot)) {
      const index = await runGitCommand(repoRoot, ['diff', '--cached', '--quiet']);
      if (!index.success && index.exitCode !== 1) {
        console.error('Failed to probe the staged rebase resolution:', error);
        throw new Error(index.message || 'Failed to read the staged rebase resolution');
      }
      if (index.success) {
        try {
          await runGitCommandWithoutEditor(repoRoot, ['rebase', '--skip']);
          return { success: true, conflict: false };
        } catch (skipError) {
          if (!(await rebaseStateDirectory(git, repoRoot))) {
            return { success: true, conflict: false };
          }
          const conflictFiles = await readConflictedFiles(git);
          if (conflictFiles.length > 0) {
            return {
              success: false,
              conflict: true,
              conflictFiles
            };
          }
          console.error('Failed to skip the empty rebase commit:', skipError);
          throw skipError;
        }
      }
    }

    console.error('Failed to continue rebase:', error);
    throw error;
  }
}

export async function continueMerge(directory: string) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const { git, repoRoot } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    const headBefore = (await git.raw(['rev-parse', '--verify', '--quiet', 'HEAD'])).trim();
    const mergeHeadPath = await resolveGitInternalPath(repoRoot, git, 'MERGE_HEAD');
    const mergeInProgress = await fsp.stat(mergeHeadPath).then(() => true, asAbsentOnFsMiss(false));

    try {
      const status = await git.status();
      if (status.conflicted && status.conflicted.length > 0) {
        return {
          success: false,
          conflict: true,
          conflictFiles: status.conflicted
        };
      }

      if (!mergeInProgress) {
        return { success: true, conflict: false };
      }

      await git.commit([], { '--no-edit': null });
      return { success: true, conflict: false };
    } catch (error) {
      const resolution = await resolveSequencerFailure(git, repoRoot, 'merge', error, headBefore || null);
      if (resolution.outcome !== 'error') {
        return {
          success: false,
          conflict: true,
          conflictFiles: resolution.outcome === 'conflict' ? resolution.conflictFiles : []
        };
      }

      console.error('Failed to continue merge:', error);
      throw error;
    }
  });
}

export async function getConflictDetails(directory: string) {
  const { repoRoot, git } = await createRepositoryGitContext(directory);

  try {
    const statusPorcelain = await git.raw(['status', '--porcelain']);

    const unmergedFilesRaw = await git.raw(['diff', '--name-only', '--diff-filter=U', '-z']);
    const unmergedFiles = String(unmergedFilesRaw || '')
      .split('\0')
      .map((line) => line.trim())
      .filter(Boolean);

    const diff = await git.raw(['diff', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/']);

    let operation = 'merge';
    let headInfo = '';

    const mergeHeadPath = await resolveGitInternalPath(repoRoot, git, 'MERGE_HEAD');
    const mergeHeadFile = await fsp.readFile(mergeHeadPath, 'utf8').catch(asAbsentOnFsMiss(''));

    if (mergeHeadFile.trim()) {
      operation = 'merge';
      const mergeMsgPath = await resolveGitInternalPath(repoRoot, git, 'MERGE_MSG');
      const mergeMsg = await fsp.readFile(mergeMsgPath, 'utf8').catch(asAbsentOnFsMiss(''));
      headInfo = `MERGE_HEAD: ${mergeHeadFile.trim()}\n${mergeMsg}`;
    } else {
      const rebaseHeadPath = await resolveGitInternalPath(repoRoot, git, 'REBASE_HEAD');
      const rebaseHead = (await fsp.readFile(rebaseHeadPath, 'utf8').catch(asAbsentOnFsMiss(''))).trim();

      if (rebaseHead) {
        operation = 'rebase';
        headInfo = `REBASE_HEAD: ${rebaseHead}`;
      }
    }

    return {
      statusPorcelain: statusPorcelain.trim(),
      unmergedFiles,
      diff: diff.trim(),
      headInfo: headInfo.trim(),
      operation,
    };
  } catch (error) {
    console.error('Failed to get conflict details:', error);
    throw error;
  }
}

