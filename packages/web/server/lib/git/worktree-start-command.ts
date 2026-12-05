import fs from 'fs';
import path from 'path';
import type { BranchStart, StartCommandOptions, StartCommandResult } from './service-contracts.js';
import type { ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { WORKTREE_COMMAND_OUTPUT_MAX_CHARS } from './worktree-populate.js';
import { buildGitEnv, errorField, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { canonicalPath } from './mutation-queue.js';
import { directoryReachability, directoryUnreachableError } from '../directory-reachability/index.js';
import { killProcessTree as killSharedProcessTree } from '../shared/kill-process-tree.js';
import { listWorktreeEntries } from './worktree-registry-server.js';
import { normalizeGitOutputPath } from './output-path.js';
import { parseGitErrorText } from '../shared/git-error-text.js';
import { spawn } from 'child_process';

const fsp = fs.promises;

export const killWorktreeCommand = (child: ChildProcess) => {
  void killSharedProcessTree(child, { forceTaskkill: true, windowsBackground: true, bareTaskkill: true });
};

export const runWorktreeStartCommand = async (directory: string, command: string | undefined, { timeoutMs = 0, signal, env: extraEnv }: StartCommandOptions = {}): Promise<StartCommandResult> => {
  const text = String(command || '').trim();
  if (!text) {
    return { success: true };
  }
  const env = { ...(await buildGitEnv(directory)), ...extraEnv };
  if (await directoryReachability.isUnreachable(directory)) return { success: false, message: directoryUnreachableError(directory).message };
  if (signal?.aborted) {
    return { success: false, message: `${text} was cancelled` };
  }

  const windows = process.platform === 'win32';
  return new Promise<StartCommandResult>((resolve) => {
    const child = spawn(windows ? 'cmd.exe' : 'bash', windows ? ['/d', '/s', '/c', `"${text}"`] : ['-lc', text], {
      cwd: directory,
      env,
      windowsHide: true,
      windowsVerbatimArguments: windows,
      detached: !windows,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const output = { stdout: '', stderr: '' };
    let stopReason: string | null = null;
    const stop = (reason: string) => {
      stopReason ??= reason;
      killWorktreeCommand(child);
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const collect = (stream: Readable) => {
      stream.setEncoding('utf8').on('data', (chunk: string) => {
        output[stream === child.stdout ? 'stdout' : 'stderr'] += chunk;
        if (output.stdout.length + output.stderr.length > WORKTREE_COMMAND_OUTPUT_MAX_CHARS) {
          stop(`${text} wrote too much output`);
        }
      });
    };
    collect(child.stdout);
    collect(child.stderr);

    const cancel = () => stop(`${text} was cancelled`);
    signal?.addEventListener('abort', cancel, { once: true });
    const timeout = timeoutMs > 0
      ? setTimeout(() => stop(`${text} did not finish within ${Math.round(timeoutMs / 1000)} seconds`), timeoutMs)
      : null;
    const finish = (result: StartCommandResult) => {
      if (timeout !== null) clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
      resolve({ ...result, ...output });
    };
    child.once('error', (error) => finish({ success: false, message: parseGitErrorText(error) ?? '' }));
    child.once('close', (code) => {
      if (stopReason) finish({ success: false, message: stopReason });
      else if (code === 0) finish({ success: true });
      else finish({ success: false, message: parseGitErrorText({ ...output, message: `Command failed: ${text}\n${output.stderr}` }) ?? '' });
    });
  });
};

const WORKTREE_CREATE_COMMAND_TIMEOUT_MS = 10 * 60 * 1000;

const WORKTREE_CREATE_COMMAND_OUTPUT_MAX_CHARS = 2000;

const WORKTREE_CREATE_COMMAND_FAILED = 'WORKTREE_CREATE_COMMAND_FAILED';

const createCommandFailure = (message: string) => Object.assign(new Error(message), { code: WORKTREE_CREATE_COMMAND_FAILED });

export const shownCommandFailure = (result: StartCommandResult, maxChars: number) => {
  const message = String(result.message || '');
  const output = `${result.stderr || ''}\n${result.stdout || ''}`.trim();
  const text = (message.startsWith('Command failed:') || !message) && output
    ? output
    : message || 'the command exited with an error';
  return text.length > maxChars ? `...${text.slice(-maxChars)}` : text;
};

export const createWorktreeWithCommand = async ({ primaryWorktree, directory, branch, branchStart, command, withMutationQueue }: { primaryWorktree: string; directory: string; branch: string; branchStart: BranchStart | null; command: string; withMutationQueue?: <Result>(directory: string, task: () => Promise<Result>) => Promise<Result> }) => {
  if (branchStart) {
    const branchArgs = ['branch'];
    if (branchStart.noTrack) branchArgs.push('--no-track');
    if (branchStart.force) branchArgs.push('-f');
    branchArgs.push(branch, branchStart.start);
    const createBranch = () => runGitCommandOrThrow(primaryWorktree, branchArgs, 'Failed to create git worktree');
    if (withMutationQueue) await withMutationQueue(primaryWorktree, createBranch);
    else await createBranch();
  }
  const failure = (message: string) => Object.assign(createCommandFailure(message), { branchMade: Boolean(branchStart) });
  const result = await runWorktreeStartCommand(primaryWorktree, command, {
    timeoutMs: WORKTREE_CREATE_COMMAND_TIMEOUT_MS,
    env: { WORKTREE_PATH: directory, WORKTREE_BRANCH: branch },
  });
  const found = await findWorktreeAtPath(primaryWorktree, directory);
  if (found) await markWorktreeCreatedByCommand(found.path, found.path === directory ? '' : directory);
  if (!result.success) {
    throw failure(`Worktree create command failed: ${shownCommandFailure(result, WORKTREE_CREATE_COMMAND_OUTPUT_MAX_CHARS)}`);
  }
  if (!found) {
    throw failure(`The worktree create command finished, but no worktree of this repository is at ${directory}. It must create one there on branch ${branch}.`);
  }
  if (found.entry.branchRef !== `refs/heads/${branch}`) {
    throw failure(`The worktree create command checked out ${found.entry.branch || 'a detached HEAD'} at ${directory}, not ${branch}`);
  }
  return found.path;
};

const findWorktreeAtPath = async (primaryWorktree: string, directory: string) => {
  const real = await fsp.realpath(directory).catch(() => null);
  if (!real) return null;
  const realCanonical = await canonicalPath(real);
  for (const entry of await listWorktreeEntries(primaryWorktree)) {
    if (entry?.worktree && await canonicalPath(entry.worktree) === realCanonical) return { path: real, entry };
  }
  return null;
};

const CREATED_BY_COMMAND_MARK = 'ohpichamber-created-by-command';

const worktreeCreatedByCommandMarkPath = async (worktreeDirectory: string) => {
  const gitDir = await runGitCommand(worktreeDirectory, ['rev-parse', '--absolute-git-dir']);
  return gitDir.success ? path.join(normalizeGitOutputPath(gitDir.stdout.trim()), CREATED_BY_COMMAND_MARK) : null;
};

export const markWorktreeCreatedByCommand = async (worktreeDirectory: string, link: string) => {
  const markPath = await worktreeCreatedByCommandMarkPath(worktreeDirectory);
  if (!markPath) return;
  await fsp.writeFile(markPath, link).catch((error) => {
    console.warn('Failed to mark a worktree made by the create command:', error instanceof Error ? error.message : String(error));
  });
};

export const readWorktreeCreatedByCommand = async (worktreeDirectory: string) => {
  const markPath = await worktreeCreatedByCommandMarkPath(worktreeDirectory).catch(() => null);
  if (!markPath) return null;
  const link = await fsp.readFile(markPath, 'utf8').catch(() => null);
  return link === null ? null : { link: link.trim() };
};

const samePathOf = async (input: string) => path.join(await canonicalPath(path.dirname(input)), path.basename(input));

export const removeCreateCommandLink = async (link: string | undefined, worktreeDirectory: string) => {
  if (!link) return;
  try {
    if (!(await fsp.lstat(link)).isSymbolicLink()) return;
    const target = path.resolve(path.dirname(link), await fsp.readlink(link));
    if (await samePathOf(target) !== await samePathOf(worktreeDirectory)) return;
    await fsp.unlink(link);
  } catch (error) {
    if (errorField(error, 'code') !== 'ENOENT') {
      console.warn('Failed to remove the link the worktree create command left:', error instanceof Error ? error.message : String(error));
    }
  }
};

export const runWorktreeStartScripts = async (directory: string, _projectDirectory: string | undefined, startCommand: string | undefined, signal?: AbortSignal) => {
  const extraCommand = String(startCommand || '').trim();
  if (!extraCommand) {
    return;
  }
  const extraResult = await runWorktreeStartCommand(directory, extraCommand, { signal });
  if (!extraResult.success) {
    console.warn('Worktree start command failed:', extraResult.message || extraResult.stderr || extraResult.stdout);
  }
};