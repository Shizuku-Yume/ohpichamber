import fs from 'fs';
import path from 'path';
import { normalizeDirectoryPath } from './mutation-queue.js';
import { errorField, runGitCommand } from './git-exec.js';
import { readWorktreeTopologyFingerprint } from './worktree-fingerprint.js';
import type { WorktreeTopologyEntry, WorktreeTopologyEvent } from './service-contracts.js';

const MAX_TRACKED_WORKTREE_DIRECTORIES = 500;

const MAX_TRACKED_WORKTREE_REPOSITORIES = 200;

const MAX_DIRECTORIES_PER_WORKTREE_REPOSITORY = 100;

const worktreeTopologyListeners = new Set<(event: WorktreeTopologyEvent) => void>();

const worktreeRepositoryKeyByDirectory = new Map<string, string>();

const worktreeTopologyByRepository = new Map<string, WorktreeTopologyEntry>();

export function subscribeWorktreeTopologyChanges(listener: (event: WorktreeTopologyEvent) => void) {
  worktreeTopologyListeners.add(listener);
  return () => {
    worktreeTopologyListeners.delete(listener);
  };
}

const rememberWorktreeRepositoryKey = (directoryPath: string, key: string) => {
  worktreeRepositoryKeyByDirectory.delete(directoryPath);
  worktreeRepositoryKeyByDirectory.set(directoryPath, key);
  while (worktreeRepositoryKeyByDirectory.size > MAX_TRACKED_WORKTREE_DIRECTORIES) {
    const oldest = worktreeRepositoryKeyByDirectory.keys().next().value;
    if (oldest === undefined) break;
    worktreeRepositoryKeyByDirectory.delete(oldest);
  }
};

export const resolveWorktreeRepositoryKey = async (directoryPath: string) => {
  const cached = worktreeRepositoryKeyByDirectory.get(directoryPath);
  if (cached) {
    rememberWorktreeRepositoryKey(directoryPath, cached);
    return cached;
  }
  const result = await runGitCommand(directoryPath, ['rev-parse', '--git-common-dir']);
  const rawCommonDir = String(result.stdout || '').trim();
  if (!result.success || !rawCommonDir) {
    return null;
  }
  const commonDir = path.resolve(directoryPath, rawCommonDir);
  let key = commonDir;
  try {
    key = fs.realpathSync(commonDir);
  } catch {
    void 0;
  }
  rememberWorktreeRepositoryKey(directoryPath, key);
  return key;
};

export const trackWorktreeTopologyDirectory = (repositoryKey: string, directoryPath: string) => {
  let entry = worktreeTopologyByRepository.get(repositoryKey);
  if (!entry) {
    entry = { directories: new Set(), fingerprint: null };
  }
  worktreeTopologyByRepository.delete(repositoryKey);
  worktreeTopologyByRepository.set(repositoryKey, entry);
  while (worktreeTopologyByRepository.size > MAX_TRACKED_WORKTREE_REPOSITORIES) {
    const oldest = worktreeTopologyByRepository.keys().next().value;
    if (oldest === undefined) break;
    worktreeTopologyByRepository.delete(oldest);
  }
  if (entry.directories.size < MAX_DIRECTORIES_PER_WORKTREE_REPOSITORY) {
    entry.directories.add(directoryPath);
  }
  return entry;
};

export const notifyWorktreeTopologyChanged = (entry: WorktreeTopologyEntry) => {
  const event = { directories: [...entry.directories], at: Date.now() };
  for (const listener of worktreeTopologyListeners) {
    try {
      listener(event);
    } catch (error) {
      console.warn('Worktree topology listener failed:', errorField(error, 'message') || error);
    }
  }
};

export const publishWorktreeTopologyChange = async (directory: string) => {
  const directoryPath = normalizeDirectoryPath(directory);
  if (!directoryPath) return;
  try {
    const repositoryKey = await resolveWorktreeRepositoryKey(directoryPath);
    if (!repositoryKey) return;
    const entry = trackWorktreeTopologyDirectory(repositoryKey, directoryPath);
    entry.fingerprint = await readWorktreeTopologyFingerprint(repositoryKey);
    notifyWorktreeTopologyChanged(entry);
  } catch (error) {
    console.warn('Failed to publish worktree topology change:', errorField(error, 'message') || error);
  }
};
