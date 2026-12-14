import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { HostGitCommitResult } from '@ohpichamber/agent-contract';

import { expandDirectoryEntries, mutationPaths } from './directory-entry.js';
import { resolveMutationPath } from './file-mutations.js';
import { addChangeIdToHead, readCommitChangeId } from '../source-control/change-id.js';
import { isString } from '../shared/guards.js';
import { createGit, errorField, gitMutationTimeoutMs } from './git-exec.js';
import { createRepositoryGitContext, withGitRepositoryMutationQueue } from './repository-context.js';

import type { SimpleGit } from 'simple-git';

import type { CommitDiffOptions, CommitFile, DiffStats } from './service-contracts.js';

const writeCommitNote = async (git: SimpleGit, sha: string, message: string) => {
  await git.raw(['notes', 'add', '-f', '-m', message, sha]);
};

interface CommitExtraFailure {
  extra: string;
  code: unknown;
  message: unknown;
}

interface CommitExtrasResult {
  changeId?: string;
  sha?: string;
  notes?: boolean;
  failed: CommitExtraFailure[];
}

interface CommitExtrasApplied {
  changeId?: string;
  sha?: string;
  notes?: boolean;
}

const applyCommitExtras = async (
  git: SimpleGit,
  directoryPath: string,
  commitSha: string,
  options: { changeId: boolean; notes: boolean; notesMessage: string },
): Promise<CommitExtrasResult> => {
  const applied: CommitExtrasApplied = {};
  const failed: CommitExtraFailure[] = [];
  if (options.changeId) {
    try {
      const existing = await readCommitChangeId(directoryPath, commitSha);
      if (existing) {
        applied.changeId = existing;
      } else {
        const amended = await addChangeIdToHead(directoryPath, commitSha, { requireClean: false });
        applied.changeId = amended.changeId;
        applied.sha = amended.sha;
      }
    } catch (error) {
      failed.push({
        extra: 'changeId',
        code: errorField(error, 'code') ?? 'CHANGE_ID_FAILED',
        message: errorField(error, 'message') ?? 'Change-Id was not applied',
      });
    }
  }
  if (options.notes) {
    try {
      await writeCommitNote(git, applied.sha ?? commitSha, options.notesMessage);
      applied.notes = true;
    } catch (error) {
      failed.push({
        extra: 'notes',
        code: 'GIT_NOTES_FAILED',
        message: errorField(error, 'message') ?? 'The Git note was not written',
      });
    }
  }
  return { ...applied, failed };
};

export interface CommitOptions {
  addAll?: boolean;
  files?: unknown;
  stageFiles?: unknown;
  changeId?: boolean | undefined;
  notes?: boolean | undefined;
  notesMessage?: unknown;
}

async function readCommitPaths(git: SimpleGit) {
  const raw = await git.raw(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (raw.includes('\uFFFD')) throw new Error('A Git path could not be read as UTF-8.');
  const records = raw.split('\0');
  const changed = new Set<string>();
  const working = new Set<string>();
  const renamed = new Map<string, string>();
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    const name = record.slice(3);
    changed.add(name);
    if (record[1] !== ' ') working.add(name);
    if (/^[RC]|^.[RC]/.test(record)) {
      const from = records[++i];
      if (!from) throw new Error('Incomplete Git rename record.');
      if (record[0] === 'R') renamed.set(name, from);
    }
  }
  return { changed: [...changed], working, renamed };
}

async function pathspecFile(directory: string, filename: string, paths: string[]) {
  const file = path.join(directory, filename);
  await fs.writeFile(file, paths.join('\0') + '\0');
  return ['--pathspec-from-file=' + file, '--pathspec-file-nul'];
}

async function commitSelection(
  context: Awaited<ReturnType<typeof createRepositoryGitContext>>,
  message: string,
  files: string[],
  stageFiles: string[] | null,
) {
  const { git, repoRoot } = context;
  const resolve = (paths: string[]) => Promise.all(paths.map((file) => resolveMutationPath(context, file, true)));
  const requested = await resolve(files);
  const stage = stageFiles ? await resolve(stageFiles) : null;
  const { changed, working, renamed } = await readCommitPaths(git);
  const selected = new Set(expandDirectoryEntries(requested, changed));
  if (!selected.size) throw new Error('No selected files are available to commit. Refresh git status and try again.');
  const add = stage ? expandDirectoryEntries(stage, changed) : [...selected].filter((name) => working.has(name));
  if (add.some((name) => !selected.has(name))) throw new Error('Cannot stage files outside the commit selection.');
  for (const name of selected) {
    const from = renamed.get(name);
    if (from) selected.add(from);
  }

  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'ohpichamber-commit-'));
  try {
    const snapshot = (await git.raw(['write-tree'])).trim();
    const head = (await git.raw(['rev-parse', '--verify', '--quiet', 'HEAD'])).trim();
    const isolated = await createGit(repoRoot, {
      stallTimeoutMs: gitMutationTimeoutMs(),
      extraEnv: { GIT_INDEX_FILE: path.join(temporary, 'index') },
    });
    await isolated.raw(['read-tree', head || '--empty']);
    const paths = await pathspecFile(temporary, 'selected', [...selected]);
    await isolated.raw(['--literal-pathspecs', 'reset', '-q', snapshot, ...paths]);
    const toAdd = add.length ? await pathspecFile(temporary, 'working', add) : null;
    if (toAdd) await isolated.raw(['--literal-pathspecs', 'add', ...toAdd]);
    const staged = await isolated.raw(['diff', '--cached', '--no-renames', '--name-only', '-z']);
    if (!staged || staged.split('\0').some((name) => name && !selected.has(name))) {
      throw new Error('Git index did not match the selected paths. Refresh git status and try again.');
    }
    const result = await isolated.commit(message);
    if (toAdd) {
      try {
        await git.raw(['--literal-pathspecs', 'reset', '-q', result.commit, ...toAdd]);
      } catch (error) {
        throw new Error('Commit ' + result.commit + ' was created but its files could not be updated in the index.', { cause: error });
      }
    }
    return result;
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

export async function commit(directory: string, message: string, options: CommitOptions = {}) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const context = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    const { directoryPath, git } = context;
    const [localUserName, localUserEmail] = await Promise.all([
      git.getConfig('user.name', 'local').catch(() => null),
      git.getConfig('user.email', 'local').catch(() => null),
    ]);
    if (!localUserName?.value?.trim() || !localUserEmail?.value?.trim()) {
      const [globalUserName, globalUserEmail] = await Promise.all([
        git.getConfig('user.name', 'global').catch(() => null),
        git.getConfig('user.email', 'global').catch(() => null),
      ]);
      if (!globalUserName?.value?.trim() || !globalUserEmail?.value?.trim()) {
        throw new Error('No Git author is configured. Choose an identity for this repository, or set user.name and user.email on this computer.');
      }
    }
    try {
      const files = Array.isArray(options.files) && options.files.length ? mutationPaths(options.files) : null;
      const stageFiles = Array.isArray(options.stageFiles) ? mutationPaths(options.stageFiles) : null;
      if (options.addAll) await git.add('.');
      const result = !options.addAll && files
        ? await commitSelection(context, message, files, stageFiles)
        : await git.commit(message);

      const extras: CommitExtrasResult = options.changeId === true || options.notes === true
        ? await applyCommitExtras(git, directoryPath, result.commit, {
          changeId: options.changeId === true,
          notes: options.notes === true,
          notesMessage: isString(options.notesMessage) && options.notesMessage.trim()
            ? options.notesMessage.trim()
            : String(message).trim(),
        })
        : { failed: [] };
      if (extras.failed.length > 0) {
        const error = Object.assign(new Error('The commit was created but not every requested extra was applied'), {
          code: 'COMMIT_EXTRAS_FAILED',
          status: 409,
          commit: extras.sha ?? result.commit,
          branch: result.branch,
          extras: { changeId: extras.changeId ?? null, notes: extras.notes === true, failed: extras.failed },
        });
        throw error;
      }

      const commitResult: HostGitCommitResult = {
        success: true,
        commit: extras.sha ?? result.commit,
        branch: result.branch,
        summary: result.summary,
      };
      if (extras.changeId) commitResult.changeId = extras.changeId;
      if (extras.notes) commitResult.notes = true;
      return commitResult;
    } catch (error) {
      console.error('Failed to commit:', error);
      throw error;
    }
  });
}

async function resolveCommitHash(git: SimpleGit, hash: CommitDiffOptions['hash']) {
  if (!/^[0-9a-f]{7,64}$/i.test(String(hash))) throw new Error('A commit hash is required');
  return (await git.raw(['rev-parse', '--verify', '--end-of-options', `${hash}^{commit}`])).trim();
}

const commitShowArgs = (hash: string) => ['show', '--format=', '--root', '--diff-merges=first-parent', '--find-renames', hash];

export async function getCommitDiff(directory: string, { hash, path: filePath, previousPath, contextLines = 3 }: CommitDiffOptions = {}) {
  const { git } = await createRepositoryGitContext(directory);
  const commit = await resolveCommitHash(git, hash);
  const paths = [filePath, previousPath].filter(Boolean).map((value) => `:(literal)${value}`);
  return git.raw([
    ...commitShowArgs(commit), '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', `-U${Math.max(0, contextLines)}`,
    '--', ...paths,
  ]);
}

export async function getCommitFiles<Hash>(directory: string, commitHash: Hash) {
  const { git } = await createRepositoryGitContext(directory);
  const hash = await resolveCommitHash(git, commitHash);
  const [numstat, nameStatus] = await Promise.all([
    git.raw([...commitShowArgs(hash), '--numstat', '-z', '--']),
    git.raw([...commitShowArgs(hash), '--name-status', '-z', '--']),
  ]);
  const stats = new Map<string | undefined, DiffStats & { isBinary: boolean }>();
  const tokens = numstat.split('\0');
  for (let index = 0; index < tokens.length; index += 1) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(String(tokens[index]));
    if (!match) continue;
    let destination = match[3];
    if (!destination) {
      destination = tokens[index + 2];
      index += 2;
    }
    stats.set(destination, {
      insertions: Number.parseInt(match[1] ?? '', 10) || 0,
      deletions: Number.parseInt(match[2] ?? '', 10) || 0,
      isBinary: match[1] === '-',
    });
  }
  const files = [];
  const names = nameStatus.split('\0');
  for (let index = 0; index < names.length; index += 1) {
    const changeType = names[index]?.charAt(0);
    if (!changeType) continue;
    const renamed = changeType === 'R' || changeType === 'C';
    const previousPath = renamed ? names[++index] : undefined;
    const filePath = names[++index];
    const fileStats = stats.get(filePath);
    if (!filePath || !fileStats) throw new Error('Incomplete commit file statistics');
    const entry: CommitFile = { path: filePath, ...fileStats, changeType };
    if (previousPath) entry.previousPath = previousPath;
    files.push(entry);
  }
  return { files };
}

