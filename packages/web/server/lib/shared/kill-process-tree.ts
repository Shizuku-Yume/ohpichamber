import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';

const TASKKILL_GRACE_MS = 5_000;

export const isValidPid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 1 && value !== process.pid;

export interface KillTreeTarget {
  pid?: number | string | null | undefined;
  kill?: ((signal?: NodeJS.Signals | number) => boolean) | undefined;
  once?: ((event: string, listener: () => void) => void) | undefined;
  exitCode?: number | null | undefined;
  signalCode?: NodeJS.Signals | null | undefined;
}

export type ProcessTreeKillFn = (pid: number, signal: NodeJS.Signals | number) => boolean | void;

export interface KillProcessTreeOptions {
  platform?: NodeJS.Platform | undefined;
  kill?: ProcessTreeKillFn | undefined;
  spawnProcess?: typeof spawn | undefined;
  systemRoot?: string | undefined;
  waitMs?: number | undefined;
  escalationMs?: number | undefined;
  forceTaskkill?: boolean | undefined;
  unref?: boolean | undefined;
  skipIfExited?: boolean | undefined;
  signal?: NodeJS.Signals | undefined;
  invalidPid?: 'fallback' | 'ignore' | undefined;
  fallbackOnTaskkillExit?: boolean | undefined;
  posixGroupKill?: boolean | undefined;
  windowsBackground?: boolean | undefined;
  bareTaskkill?: boolean | undefined;
}

export interface KillLiveTreesOptions {
  children?: Iterable<KillTreeTarget> | undefined;
  platform?: NodeJS.Platform | undefined;
  kill?: ProcessTreeKillFn | undefined;
  spawnSyncProcess?: typeof spawnSync | undefined;
  systemRoot?: string | undefined;
}

const taskkillPath = (systemRoot: string): string => path.win32.join(systemRoot, 'System32', 'taskkill.exe');

const settledChild = (child: KillTreeTarget | null | undefined): boolean => {
  if (!child) return true;
  return (child.exitCode !== null && child.exitCode !== undefined) || child.signalCode != null;
};

const scheduleEscalation = (
  child: KillTreeTarget | null | undefined,
  escalationMs: number,
  unref: boolean,
  skipIfExited: boolean,
  escalate: () => void,
): void => {
  const timer = setTimeout(() => {
    if (skipIfExited && settledChild(child)) return;
    try {
      escalate();
    } catch { return; }
  }, escalationMs);
  if (unref) timer.unref?.();
  if (skipIfExited && child?.once instanceof Function) {
    try {
      child.once('close', () => clearTimeout(timer));
    } catch { return; }
  }
};

interface TaskkillContext {
  spawnProcess: typeof spawn;
  systemRoot: string | undefined;
  waitMs: number;
  unref: boolean;
  bareTaskkill: boolean;
}

const taskkillBinary = (context: TaskkillContext): string | null => {
  if (context.bareTaskkill) return 'taskkill';
  return context.systemRoot ? taskkillPath(context.systemRoot) : null;
};

const spawnTaskkillBackground = (context: TaskkillContext, args: readonly string[], onSpawnError: () => void): void => {
  const binary = taskkillBinary(context);
  if (binary === null) {
    onSpawnError();
    return;
  }
  try {
    const killer = context.spawnProcess(binary, [...args], {
      shell: false,
      windowsHide: true,
      stdio: 'ignore',
    });
    if (context.unref) killer.unref?.();
    killer.once('error', () => { });
  } catch {
    onSpawnError();
  }
};

const runTaskkill = (context: TaskkillContext, args: readonly string[], fallbackSignal: NodeJS.Signals, killChildOnly: (sig: NodeJS.Signals) => void, fallbackOnExit: boolean): Promise<void> => {
  const binary = taskkillBinary(context);
  if (binary === null) {
    killChildOnly(fallbackSignal);
    return Promise.resolve();
  }
  let resolve: () => void = () => { };
  const promise = new Promise<void>((resolvePromise) => { resolve = resolvePromise; });
  try {
    const killer = context.spawnProcess(binary, [...args], {
      windowsHide: true,
      stdio: 'ignore',
    });
    if (context.unref) killer.unref?.();
    const bound = setTimeout(resolve, context.waitMs);
    const finish = (): void => { clearTimeout(bound); resolve(); };
    killer.once('error', () => { killChildOnly(fallbackSignal); finish(); });
    killer.once('exit', (code) => {
      if (fallbackOnExit && code !== 0) killChildOnly(fallbackSignal);
      finish();
    });
  } catch {
    killChildOnly(fallbackSignal);
    resolve();
  }
  return promise;
};

export function killProcessTree(
  child: KillTreeTarget | null | undefined,
  {
    platform = process.platform,
    kill = (pid, signal) => process.kill(pid, signal),
    spawnProcess = spawn,
    systemRoot = process.env.SystemRoot,
    waitMs = TASKKILL_GRACE_MS,
    escalationMs = 0,
    forceTaskkill = false,
    unref = false,
    skipIfExited = false,
    signal = 'SIGKILL',
    invalidPid = 'fallback',
    fallbackOnTaskkillExit = false,
    posixGroupKill = true,
    windowsBackground = false,
    bareTaskkill = false,
  }: KillProcessTreeOptions = {},
): Promise<boolean> {
  if (skipIfExited && settledChild(child)) return Promise.resolve(false);
  const pid = child?.pid;
  const numericPid = isValidPid(pid) ? pid : 0;
  const guardable = numericPid > 0;
  const posixGroup = posixGroupKill && guardable;
  const killChildOnly = (sig: NodeJS.Signals): void => {
    try {
      child?.kill?.(sig);
    } catch { return; }
  };
  const escalates = escalationMs > 0 && signal === 'SIGKILL';
  if (!guardable) {
    if (invalidPid === 'fallback') {
      if (escalates) {
        killChildOnly('SIGTERM');
        scheduleEscalation(child, escalationMs, unref, skipIfExited, () => killChildOnly('SIGKILL'));
      } else {
        killChildOnly(signal);
      }
    }
    return Promise.resolve(false);
  }
  if (platform !== 'win32') {
    const posixSignal = (sig: NodeJS.Signals): void => {
      if (posixGroup) {
        try {
          kill(-numericPid, sig);
        } catch {
          killChildOnly(sig);
        }
        return;
      }
      try {
        kill(numericPid, sig);
      } catch { return; }
    };
    if (escalates) {
      posixSignal('SIGTERM');
      scheduleEscalation(child, escalationMs, unref, skipIfExited, () => posixSignal('SIGKILL'));
    } else {
      posixSignal(signal);
    }
    return Promise.resolve(true);
  }

  const taskkillContext: TaskkillContext = { spawnProcess, systemRoot, waitMs, unref, bareTaskkill };
  if (escalates) {
    spawnTaskkillBackground(taskkillContext, ['/pid', String(numericPid), '/t'], () => { });
    scheduleEscalation(child, escalationMs, unref, skipIfExited, () => {
      spawnTaskkillBackground(taskkillContext, ['/pid', String(numericPid), '/t', '/f'], () => killChildOnly('SIGKILL'));
    });
    return Promise.resolve(true);
  }
  const args = forceTaskkill ? ['/T', '/F', '/PID', String(numericPid)] : ['/t', '/pid', String(numericPid)];
  if (windowsBackground) {
    spawnTaskkillBackground(taskkillContext, args, () => killChildOnly(signal));
    return Promise.resolve(true);
  }
  return runTaskkill(taskkillContext, args, signal, killChildOnly, fallbackOnTaskkillExit).then(() => true);
}

export function killLiveTrees({
  children,
  platform = process.platform,
  kill = (pid, signal) => process.kill(pid, signal),
  spawnSyncProcess = spawnSync,
  systemRoot = process.env.SystemRoot,
}: KillLiveTreesOptions = {}): number {
  let signalled = 0;
  for (const child of children ?? []) {
    const pid = child?.pid;
    if (!isValidPid(pid)) continue;
    try {
      if (platform === 'win32') {
        if (systemRoot) {
          spawnSyncProcess(taskkillPath(systemRoot), ['/T', '/F', '/PID', String(pid)], {
            shell: false, windowsHide: true, stdio: 'ignore', timeout: TASKKILL_GRACE_MS,
          });
        }
      } else {
        kill(-Number(pid), 'SIGKILL');
      }
    } catch { continue; }
    signalled += 1;
  }
  return signalled;
}
