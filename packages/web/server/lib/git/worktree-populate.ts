import crypto from 'node:crypto';
import fs from 'fs';
import path from 'path';

import { normalizeGitOutputPath } from './output-path.js';
import { buildGitEnv, errorField, gitMutationTimeoutMs, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { normalizeDirectoryPath } from './mutation-queue.js';
import { withGitRepositoryMutationQueue } from './repository-context.js';

import type { GitCommandResult, PostCheckoutHookAction } from './service-contracts.js';
import type { ContributorProvenance } from './contributor-provenance-storage.js';

const fsp = fs.promises;

const GIT_NULL_REF = '0'.repeat(40);

const WORKTREE_INDEX_LOCK_RETRY_DELAY_MS = 250;

const WORKTREE_INDEX_LOCK_STALE_DELAY_MS = 750;

export const WORKTREE_COMMAND_OUTPUT_MAX_CHARS = 20 * 1024 * 1024;
const wait = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

const isIndexLockError = (result: GitCommandResult) => {
  const message = [result?.message, result?.stderr, result?.stdout].filter(Boolean).join('\n');
  return /index\.lock['"]?: File exists|another git process seems to be running/i.test(message);
};

const getWorktreeIndexLockPath = async (directory: string) => {
  const result = await runGitCommand(directory, ['rev-parse', '--git-path', 'index.lock']);
  if (!result.success) {
    return null;
  }
  const value = normalizeGitOutputPath(String(result.stdout || '').trim());
  return value ? (path.isAbsolute(value) ? value : path.resolve(directory, value)) : null;
};

export const getFileIdentity = async (filePath: string) => {
  try {
    const stat = await fsp.stat(filePath);
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch (error) {
    if (errorField(error, 'code') === 'ENOENT') {
      return null;
    }
    throw error;
  }
};

const WORKTREE_POPULATE_CONFIG_ARGS = [
  '-c', 'core.longpaths=true',
  '-c', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
  '-c', 'core.fsmonitor=false',
  '-c', 'submodule.recurse=false',
  '-c', 'fetch.recurseSubmodules=false',
  '-c', 'filter.lfs.process=',
  '-c', 'filter.lfs.smudge=',
  '-c', 'filter.lfs.clean=',
  '-c', 'filter.lfs.required=false',
];

const buildWorktreePopulateCommand = async (directory: string) => {
  const env: NodeJS.ProcessEnv = {
    ...(await buildGitEnv(directory)),
    GIT_ALLOW_PROTOCOL: '',
    GIT_LFS_SKIP_SMUDGE: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
  delete env.GIT_CONFIG_PARAMETERS;
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/.test(key)) delete env[key];
  }
  const configured = await runGitCommand(directory, [
    ...WORKTREE_POPULATE_CONFIG_ARGS,
    'config', '--includes', '--null', '--name-only', '--get-regexp', '^filter\\..*\\.(process|smudge|clean|required)$',
  ], { env });
  if (!configured.success && configured.exitCode !== 1) {
    throw new Error('Failed to inspect Git filters before populating worktree');
  }
  if (configured.stdout && !configured.stdout.endsWith('\0')) {
    throw new Error('Git filter configuration is invalid');
  }
  const filterArgs = [];
  for (const key of configured.stdout.split('\0').filter(Boolean)) {
    if (!/^filter\.[^\0\r\n=]+\.(process|smudge|clean|required)$/i.test(key)) {
      throw new Error('Git filter configuration is invalid');
    }
    filterArgs.push('-c', `${key}=${key.toLowerCase().endsWith('.required') ? 'false' : ''}`);
  }
  return {
    args: [...WORKTREE_POPULATE_CONFIG_ARGS, ...filterArgs, 'reset', '--hard'],
    env,
  };
};

export const isFilenameTooLongError = <Message>(message: Message) => /file ?name too long/i.test(String(message || ''));

export const formatWorktreePopulateError = <Message>(message: Message) => {
  const text = String(message || '').trim() || 'Failed to populate worktree';
  if (!isFilenameTooLongError(text)) {
    return text;
  }
  return [
    text,
    'The worktree checkout path exceeds this system\'s path-length limit.',
    'OhPiChamber enables Git `core.longpaths` for worktree population; if this still fails on Windows, enable OS long paths (LongPathsEnabled) or open the repository from a shorter absolute path.',
  ].join('\n');
};

export const ensureWorktreeLongpaths = async (directory: string) => {
  const current = await runGitCommand(directory, ['config', '--get', 'core.longpaths']);
  if (String(current.stdout || '').trim().toLowerCase() === 'true') {
    return;
  }
  await runGitCommand(directory, ['config', 'core.longpaths', 'true']);
};

export const populateWorktreeWithLockRecovery = async (directory: string) => {
  await ensureWorktreeLongpaths(directory);
  const command = await buildWorktreePopulateCommand(directory);

  await withGitRepositoryMutationQueue(directory, async () => {
    let result = await runGitCommand(directory, command.args, { env: command.env, timeoutMs: gitMutationTimeoutMs() });
    if (result.success) {
      return;
    }
    if (!isIndexLockError(result)) {
      throw new Error(formatWorktreePopulateError(result.message));
    }

    await wait(WORKTREE_INDEX_LOCK_RETRY_DELAY_MS);
    result = await runGitCommand(directory, command.args, { env: command.env, timeoutMs: gitMutationTimeoutMs() });
    if (result.success) {
      return;
    }
    if (!isIndexLockError(result)) {
      throw new Error(formatWorktreePopulateError(result.message));
    }

    const lockPath = await getWorktreeIndexLockPath(directory);
    const identity = lockPath ? await getFileIdentity(lockPath) : null;
    await wait(WORKTREE_INDEX_LOCK_STALE_DELAY_MS);

    result = await runGitCommand(directory, command.args, { env: command.env, timeoutMs: gitMutationTimeoutMs() });
    if (result.success) {
      return;
    }
    if (!isIndexLockError(result) || !lockPath || !identity || await getFileIdentity(lockPath) !== identity) {
      throw new Error(formatWorktreePopulateError(result.message));
    }

    await fsp.unlink(lockPath).catch((error) => {
      if (error?.code !== 'ENOENT') {
        throw error;
      }
    });
    const finalResult = await runGitCommand(directory, command.args, { env: command.env, timeoutMs: gitMutationTimeoutMs() });
    if (!finalResult.success) {
      throw new Error(formatWorktreePopulateError(finalResult.message || 'Failed to populate worktree'));
    }
  });
};

const inspectPostCheckoutHook = async (directory: string): Promise<PostCheckoutHookAction | null> => {
  const result = await runGitCommand(directory, ['rev-parse', '--git-path', 'hooks']);
  if (!result.success) return null;
  const hooksPath = normalizeDirectoryPath(normalizeGitOutputPath(String(result.stdout || '').trim()));
  if (!hooksPath) return null;
  const hookPath = path.join(path.isAbsolute(hooksPath) ? hooksPath : path.resolve(directory, hooksPath), 'post-checkout');
  let handle;
  try {
    handle = await fsp.open(hookPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o111) === 0)) return null;
    const content = await handle.readFile();
    const gitDirResult = await runGitCommand(directory, ['rev-parse', '--absolute-git-dir']);
    const gitDir = normalizeGitOutputPath(String(gitDirResult.stdout || '').trim());
    if (!gitDirResult.success || !gitDir) return null;
    return {
      kind: 'post-checkout-hook',
      path: hookPath,
      content,
      contentDigest: crypto.createHash('sha256').update(content).digest('base64url'),
      gitDir,
      workTree: path.resolve(directory),
    };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => { });
  }
};

export const inspectContributorCheckoutActions = async (directory: string, provenance: Pick<ContributorProvenance, 'sourceSha' | 'setupCommand'>) => {
  const head = String((await runGitCommandOrThrow(directory, ['rev-parse', 'HEAD'], 'Failed to inspect worktree HEAD')).stdout || '').trim().toLowerCase();
  if (head !== provenance.sourceSha) throw Object.assign(new Error('Contributor worktree HEAD changed'), { code: 'STALE_CONFIG', status: 409 });
  const hook = await inspectPostCheckoutHook(directory);
  const setupCommand = String(provenance.setupCommand || '').trim();
  const actions: (PostCheckoutHookAction | { kind: 'setup-command'; command: string })[] = [];
  if (hook) actions.push(hook);
  if (setupCommand) actions.push({ kind: 'setup-command', command: setupCommand });
  const digestActions = actions.map((action) => action.kind === 'post-checkout-hook' ? {
    kind: action.kind,
    path: action.path,
    contentDigest: action.contentDigest,
    gitDir: action.gitDir,
    workTree: action.workTree,
    args: [GIT_NULL_REF, head, '1'],
  } : action);
  const digest = crypto.createHash('sha256').update(JSON.stringify({ head, actions: digestActions })).digest('base64url');
  return Object.freeze({ state: 'awaiting-trust', actions: Object.freeze(actions), digest });
};

