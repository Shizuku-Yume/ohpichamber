import fs from 'fs';
import path from 'path';
import type { SimpleGit } from 'simple-git';
import { normalizeGitOutputPath } from './output-path.js';
import { parseGitErrorText } from '../shared/git-error-text.js';

const fsp = fs.promises;

export type SequencerOperation = 'cherry-pick' | 'revert' | 'merge' | 'rebase';

export type SequencerFailureResolution =
  | { outcome: 'conflict'; conflictFiles: string[] }
  | { outcome: 'error' }
  | { outcome: 'inconclusive' };

const SEQUENCER_STATE_FILES = {
  'cherry-pick': ['CHERRY_PICK_HEAD'],
  revert: ['REVERT_HEAD'],
  merge: ['MERGE_HEAD'],
  rebase: ['rebase-merge', 'rebase-apply'],
} as const satisfies Record<SequencerOperation, readonly string[]>;

const resolveGitInternalPath = async (repoRoot: string, git: SimpleGit, gitPath: string) => {
  const resolved = await git.raw(['rev-parse', '--git-path', gitPath]);
  return path.resolve(repoRoot, normalizeGitOutputPath(resolved.trim()));
};

const operationStateExists = async (repoRoot: string, git: SimpleGit, operation: SequencerOperation) => {
  for (const name of SEQUENCER_STATE_FILES[operation]) {
    const target = await resolveGitInternalPath(repoRoot, git, name).catch(() => '');
    if (target && await fsp.stat(target).then(() => true, () => false)) return true;
  }
  return false;
};

const messageLooksLikeSequencerConflict = (errorText: string) => {
  const text = errorText.toLowerCase();
  return text.includes('conflict')
    || text.includes('could not apply')
    || text.includes('patch does not apply')
    || text.includes('automatic merge failed')
    || text.includes('fix conflicts')
    || text.includes('after resolving the conflicts')
    || text.includes('you have unmerged')
    || text.includes('needs merge')
    || text.includes('unmerged');
};

const revisionExists = async (git: SimpleGit, revision: string) => {
  const verified = await git.raw(['rev-parse', '--verify', '--quiet', revision]);
  return verified.trim().length > 0;
};

const readConflictedFiles = async (git: SimpleGit) => {
  const listing = await git.raw(['diff', '--name-only', '--diff-filter=U', '-z']);
  return String(listing || '').split('\0').map((line) => line.trim()).filter(Boolean);
};

export const resolveSequencerFailure = async <Failure>(
  git: SimpleGit,
  repoRoot: string,
  operation: SequencerOperation,
  error: Failure,
  headBefore?: string | null,
): Promise<SequencerFailureResolution> => {
  const messageSaysConflict = messageLooksLikeSequencerConflict(parseGitErrorText(error) ?? '');
  let stateProbeFailed = false;
  let state = false;
  try {
    state = await operationStateExists(repoRoot, git, operation);
  } catch {
    stateProbeFailed = true;
  }
  if (stateProbeFailed) {
    return messageSaysConflict ? { outcome: 'inconclusive' } : { outcome: 'error' };
  }
  if (state) {
    const conflictFiles = await readConflictedFiles(git).catch(() => null);
    if (conflictFiles && conflictFiles.length > 0) {
      return { outcome: 'conflict', conflictFiles };
    }
    if (!conflictFiles) {
      return { outcome: 'inconclusive' };
    }
    if (!headBefore) {
      return { outcome: 'conflict', conflictFiles: [] };
    }
    if (await revisionExists(git, headBefore).catch(() => false)) {
      return { outcome: 'error' };
    }
    return { outcome: 'conflict', conflictFiles: [] };
  }
  return { outcome: 'error' };
};
