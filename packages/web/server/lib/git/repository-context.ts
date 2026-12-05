import path from 'path';
import fs from 'fs';
import { createGitPathError, GIT_PATH_IS_NESTED_REPOSITORY, GIT_PATH_IS_UNTRACKED_DIRECTORY, GIT_PATH_NOT_FOUND, resolveDirectoryEntry } from './directory-entry.js';
import { normalizeGitOutputPath } from './output-path.js';
import { createGitMutationQueueRunner, normalizeDirectoryPath } from './mutation-queue.js';
import { resolveGitRepositoryRoot } from './repository-root.js';
import { createGit, runGitCommand } from './git-exec.js';
import { isString } from '../shared/guards.js';
import type { SimpleGit } from 'simple-git';
import type { GitOptions, GitFileContext } from './service-contracts.js';

const fsp = fs.promises;

export const normalizePath = <Value>(value: Value) => {
  const normalized = normalizeDirectoryPath(value);
  if (!isString(normalized)) {
    return normalized;
  }
  return normalized.replace(/\\/g, '/');
};

export const withGitRepositoryMutationQueue = createGitMutationQueueRunner({ createGit });

export const normalizeFilePathList = <Paths>(paths: Paths) => Array.from(new Set<string>(
  (Array.isArray(paths) ? paths : [paths])
    .map((value) => String(value || '').trim())
    .filter(Boolean)
));

export const validateRepositoryFilePaths = (directoryPath: string, filePaths: string[]) => {
  const repoRoot = path.resolve(directoryPath);

  for (const filePath of filePaths) {
    const absoluteTarget = path.resolve(repoRoot, filePath);
    if (!absoluteTarget.startsWith(repoRoot + path.sep) && absoluteTarget !== repoRoot) {
      throw new Error(`Path is outside repository: ${filePath}`);
    }
  }
};

export const toGitPath = (value: string) => value.replace(/\\/g, '/');

export const isInsideOrSameDirectory = (root: string, target: string) => {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

export const toRepositoryRoot = (directoryPath: string, topLevel: string) => {
  const normalizedTopLevel = normalizeGitOutputPath(topLevel.trim());
  return path.isAbsolute(normalizedTopLevel)
    ? path.resolve(normalizedTopLevel)
    : path.resolve(directoryPath, normalizedTopLevel);
};

export const createRepositoryGitContext = async (directory: string, gitOptions: GitOptions = {}) => {
  const directoryPath = normalizeDirectoryPath(directory);
  if (!isString(directoryPath) || !directoryPath.trim()) {
    throw new Error('Git directory is required');
  }
  const directoryGit = await createGit(directoryPath, gitOptions);
  const repoRoot = await resolveGitRepositoryRoot(directoryPath, directoryGit);
  const git = path.resolve(directoryPath) === repoRoot ? directoryGit : await createGit(repoRoot, gitOptions);
  return { directoryPath, directoryGit, repoRoot, git };
};

export async function getRepositoryRoot(directory: string) {
  const { repoRoot } = await createRepositoryGitContext(directory);
  return repoRoot;
}

export const resolveGitInternalPath = async (repoRoot: string, git: SimpleGit, gitPath: string) => {
  const resolved = await git.raw(['rev-parse', '--git-path', gitPath]);
  return path.resolve(repoRoot, normalizeGitOutputPath(resolved.trim()));
};

const GITLINK_MODE = '160000';

export const readGitEntryMode = async (repoRoot: string, args: string[], repoPath: string) => {
  const result = await runGitCommand(repoRoot, args);
  if (!result.success) return null;
  for (const record of result.stdout.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab !== -1 && record.slice(tab + 1) === repoPath) {
      return record.slice(0, record.indexOf(' '));
    }
  }
  return null;
};

export const resolveGitFileContext = async (directoryPath: string, git: SimpleGit, filePath: string | undefined, repoRootOverride: string | null = null, { acceptUntrackedDirectory = false } = {}) => {
  if (filePath === undefined) throw new TypeError('Git file path is required');
  const repoRoot = repoRootOverride || await resolveGitRepositoryRoot(directoryPath, git);
  const candidates = Array.from(new Set([
    path.resolve(repoRoot, filePath),
    path.resolve(directoryPath, filePath),
  ]));
  let nestedRepository = false;
  let untrackedDirectory = false;

  for (const absolutePath of candidates) {
    if (!isInsideOrSameDirectory(repoRoot, absolutePath)) {
      continue;
    }

    const repoPath = toGitPath(path.relative(repoRoot, absolutePath));
    const worktreeEntry = await fsp.lstat(absolutePath).catch(() => null);
    const isSymbolicLink = worktreeEntry?.isSymbolicLink() ?? false;
    const existsInWorktree = worktreeEntry?.isFile() || isSymbolicLink;
    const indexMode = await readGitEntryMode(repoRoot, ['ls-files', '--stage', '-z', '--', `:(literal)${repoPath}`], repoPath);
    const headMode = await readGitEntryMode(repoRoot, ['ls-tree', '-z', 'HEAD', '--', repoPath], repoPath);

    if (existsInWorktree || indexMode || headMode) {
      return {
        absolutePath,
        repoPath,
        repoRoot,
        isSymbolicLink,
        isSubmodule: indexMode === GITLINK_MODE || headMode === GITLINK_MODE,
      };
    }

    if (worktreeEntry?.isDirectory()) {
      if (await fsp.lstat(path.join(absolutePath, '.git')).then(() => true, () => false)) {
        nestedRepository = true;
      } else if (acceptUntrackedDirectory && repoPath && filePath.endsWith('/')) {
        const entry = await resolveDirectoryEntry(runGitCommand, repoRoot, repoPath, absolutePath);
        if (entry) return entry;
        nestedRepository = true;
      } else {
        untrackedDirectory = true;
      }
    }
  }

  if (nestedRepository) throw createGitPathError(GIT_PATH_IS_NESTED_REPOSITORY, filePath);
  if (untrackedDirectory) throw createGitPathError(GIT_PATH_IS_UNTRACKED_DIRECTORY, filePath);
  throw createGitPathError(GIT_PATH_NOT_FOUND, filePath);
};

export const readSubmoduleState = async (repoRoot: string, fileContext: GitFileContext) => {
  const status = await runGitCommand(repoRoot, ['status', '--porcelain=v2', '-z', '--', `:(literal)${fileContext.repoPath}`]);
  if (!status.success) {
    throw new Error(status.message || 'Failed to read submodule status');
  }
  const record = status.stdout.split('\0').find((entry) => /^[12u] /.test(entry))?.split(' ');
  const hasConflict = record?.[0] === 'u';
  const readHead = async () => (await runGitCommand(repoRoot, ['rev-parse', '--verify', '--quiet', `HEAD:${fileContext.repoPath}`])).stdout.trim();
  const head = record && !hasConflict ? record[6] : await readHead();
  const index = hasConflict ? '' : (record ? record[7] : head);
  const flags = record ? record[2] : 'S...';
  const initialized = await fsp.lstat(path.join(fileContext.absolutePath, '.git')).then(() => true, () => false);
  const worktree = initialized ? await runGitCommand(fileContext.absolutePath, ['rev-parse', '--verify', 'HEAD']) : null;
  const commitOrNull = (value: string | undefined) => (value && !/^0+$/.test(value) ? value : null);

  return {
    headCommit: commitOrNull(head),
    indexCommit: commitOrNull(index),
    worktreeCommit: worktree?.success ? worktree.stdout.trim() : null,
    hasTrackedChanges: submoduleFlag(flags, 2) === 'M',
    hasUntrackedFiles: submoduleFlag(flags, 3) === 'U',
    hasConflict,
  };
};

export const submoduleFlag = (flags: string | undefined, index: number) => {
  if (flags === undefined) throw new TypeError(`Cannot read properties of undefined (reading '${index}')`);
  return flags[index];
};
