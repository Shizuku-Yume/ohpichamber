import fs from 'fs';
import path from 'path';
import { normalizeGitOutputPath } from './output-path.js';
import { parseGitErrorText } from '../shared/git-error-text.js';

const fsp = fs.promises;

export type SequencerOperation = 'cherry-pick' | 'revert' | 'merge' | 'rebase';

export interface GitRawProbe {
  raw: (args: string[]) => Promise<string>;
}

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

const resolveGitInternalPath = async (repoRoot: string, git: GitRawProbe, gitPath: string) => {
  const resolved = await git.raw(['rev-parse', '--git-path', gitPath]);
  return path.resolve(repoRoot, normalizeGitOutputPath(resolved.trim()));
};

const absentOnFsMiss = <Absent>(absent: Absent) => (error: NodeJS.ErrnoException) => {
  if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return absent;
  throw error;
};

const operationStateExists = async (repoRoot: string, git: GitRawProbe, operation: SequencerOperation) => {
  for (const name of SEQUENCER_STATE_FILES[operation]) {
    const target = await resolveGitInternalPath(repoRoot, git, name);
    if (await fsp.stat(target).then(() => true, absentOnFsMiss(false))) return true;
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

const currentHeadMatches = async (git: GitRawProbe, revision: string): Promise<boolean | null> => {
  const current = await git.raw(['rev-parse', '--verify', 'HEAD']).then((output) => output.trim(), () => null);
  if (!current) return null;
  const before = await git.raw(['rev-parse', '--verify', revision]).then((output) => output.trim(), () => null);
  if (!before) return null;
  return current === before;
};

const readConflictedFiles = async (git: GitRawProbe) => {
  const listing = await git.raw(['diff', '--name-only', '--diff-filter=U', '-z']);
  return String(listing || '').split('\0').map((line) => line.trim()).filter(Boolean);
};

export const resolveSequencerFailure = async <Failure>(
  git: GitRawProbe,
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
    const unchanged = await currentHeadMatches(git, headBefore);
    if (unchanged === null) {
      return { outcome: 'inconclusive' };
    }
    return unchanged ? { outcome: 'error' } : { outcome: 'conflict', conflictFiles: [] };
  }
  return { outcome: 'error' };
};
