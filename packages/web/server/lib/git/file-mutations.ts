import fs from 'fs';
import os from 'os';
import path from 'path';

import { GIT_PATH_NOT_FOUND, mutationPaths } from './directory-entry.js';
import { errorField, gitMutationTimeoutMs } from './git-exec.js';
import { normalizeDirectoryPath } from './mutation-queue.js';
import { createRepositoryGitContext, isInsideOrSameDirectory, resolveGitFileContext, validateRepositoryFilePaths, withGitRepositoryMutationQueue } from './repository-context.js';
import { parseGitErrorText } from '../shared/git-error-text.js';
import { isString } from '../shared/guards.js';
import { getDiff } from './diff.js';

import type { HunkAction } from './service-contracts.js';

const fsp = fs.promises;

type MutationContext = Awaited<ReturnType<typeof createRepositoryGitContext>>;

export async function resolveMutationPath(context: MutationContext, filePath: string, acceptUntrackedDirectory = false) {
  if (filePath.includes('\0') || filePath.includes('\uFFFD')) throw new Error('A Git path could not be read as UTF-8.');
  const { directoryPath, directoryGit, repoRoot, git } = context;
  const relative = (absolute: string) => path.relative(repoRoot, absolute).split(path.sep).join('/');
  try {
    const file = await resolveGitFileContext(directoryPath, directoryGit, filePath, repoRoot, { acceptUntrackedDirectory });
    return relative(file.absolutePath) + (file.repoPath.endsWith('/') ? '/' : '');
  } catch (error) {
    if (errorField(error, 'code') !== GIT_PATH_NOT_FOUND) throw error;
    const head = (await git.raw(['rev-parse', '--verify', '--quiet', 'HEAD'])).trim();
    if (head) {
      for (const base of new Set([repoRoot, directoryPath])) {
        const absolute = path.resolve(base, filePath);
        if (!isInsideOrSameDirectory(repoRoot, absolute)) continue;
        const name = relative(absolute);
        const entry = await git.raw(['--literal-pathspecs', 'ls-tree', '-z', '--name-only', head, '--', name]);
        if (entry === name + '\0') return name;
      }
    }
    throw error;
  }
}

export async function revertFile(directory: string, filePath: string, options: { scope?: unknown } = {}) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const context = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    const { git } = context;
    const repoPath = await resolveMutationPath(context, filePath);
    const listing = await git.raw(['--literal-pathspecs', 'ls-files', '-z', '--', repoPath]).catch((error) => {
      throw new Error('Failed to inspect the index before reverting', { cause: error });
    });
    const tracked = listing.split('\0').includes(repoPath);
    const workingOnly = options?.scope === 'working';
    if (listing && !tracked) throw new Error('Expected a single file to revert.');

    if (workingOnly && tracked) {
      await git.raw(['--literal-pathspecs', 'restore', '--worktree', '--', repoPath]);
      return;
    }
    if (!workingOnly) {
      const head = (await git.raw(['rev-parse', '--verify', '--quiet', 'HEAD'])).trim();
      const deleted = !tracked && head && await git.raw([
        '--literal-pathspecs', 'diff', '--cached', '--no-renames', '--name-only', '-z', '--', repoPath,
      ]);
      if (deleted && deleted !== repoPath + '\0') throw new Error('Expected a single file to revert.');
      if (tracked || deleted) {
        if (head) {
          await git.raw(['--literal-pathspecs', 'restore', '--source=' + head, '--staged', '--worktree', '--', repoPath]);
        } else {
          await git.raw(['--literal-pathspecs', 'rm', '-f', '--', repoPath]);
        }
        return;
      }
    }

    await git.raw(['--literal-pathspecs', 'clean', '-f', '--', repoPath]);
  });
}

const HUNK_ACTION_FLAGS = {
  stage: ['--cached'],
  unstage: ['--cached', '--reverse'],
  discard: ['--reverse'],
} satisfies Record<HunkAction, string[]>;

const parsePatchPathToken = (line: string): string | null => {
  const value = String(line || '').replace(/^(?:-{3}|\+{3})\s+/, '');
  if (!value || value === '/dev/null') {
    return null;
  }

  if (value.startsWith('"')) {
    let token = '"';
    let escaped = false;
    for (let index = 1; index < value.length; index += 1) {
      const char = value[index];
      token += char;
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        break;
      }
    }

    try {
      const parsed: unknown = JSON.parse(token);
      if (isString(parsed)) return parsed;
      throw new TypeError('Invalid quoted patch path');
    } catch {
      return token.slice(1, token.endsWith('"') ? -1 : undefined);
    }
  }

  return value.split('\t', 1)[0] || null;
};

const normalizePatchTargetPath = (value: string | null) => {
  if (!value || value === '/dev/null') {
    return null;
  }
  return value.replace(/^[ab]\//, '');
};

const extractPatchTargetPath = (patch: string) => {
  const firstHunk = patch.search(/^@@\s/m);
  const header = firstHunk < 0 ? patch : patch.slice(0, firstHunk);
  const matches = [...header.matchAll(/^(?:-{3}|\+{3})\s+.+$/gm)];
  const realTargets = matches
    .map((match) => normalizePatchTargetPath(parsePatchPathToken(match[0])))
    .filter(Boolean);
  return realTargets.at(-1) || null;
};

const writeTempPatchFile = async (patch: string) => {
  const tmpDir = os.tmpdir();
  const tmpPath = path.join(tmpDir, `ohpichamber-hunk-${Date.now()}-${Math.random().toString(36).slice(2)}.patch`);
  await fsp.writeFile(tmpPath, patch, 'utf8');
  return tmpPath;
};

export async function applyHunk(directory: string, filePath: string, options: { action?: HunkAction; patch?: string } = {}) {
  const action = options?.action;
  if (!action || !HUNK_ACTION_FLAGS[action]) {
    throw new Error('Invalid hunk action');
  }
  const patch = isString(options?.patch) ? options.patch : '';
  if (!patch.trim()) {
    throw new Error('patch is required to apply a hunk');
  }
  if (!/^@@\s/m.test(patch)) {
    throw new Error('patch does not contain a hunk header');
  }

  return withGitRepositoryMutationQueue(directory, async () => {
    const { directoryPath, directoryGit, repoRoot, git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    const fileContext = await resolveGitFileContext(directoryPath, directoryGit, filePath, repoRoot);
    validateRepositoryFilePaths(repoRoot, [fileContext.repoPath]);

    if (await git.raw(['ls-files', '--unmerged', '-z', '--', `:(literal)${fileContext.repoPath}`])) {
      throw new Error('Resolve the merge conflict before editing hunks.');
    }
    const current = await getDiff(directory, { path: filePath, staged: action === 'unstage', contextLines: 3 });
    const starts = [...current.matchAll(/^@@\s/gm)].map((match) => match.index);
    const header = current.slice(0, starts[0] ?? 0);
    const isCurrentHunk = starts.some((start, index) => (
      header + current.slice(start, starts[index + 1] ?? current.length) === patch
    ));
    if (!isCurrentHunk) {
      const targetPath = extractPatchTargetPath(patch);
      if (targetPath && targetPath !== fileContext.repoPath && targetPath !== filePath) {
        throw new Error('patch target path does not match the requested file');
      }
      throw new Error('Hunk no longer applies — refresh and try again.');
    }

    const flags = HUNK_ACTION_FLAGS[action];
    let tmpPath = null;
    try {
      tmpPath = await writeTempPatchFile(patch);

      try {
        await git.raw(['apply', ...flags, '--check', tmpPath]);
      } catch (checkError) {
        const text = parseGitErrorText(checkError) ?? '';
        throw new Error(
          text
            ? `Hunk no longer applies — refresh and try again.\n${text}`
            : 'Hunk no longer applies — refresh and try again.'
        );
      }

      await git.raw(['apply', ...flags, tmpPath]);
    } finally {
      if (tmpPath) {
        await fsp.rm(tmpPath, { force: true }).catch(() => { });
      }
    }
  });
}

async function _collectDiffs(directory: string, files: string[] = []) {
  const results = [];
  for (const filePath of files) {
    try {
      const diff = await getDiff(directory, { path: filePath });
      if (diff && diff.trim().length > 0) {
        results.push({ path: filePath, diff });
      }
    } catch (error) {
      console.error(`Failed to diff ${filePath}:`, error);
    }
  }
  return results;
}

async function _stageFile(directory: string, filePath: string) {
  await stageFiles(directory, [filePath]);
}

export async function stageFiles<Paths>(directory: string, paths: Paths) {
  if (!directory) {
    throw new Error('directory and path are required for stageFile');
  }

  const filePaths = mutationPaths(paths);
  if (filePaths.length === 0) {
    throw new Error('directory and path are required for stageFile');
  }
  validateRepositoryFilePaths(normalizeDirectoryPath(directory), filePaths);

  await withGitRepositoryMutationQueue(directory, async () => {
    const context = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    const repoPaths = await Promise.all(filePaths.map((filePath) => resolveMutationPath(context, filePath, true)));
    validateRepositoryFilePaths(context.repoRoot, repoPaths);
    await context.git.raw(['--literal-pathspecs', 'add', '--', ...repoPaths]);
  });
}

async function _unstageFile(directory: string, filePath: string) {
  await unstageFiles(directory, [filePath]);
}

export async function unstageFiles<Paths>(directory: string, paths: Paths) {
  if (!directory) {
    throw new Error('directory and path are required for unstageFile');
  }

  const filePaths = mutationPaths(paths);
  if (filePaths.length === 0) {
    throw new Error('directory and path are required for unstageFile');
  }
  validateRepositoryFilePaths(normalizeDirectoryPath(directory), filePaths);

  await withGitRepositoryMutationQueue(directory, async () => {
    const context = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    const repoPaths = await Promise.all(filePaths.map((filePath) => resolveMutationPath(context, filePath)));
    validateRepositoryFilePaths(context.repoRoot, repoPaths);
    await context.git.raw(['--literal-pathspecs', 'reset', '-q', '--', ...repoPaths]);
  });
}
