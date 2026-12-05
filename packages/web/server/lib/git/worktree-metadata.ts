import fs from 'fs';
import { normalizeDirectoryPath } from './mutation-queue.js';
import { runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { withGitRepositoryMutationQueue } from './repository-context.js';
import { publishWorktreeTopologyChange } from './worktree-topology.js';
import { renameBranchQueued } from './branches.js';
import type { GitCommandResult } from './service-contracts.js';

const wait = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

const TASK_TITLE_MAX_LENGTH = 120;

const BRANCH_TITLE_KEY_PATTERN = '^branch\\..*\\.description$';

export const toTaskTitle = (description: string | undefined) => {
  const firstLine = String(description || '').split(/\r?\n/).find((line) => line.trim()) || '';
  return firstLine.trim().slice(0, TASK_TITLE_MAX_LENGTH);
};

export const readBranchTitles = async (repositoryDirectory: string) => {
  const titles = new Map<string, string>();
  const result = await runGitCommand(repositoryDirectory, ['config', '-z', '--get-regexp', BRANCH_TITLE_KEY_PATTERN]);
  if (!result.success) return titles;
  for (const record of String(result.stdout || '').split('\0')) {
    const newline = record.indexOf('\n');
    if (newline <= 0) continue;
    const branch = record.slice('branch.'.length, newline - '.description'.length);
    const title = toTaskTitle(record.slice(newline + 1));
    if (branch && title) titles.set(branch, title);
  }
  return titles;
};

const BRANCH_PIN_KEY_PATTERN = '^branch\\..*\\.ohpichamberpinned$';

const BRANCH_PIN_KEY_SUFFIX = '.ohpichamberpinned';

export const readBranchPins = async (repositoryDirectory: string) => {
  const pins = new Map<string, NonNullable<ReturnType<typeof parseBranchPin>>>();
  const result = await runGitCommand(repositoryDirectory, ['config', '-z', '--get-regexp', BRANCH_PIN_KEY_PATTERN]);
  if (!result.success) return pins;
  for (const record of String(result.stdout || '').split('\0')) {
    const newline = record.indexOf('\n');
    if (newline <= 0) continue;
    const branch = record.slice('branch.'.length, newline - BRANCH_PIN_KEY_SUFFIX.length);
    const pin = parseBranchPin(record.slice(newline + 1));
    if (branch && pin) pins.set(branch, pin);
  }
  return pins;
};

const parseBranchPin = (value: string) => {
  const [at, list] = String(value || '').trim().split(/\s+/, 2);
  const pinnedAt = Number(at);
  if (!Number.isFinite(pinnedAt) || pinnedAt <= 0) return null;
  return { pinnedAt, list: list || undefined };
};

const PIN_LIST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export async function setWorktreePinned(directory: string, pinned: boolean, list: string | null = null, now = Date.now()) {
  if (list !== null && !PIN_LIST_ID_PATTERN.test(list)) {
    const error: Error & { status?: number } = new Error('The pin list id is not valid');
    error.status = 400;
    throw error;
  }
  const directoryPath = normalizeDirectoryPath(directory);
  if (!directoryPath || !fs.existsSync(directoryPath)) {
    const error: Error & { status?: number } = new Error('The worktree folder does not exist');
    error.status = 404;
    throw error;
  }
  const head = await runGitCommandOrThrow(directoryPath, ['symbolic-ref', '--quiet', '--short', 'HEAD'], 'The worktree is not on a branch')
    .catch((cause) => {
      const error: Error & { status?: number } = new Error('The worktree is not on a branch, so it cannot be pinned');
      error.status = 409;
      error.cause = cause;
      throw error;
    });
  const branch = String(head.stdout || '').trim();
  const key = `branch.${branch}.ohpichamberPinned`;
  const changed = await withGitRepositoryMutationQueue(directoryPath, async () => {
    const current = parseBranchPin(await readGitConfigValue(directoryPath, key));
    const next = pinned ? [String(current?.pinnedAt ?? now), ...(list ? [list] : [])].join(' ') : '';
    const stored = current ? [String(current.pinnedAt), ...(current.list ? [current.list] : [])].join(' ') : '';
    if (next === stored) return false;
    await writeGitConfigValue(directoryPath, key, next);
    return true;
  });
  if (changed) void publishWorktreeTopologyChange(directoryPath);
  return { pinned, branch };
}

export async function isWorktreeDirectoryPinned(directory: string) {
  const directoryPath = normalizeDirectoryPath(directory);
  if (!directoryPath || !fs.existsSync(directoryPath)) return false;
  const result = await runGitCommand(directoryPath, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--abbrev-ref', 'HEAD']);
  if (!result.success) return false;
  const [gitDir, commonDir, branch] = String(result.stdout || '').split(/\r?\n/);
  if (!gitDir || !commonDir || gitDir === commonDir || !branch || branch === 'HEAD') return false;
  return parseBranchPin(await readGitConfigValue(directoryPath, `branch.${branch}.ohpichamberPinned`)) !== null;
}

export const readGitConfigValue = async (directory: string, key: string) => {
  const result = await runGitCommand(directory, ['config', '--get', key]);
  return result.success ? String(result.stdout || '').replace(/\r?\n$/, '') : '';
};

const CONFIG_LOCK_RETRY_DELAYS_MS = [50, 100, 200, 400, 800];

const isConfigLockError = (result: GitCommandResult) => /could not lock config file/i.test([result?.message, result?.stderr].filter(Boolean).join('\n'));

const runGitConfigWrite = async (directory: string, args: string[]) => {
  for (let attempt = 0; ; attempt += 1) {
    const result = await runGitCommand(directory, ['config', ...args]);
    const delay = CONFIG_LOCK_RETRY_DELAYS_MS[attempt];
    if (result.success || delay === undefined || !isConfigLockError(result)) return result;
    await wait(delay);
  }
};

export const writeGitConfigValue = async (directory: string, key: string, value: string) => {
  if (value) {
    const result = await runGitConfigWrite(directory, [key, value]);
    if (!result.success) throw new Error(result.message || `Failed to write ${key}`);
    return;
  }
  const result = await runGitConfigWrite(directory, ['--unset', key]);
  if (!result.success && result.exitCode !== 5) throw new Error(`Failed to clear ${key}`);
};

export async function setWorktreeTaskTitle(directory: string, input: { by?: string; title?: string } = {}) {
  const directoryPath = normalizeDirectoryPath(directory);
  if (!directoryPath || !fs.existsSync(directoryPath)) {
    const error: Error & { status?: number } = new Error('The worktree folder does not exist');
    error.status = 404;
    throw error;
  }
  const by = input?.by === 'agent' ? 'agent' : 'user';
  const title = toTaskTitle(input?.title);
  if (by === 'agent' && !title) {
    const error: Error & { status?: number } = new Error('title is required');
    error.status = 400;
    throw error;
  }
  const head = await runGitCommandOrThrow(directoryPath, ['symbolic-ref', '--quiet', '--short', 'HEAD'], 'The worktree is not on a branch')
    .catch((cause) => {
      const error: Error & { status?: number } = new Error('The worktree is not on a branch, so it has no task title');
      error.status = 409;
      error.cause = cause;
      throw error;
    });
  const branch = String(head.stdout || '').trim();
  return applyBranchTaskTitle(directoryPath, branch, by, title);
}

export const applyBranchTaskTitle = async (directory: string, branch: string, by: string, title: string) => {
  const descriptionKey = `branch.${branch}.description`;
  const agentTitleKey = `branch.${branch}.ohpichamberAgentTitle`;
  const outcome = await withGitRepositoryMutationQueue(directory, async () => {
    const current = toTaskTitle(await readGitConfigValue(directory, descriptionKey));
    if (by === 'agent') {
      const agentTitle = toTaskTitle(await readGitConfigValue(directory, agentTitleKey));
      if (current && current !== agentTitle) return { applied: false as const, title: current, branch, by: 'user' as const, written: false };
      if (current === title) return { applied: true as const, title, branch, by: 'agent' as const, written: false };
      await writeGitConfigValue(directory, descriptionKey, title);
      await writeGitConfigValue(directory, agentTitleKey, title);
      return { applied: true as const, title, branch, by: 'agent' as const, written: true };
    }
    if (current === title && !(await readGitConfigValue(directory, agentTitleKey))) {
      return { applied: true as const, title, branch, by: 'user' as const, written: false };
    }
    await writeGitConfigValue(directory, descriptionKey, title);
    await writeGitConfigValue(directory, agentTitleKey, '');
    return { applied: true as const, title, branch, by: 'user' as const, written: true };
  });
  if (outcome.written) void publishWorktreeTopologyChange(directory);
  const { written: _written, ...result } = outcome;
  return result;
};

export async function markGeneratedBranchName(directory: string, branch: string, prefix: string | null = null) {
  const branchName = String(branch || '').trim();
  const directoryPath = normalizeDirectoryPath(directory);
  if (!branchName || !directoryPath) return;
  const keep = String(prefix || '').trim();
  try {
    await withGitRepositoryMutationQueue(directoryPath, async () => {
      await writeGitConfigValue(directoryPath, `branch.${branchName}.ohpichamberGeneratedName`, branchName);
      if (keep && keep.length < branchName.length && branchName.startsWith(keep)) {
        await writeGitConfigValue(directoryPath, `branch.${branchName}.ohpichamberGeneratedPrefix`, keep);
      }
    });
  } catch (error) {
    console.warn('Failed to mark a generated branch name:', error instanceof Error ? error.message : String(error));
  }
}

export async function readRenameableGeneratedBranch(directory: string, checkedOutBranch: string | null = null) {
  const directoryPath = normalizeDirectoryPath(directory);
  if (!directoryPath) return null;
  let branch = String(checkedOutBranch || '').trim();
  if (!branch) {
    const head = await runGitCommand(directoryPath, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    branch = head.success ? String(head.stdout || '').trim() : '';
  }
  if (!branch) return null;
  if ((await readGitConfigValue(directoryPath, `branch.${branch}.ohpichamberGeneratedName`)).trim() !== branch) return null;
  if ((await readGitConfigValue(directoryPath, `branch.${branch}.remote`)).trim()) return null;
  const remote = await runGitCommand(directoryPath, ['for-each-ref', '--format=%(refname)', `refs/remotes/*/${branch}`]);
  if (!remote.success || String(remote.stdout || '').trim()) return null;
  return branch;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const withItemKey = (requested: string, prefix: string) => {
  const key = prefix.replace(/^issue-/, '').replace(/-+$/, '').toLowerCase();
  if (!key || !requested) return requested;
  if (new RegExp(`(^|[/-])${escapeRegExp(key)}($|[/-])`, 'i').test(requested)) return requested;
  const segments = requested.split('/');
  const last = segments.pop();
  return [...segments, `${key}-${last}`].join('/');
};

export async function renameGeneratedWorktreeBranch(directory: string, newName: string) {
  const directoryPath = normalizeDirectoryPath(directory);
  const current = directoryPath ? await readRenameableGeneratedBranch(directoryPath) : null;
  if (!current) return null;
  const prefix = (await readGitConfigValue(directoryPath, `branch.${current}.ohpichamberGeneratedPrefix`)).trim();
  const name = withItemKey(String(newName || '').trim(), prefix);
  const fail = (message: string, status: number) => Object.assign(new Error(message), { status });
  if (!name || name === current) throw fail(`Name the branch after the task, not \`${current}\``, 400);
  const valid = await runGitCommand(directoryPath, ['check-ref-format', '--branch', name]);
  if (!valid.success) throw fail(`\`${name}\` is not a valid branch name`, 400);
  await withGitRepositoryMutationQueue(directoryPath, async () => {
    await renameBranchQueued(directoryPath, current, name).catch((error) => {
      throw fail(error instanceof Error ? error.message : String(error), error?.statusCode ?? 500);
    });
  });
  return { from: current, to: name };
}

export async function seedBranchTaskTitle(directory: string, branch: string, rawTitle: string) {
  const title = toTaskTitle(rawTitle);
  const branchName = String(branch || '').trim();
  if (!title || !branchName) return;
  await applyBranchTaskTitle(normalizeDirectoryPath(directory), branchName, 'agent', title).catch((error) => {
    console.warn('Failed to seed the worktree task title:', error instanceof Error ? error.message : String(error));
  });
}
