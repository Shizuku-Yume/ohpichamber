import fs from 'fs';
import os from 'os';
import path from 'path';

import { createGit, errorField, gitMutationTimeoutMs } from './git-exec.js';
import { normalizeDirectoryPath } from './mutation-queue.js';
import { createRepositoryGitContext, normalizeFilePathList, resolveGitFileContext, validateRepositoryFilePaths, withGitRepositoryMutationQueue } from './repository-context.js';
import { resolveGitRepositoryRoot } from './repository-root.js';
import { parseGitErrorText } from '../shared/git-error-text.js';
import { isNonNullObject, isString } from '../shared/guards.js';
import { getDiff } from './diff.js';

import type { HunkAction } from './service-contracts.js';

const fsp = fs.promises;

export async function revertFile(directory: string, filePath: string, options: { scope?: unknown } = {}) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const scope = options?.scope === 'working' ? 'working' : 'all';
    const directoryPath = normalizeDirectoryPath(directory);
    const directoryGit = await createGit(directoryPath, { stallTimeoutMs: gitMutationTimeoutMs() });
    const repoRoot = await resolveGitRepositoryRoot(directoryPath, directoryGit);
    const { absolutePath, repoPath } = await resolveGitFileContext(directoryPath, directoryGit, filePath, repoRoot);
    const git = await createGit(repoRoot, { stallTimeoutMs: gitMutationTimeoutMs() });

    const listing = await git.raw(['ls-files', '-z', '--', repoPath]).catch((error) => {
      throw new Error('Failed to inspect the index before reverting', { cause: error });
    });
    const isTracked = String(listing || '').split('\0').some((entry) => entry.trim().length > 0);

    if (!isTracked) {
      try {
        await git.raw(['clean', '-f', '-d', '--', repoPath]);
        return;
      } catch {
        try {
          await fsp.rm(absolutePath, { recursive: true, force: true });
          return;
        } catch (fsError) {
          if (fsError && isNonNullObject(fsError) && errorField(fsError, 'code') === 'ENOENT') {
            return;
          }
          console.error('Failed to remove untracked file during revert:', fsError);
          throw fsError;
        }
      }
    }

    if (scope === 'all') {
      try {
        await git.raw(['restore', '--staged', '--', repoPath]);
      } catch {
        try {
          await git.raw(['reset', 'HEAD', '--', repoPath]);
        } catch (resetError) {
          console.error('Failed to unstage during revert fallback; the working tree is reverted but the index still has the file staged:', resetError);
          throw resetError;
        }
      }
    }

    try {
      await git.raw(['restore', '--', repoPath]);
    } catch {
      try {
        await git.raw(['checkout', '--', repoPath]);
      } catch (fallbackError) {
        console.error('Failed to revert git file:', fallbackError);
        throw fallbackError;
      }
    }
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

  const filePaths = normalizeFilePathList(paths);
  if (filePaths.length === 0) {
    throw new Error('directory and path are required for stageFile');
  }
  validateRepositoryFilePaths(normalizeDirectoryPath(directory), filePaths);

  await withGitRepositoryMutationQueue(directory, async () => {
    const { directoryPath, directoryGit, repoRoot, git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    const repoPaths = Array.from(new Set(await Promise.all(filePaths.map(async (filePath) => {
      const fileContext = await resolveGitFileContext(directoryPath, directoryGit, filePath, repoRoot, { acceptUntrackedDirectory: true });
      return fileContext.repoPath;
    }))));
    validateRepositoryFilePaths(repoRoot, repoPaths);
    await git.raw(['add', '--', ...repoPaths]).catch(async (error) => {
      const gitErrorText = parseGitErrorText(error) ?? '';
      const isPathspecError = gitErrorText.includes('pathspec') && gitErrorText.includes('did not match any files');
      if (!isPathspecError) {
        throw error;
      }

      for (const repoPath of repoPaths) {
        await git.raw(['add', '--', repoPath]).catch((perPathError) => {
          const perPathText = parseGitErrorText(perPathError) ?? '';
          const perPathIsPathspecError =
            perPathText.includes('pathspec') && perPathText.includes('did not match any files');
          if (!perPathIsPathspecError) {
            throw perPathError;
          }
        });
      }
    });
  });
}

async function _unstageFile(directory: string, filePath: string) {
  await unstageFiles(directory, [filePath]);
}

export async function unstageFiles<Paths>(directory: string, paths: Paths) {
  if (!directory) {
    throw new Error('directory and path are required for unstageFile');
  }

  const filePaths = normalizeFilePathList(paths);
  if (filePaths.length === 0) {
    throw new Error('directory and path are required for unstageFile');
  }
  validateRepositoryFilePaths(normalizeDirectoryPath(directory), filePaths);

  await withGitRepositoryMutationQueue(directory, async () => {
    const { directoryPath, directoryGit, repoRoot, git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    const repoPaths = Array.from(new Set(await Promise.all(filePaths.map(async (filePath) => {
      const fileContext = await resolveGitFileContext(directoryPath, directoryGit, filePath, repoRoot);
      return fileContext.repoPath;
    }))));
    validateRepositoryFilePaths(repoRoot, repoPaths);
    await git.raw(['restore', '--staged', '--', ...repoPaths]).catch(async () => {
      await git.raw(['reset', 'HEAD', '--', ...repoPaths]);
    });
  });
}
