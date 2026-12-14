import fs from 'fs';
import path from 'path';

import { errorField, getGitBinary, gitCommandDefaultTimeoutMs, runGitCommand } from './git-exec.js';
import { execFileAsync } from './reachable-disk.js';
import { createRepositoryGitContext, readSubmoduleState, resolveGitFileContext, toGitPath } from './repository-context.js';
import { isNonNullObject, isString } from '../shared/guards.js';

import type { DiffOptions } from './service-contracts.js';

const fsp = fs.promises;

const resolveGitCommitFilePath = async (repoRoot: string, hash: string, candidates: string[]) => {
  for (const candidate of candidates) {
    const [originalTreeResult, modifiedTreeResult] = await Promise.all([
      runGitCommand(repoRoot, ['ls-tree', '--name-only', `${hash}^`, '--', candidate]),
      runGitCommand(repoRoot, ['ls-tree', '--name-only', hash, '--', candidate]),
    ]);

    if ((originalTreeResult.success && originalTreeResult.stdout.trim()) || (modifiedTreeResult.success && modifiedTreeResult.stdout.trim())) {
      return candidate;
    }
  }

  throw new Error('Invalid file path');
};

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp', 'avif'];

const OFFICE_DOCUMENT_EXTENSIONS = ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'];

const BINARY_SNIFF_BYTES = 8192;

function isImageFile(filePath: string) {
  const ext = filePath.split('.').pop()?.toLowerCase();
  return IMAGE_EXTENSIONS.includes(ext || '');
}

function isOfficeDocument(filePath: string) {
  const ext = filePath.split('.').pop()?.toLowerCase();
  return OFFICE_DOCUMENT_EXTENSIONS.includes(ext || '');
}

function getImageMimeType(filePath: string) {
  const ext = filePath.split('.').pop()?.toLowerCase();
  const mimeMap = {
    'png': 'image/png',
    'jpg': 'image/jpeg',
    'jpeg': 'image/jpeg',
    'gif': 'image/gif',
    'svg': 'image/svg+xml',
    'webp': 'image/webp',
    'ico': 'image/x-icon',
    'bmp': 'image/bmp',
    'avif': 'image/avif',
  };
  const isMimeExtension = (value: unknown): value is keyof typeof mimeMap => isString(value) && Object.hasOwn(mimeMap, value);
  return isMimeExtension(ext) ? mimeMap[ext] : 'application/octet-stream';
}

const parseIsBinaryFromNumstat = (raw: string | undefined) => {
  const text = String(raw || '').trim();
  if (!text) {
    return false;
  }

  const firstLine = text.split('\n').map((line) => line.trim()).find(Boolean) || '';
  const [added, deleted] = firstLine.split('\t');
  return added === '-' || deleted === '-';
};

const looksBinaryBySniff = async (absolutePath: string) => {
  try {
    const handle = await fsp.open(absolutePath, 'r');
    try {
      const buffer = Buffer.alloc(BINARY_SNIFF_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, BINARY_SNIFF_BYTES, 0);
      if (bytesRead <= 0) {
        return false;
      }
      return buffer.subarray(0, bytesRead).includes(0);
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
};

const isBinaryDiff = async (directoryPath: string, filePath: string, staged: boolean) => {
  const args = ['diff', '--numstat'];
  if (staged) {
    args.push('--cached');
  }
  args.push('--', filePath);

  const result = await runGitCommand(directoryPath, args);
  if (parseIsBinaryFromNumstat(result.stdout)) {
    return true;
  }

  if (!staged) {
    const tracked = await runGitCommand(directoryPath, ['ls-files', '--error-unmatch', '--', filePath]).then((r) => r.success);
    if (!tracked) {
      const noIndex = await runGitCommand(directoryPath, ['diff', '--no-index', '--numstat', '--', '/dev/null', filePath]);
      if (parseIsBinaryFromNumstat(noIndex.stdout) || parseIsBinaryFromNumstat(noIndex.stderr) || parseIsBinaryFromNumstat(noIndex.message)) {
        return true;
      }
      const text = `${noIndex.stdout || ''}\n${noIndex.stderr || ''}\n${noIndex.message || ''}`.toLowerCase();
      if (text.includes('binary files') || text.includes('git binary patch')) {
        return true;
      }
    }
  }

  return false;
};

export async function getFileDiff(directory: string, { path: filePath, staged = false, previousPath }: DiffOptions = {}) {
  if (!directory || !filePath) {
    throw new Error('directory and path are required for getFileDiff');
  }

  const { directoryPath, directoryGit, repoRoot, git } = await createRepositoryGitContext(directory);
  const isImage = isImageFile(filePath) || isOfficeDocument(filePath);
  const mimeType = isImage ? getImageMimeType(filePath) : null;
  const fileContext = await resolveGitFileContext(directoryPath, directoryGit, filePath, repoRoot);
  const { absolutePath, repoPath, isSymbolicLink } = fileContext;
  const originalRepoPath = previousPath || repoPath;

  if (fileContext.isSubmodule) {
    const submodule = await readSubmoduleState(repoRoot, fileContext);
    const describeCommit = (commit: string | null) => (commit ? `Subproject commit ${commit}\n` : '');
    return {
      original: describeCommit(submodule.headCommit),
      modified: describeCommit(staged ? submodule.indexCommit : submodule.worktreeCommit),
      path: filePath,
      isBinary: false,
      submodule,
    };
  }

  const conflicted = Boolean((await git.raw(['ls-files', '--unmerged', '-z', '--', `:(literal)${repoPath}`])).length);
  const readIndex = staged && !conflicted;

  if (!isImage && !isSymbolicLink) {
    const isBinaryBySniff = await looksBinaryBySniff(absolutePath);
    const isBinary = isBinaryBySniff || (await isBinaryDiff(repoRoot, repoPath, readIndex));
    if (isBinary) {
      return {
        original: '',
        modified: '',
        path: filePath,
        isBinary: true,
      };
    }
  }

  const originalRevisions = staged || conflicted
    ? [`HEAD:${originalRepoPath}`]
    : [...new Set([`:${repoPath}`, `:${originalRepoPath}`, `HEAD:${originalRepoPath}`])];
  let original = '';
  for (const revision of originalRevisions) {
    try {
      if (isImage) {
        const { stdout } = await execFileAsync(getGitBinary(), ['show', revision], {
          cwd: repoRoot,
          encoding: 'buffer',
          windowsHide: true,
          maxBuffer: 50 * 1024 * 1024,
          timeout: gitCommandDefaultTimeoutMs(),
          killSignal: 'SIGKILL',
        });
        if (stdout && stdout.length > 0) {
          original = `data:${mimeType};base64,${stdout.toString('base64')}`;
          break;
        }
      } else {
        original = await git.show([revision]);
        break;
      }
    } catch {
      void 0;
    }
  }

  let modified = '';
  try {
    if (readIndex) {
      if (isImage) {
        const { stdout } = await execFileAsync(getGitBinary(), ['show', `:${repoPath}`], {
          cwd: repoRoot,
          encoding: 'buffer',
          windowsHide: true,
          maxBuffer: 50 * 1024 * 1024,
          timeout: gitCommandDefaultTimeoutMs(),
          killSignal: 'SIGKILL',
        });
        if (stdout && stdout.length > 0) {
          modified = `data:${mimeType};base64,${stdout.toString('base64')}`;
        }
      } else {
        modified = await git.show([`:${repoPath}`]);
      }
    } else {
      if (isSymbolicLink) {
        modified = await fsp.readlink(absolutePath);
      } else {
        const stat = await fsp.stat(absolutePath);
        if (!stat.isFile()) {
          return {
            original: original.replace(/\r\n/g, '\n'),
            modified: '',
            path: filePath,
            isBinary: false,
          };
        }
        if (isImage) {
          const buffer = await fsp.readFile(absolutePath);
          modified = `data:${mimeType};base64,${buffer.toString('base64')}`;
        } else {
          modified = await fsp.readFile(absolutePath, 'utf8');
        }
      }
    }
  } catch (error) {
    if (error && isNonNullObject(error) && errorField(error, 'code') === 'ENOENT') {
      modified = '';
    } else {
      console.error('Failed to read modified file contents for diff:', error);
      throw error;
    }
  }

  return {
    original: original.replace(/\r\n/g, '\n'),
    modified: modified.replace(/\r\n/g, '\n'),
    path: filePath,
    isBinary: false,
  };
}

export async function getCommitFileDiff(directory: string, hash: string, filePath: string, isBinary: boolean, previousPath?: string) {
  if (!directory || !hash || !filePath) {
    throw new Error('directory, hash, and path are required for getCommitFileDiff');
  }

  const isDocument = isOfficeDocument(filePath);
  if (isBinary && !isDocument) {
    return { original: '', modified: '', isBinary: true };
  }

  const { directoryPath, repoRoot } = await createRepositoryGitContext(directory);
  const candidates = Array.from(new Set([
    toGitPath(path.relative(repoRoot, path.resolve(repoRoot, filePath))),
    toGitPath(path.relative(repoRoot, path.resolve(directoryPath, filePath))),
  ])).filter((candidate) => candidate && !candidate.startsWith('..') && !path.isAbsolute(candidate));

  if (isDocument) {
    const readRevision = async (revision: string, candidate: string) => {
      try {
        const { stdout } = await execFileAsync(getGitBinary(), ['show', `${revision}:${candidate}`], {
          cwd: repoRoot,
          encoding: 'buffer',
          windowsHide: true,
          maxBuffer: 50 * 1024 * 1024,
          timeout: gitCommandDefaultTimeoutMs(),
          killSignal: 'SIGKILL',
        });
        return stdout.length > 0 ? `data:application/octet-stream;base64,${stdout.toString('base64')}` : '';
      } catch {
        return '';
      }
    };
    for (const candidate of candidates) {
      const parentPath = previousPath ? toGitPath(path.relative(repoRoot, path.resolve(path.dirname(path.resolve(repoRoot, candidate)), path.relative(path.dirname(filePath), previousPath)))) : candidate;
      const [original, modified] = await Promise.all([readRevision(`${hash}^`, parentPath), readRevision(hash, candidate)]);
      if (modified || (original && !previousPath)) return { original, modified, isBinary: false };
    }
    return { original: '', modified: '', isBinary: true };
  }

  let originalResult = null;
  let modifiedResult = null;

  for (const candidate of candidates) {
    const [candidateOriginalResult, candidateModifiedResult] = await Promise.all([
      runGitCommand(repoRoot, ['show', `${hash}^:${candidate}`]),
      runGitCommand(repoRoot, ['show', `${hash}:${candidate}`]),
    ]);

    if (candidateOriginalResult.success || candidateModifiedResult.success) {
      originalResult = candidateOriginalResult;
      modifiedResult = candidateModifiedResult;
      break;
    }
  }

  if (!originalResult || !modifiedResult) {
    const resolvedPath = await resolveGitCommitFilePath(repoRoot, hash, candidates);
    [originalResult, modifiedResult] = await Promise.all([
      runGitCommand(repoRoot, ['show', `${hash}^:${resolvedPath}`]),
      runGitCommand(repoRoot, ['show', `${hash}:${resolvedPath}`]),
    ]);
  }

  const original = originalResult.success ? originalResult.stdout : '';
  const modified = modifiedResult.success ? modifiedResult.stdout : '';

  if (!originalResult.success && !modifiedResult.success) {
    throw new Error(`Failed to read file content at commit ${hash}: ${originalResult.stderr || modifiedResult.stderr}`);
  }

  return { original, modified, isBinary: false };
}
