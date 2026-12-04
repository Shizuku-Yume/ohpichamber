import { describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isValidPid, killLiveTrees, killProcessTree } from './kill-process-tree.js';

const waitForExit = (pid) => new Promise((resolve, reject) => {
  const startedAt = Date.now();
  const probe = () => {
    try {
      process.kill(pid, 0);
    } catch {
      resolve();
      return;
    }
    if (Date.now() - startedAt > 10_000) {
      reject(new Error(`pid ${pid} still alive after 10s`));
      return;
    }
    setTimeout(probe, 15);
  };
  probe();
});

describe('isValidPid', () => {
  it('rejects values that must never be signalled', () => {
    for (const bad of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, 1.5, 0, 1, -5, -0, process.pid, '4242', true]) {
      expect(isValidPid(bad), `pid ${String(bad)}`).toBe(false);
    }
    expect(isValidPid(4242)).toBe(true);
  });

  it('rejects the current process pid so the server never signals its own group', () => {
    expect(isValidPid(process.pid)).toBe(false);
  });
});

describe('killProcessTree invalid pid guard', () => {
  it('never calls the raw kill function for invalid pids, so kill(-0)/kill(-1) cannot hit the server group', async () => {
    const kill = vi.fn();
    const spawnProcess = vi.fn();
    for (const pid of [undefined, null, 0, 1, -1, Number.NaN, 2.5, process.pid]) {
      const child = { pid, kill: vi.fn() };
      await killProcessTree(child, { platform: 'linux', kill, spawnProcess });
    }
    expect(kill).not.toHaveBeenCalled();
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it('does not signal the process group when pid is zero or one', async () => {
    const kill = vi.fn();
    for (const pid of [0, 1]) {
      await killProcessTree({ pid, kill: vi.fn() }, { platform: 'linux', kill });
    }
    for (const call of kill.mock.calls) {
      expect(call[0]).not.toBe(-0);
      expect(call[0]).not.toBe(-1);
    }
    expect(kill).not.toHaveBeenCalled();
  });

  it('kills nothing on Windows when the pid is invalid and fallback is disabled', async () => {
    const spawnProcess = vi.fn();
    const child = { pid: undefined, kill: vi.fn() };
    const signalled = await killProcessTree(child, { platform: 'win32', spawnProcess, invalidPid: 'nothing' });
    expect(signalled).toBe(false);
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('falls back to child.kill for an invalid posix pid by default', async () => {
    const kill = vi.fn();
    const child = { pid: undefined, kill: vi.fn() };
    await killProcessTree(child, { platform: 'linux', kill });
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(kill).not.toHaveBeenCalled();
  });
});

describe('killProcessTree posix process group', () => {
  it.skipIf(process.platform === 'win32')('kills a detached child and its grandchild through the process group', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kill-tree-test-'));
    const grandchildPidFile = path.join(folder, 'grandchild.pid');
    const child = spawn('sh', ['-c', `sh -c 'echo $$ > "${grandchildPidFile}"; exec sleep 60' & wait`], {
      detached: true,
      stdio: 'ignore',
    });
    try {
      await vi.waitFor(() => {
        expect(fs.existsSync(grandchildPidFile)).toBe(true);
      }, { timeout: 5_000, interval: 15 });
      const grandchildPid = Number(fs.readFileSync(grandchildPidFile, 'utf8').trim());
      expect(Number.isInteger(grandchildPid)).toBe(true);
      expect(grandchildPid).toBeGreaterThan(1);

      const signalled = await killProcessTree(child, { platform: process.platform });
      expect(signalled).toBe(true);

      await waitForExit(child.pid);
      await waitForExit(grandchildPid);
    } finally {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { void 0; }
      try { child.kill('SIGKILL'); } catch { void 0; }
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }, 15_000);

  it('signals the negative pid group on posix', async () => {
    const kill = vi.fn();
    await killProcessTree({ pid: 4242, kill: vi.fn() }, { platform: 'linux', kill });
    expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL');
  });

  it('escalates from SIGTERM to SIGKILL after the grace period', async () => {
    vi.useFakeTimers();
    try {
      const kill = vi.fn();
      const child = { pid: 4242, kill: vi.fn(), exitCode: null, signalCode: null, once: vi.fn() };
      await killProcessTree(child, {
        platform: 'linux', kill, escalationMs: 1_000, skipIfExited: true, unref: false,
      });
      expect(kill).toHaveBeenCalledWith(-4242, 'SIGTERM');
      expect(kill).not.toHaveBeenCalledWith(-4242, 'SIGKILL');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL');
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips the escalation once the child has exited', async () => {
    vi.useFakeTimers();
    try {
      const kill = vi.fn();
      const child = { pid: 4242, kill: vi.fn(), exitCode: null, signalCode: null, once: vi.fn() };
      await killProcessTree(child, {
        platform: 'linux', kill, escalationMs: 1_000, skipIfExited: true,
      });
      child.exitCode = 0;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(kill).toHaveBeenCalledWith(-4242, 'SIGTERM');
      expect(kill).not.toHaveBeenCalledWith(-4242, 'SIGKILL');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not signal a settled child when skipIfExited is set', async () => {
    const kill = vi.fn();
    const signalled = await killProcessTree(
      { pid: 4242, kill: vi.fn(), exitCode: 0, signalCode: null },
      { platform: 'linux', kill, skipIfExited: true },
    );
    expect(signalled).toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });
});

describe('killProcessTree windows taskkill', () => {
  it('runs taskkill from System32 with force arguments when forceTaskkill is set', async () => {
    const { EventEmitter } = await import('node:events');
    const taskkill = new EventEmitter();
    const spawnProcess = vi.fn(() => taskkill);
    const done = killProcessTree({ pid: 4242, kill: vi.fn() }, {
      platform: 'win32', spawnProcess, systemRoot: 'C:\\Windows', forceTaskkill: true,
    });
    expect(spawnProcess).toHaveBeenCalledWith('C:\\Windows\\System32\\taskkill.exe', ['/T', '/F', '/PID', '4242'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    taskkill.emit('exit', 0);
    await expect(done).resolves.toBe(true);
  });

  it('falls back to child.kill when systemRoot is missing', async () => {
    const child = { pid: 4242, kill: vi.fn() };
    const spawnProcess = vi.fn();
    await killProcessTree(child, { platform: 'win32', spawnProcess, systemRoot: undefined });
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('does not wait for a fire-and-forget escalating taskkill', async () => {
    const { EventEmitter } = await import('node:events');
    const spawnProcess = vi.fn(() => new EventEmitter());
    const child = { pid: 4242, kill: vi.fn(), exitCode: null, signalCode: null, once: vi.fn() };
    const startedAt = Date.now();
    await killProcessTree(child, {
      platform: 'win32', spawnProcess, systemRoot: 'C:\\Windows', escalationMs: 1_000, skipIfExited: true,
    });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(spawnProcess).toHaveBeenCalledWith('C:\\Windows\\System32\\taskkill.exe', ['/pid', '4242', '/t'], expect.objectContaining({ stdio: 'ignore' }));
  });
});

describe('killLiveTrees', () => {
  it('signals each valid posix process group synchronously and skips invalid pids', () => {
    const kill = vi.fn();
    const count = killLiveTrees({
      children: [{ pid: 100 }, { pid: 0 }, { pid: 1 }, { pid: undefined }, { pid: 200 }],
      platform: 'linux',
      kill,
    });
    expect(count).toBe(2);
    expect(kill).toHaveBeenCalledWith(-100, 'SIGKILL');
    expect(kill).toHaveBeenCalledWith(-200, 'SIGKILL');
    expect(kill).toHaveBeenCalledTimes(2);
  });

  it('never signals kill(-0) or kill(-1) even when every pid is invalid', () => {
    const kill = vi.fn();
    killLiveTrees({ children: [{ pid: 0 }, { pid: 1 }], platform: 'linux', kill });
    expect(kill).not.toHaveBeenCalled();
  });

  it('runs taskkill synchronously on windows for valid pids', () => {
    const spawnSyncProcess = vi.fn();
    const count = killLiveTrees({
      children: [{ pid: 4242 }],
      platform: 'win32',
      spawnSyncProcess,
      systemRoot: 'C:\\Windows',
    });
    expect(count).toBe(1);
    expect(spawnSyncProcess).toHaveBeenCalledWith('C:\\Windows\\System32\\taskkill.exe', ['/T', '/F', '/PID', '4242'], expect.objectContaining({ timeout: 5_000 }));
  });
});
