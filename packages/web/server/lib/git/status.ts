import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';

import { directoryReachability } from '../directory-reachability/index.js';
import { buildGitEnv, createGit, errorField, getGitBinary, runGitCommand } from './git-exec.js';
import { GIT_LAUNCH_DIRECTORY, gitArgsIn } from './git-launch.js';
import { normalizeDirectoryPath } from './mutation-queue.js';
import { normalizeGitOutputPath } from './output-path.js';
import { assertRepositoryReachable } from './reachable-disk.js';
import { readBranchBase } from './branch-base.js';
import { createRepositoryGitContext } from './repository-context.js';
import { asAbsentOnFsMiss, isMissingDirectoryError, isNotGitRepositoryError, probeRepository } from './repository-probe.js';
import { createSerialRefresh } from './serial-refresh.js';
import { isString } from '../shared/guards.js';
import { killProcessTree as killSharedProcessTree } from '../shared/kill-process-tree.js';

import type { DiffStats } from './service-contracts.js';
import type { FileStatusResult, SimpleGit } from 'simple-git';

const fsp = fs.promises;

const remoteExistenceCache = new Map<string, { exists: boolean; checkedAt: number }>();

const REMOTE_EXISTENCE_CACHE_TTL_MS = 30_000;

const parseAheadBehindCounts = (value: string) => {
  const [aheadRaw, behindRaw] = String(value || '').trim().split(/\s+/);
  const ahead = parseInt(String(aheadRaw), 10);
  const behind = parseInt(String(behindRaw), 10);
  if (!Number.isFinite(ahead) || !Number.isFinite(behind)) {
    return null;
  }
  return { ahead, behind };
};

const getRemoteExistenceCacheKey = (directory: string, remoteName: string) => {
  const normalizedDirectory = normalizeDirectoryPath(directory) || '';
  return `${path.resolve(normalizedDirectory)}\0${remoteName}`;
};

const hasRemote = async (git: SimpleGit, directory: string, remoteName: string) => {
  const remote = String(remoteName || '').trim();
  if (!remote) {
    return false;
  }

  const key = getRemoteExistenceCacheKey(directory, remote);
  const cached = remoteExistenceCache.get(key);
  if (cached && Date.now() - cached.checkedAt < REMOTE_EXISTENCE_CACHE_TTL_MS) {
    return cached.exists;
  }

  const exists = await git
    .raw(['remote', 'get-url', '--', remote])
    .then((value) => String(value || '').trim().length > 0)
    .catch(() => false);

  remoteExistenceCache.set(key, { exists, checkedAt: Date.now() });
  return exists;
};

const _buildRawGitOptions = (raw: string[] | Record<string, string | boolean | number | null>) => {
  if (Array.isArray(raw)) {
    return raw.map((value) => String(value || '').trim()).filter(Boolean);
  }

  if (!raw) {
    return [];
  }

  return Object.entries(raw).flatMap(([key, value]) => {
    const option = String(key || '').trim();
    if (!option || value === false) {
      return [];
    }
    if (value === true || value == null) {
      return [option];
    }
    return [option, String(value)];
  });
};

const getRemoteBranchComparison = async (git: SimpleGit, remoteName: string, branchName: string) => {
  const remote = String(remoteName || '').trim();
  const branch = String(branchName || '').trim();
  if (!remote || !branch) {
    return null;
  }

  const remoteRef = `refs/remotes/${remote}/${branch}`;
  const exists = await git
    .raw(['rev-parse', '--verify', remoteRef])
    .then((value) => String(value || '').trim())
    .catch(() => '');
  if (!exists) {
    return null;
  }

  const countsRaw = await git
    .raw(['rev-list', '--left-right', '--count', `HEAD...${remoteRef}`])
    .then((value) => String(value || '').trim())
    .catch(() => '');
  const counts = parseAheadBehindCounts(countsRaw);
  if (!counts) {
    return null;
  }

  return {
    remote,
    branch,
    ahead: counts.ahead,
    behind: counts.behind,
  };
};

export const readConflictedFiles = async (git: SimpleGit) => {
  const listing = await git.raw(['diff', '--name-only', '--diff-filter=U', '-z']);
  return String(listing || '').split('\0').map((line) => line.trim()).filter(Boolean);
};

const UNTRACKED_DIRECTORY_EXPANSION_LIMIT = 1000;

const GIT_STATUS_STALL_TIMEOUT_MS = 120_000;

const GIT_UNTRACKED_LISTING_STALL_TIMEOUT_MS = 60_000;

const GIT_PROBE_TIMEOUT_MS = 30_000;

const listUntrackedFilesBounded = async (repoRoot: string, dirPath: string, limit: number) => {
  const env = await buildGitEnv(repoRoot);
  await directoryReachability.assertReachable(repoRoot);
  return new Promise<{ paths: string[]; truncated: boolean }>((resolve, reject) => {
    const child = spawn(getGitBinary(), gitArgsIn(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z', '--', dirPath]), {
      cwd: GIT_LAUNCH_DIRECTORY,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const paths: string[] = [];
    let pending = '';
    let truncated = false;
    let settled = false;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (stallTimer) clearTimeout(stallTimer);
      if (error) {
        reject(error);
        return;
      }
      resolve({ paths, truncated });
    };
    const armStallTimer = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        void killSharedProcessTree(child, { posixGroupKill: false, forceTaskkill: true, windowsBackground: true, bareTaskkill: true });
        finish(new Error(`git ls-files produced no output for ${GIT_UNTRACKED_LISTING_STALL_TIMEOUT_MS}ms in ${dirPath}`));
      }, GIT_UNTRACKED_LISTING_STALL_TIMEOUT_MS);
    };
    armStallTimer();
    child.stdout.on('data', (chunk) => {
      armStallTimer();
      if (truncated) return;
      pending += chunk.toString('utf8');
      const records = pending.split('\0');
      pending = records.pop() ?? '';
      for (const record of records) {
        if (!record) continue;
        paths.push(record);
        if (paths.length > limit) {
          truncated = true;
          void killSharedProcessTree(child, { posixGroupKill: false, forceTaskkill: true, windowsBackground: true, bareTaskkill: true });
          finish();
          return;
        }
      }
    });
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (truncated) {
        finish();
        return;
      }
      if (code !== 0) {
        finish(new Error(`git ls-files exited with code ${code} for ${dirPath}`));
        return;
      }
      if (pending) paths.push(pending);
      finish();
    });
  });
};

const expandUntrackedDirectories = async (repoRoot: string, files: FileStatusResult[]) => {
  const expanded = [];
  for (const file of files) {
    const isUntrackedDirectory = file.path.endsWith('/')
      && (file.working_dir || '').trim() === '?'
      && (file.index || '').trim() === '?';
    if (!isUntrackedDirectory) {
      expanded.push(file);
      continue;
    }
    const listing = await listUntrackedFilesBounded(repoRoot, file.path, UNTRACKED_DIRECTORY_EXPANSION_LIMIT)
      .catch((error) => {
        console.warn(`[GitService] Could not expand untracked directory ${file.path}:`, error?.message || error);
        return null;
      });
    if (!listing || listing.truncated || listing.paths.some((entry) => entry === file.path)) {
      expanded.push(file);
      continue;
    }
    for (const entryPath of listing.paths) {
      expanded.push({ ...file, path: entryPath });
    }
  }
  return expanded;
};

const MAX_CONCURRENT_STATUS_READS = 4;

const statusRefresh = createSerialRefresh<{ lightMode: boolean }, Awaited<ReturnType<typeof readStatus>>>({ maxConcurrent: MAX_CONCURRENT_STATUS_READS });

export async function getStatus(directory: string, options: { mode?: string | undefined } = {}) {
  const normalizedDirectory = normalizeDirectoryPath(directory);
  if (!isString(normalizedDirectory) || !normalizedDirectory.trim()) {
    throw new Error('directory is required');
  }
  const lightMode = options.mode === 'light';
  return statusRefresh.run(
    normalizedDirectory,
    { lightMode },
    (requests) => readStatus(normalizedDirectory, requests.every((request) => request.lightMode)),
  );
}

export async function getTrackingBranch(directory: string) {
  const normalizedDirectory = normalizeDirectoryPath(directory);
  if (!normalizedDirectory) {
    return null;
  }
  const head = await runGitCommand(normalizedDirectory, ['symbolic-ref', '--quiet', 'HEAD']);
  const headRef = head.success ? head.stdout.trim() : '';
  if (!headRef.startsWith('refs/heads/')) {
    return null;
  }
  const upstream = await runGitCommand(normalizedDirectory, ['for-each-ref', '--format=%(upstream:short)', headRef]);
  const tracking = upstream.success ? upstream.stdout.trim() : '';
  return tracking || null;
}

export async function getCheckedOutBranch(directory: string) {
  const normalizedDirectory = normalizeDirectoryPath(directory);
  if (!normalizedDirectory) {
    throw new Error('directory is required to read the checked-out branch');
  }
  const head = await runGitCommand(normalizedDirectory, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (head.success) return head.stdout.trim();
  if ((head.exitCode === 1 && !head.stderr.trim()) || isNotGitRepositoryError(head.message)) {
    await assertRepositoryReachable(normalizedDirectory);
    return '';
  }
  throw new Error(head.message || 'Failed to read the checked-out branch');
}

export async function getPathsWithoutChanges(directory: string, paths: string[]) {
  const unchanged = [];
  for (const filePath of paths) {
    const status = await runGitCommand(directory, [
      '--literal-pathspecs', 'status', '--porcelain', '--untracked-files=all', '--', filePath,
    ]);
    if (!status.success || !status.stdout.trim()) unchanged.push(filePath);
  }
  return unchanged;
}

export async function isAncestorOfHead(directory: string, sha: string) {
  const normalizedDirectory = normalizeDirectoryPath(directory);
  const normalizedSha = isString(sha) ? sha.trim() : '';
  if (!normalizedDirectory || !/^[0-9a-f]{7,64}$/i.test(normalizedSha)) {
    return false;
  }
  const result = await runGitCommand(normalizedDirectory, ['merge-base', '--is-ancestor', normalizedSha, 'HEAD']);
  return result.success;
}

const PATCH_EQUIVALENCE_TIMEOUT_MS = 5_000;

export async function isPatchEquivalentOfHead(directory: string, sha: string) {
  const normalizedDirectory = normalizeDirectoryPath(directory);
  const normalizedSha = String(sha ?? '').trim();
  if (!normalizedDirectory || !/^[0-9a-f]{7,64}$/i.test(normalizedSha)) {
    return false;
  }

  const cherry = await runGitCommand(
    normalizedDirectory,
    ['cherry', 'HEAD', normalizedSha, `${normalizedSha}^`],
    { timeoutMs: PATCH_EQUIVALENCE_TIMEOUT_MS },
  );
  if (!cherry.success) {
    return false;
  }

  const expectedPrefix = normalizedSha.toLowerCase();
  return cherry.stdout.split(/\r?\n/).some((line) => {
    const match = line.match(/^-\s+([0-9a-f]{40,64})$/i);
    return Boolean(match?.[1]) && (match?.[1] ?? '').toLowerCase().startsWith(expectedPrefix);
  });
}

async function readStatus(normalizedDirectory: string, lightMode: boolean) {
  try {
    const repository = await probeRepository(normalizedDirectory);
    if (!repository.isRepository) {
      throw new Error('fatal: not a git repository (or any of the parent directories): .git');
    }

    const gitOptions = { stallTimeoutMs: GIT_STATUS_STALL_TIMEOUT_MS, optionalLocks: false };
    const { directoryPath, repoRoot, git } = repository.repoRoot
      ? { directoryPath: normalizedDirectory, repoRoot: repository.repoRoot, git: await createGit(repository.repoRoot, gitOptions) }
      : await createRepositoryGitContext(normalizedDirectory, gitOptions);

    const [status, headProbe] = await Promise.all([
      git.status(['-unormal']),
      runGitCommand(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD'], { timeoutMs: GIT_PROBE_TIMEOUT_MS }),
    ]);
    status.files = await expandUntrackedDirectories(repoRoot, status.files);

    const [stagedStatsRaw, workingStatsRaw] = lightMode
      ? ['', '']
      : await Promise.all([
        git.raw(['diff', '--cached', '--numstat', '-z']),
        git.raw(['diff-files', '-M', '--numstat', '-z']),
      ]);

    const stagedDiffStats: Record<string, DiffStats> = {};
    const workingDiffStats: Record<string, DiffStats> = {};

    const accumulateStats = (raw: string, target: Record<string, DiffStats>) => {
      if (!raw) return;
      const tokens = raw.split('\0');
      for (let index = 0; index < tokens.length; index += 1) {
        const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(String(tokens[index]));
        if (!match) continue;
        let path = match[3];
        if (!path) {
          path = tokens[index + 2];
          index += 2;
        }
        if (!path) continue;
        const insertions = match[1] === '-' ? 0 : parseInt(String(match[1]), 10) || 0;
        const deletions = match[2] === '-' ? 0 : parseInt(String(match[2]), 10) || 0;

        const existing = target[path] || { insertions: 0, deletions: 0 };
        target[path] = {
          insertions: existing.insertions + insertions,
          deletions: existing.deletions + deletions,
        };
      }
    };

    accumulateStats(stagedStatsRaw, stagedDiffStats);
    accumulateStats(workingStatsRaw, workingDiffStats);

    const diffStats = { staged: stagedDiffStats, working: workingDiffStats };

    const MAX_NEW_FILE_STATS = 200;
    const MAX_NEW_FILE_STAT_SIZE = 1024 * 1024;
    const newFileStats = [];

    if (!lightMode) {
      for (const file of status.files) {
        if (newFileStats.length >= MAX_NEW_FILE_STATS) {
          break;
        }

        const working = (file.working_dir || '').trim();
        const indexStatus = (file.index || '').trim();
        const statusCode = working || indexStatus;

        if (statusCode !== '?' && statusCode !== 'A') {
          continue;
        }

        const target = working === '?' || working === 'A' ? workingDiffStats : stagedDiffStats;
        const existing = target[file.path];
        if (existing && existing.insertions > 0) {
          continue;
        }

        const absolutePath = path.join(repoRoot, file.path);

        try {
          const stat = await fsp.stat(absolutePath);
          if (!stat.isFile() || stat.size > MAX_NEW_FILE_STAT_SIZE) {
            continue;
          }

          const buffer = await fsp.readFile(absolutePath);
          if (buffer.indexOf(0) !== -1) {
            newFileStats.push({
              target,
              path: file.path,
              insertions: existing?.insertions ?? 0,
              deletions: existing?.deletions ?? 0,
            });
            continue;
          }

          const normalized = buffer.toString('utf8').replace(/\r\n/g, '\n');
          if (!normalized.length) {
            newFileStats.push({
              target,
              path: file.path,
              insertions: 0,
              deletions: 0,
            });
            continue;
          }

          const segments = normalized.split('\n');
          if (normalized.endsWith('\n')) {
            segments.pop();
          }

          const lineCount = segments.length;
          newFileStats.push({
            target,
            path: file.path,
            insertions: lineCount,
            deletions: 0,
          });
        } catch (error) {
          if (errorField(error, 'code') !== 'ENOENT') {
            console.warn('Failed to estimate diff stats for new file', file.path, error);
          }
        }
      }
    }

    for (const entry of newFileStats) {
      entry.target[entry.path] = {
        insertions: entry.insertions,
        deletions: entry.deletions,
      };
    }

    const selectBaseRefForUnpublished = async () => {
      const parent = status.current ? await readBranchBase(git, repoRoot, status.current).then(({ base }) => base, () => null) : null;
      const remotes = parent ? String(await git.raw(['remote']).catch(() => '')).split('\n').map((name) => name.trim()).filter(Boolean) : [];
      const candidates = parent ? [parent, ...remotes.map((remote) => `${remote}/${parent}`)] : [];

      const originHead = await git
        .raw(['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
        .then((value) => String(value || '').trim(), () => '');

      if (originHead) {
        candidates.push(originHead.replace(/^refs\/remotes\//, ''));
      }

      candidates.push('origin/main', 'origin/master', 'main', 'master');

      for (const ref of candidates) {
        if (ref === status.current) continue;
        const exists = await git
          .raw(['rev-parse', '--verify', ref])
          .then((value) => String(value || '').trim())
          .catch(() => '');
        if (exists) return ref;
      }

      return null;
    };

    const tracking = status.tracking || null;
    let ahead = status.ahead;
    let behind = status.behind;
    let aheadBase = null;
    let upstreamComparison;

    if (!lightMode && !tracking && status.current) {
      const baseRef = await selectBaseRefForUnpublished();
      if (baseRef) {
        const countRaw = await git
          .raw(['rev-list', '--count', 'HEAD', '--not', baseRef, '--remotes'])
          .then((value) => String(value || '').trim())
          .catch(() => '');
        const count = parseInt(countRaw, 10);
        if (Number.isFinite(count)) {
          ahead = count;
          behind = 0;
          aheadBase = baseRef;
        }
      }
    }

    if (
      !lightMode
      && status.current
      && (!tracking || !tracking.startsWith('upstream/'))
      && await hasRemote(git, directoryPath, 'upstream')
    ) {
      upstreamComparison = await getRemoteBranchComparison(git, 'upstream', status.current);
    }

    let mergeInProgress = null;
    let rebaseInProgress = null;
    const [mergeHeadPath = '', mergeMsgPath = '', rebaseMergePath = '', rebaseApplyPath = ''] = String(await git
      .raw(['rev-parse', '--git-path', 'MERGE_HEAD', '--git-path', 'MERGE_MSG', '--git-path', 'rebase-merge', '--git-path', 'rebase-apply']) || '')
      .split(/\r?\n/).slice(0, 4).map((line) => (
        line.trim() ? path.resolve(repoRoot, normalizeGitOutputPath(line.trim())) : ''
      ));
    const pathExists = (target: string) => (target ? fsp.stat(target).then(() => true, asAbsentOnFsMiss(false)) : false);

    if (await pathExists(mergeHeadPath)) {
      const headSha = String(await git.raw(['rev-parse', 'MERGE_HEAD'])).trim().slice(0, 7);
      if (headSha) {
        const mergeMsg = mergeMsgPath ? await fsp.readFile(mergeMsgPath, 'utf8').catch(asAbsentOnFsMiss('')) : '';
        mergeInProgress = {
          head: headSha,
          message: mergeMsg.split('\n')[0] || '',
        };
      }
    }

    const rebaseMergeExists = await pathExists(rebaseMergePath);
    const rebaseApplyExists = await pathExists(rebaseApplyPath);

    if (rebaseMergeExists || rebaseApplyExists) {
      const rebasePath = rebaseMergeExists ? rebaseMergePath : rebaseApplyPath;
      const headName = await fsp.readFile(path.join(rebasePath, 'head-name'), 'utf8').catch(asAbsentOnFsMiss(''));
      const onto = await fsp.readFile(path.join(rebasePath, 'onto'), 'utf8').catch(asAbsentOnFsMiss(''));

      const headNameTrimmed = headName.trim().replace('refs/heads/', '');
      const ontoTrimmed = onto.trim().slice(0, 7);

      if (headNameTrimmed || ontoTrimmed) {
        rebaseInProgress = {
          headName: headNameTrimmed,
          onto: ontoTrimmed,
        };
      }
    }

    return {
      current: status.current,
      tracking,
      unborn: headProbe.exitCode === 1,
      ahead,
      behind,
      aheadBase,
      upstreamComparison,
      files: status.files.map((f) => ({
        path: f.path,
        index: f.index,
        working_dir: f.working_dir,
        previousPath: f.from || undefined,
      })),
      isClean: status.isClean(),
      diffStats: lightMode ? undefined : diffStats,
      mergeInProgress,
      rebaseInProgress,
    };
  } catch (error) {
    if (isNotGitRepositoryError(error) || isMissingDirectoryError(error)) {
      throw new Error('fatal: not a git repository (or any of the parent directories): .git');
    }
    console.error('Failed to get Git status:', error);
    throw error;
  }
}
