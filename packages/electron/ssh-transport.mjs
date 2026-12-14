import os from 'node:os';
import path from 'node:path';

import {
  buildSshArgs,
  sanitizeProcessDiagnostic,
  shellQuote,
  MAX_PROCESS_ERROR_CAPTURE_CHARS,
} from './ssh-command.mjs';

/** @typedef {import('./ssh-manager.mjs').ElectronSshManager} SshManager */

const DEFAULT_CONTROL_PERSIST_SEC = 300;
const childProcessDiagnostics = new WeakMap();

export function independentConnectionArgs() {
  return [
    '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none',
    '-o', 'StrictHostKeyChecking=accept-new',
  ];
}

export const hasSshProcessError = (child) => Boolean(childProcessDiagnostics.get(child)?.error);

/** @param {Pick<SshManager, 'sshAuth'>} manager */
export function trackSshProcess(manager, child, parsed) {
  const diagnostics = { stderr: '', error: null, parsed };
  childProcessDiagnostics.set(child, diagnostics);
  const auth = manager.sshAuth.get(parsed);
  auth?.children.add(child);
  child.stderr?.on('data', (chunk) => {
    diagnostics.stderr = `${diagnostics.stderr}${chunk.toString()}`.slice(-MAX_PROCESS_ERROR_CAPTURE_CHARS);
  });
  child.on('error', (error) => {
    diagnostics.error = error;
  });
  child.on('close', () => {
    auth?.children.delete(child);
  });
  return child;
}

/** @param {Pick<SshManager, 'sshAuth'>} manager */
export function processErrorDetail(manager, child, fallback) {
  const diagnostics = childProcessDiagnostics.get(child);
  const auth = diagnostics ? manager.sshAuth.get(diagnostics.parsed) : null;
  const detail = sanitizeProcessDiagnostic(
    diagnostics?.error instanceof Error ? diagnostics.error.message : diagnostics?.stderr,
    auth?.sshPassword,
  );
  return detail || fallback;
}

/** @param {Pick<SshManager, 'authEnvironment' | 'hiddenSpawnOptions' | 'spawnProcess' | 'trackSshProcess'>} manager */
export function spawnSsh(manager, parsed, preDestinationArgs, options, remoteCommand = null) {
  const child = manager.spawnProcess('ssh', buildSshArgs(parsed, preDestinationArgs, remoteCommand), {
    ...options,
    ...manager.hiddenSpawnOptions(),
    env: manager.authEnvironment(parsed),
  });
  return manager.trackSshProcess(child, parsed);
}

/**
 * @param {Pick<SshManager,
 *   | 'authEnvironment' | 'hiddenSpawnOptions' | 'processErrorDetail' | 'spawnProcess'
 *   | 'sshAuth' | 'trackSshProcess'
 * >} manager
 */
export async function runSshOutput(manager, parsed, preDestinationArgs, /** @type {string | null} */ remoteCommand = null) {
  return await new Promise((resolve, reject) => {
    const child = manager.trackSshProcess(manager.spawnProcess('ssh', buildSshArgs(parsed, preDestinationArgs, remoteCommand), {
      stdio: ['ignore', 'pipe', 'pipe'],
      ...manager.hiddenSpawnOptions(),
      env: manager.authEnvironment(parsed),
    }), parsed);

    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-MAX_PROCESS_ERROR_CAPTURE_CHARS);
    });
    child.on('error', () => {
      reject(new Error(manager.processErrorDetail(child, 'Failed to start SSH process')));
    });
    child.on('close', (code) => {
      const auth = manager.sshAuth.get(parsed);
      resolve({
        code: typeof code === 'number' ? code : -1,
        stdout,
        stderr: sanitizeProcessDiagnostic(stderr, auth?.sshPassword),
      });
    });
  });
}

/** @param {Pick<SshManager, 'independentConnectionArgs' | 'runSshOutput' | 'sshAuth' | 'usesControlMaster'>} manager */
export async function runRemoteCommand(manager, parsed, controlPath, script, timeoutSec) {
  const connectionArgs = manager.usesControlMaster()
    ? ['-o', 'ControlMaster=no', '-o', `ControlPath=${controlPath}`]
    : manager.independentConnectionArgs();
  const { code, stdout, stderr } = await manager.runSshOutput(parsed, [
    ...connectionArgs,
    '-o', `ConnectTimeout=${timeoutSec}`,
    '-T',
  ], `sh -lc ${shellQuote(script)}`);
  if (code !== 0) {
    const auth = manager.sshAuth.get(parsed);
    throw new Error(sanitizeProcessDiagnostic(stderr || stdout, auth?.sshPassword) || 'Remote command failed');
  }
  return stdout;
}

/** @param {Pick<SshManager, 'runSshOutput'>} manager */
export async function controlMasterOperation(manager, parsed, controlPath, op, opArgs = []) {
  return await manager.runSshOutput(parsed, [
    '-o', 'ControlMaster=no',
    '-o', `ControlPath=${controlPath}`,
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=3',
    '-O', op,
    ...opArgs,
  ]);
}

/** @param {Pick<SshManager, 'runSshOutput'>} manager */
export async function dumpSshConfig(manager, destination, args) {
  const { code, stdout, stderr } = await manager.runSshOutput({ destination, args }, ['-G']);
  if (code !== 0) {
    throw new Error(stderr.trim() || 'Failed to resolve SSH config');
  }
  return stdout;
}

/** @param {Pick<SshManager, 'dumpSshConfig'>} manager */
export async function resolveSshConfig(manager, parsed) {
  const stdout = await manager.dumpSshConfig(parsed.destination, parsed.args);
  const map = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [key, ...rest] = trimmed.split(' ');
    if (!key || rest.length === 0) continue;
    map.set(key.toLowerCase(), rest.join(' ').trim());
  }
  return map;
}

export function controlPathForInstance(id) {
  let hash = 0;
  for (const char of id) {
    hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  }
  return path.join(os.tmpdir(), `ocssh-${Math.abs(hash).toString(16)}.sock`);
}

/** @param {Pick<SshManager, 'spawnSsh'>} manager */
export async function spawnMasterProcess(manager, parsed, controlPath) {
  return manager.spawnSsh(parsed, [
    '-o', 'ControlMaster=yes',
    '-o', `ControlPath=${controlPath}`,
    '-o', `ControlPersist=${DEFAULT_CONTROL_PERSIST_SEC}`,
    '-N',
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** @param {Pick<SshManager, 'processErrorDetail' | 'runSshOutput'>} manager */
export async function waitForMasterReady(manager, parsed, controlPath, timeoutSec, master) {
  const deadline = Date.now() + (timeoutSec * 1000);
  let pollMs = 250;
  while (Date.now() < deadline) {
    const { code } = await manager.runSshOutput(parsed, [
      '-o', 'ControlMaster=no',
      '-o', `ControlPath=${controlPath}`,
      '-O', 'check',
    ]);
    if (code === 0) return;

    const exited = master.exitCode;
    if (typeof exited === 'number') {
      throw new Error(manager.processErrorDetail(master, 'SSH master process exited before ready'));
    }
    if (hasSshProcessError(master)) throw new Error(manager.processErrorDetail(master, 'Failed to start SSH master process'));
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    pollMs = Math.min(pollMs * 2, 2000);
  }
  throw new Error('SSH ControlMaster connection timed out');
}
