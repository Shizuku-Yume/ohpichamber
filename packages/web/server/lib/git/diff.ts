import fs from 'fs';

import { errorField, runGitCommand } from './git-exec.js';
import { createRepositoryGitContext, readSubmoduleState, resolveGitFileContext } from './repository-context.js';
import { isString } from '../shared/guards.js';

import type { DiffOptions, GitFileContext, PathDiffResult, RepositoryGitContext } from './service-contracts.js';

const fsp = fs.promises;

const getNoIndexDiff = async (repoRoot: string, repoPath: string, contextLines: number) => {
  const args = ['diff', '--no-color', '--full-index', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];
  if (Number.isFinite(contextLines)) {
    args.push(`-U${Math.max(0, contextLines)}`);
  }
  args.push('--no-index', '--', '/dev/null', repoPath);
  const result = await runGitCommand(repoRoot, args);
  if (result.exitCode === 0 || result.exitCode === 1) {
    return result.stdout;
  }
  throw new Error(result.stderr || result.message || 'Failed to get untracked Git diff');
};

export async function getDiff(directory: string, { path: filePath, staged = false, contextLines = 3, previousPath }: DiffOptions = {}) {
  const context = await createRepositoryGitContext(directory);
  const fileContext = filePath
    ? await resolveGitFileContext(context.directoryPath, context.directoryGit, filePath, context.repoRoot)
    : null;
  return readDiff(context, fileContext, { staged, contextLines, previousPath });
}

export async function getPathDiff(directory: string, { path: filePath, staged = false, contextLines = 3, previousPath }: DiffOptions = {}) {
  const context = await createRepositoryGitContext(directory);
  const fileContext = await resolveGitFileContext(context.directoryPath, context.directoryGit, filePath, context.repoRoot);
  const diff = await readDiff(context, fileContext, { staged, contextLines, previousPath });
  if (!fileContext.isSubmodule) return { diff, submodule: null };
  return { diff, submodule: await readSubmoduleState(context.repoRoot, fileContext) };
}

const GIT_PATH_ERROR_CODES = new Set(['path_not_found', 'nested_repository', 'untracked_directory']);

export async function getPathDiffs(directory: string, { paths: filePaths = [], staged = false, contextLines = 3, concurrency = 8 }: { paths?: string[]; staged?: boolean; contextLines?: number; concurrency?: number } = {}) {
  const paths = Array.isArray(filePaths) ? filePaths : [];
  if (paths.length === 0) return [];

  const context = await createRepositoryGitContext(directory);
  const results = new Array<PathDiffResult>(paths.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < paths.length) {
      const index = cursor++;
      const filePath = paths[index];
      try {
        const fileContext = await resolveGitFileContext(context.directoryPath, context.directoryGit, filePath, context.repoRoot);
        const diff = await readDiff(context, fileContext, { staged, contextLines });
        const submodule = fileContext.isSubmodule ? await readSubmoduleState(context.repoRoot, fileContext) : null;
        results[index] = { path: filePath, diff, submodule };
      } catch (error) {
        const errorCode = errorField(error, 'code');
        const code = isString(errorCode) && GIT_PATH_ERROR_CODES.has(errorCode) ? errorCode : null;
        results[index] = { path: filePath, error: errorField(error, 'message') || 'Failed to get git diff', code };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, paths.length) }, worker));
  return results;
}

async function readDiff({ repoRoot, git }: RepositoryGitContext, fileContext: GitFileContext | null, { staged, contextLines, previousPath }: { staged: boolean; contextLines: number; previousPath?: string | undefined }) {
  try {
    const args = ['diff', '--no-color', '--full-index', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];

    if (!Number.isNaN(contextLines)) {
      args.push(`-U${Math.max(0, contextLines)}`);
    }

    if (staged) {
      args.push('--cached');
    }

    const paths = fileContext
      ? ['--', ...[previousPath, fileContext.repoPath].filter(Boolean).map((value) => `:(literal)${value}`)]
      : [];
    const diff = await git.raw([...args, ...paths]);
    if (fileContext && /^(?:diff --cc |diff --combined |\* Unmerged path )/m.test(diff)) {
      return git.raw([...args.filter((arg) => arg !== '--cached'), 'HEAD', '--', `:(literal)${fileContext.repoPath}`]);
    }
    if (diff && diff.trim().length > 0) {
      return diff;
    }

    if (staged) {
      return diff;
    }

    if (!fileContext) {
      return diff;
    }

    try {
      await git.raw(['ls-files', '--error-unmatch', '--', fileContext.repoPath]);
      return diff;
    } catch {
      if (fileContext.isSymbolicLink) {
        const target = await fsp.readlink(fileContext.absolutePath);
        return [
          `diff --git a/${fileContext.repoPath} b/${fileContext.repoPath}`,
          'new file mode 120000',
          '--- /dev/null',
          `+++ b/${fileContext.repoPath}`,
          '@@ -0,0 +1 @@',
          `+${target}`,
          '\\ No newline at end of file',
          '',
        ].join('\n');
      }

      return await getNoIndexDiff(repoRoot, fileContext.repoPath, contextLines);
    }
  } catch (error) {
    console.error('Failed to get Git diff:', error);
    throw error;
  }
}

export async function listUntrackedPaths(directory: string) {
  const { repoRoot } = await createRepositoryGitContext(directory);
  const result = await runGitCommand(repoRoot, [
    'ls-files',
    '--others',
    '--exclude-standard',
  ]);
  if (!result.success) {
    throw new Error(result.message || 'Failed to list untracked files');
  }
  return String(result.stdout || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export async function getUntrackedDiffs(directory: string, filePaths: string[] = [], { concurrency = 8, contextLines = 3 } = {}) {
  const paths = (Array.isArray(filePaths) ? filePaths : []).filter((value) => isString(value) && value);
  if (paths.length === 0) return [];

  const { directoryPath, directoryGit, repoRoot } = await createRepositoryGitContext(directory);
  const results = new Array<string>(paths.length).fill('');
  let cursor = 0;

  const worker = async () => {
    while (cursor < paths.length) {
      const index = cursor++;
      try {
        const fileContext = await resolveGitFileContext(directoryPath, directoryGit, paths[index], repoRoot);
        results[index] = await getNoIndexDiff(repoRoot, fileContext.repoPath, contextLines);
      } catch {
        results[index] = '';
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, paths.length) }, worker));
  return results;
}
