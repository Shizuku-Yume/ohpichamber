import type { spawn as nodeSpawn, ChildProcess } from 'node:child_process';
import { killProcessTree } from '../shared/kill-process-tree.js';
import type { CommandResult } from './exec-jobs.js';
import { createExecOutput } from './exec-output.js';

export interface CommandOptions {
  shell: string;
  shellFlag: string;
  command: string;
  resolvedCwd: string;
  maxOutputBytes: number;
}

export type CapturedCommandResult = CommandResult & { capturedBytes: number };

export interface KillCommandTreeOptions {
  platform?: NodeJS.Platform;
  kill?: (pid: number, signal: NodeJS.Signals | number) => void;
  systemRoot?: string | undefined;
}

const activeCommands = new Map<ChildProcess, typeof nodeSpawn>();
let admissionClosed = false;

export const killCommandTree = (child: ChildProcess, spawn: typeof nodeSpawn, {
  platform = process.platform,
  kill = (pid, signal) => process.kill(pid, signal),
  systemRoot = process.env.SystemRoot,
}: KillCommandTreeOptions = {}): Promise<void> =>
  killProcessTree(child, {
    platform,
    kill,
    spawnProcess: spawn,
    systemRoot,
    forceTaskkill: true,
    fallbackOnTaskkillExit: true,
  }).then(() => { });

export const stopActiveCommands = async () => {
  admissionClosed = true;
  const kills = [...activeCommands].map(([child, spawn]) => killCommandTree(child, spawn));
  activeCommands.clear();
  await Promise.all(kills);
};

export const runCommandInDirectory = ({ shell, shellFlag, command, resolvedCwd, maxOutputBytes, spawn, execEnv, commandTimeoutMs }: CommandOptions & {
  spawn: typeof nodeSpawn; execEnv: NodeJS.ProcessEnv; commandTimeoutMs: number;
}) => {
  if (admissionClosed) {
    return Promise.resolve<CapturedCommandResult>({
      command,
      success: false,
      exitCode: undefined,
      error: 'Server is shutting down',
      capturedBytes: 0,
    });
  }
  return new Promise<CapturedCommandResult>((resolve) => {
    const output = createExecOutput(maxOutputBytes);
    let settled = false;

    const child = spawn(shell, [shellFlag, command], {
      cwd: resolvedCwd,
      env: execEnv,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeCommands.set(child, spawn);
    const finish = (result: Omit<CapturedCommandResult, keyof ReturnType<typeof output.finish>>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve({ ...result, ...output.finish() });
    };
    const timeout = setTimeout(() => {
      activeCommands.delete(child);
      void killCommandTree(child, spawn);
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish({
        command,
        success: false,
        exitCode: undefined,
        error: `Command timed out after ${commandTimeoutMs}ms`,
      });
    }, commandTimeoutMs);

    child.stdout?.on('data', output.stdout);
    child.stderr?.on('data', output.stderr);

    child.on('error', (error) => {
      activeCommands.delete(child);
      finish({
        command,
        success: false,
        exitCode: undefined,
        error: (error && error.message) || 'Command execution failed',
      });
    });

    child.on('close', (code) => {
      activeCommands.delete(child);
      const exitCode = code === null ? undefined : code;
      finish({
        command,
        success: exitCode === 0,
        exitCode,
      });
    });
  });
};
