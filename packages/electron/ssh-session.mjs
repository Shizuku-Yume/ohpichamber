import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { parseSshCommand } from './ssh-command.mjs';
import { DEFAULT_CONNECTION_TIMEOUT_SEC } from './ssh-instance-config.mjs';
import { configureForwards } from './ssh-forwarding.mjs';

/** @typedef {import('./ssh-manager.mjs').ElectronSshManager} SshManager */

export function ensureSessionDir(settingsFilePath, id) {
  const base = path.join(path.dirname(settingsFilePath), 'ssh', id);
  fs.mkdirSync(base, { recursive: true });
  return base;
}

export function extractCookieHeader(response) {
  const getSetCookie = typeof response.headers?.getSetCookie === 'function'
    ? response.headers.getSetCookie.bind(response.headers)
    : null;
  const cookies = getSetCookie ? getSetCookie() : [];
  const rawCookies = cookies.length > 0
    ? cookies
    : String(response.headers?.get?.('set-cookie') || '').split(/,(?=\s*[^;,=]+=[^;,]+)/);
  return rawCookies
    .map((cookie) => String(cookie || '').split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

/** @param {Pick<SshManager, 'extractCookieHeader'>} manager */
export async function issueClientToken(manager, localUrl, ohpichamberPassword) {
  const password = typeof ohpichamberPassword === 'string' ? ohpichamberPassword.trim() : '';
  if (!password) return '';

  const loginResponse = await fetch(new URL('/auth/session', `${localUrl}/`).toString(), {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      password,
      trustDevice: true,
      issueClientToken: true,
      clientLabel: 'OhPiChamber Desktop SSH',
    }),
  });
  if (!loginResponse.ok) {
    throw new Error(`Configured OhPiChamber UI password was rejected by forwarded server (status ${loginResponse.status})`);
  }

  const payload = await loginResponse.json().catch(() => null);
  const token = typeof payload?.clientToken === 'string' ? payload.clientToken.trim() : '';
  if (token) return token;

  const cookie = manager.extractCookieHeader(loginResponse);
  if (!cookie) return '';

  const tokenResponse = await fetch(new URL('/api/client-auth/clients', `${localUrl}/`).toString(), {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Cookie: cookie,
    },
    body: JSON.stringify({ label: 'OhPiChamber Desktop SSH' }),
  });
  if (!tokenResponse.ok) return '';
  const tokenPayload = await tokenResponse.json().catch(() => null);
  return typeof tokenPayload?.token === 'string' ? tokenPayload.token.trim() : '';
}

/**
 * @param {Pick<SshManager,
 *   | 'clearRetryAttempt' | 'monitorTimers' | 'sessions' | 'setStatus'
 *   | 'sshAuth' | 'stopControlMasterBestEffort' | 'stopRemoteServerBestEffort'
 * >} manager
 */
export async function disconnectInternal(manager, id, reportIdle) {
  const timer = manager.monitorTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    manager.monitorTimers.delete(id);
  }

  const session = manager.sessions.get(id);
  manager.sessions.delete(id);

  if (session) {
    if (session.ownsRemoteServer && session.remotePort && session.instance.remoteOhpichamber.mode === 'managed' && !session.instance.remoteOhpichamber.keepRunning) {
      await manager.stopRemoteServerBestEffort(session.parsed, session.controlPath, session.remotePort, session.remoteBinPath);
    }
    await manager.stopControlMasterBestEffort(session.parsed, session.controlPath);
    const auth = manager.sshAuth.get(session.parsed);
    const children = new Set([
      session.mainForward,
      session.master,
      ...session.extraForwards.map((entry) => entry.child),
      ...(auth?.children || []),
    ].filter(Boolean));
    for (const child of children) {
      try {
        child.kill('SIGTERM');
      } catch {
        void 0;
      }
    }
    try {
      await fsp.rm(session.controlPath, { force: true });
    } catch {
      void 0;
    }
    for (const askpassFilePath of session.askpassCleanupPaths) {
      try {
        await fsp.rm(askpassFilePath, { force: true });
      } catch {
        void 0;
      }
    }
    manager.sshAuth.delete(session.parsed);
  }

  manager.clearRetryAttempt(id);
  if (reportIdle) {
    manager.setStatus(id, 'idle', null, null, null, null, false, 0, false);
  }
}

/** @param {SshManager} manager */
export async function connectBlocking(manager, instance) {
  const id = instance.id;
  manager.setStatus(id, 'config_resolved', 'Resolving SSH command');
  const parsed = instance.sshParsed || parseSshCommand(instance.sshCommand);
  await manager.resolveSshConfig(parsed);

  manager.setStatus(id, 'auth_check', 'Checking SSH connectivity');
  const sessionDir = manager.ensureSessionDir(id);
  const controlPath = manager.controlPathForInstance(id);
  try { await fsp.rm(controlPath, { force: true }); } catch { void 0; }
  const { askpassPath, cleanupPaths: askpassCleanupPaths } = await manager.writeAskpassFiles(sessionDir);
  const sshPassword = instance.auth?.sshPassword?.enabled ? instance.auth.sshPassword.value?.trim() : null;
  manager.sshAuth.set(parsed, { askpassPath, sshPassword, children: new Set() });
  /** @type {import('./ssh-manager.mjs').SshSession} */
  const session = {
    instance,
    parsed,
    sessionDir,
    controlPath,
    askpassCleanupPaths,
    localPort: null,
    remotePort: null,
    startedByUs: false,
    ownsRemoteServer: false,
    master: null,
    mainForward: null,
    extraForwards: [],
  };
  manager.sessions.set(id, session);

  manager.setStatus(id, 'master_connecting', manager.usesControlMaster() ? 'Establishing SSH ControlMaster' : 'Checking SSH connectivity');
  if (manager.usesControlMaster()) {
    session.master = await manager.spawnMasterProcess(parsed, controlPath);
    await manager.waitForMasterReady(parsed, controlPath, instance.connectionTimeoutSec || DEFAULT_CONNECTION_TIMEOUT_SEC, session.master);
  }

  manager.setStatus(id, 'remote_probe', 'Probing remote platform');
  const remoteOs = (await manager.runRemoteCommand(parsed, controlPath, 'uname -s', instance.connectionTimeoutSec || DEFAULT_CONNECTION_TIMEOUT_SEC)).trim().toLowerCase();
  if (!['linux', 'darwin'].includes(remoteOs)) {
    throw new Error(`Unsupported remote OS: ${remoteOs}`);
  }

  const { remotePort, startedByUs, ownsRemoteServer, remoteBinPath } = await manager.ensureRemoteServer(instance, parsed, controlPath);
  session.remotePort = remotePort;
  session.startedByUs = startedByUs;
  session.ownsRemoteServer = ownsRemoteServer;
  session.remoteBinPath = remoteBinPath;
  manager.setStatus(id, 'forwarding', 'Setting up port forwards', null, null, remotePort, startedByUs, 0, false);

  const { localPort, extraErrors } = await configureForwards(manager, session, instance, remotePort);

  const localUrl = `http://127.0.0.1:${localPort}`;
  const label = instance.nickname?.trim() || parsed.destination || id;
  const clientToken = await manager.issueClientToken(localUrl, manager.configuredOhPiChamberPassword(instance));
  await manager.updateHostRuntime(id, label, localUrl, clientToken);
  if (instance.localForward?.preferredLocalPort !== localPort) {
    await manager.persistLocalPort(id, localPort);
  }

  session.localPort = localPort;

  manager.clearRetryAttempt(id);
  manager.setStatus(
    id,
    'ready',
    extraErrors.length === 0 ? 'SSH instance is ready' : `SSH instance is ready with forward warnings: ${extraErrors.join('; ')}`,
    localUrl,
    localPort,
    remotePort,
    startedByUs,
    0,
    false,
  );
  manager.spawnMonitor(id);
}
