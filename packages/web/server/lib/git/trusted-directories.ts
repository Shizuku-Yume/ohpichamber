import fs from 'node:fs/promises';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import os from 'node:os';
import { killProcessTree } from '../shared/kill-process-tree.js';
import type { ChildProcess } from 'node:child_process';
import type { TrustedDirectoriesOptions } from './network-execution-contracts.js';

const TRUSTED_DIRECTORIES_READ_TIMEOUT_MS = 5_000;
const gitConfigValue = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

type ErrorFields = {
  readonly message?: unknown;
  readonly code?: unknown;
  readonly status?: unknown;
};
const hasErrorFields = (value: unknown): value is ErrorFields => value !== null && value !== undefined;
const errorFields = <Value>(value: Value): ErrorFields => hasErrorFields(value) ? value : {};

export const createTrustedDirectoriesConfig = ({
  gitBinary = 'git',
  inheritedEnv = process.env,
  spawnImpl = spawn,
  fsImpl = fs,
  pathImpl = path,
  tmpdir = os.tmpdir,
}: TrustedDirectoriesOptions = {}) => {
  let directory: string | null = null;
  const readValues = () => new Promise<string[]>((resolve) => {
    let child: ReturnType<typeof spawn> & { stdout: NonNullable<ChildProcess['stdout']> };
    try {
      child = spawnImpl(gitBinary, ['config', '--null', '--includes', '--get-all', 'safe.directory'], {
        cwd: tmpdir(), env: { ...inheritedEnv }, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      resolve([]);
      return;
    }
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => child.kill(), TRUSTED_DIRECTORIES_READ_TIMEOUT_MS);
    timer.unref?.();
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.once('error', () => {
      clearTimeout(timer);
      resolve([]);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? Buffer.concat(chunks).toString('utf8').split('\0').slice(0, -1) : []);
    });
  });
  let exitCleanupRegistered = false;
  const removeDirectoryAtExit = () => {
    if (!directory) return;
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch { void 0; }
    directory = null;
  };
  const write = async (content: string) => {
    directory ??= await fsImpl.mkdtemp(pathImpl.join(tmpdir(), 'ohpichamber-git-trust-'));
    if (!exitCleanupRegistered) {
      exitCleanupRegistered = true;
      process.once('exit', removeDirectoryAtExit);
    }
    const target = pathImpl.join(directory, 'config');
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    await fsImpl.writeFile(temporary, content, { encoding: 'utf8', mode: 0o600 });
    await fsImpl.rename(temporary, target);
    return target;
  };
  return async () => {
    const values = (await readValues()).filter((value) => !/[\r\n]/.test(value));
    if (values.length === 0) return null;
    const content = `[safe]\n${values.map((value) => `\tdirectory = ${gitConfigValue(value)}\n`).join('')}`;
    try {
      return await write(content);
    } catch (cause) {
      const error = errorFields(cause);
      if (error?.code !== 'ENOENT') throw cause;
      directory = null;
      return write(content);
    }
  };
};

export const terminateProcessTree = (child: ChildProcess, { platform, spawnImpl, escalationMs }: {
  platform: NodeJS.Platform; spawnImpl: typeof spawn; escalationMs: number;
}) => {
  void killProcessTree(child, {
    platform,
    spawnProcess: spawnImpl,
    escalationMs,
    skipIfExited: true,
    unref: true,
    bareTaskkill: true,
  });
};
