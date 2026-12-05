import { expandDirectoryEntries } from './directory-entry.js';
import { parseGitErrorText } from '../shared/git-error-text.js';
import { addChangeIdToHead, readCommitChangeId } from '../source-control/change-id.js';
import { isString } from '../shared/guards.js';
import { errorField, gitMutationTimeoutMs } from './git-exec.js';
import { createRepositoryGitContext, resolveGitFileContext, withGitRepositoryMutationQueue } from './repository-context.js';

import type { SimpleGit, CommitResult as SimpleGitCommitResult } from 'simple-git';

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

interface GitCommitResult {
  success: true;
  commit: string;
  branch: string;
  summary: SimpleGitCommitResult['summary'];
  changeId?: string;
  notes?: true;
}

export async function commit(directory: string, message: string, options: CommitOptions = {}) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const { directoryPath, directoryGit, repoRoot, git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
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
    let temporarilyUnstagedFiles: string[] = [];

    try {
      const requestedFiles = Array.isArray(options.files)
        ? options.files
          .map((value) => String(value || '').trim())
          .filter(Boolean)
        : [];
      const requestedStageFiles = Array.isArray(options.stageFiles)
        ? options.stageFiles
          .map((value) => String(value || '').trim())
          .filter(Boolean)
        : null;
      let filesToCommit: string[] = [];
      let commitFromIndexOnly = false;

      if (options.addAll) {
        await git.add('.');
      } else if (requestedFiles.length > 0) {
        filesToCommit = Array.from(new Set(await Promise.all(requestedFiles.map(async (filePath) => {
          const fileContext = await resolveGitFileContext(directoryPath, directoryGit, filePath, repoRoot, { acceptUntrackedDirectory: true });
          return fileContext.repoPath;
        }))));

        const stageFilesToCommit = requestedStageFiles
          ? Array.from(new Set(await Promise.all(requestedStageFiles.map(async (filePath) => {
            const fileContext = await resolveGitFileContext(directoryPath, directoryGit, filePath, repoRoot);
            return fileContext.repoPath;
          }))))
          : null;

        const status = await git.status();
        const fileStatusByPath = new Map(status.files.map((file) => [file.path, file]));
        filesToCommit = expandDirectoryEntries(filesToCommit, status.files.map((file) => file.path));

        if (filesToCommit.length === 0) {
          throw new Error('No selected files are available to commit. Refresh git status and try again.');
        }

        if (requestedStageFiles) {
          commitFromIndexOnly = true;
          const selectedFileSet = new Set(filesToCommit);
          temporarilyUnstagedFiles = status.files
            .filter((file) => {
              const indexStatus = (file.index || '').trim();
              return indexStatus && indexStatus !== '?' && !selectedFileSet.has(file.path);
            })
            .map((file) => file.path);

          if (temporarilyUnstagedFiles.length > 0) {
            await git.raw(['restore', '--staged', '--', ...temporarilyUnstagedFiles]);
          }
        }

        const filesNeedingAdd = requestedStageFiles
          ? (stageFilesToCommit || []).filter((filePath) => fileStatusByPath.has(filePath))
          : filesToCommit.filter((filePath) => {
            const fileStatus = fileStatusByPath.get(filePath);
            if (!fileStatus) {
              return false;
            }

            const alreadyFullyStaged = fileStatus.index !== ' ' && fileStatus.working_dir === ' ';
            return !alreadyFullyStaged;
          });

        if (filesNeedingAdd.length > 0) {
          await git.raw(['add', '--', ...filesNeedingAdd]);
        }
      }

      const commitArgs =
        !commitFromIndexOnly && !options.addAll && filesToCommit.length > 0
          ? filesToCommit
          : undefined;

      let result;
      try {
        result = await git.commit(message, commitArgs);
      } catch (error) {
        const gitErrorText = parseGitErrorText(error) ?? '';
        const isPathspecError = gitErrorText.includes('pathspec') && gitErrorText.includes('did not match any files');
        if (!isPathspecError || !commitArgs || commitArgs.length === 0) {
          throw error;
        }

        result = await git.commit(message);
      }

      if (temporarilyUnstagedFiles.length > 0) {
        await git.raw(['add', '--', ...temporarilyUnstagedFiles]).catch((restoreError) => {
          console.error('Failed to restore temporarily unstaged files:', restoreError);
        });
      }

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

      const commitResult: GitCommitResult = {
        success: true,
        commit: extras.sha ?? result.commit,
        branch: result.branch,
        summary: result.summary,
      };
      if (extras.changeId) commitResult.changeId = extras.changeId;
      if (extras.notes) commitResult.notes = true;
      return commitResult;
    } catch (error) {
      if (temporarilyUnstagedFiles.length > 0) {
        await git.raw(['add', '--', ...temporarilyUnstagedFiles]).catch((restoreError) => {
          console.error('Failed to restore temporarily unstaged files after commit failure:', restoreError);
        });
      }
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

