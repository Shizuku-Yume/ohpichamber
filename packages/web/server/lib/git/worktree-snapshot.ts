import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'node:crypto';
import { normalizeDirectoryPath } from './mutation-queue.js';
import { buildGitEnv, getGitBinary, gitMutationTimeoutMs, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { withGitRepositoryMutationQueue } from './repository-context.js';
import { execFileAsync } from './reachable-disk.js';
import { isString } from '../shared/guards.js';
import type { RestoreFingerprint, SnapshotOptions } from './service-contracts.js';

const fsp = fs.promises;

export const worktreeArchiveError = (message: string, code?: string, status?: number) => {
  const error: Error & { code?: string; status?: number } = new Error(message);
  if (code !== undefined) error.code = code;
  if (status !== undefined) error.status = status;
  return error;
};

const RUN_SNAPSHOT_REF_PATTERN = /^refs\/ohpichamber\/runs\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

const assertRunSnapshotRef = <Ref>(ref: Ref) => {
  const value = isString(ref) ? ref.trim() : '';
  if (!RUN_SNAPSHOT_REF_PATTERN.test(value) || value.includes('..')) {
    throw new Error('Invalid snapshot ref');
  }
  return value;
};

const SNAPSHOT_IDENTITY_ENV = {
  GIT_AUTHOR_NAME: 'OhPiChamber',
  GIT_AUTHOR_EMAIL: 'snapshot@ohpichamber.local',
  GIT_COMMITTER_NAME: 'OhPiChamber',
  GIT_COMMITTER_EMAIL: 'snapshot@ohpichamber.local',
};

export const readWorktreeStateTree = async (worktreeDirectory: string) => {
  const head = (await runGitCommandOrThrow(worktreeDirectory, ['rev-parse', '--verify', 'HEAD'], 'Worktree has no HEAD commit')).stdout.trim();
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ohpichamber-snapshot-'));
  const env = { ...(await buildGitEnv(worktreeDirectory)), GIT_INDEX_FILE: path.join(tempDir, 'index') };
  try {
    for (const args of [['read-tree', head], ['add', '-A']]) {
      const result = await runGitCommand(worktreeDirectory, args, { env, timeoutMs: gitMutationTimeoutMs() });
      if (!result.success) throw new Error(result.message || 'Failed to read the worktree state');
    }
    const tree = await runGitCommand(worktreeDirectory, ['write-tree'], { env, timeoutMs: gitMutationTimeoutMs() });
    if (!tree.success) throw new Error(tree.message || 'Failed to read the worktree state');
    return { head, tree: tree.stdout.trim() };
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
};

export const fingerprintWorktreeRestore = async (directory: string): Promise<RestoreFingerprint> => {
  const { head, tree } = await readWorktreeStateTree(directory);
  const env = await buildGitEnv(directory);
  const readBytes = async (args: string[]) => {
    const { stdout } = await execFileAsync(getGitBinary(), args, {
      cwd: directory, env, encoding: 'buffer', windowsHide: true, maxBuffer: 20 * 1024 * 1024,
      timeout: gitMutationTimeoutMs(), killSignal: 'SIGKILL',
    });
    return stdout;
  };
  const [index, unmerged, status] = await Promise.all([
    readBytes(['ls-files', '--stage', '-z']),
    readBytes(['ls-files', '--unmerged', '-z']),
    readBytes(['status', '--porcelain=v2', '--untracked-files=all', '-z']),
  ]);
  const digest = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');
  return { head, tree, index: digest(index), unmerged: digest(unmerged), status: digest(status), conflicts: unmerged.length > 0 };
};

const clearSetupCopiesOfArchivedFiles = async (directory: string, archive: { head: string; commit: string }) => {
  const added = await runGitCommandOrThrow(directory, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=A', archive.head, archive.commit], 'Failed to read the worktree archive');
  const archivedPaths = new Set(added.stdout.split('\0').filter(Boolean));
  if (archivedPaths.size === 0) return;
  const untracked = await runGitCommandOrThrow(directory, ['ls-files', '--others', '--exclude-standard', '-z'], 'Failed to read the restored checkout');
  for (const file of untracked.stdout.split('\0')) {
    if (!archivedPaths.has(file)) continue;
    const [archived, written] = await Promise.all([
      runGitCommand(directory, ['rev-parse', '--verify', '--quiet', `${archive.commit}:${file}`]),
      runGitCommand(directory, ['hash-object', '--', file]),
    ]);
    if (archived.success && written.success && archived.stdout.trim() === written.stdout.trim()) {
      await fsp.rm(path.join(directory, file), { force: true });
    }
  }
};

export const applyWorktreeArchiveSnapshot = async (directory: string, archive: { head: string; commit: string }) => {
  const trees = await runGitCommandOrThrow(directory, ['rev-parse', `${archive.commit}^{tree}`, `${archive.head}^{tree}`], 'Failed to read the worktree archive');
  const [snapshotTree, headTree] = trees.stdout.trim().split('\n');
  if (snapshotTree === headTree) return false;
  await clearSetupCopiesOfArchivedFiles(directory, archive);
  const env = { ...(await buildGitEnv(directory)), ...SNAPSHOT_IDENTITY_ENV };
  const applied = await runGitCommand(directory, ['cherry-pick', '--no-commit', archive.commit], { env, timeoutMs: gitMutationTimeoutMs() });
  if (applied.success) {
    await runGitCommandOrThrow(directory, ['reset', '--quiet'], 'Failed to unstage the restored changes');
    return false;
  }
  const unmerged = await runGitCommand(directory, ['ls-files', '--unmerged']);
  if (!unmerged.success || !unmerged.stdout.trim())
    throw worktreeArchiveError(`The archived changes could not be applied (${applied.message || 'git refused'}). The archive is kept.`, 'WORKTREE_ARCHIVE_NOT_APPLIED', 409);
  return true;
};
export const commitSnapshot = async (directory: string, { ref, message, oldValue, head, tree }: SnapshotOptions & { head: string; tree: string }) => {
  const env = { ...(await buildGitEnv(directory)), ...SNAPSHOT_IDENTITY_ENV };
  const commit = await runGitCommand(directory, ['commit-tree', tree, '-p', head, '-m', message], { env });
  if (!commit.success) throw new Error(commit.message || 'Failed to write snapshot commit');
  const commitSha = commit.stdout.trim();
  await runGitCommandOrThrow(directory, ['update-ref', ref, commitSha, ...(oldValue === undefined ? [] : [oldValue])], 'Failed to store snapshot ref');
  return { ref, commit: commitSha, head };
};

export const writeWorktreeSnapshot = async (worktreeDirectory: string, options: SnapshotOptions) => (
  commitSnapshot(worktreeDirectory, { ...options, ...(await readWorktreeStateTree(worktreeDirectory)) })
);

export async function snapshotWorktree(directory: string, input: { ref?: unknown } = {}) {
  const worktreeDirectory = normalizeDirectoryPath(directory);
  if (!worktreeDirectory) {
    throw new Error('Worktree directory is required');
  }
  const ref = assertRunSnapshotRef(input?.ref);
  return withGitRepositoryMutationQueue(worktreeDirectory, () => (
    writeWorktreeSnapshot(worktreeDirectory, { ref, message: 'OhPiChamber run snapshot' })
  ));
}
