import fs from 'fs';
import os from 'os';
import path from 'path';

import { GIT_PATH_NOT_FOUND } from './directory-entry.js';
import { parseRemoteBranchRef } from './existing-branch-refs.js';
import { createGit, errorField, getGitBinary, gitCommandDefaultTimeoutMs, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { execFileAsync } from './reachable-disk.js';
import { createRemoteRefRefresher } from './refresh-remote-ref.js';
import { createRepositoryGitContext, isInsideOrSameDirectory, resolveGitFileContext, toGitPath, withGitRepositoryMutationQueue } from './repository-context.js';
import { isString } from '../shared/guards.js';

import type { RangeOptions, RepositoryGitContext } from './service-contracts.js';
import type { SimpleGit } from 'simple-git';

const fsp = fs.promises;

const refResolvesToCommit = async (git: SimpleGit, ref: string) => git
  .raw(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  .then((value) => Boolean(String(value || '').trim()))
  .catch(() => false);

export const refreshRemoteRef = createRemoteRefRefresher({ createRepositoryGitContext, runGitCommand, withMutationQueue: withGitRepositoryMutationQueue });

export const fetchRemoteBranchRef = async (primaryWorktree: string, remoteName: string, branchName: string) => {
  const remote = String(remoteName || '').trim();
  const branch = String(branchName || '').trim();
  if (!remote || !branch) {
    return;
  }

  const refspec = `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`;
  await withGitRepositoryMutationQueue(primaryWorktree, async () => {
    await runGitCommandOrThrow(
      primaryWorktree,
      ['fetch', '--', remote, refspec],
      `Failed to fetch ${remote}/${branch}`
    );
  });
};

async function assertRangeRefsResolve(git: SimpleGit, repoRoot: string, refs: string[]) {
  for (const ref of refs) {
    if (await refResolvesToCommit(git, ref)) continue;
    const remoteRef = parseRemoteBranchRef(ref);
    const remotes = remoteRef ? await git.getRemotes().catch(() => []) : [];
    if (remoteRef && remoteRef.branch !== 'HEAD' && remotes.some((entry) => entry?.name === remoteRef.remote)) {
      await fetchRemoteBranchRef(repoRoot, remoteRef.remote, remoteRef.branch).catch(() => undefined);
      if (await refResolvesToCommit(git, ref)) continue;
    }
    throw new Error(`Ref "${ref}" is not available locally. Fetch it before comparing.`);
  }
}

async function runWorkingTreeRangeDiff(context: RepositoryGitContext, baseRef: string, headRef: string, args: string[], paths: string[] = []) {
  const { git, repoRoot } = context;
  const readHead = async () => {
    const commit = (await git.raw(['rev-parse', '--verify', 'HEAD'])).trim();
    const ref = (await git.raw(['symbolic-ref', '--quiet', 'HEAD'])).trim();
    return `${commit}\n${ref}`;
  };
  const startingHead = await readHead();
  const [headCommit = '', currentRef] = startingHead.split('\n');
  const requestedRef = (await git.raw(['rev-parse', '--verify', '--symbolic-full-name', '--end-of-options', headRef])).trim();
  if (requestedRef !== currentRef) {
    throw new Error('Working-tree comparisons require the checked-out branch. Refresh and try again.');
  }
  const mergeBase = (await git.raw(['merge-base', baseRef, headCommit])).trim();
  const readDiff = async (comparisonGit: SimpleGit) => {
    const output = await comparisonGit.raw([...args, mergeBase, '--', ...paths]);
    if (await readHead() !== startingHead) {
      throw new Error('The checked-out branch changed during comparison. Refresh and try again.');
    }
    return { output, mergeBase };
  };
  const untracked = await git.raw(['--literal-pathspecs', 'ls-files', '--others', '--exclude-standard', '-z', '--', ...paths]);
  if (!untracked) return readDiff(git);

  const temporaryDirectory = await fsp.mkdtemp(path.join(os.tmpdir(), 'ohpichamber-branch-diff-'));
  try {
    const indexPath = (await git.raw(['rev-parse', '--git-path', 'index'])).trim();
    const temporaryIndex = path.join(temporaryDirectory, 'index');
    await fsp.copyFile(path.resolve(repoRoot, indexPath), temporaryIndex);
    const pathspecFile = path.join(temporaryDirectory, 'paths');
    await fsp.writeFile(pathspecFile, untracked);
    const comparisonGit = await createGit(repoRoot, {
      extraEnv: { GIT_INDEX_FILE: temporaryIndex, GIT_LITERAL_PATHSPECS: '1' },
    });
    await comparisonGit.raw(['add', '--intent-to-add', '--pathspec-from-file=' + pathspecFile, '--pathspec-file-nul']);
    return await readDiff(comparisonGit);
  } finally {
    await fsp.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function getRangeDiff(directory: string, { base, head, path: filePath, previousPath, contextLines = 3, includeWorkingTree = false }: RangeOptions = {}) {
  const { directoryPath, directoryGit, repoRoot, git } = await createRepositoryGitContext(directory);
  const baseRef = isString(base) ? base.trim() : '';
  const headRef = isString(head) ? head.trim() : '';
  if (!baseRef || !headRef) {
    throw new Error('base and head are required');
  }

  await assertRangeRefsResolve(git, repoRoot, [baseRef, headRef]);

  const args = ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];
  if (!Number.isNaN(contextLines)) {
    args.push(`-U${Math.max(0, contextLines)}`);
  }
  const paths = [];
  if (filePath) {
    try {
      const fileContext = await resolveGitFileContext(directoryPath, directoryGit, filePath, repoRoot);
      paths.push(...[previousPath, fileContext.repoPath].filter((value): value is string => Boolean(value)));
    } catch (error) {
      if (errorField(error, 'code') !== GIT_PATH_NOT_FOUND) throw error;
      const mergeBase = (await git.raw(['merge-base', baseRef, headRef])).trim();
      for (const root of new Set([repoRoot, directoryPath])) {
        const target = path.resolve(root, filePath);
        if (!isInsideOrSameDirectory(repoRoot, target)) continue;
        const repoPath = toGitPath(path.relative(repoRoot, target));
        const exists = await git.raw(['cat-file', '-e', `${mergeBase}:${repoPath}`]).then(() => true).catch(() => false);
        if (exists) {
          paths.push(repoPath);
          break;
        }
      }
      if (paths.length === 0) throw error;
    }
  }
  if (includeWorkingTree) {
    return (await runWorkingTreeRangeDiff({ git, repoRoot }, baseRef, headRef, args, paths)).output;
  }
  args.push(`${baseRef}...${headRef}`, '--', ...paths);
  const diff = await git.raw(args);
  return diff;
}

export async function getRangeFileVersions(directory: string, { base, head, path: filePath, previousPath, includeWorkingTree = false }: RangeOptions = {}) {
  const { directoryPath, repoRoot, git } = await createRepositoryGitContext(directory);
  const baseRef = String(base ?? '').trim();
  const headRef = String(head ?? '').trim();
  if (!baseRef || !headRef || !filePath) throw new Error('base, head and path are required');
  await assertRangeRefsResolve(git, repoRoot, [baseRef, headRef]);
  const headCommit = (await git.raw(['rev-parse', '--verify', '--end-of-options', `${headRef}^{commit}`])).trim();
  const mergeBase = (await git.raw(['merge-base', baseRef, headCommit])).trim();
  const absolutePath = path.resolve(directoryPath, filePath);
  const candidates = new Set([path.resolve(repoRoot, filePath), absolutePath]);
  const repoPaths = Array.from(candidates)
    .filter((candidate) => isInsideOrSameDirectory(repoRoot, candidate))
    .map((candidate) => toGitPath(path.relative(repoRoot, candidate)));
  const readRevision = async (revision: string, repoPath: string) => {
    try {
      const { stdout } = await execFileAsync(getGitBinary(), ['show', `${revision}:${repoPath}`], {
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
  for (const repoPath of repoPaths) {
    const basePath = previousPath ? toGitPath(path.relative(repoRoot, path.resolve(path.dirname(path.join(repoRoot, repoPath)), path.relative(path.dirname(filePath), previousPath)))) : repoPath;
    const original = await readRevision(mergeBase, basePath);
    let modified = '';
    if (includeWorkingTree) {
      modified = await fsp.readFile(path.join(repoRoot, repoPath))
        .then((bytes) => `data:application/octet-stream;base64,${bytes.toString('base64')}`)
        .catch(() => '');
    } else {
      modified = await readRevision(headCommit, repoPath);
    }
    if (modified || (original && !previousPath)) return { original, modified };
  }
  return { original: '', modified: '' };
}

export async function getRangeFiles(directory: string, { base, head, includeWorkingTree = false }: RangeOptions = {}) {
  const { git, repoRoot } = await createRepositoryGitContext(directory);
  const baseRef = isString(base) ? base.trim() : '';
  const headRef = isString(head) ? head.trim() : '';
  if (!baseRef || !headRef) {
    throw new Error('base and head are required');
  }

  await assertRangeRefsResolve(git, repoRoot, [baseRef, headRef]);

  const args = ['diff', '--name-status', '-z', '-C'];
  const workingTree = includeWorkingTree
    ? await runWorkingTreeRangeDiff({ git, repoRoot }, baseRef, headRef, args)
    : null;
  const raw = workingTree ? workingTree.output : await git.raw([...args, `${baseRef}...${headRef}`, '--']);
  const tokens = String(raw || '').split('\0');
  const files = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const status = (tokens[index] || '').trim();
    if (!status) continue;
    const isRenameOrCopy = status.startsWith('R') || status.startsWith('C');
    const previousPath = isRenameOrCopy ? tokens[index + 1] || undefined : undefined;
    const path = isRenameOrCopy ? (tokens[index + 2] || '') : (tokens[index + 1] || '');
    index += isRenameOrCopy ? 2 : 1;
    if (path) {
      files.push({ path, status: status.charAt(0), previousPath });
    }
  }
  if (!workingTree) return files;
  return Promise.all(files.map(async (file) => ({
    ...file,
    revision: `${workingTree.mergeBase}:${await readWorkingFileSignature(path.join(repoRoot, file.path))}`,
  })));
}

async function readWorkingFileSignature(absolutePath: string) {
  try {
    const stat = await fsp.lstat(absolutePath, { bigint: true });
    return `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.mode}:${stat.ino}`;
  } catch {
    return 'missing';
  }
}
