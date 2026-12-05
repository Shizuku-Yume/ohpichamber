import fs from 'fs';
import path from 'path';

import { parseGitErrorText } from '../shared/git-error-text.js';
import { isString } from '../shared/guards.js';
import { assertLinkedRepositoryReachable, assertPathReachable, assertRepositoryReachable, directoryExists } from './reachable-disk.js';
import { buildGitEnv, errorField, runGitCommand } from './git-exec.js';
import { canonicalPath, normalizeDirectoryPath } from './mutation-queue.js';
import { toRepositoryRoot, withGitRepositoryMutationQueue } from './repository-context.js';
import { unsupportedRepositoryRootReason } from './repository-root.js';

import type { GitCommandOptions, GitCommandResult } from './service-contracts.js';

const fsp = fs.promises;

export const isNotGitRepositoryError = <Failure>(error: Failure) => {
  const text = parseGitErrorText(error);
  return text !== null && /not a git repository/i.test(text);
};

export const isMissingDirectoryError = <Failure>(error: Failure) => {
  const code = errorField(error, 'code');
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return true;
  }
  const text = parseGitErrorText(error);
  return text !== null && /directory that does not exist|does not exist|no such file or directory/i.test(text);
};

export const asAbsentOnFsMiss = <Value>(absent: Value) => <Failure>(error: Failure) => {
  if (errorField(error, 'code') === 'ENOENT' || errorField(error, 'code') === 'ENOTDIR') {
    return absent;
  }
  throw error;
};

const GIT_PROBE_TIMEOUT_MS = 30_000;

const warnedUnsupportedRoots = new Set<string>();

export async function initializeRepository(directory: string) {
  const normalizedDirectory = normalizeDirectoryPath(directory);
  if (!isString(normalizedDirectory) || !normalizedDirectory.trim()) {
    throw Object.assign(new Error('directory is required'), { statusCode: 400 });
  }
  const directoryPath = path.resolve(normalizedDirectory);
  const rootReason = unsupportedRepositoryRootReason(directoryPath);
  if (rootReason === 'home') {
    throw Object.assign(new Error('Git is not initialized in the home directory: a repository there covers every file you own.'), { statusCode: 400 });
  }
  if (rootReason === 'filesystem-root') {
    throw Object.assign(new Error('Git is not initialized at the root of a disk.'), { statusCode: 400 });
  }
  await fsp.stat(directoryPath);
  const freshRepositoryKey = path.join(await canonicalPath(directoryPath), '.git');
  const result = await withGitRepositoryMutationQueue(directoryPath, () => runGitCommand(directoryPath, ['init']), { keyWhenNotRepository: freshRepositoryKey });
  if (!result.success) {
    throw Object.assign(new Error(result.message || 'Failed to initialize Git'), { statusCode: 500 });
  }
}

const probeFailureMessage = (result: GitCommandResult) => {
  if (result.timedOut) return `Git did not answer within ${GIT_PROBE_TIMEOUT_MS / 1000} seconds.`;
  if (result.spawnFailed) return `Git could not be started: ${result.message}`;
  return result.stderr.trim() || result.message || 'Git could not read this directory.';
};

export const probeRepository = async (directoryPath: string, { strict = false, failOnGitError = strict }: { strict?: boolean; failOnGitError?: boolean } = {}) => {
  const notRepository = { isRepository: false, repoRoot: null };
  if (!directoryPath || !await directoryExists(directoryPath)) {
    if (directoryPath) await assertPathReachable(path.resolve(directoryPath));
    if (strict) throw new Error('Project directory does not exist or is inaccessible');
    return notRepository;
  }

  await assertLinkedRepositoryReachable(directoryPath);
  const options: GitCommandOptions = { timeoutMs: GIT_PROBE_TIMEOUT_MS };
  if (failOnGitError) options.env = { ...await buildGitEnv(directoryPath), LC_ALL: 'C' };
  const result = await runGitCommand(directoryPath, ['rev-parse', '--git-dir', '--show-toplevel'], options);
  const [gitDir = '', topLevel = ''] = result.stdout.split(/\r?\n/).map((line) => line.trim());
  if (!gitDir) await assertRepositoryReachable(directoryPath);
  if (failOnGitError && !result.success) {
    if (result.exitCode === 128 && !gitDir && /^fatal: not a git repository \(or any (?:of the parent directories\):|parent up to mount point [^\r\n]+\))/i.test(result.stderr.trim())) {
      return notRepository;
    }
    if (!(gitDir && result.exitCode === 128 && /must be run in a work tree/i.test(result.stderr))) {
      throw Object.assign(new Error(probeFailureMessage(result)), { code: 'GIT_REPOSITORY_UNREADABLE' });
    }
  }
  if (!gitDir && result.timedOut) throw Object.assign(new Error(probeFailureMessage(result)), { code: 'GIT_REPOSITORY_UNREADABLE' });
  if (!gitDir) return notRepository;
  if (!result.success) return { isRepository: true, repoRoot: null };

  const reason = unsupportedRepositoryRootReason(topLevel);
  if (!reason) {
    return { isRepository: true, repoRoot: topLevel ? toRepositoryRoot(directoryPath, topLevel) : null };
  }
  if (!warnedUnsupportedRoots.has(topLevel)) {
    warnedUnsupportedRoots.add(topLevel);
    console.warn(`[git] Ignoring repository rooted at ${topLevel} (${reason}): Git features are disabled for ${directoryPath}`);
  }
  return notRepository;
};

export async function isGitRepository(directory: string, options?: { strict?: boolean; failOnGitError?: boolean }) {
  return (await probeRepository(normalizeDirectoryPath(directory), options)).isRepository;
}

const hasGitDirectoryEntry = async (directoryPath: string) => {
  const hasEntry = async (entry: string) => {
    try { await fsp.lstat(entry); return true; }
    catch (error) {
      const code = errorField(error, 'code');
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      throw error;
    }
  };
  try {
    let current = await fsp.realpath(path.resolve(directoryPath));
    const device = (await fsp.stat(current)).dev;
    for (; ;) {
      if (await hasEntry(path.join(current, '.git'))) return true;
      const parent = path.dirname(current);
      if (parent === current) return false;
      if ((await fsp.stat(parent)).dev !== device) return false;
      current = parent;
    }
  } catch {
    return true;
  }
};

export const isOutsideGitRepository = async (directory: string) => {
  const directoryPath = String(normalizeDirectoryPath(directory) ?? '');
  if (!directoryPath.trim()) return false;
  const result = await runGitCommand(directoryPath, ['rev-parse', '--git-dir', '--show-toplevel'], { timeoutMs: GIT_PROBE_TIMEOUT_MS });
  if (result.success || result.exitCode !== 128) return false;
  if (result.stdout.trim()) return false;
  return !(await hasGitDirectoryEntry(directoryPath));
};
