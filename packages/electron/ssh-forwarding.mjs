import net from 'node:net';

import { sanitizeBindHost } from './ssh-instance-config.mjs';
import { hasSshProcessError } from './ssh-transport.mjs';

/** @typedef {import('./ssh-manager.mjs').ElectronSshManager} SshManager */

const DEFAULT_READY_TIMEOUT_SEC = 30;

const pickUnusedLocalPort = async () => {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((error) => error ? reject(error) : resolve(port));
    });
    server.on('error', reject);
  });
};

const isLocalPortAvailable = async (bindHost, port) => {
  return await new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, bindHost, () => {
      server.close(() => resolve(true));
    });
  });
};

export const isLocalTunnelReachable = async (localPort) => {
  return await new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: localPort });
    const finish = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(500, () => finish(false));
  });
};

const waitLocalForwardReady = async (localPort) => {
  const deadline = Date.now() + (DEFAULT_READY_TIMEOUT_SEC * 1000);
  let pollMs = 250;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${localPort}/health`, { signal: AbortSignal.timeout(1000) });
      if (response.ok || response.status === 401) {
        return;
      }
    } catch {
      void 0;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    pollMs = Math.min(pollMs * 2, 2000);
  }
  throw new Error('Timed out waiting for forwarded OhPiChamber health');
};

// external: #4132 ControlMaster owns the listener; -O forward reports forwarding status while a -N -L client can report an unrelated shell exit.
/** @param {Pick<SshManager, 'controlMasterOperation' | 'independentConnectionArgs' | 'spawnSsh' | 'usesControlMaster'>} manager */
export async function spawnMainForward(manager, parsed, controlPath, bindHost, localPort, remotePort) {
  const forwardSpec = `${bindHost}:${localPort}:127.0.0.1:${remotePort}`;
  if (manager.usesControlMaster()) {
    const { code, stdout, stderr } = await manager.controlMasterOperation(parsed, controlPath, 'forward', ['-L', forwardSpec]);
    if (code !== 0) {
      throw new Error((stderr || stdout).trim() || `Failed to start main port forward (status: ${code})`);
    }
    return null;
  }
  return manager.spawnSsh(parsed, [
    ...manager.independentConnectionArgs(),
    '-o', 'ExitOnForwardFailure=yes',
    '-N',
    '-L', forwardSpec,
  ], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}

/**
 * @param {Pick<SshManager,
 *   | 'independentConnectionArgs' | 'processErrorDetail' | 'runSshOutput' | 'spawnSsh'
 *   | 'usesControlMaster'
 * >} manager
 */
export async function spawnExtraForward(manager, parsed, controlPath, forward) {
  const args = manager.usesControlMaster()
    ? ['-o', 'ControlMaster=no', '-o', `ControlPath=${controlPath}`, '-O', 'forward']
    : [...manager.independentConnectionArgs(), '-o', 'ExitOnForwardFailure=yes', '-N'];
  if (forward.type === 'local') {
    args.push('-L', `${forward.localHost || '127.0.0.1'}:${forward.localPort}:${forward.remoteHost || '127.0.0.1'}:${forward.remotePort}`);
  } else if (forward.type === 'remote') {
    args.push('-R', `${forward.remoteHost || '127.0.0.1'}:${forward.remotePort}:${forward.localHost || '127.0.0.1'}:${forward.localPort}`);
  } else {
    args.push('-D', `${forward.localHost || '127.0.0.1'}:${forward.localPort}`);
  }
  if (!manager.usesControlMaster()) {
    const child = manager.spawnSsh(parsed, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (typeof child.exitCode === 'number' || hasSshProcessError(child)) {
      throw new Error(manager.processErrorDetail(child, `Failed to configure extra SSH forward ${forward.id}`));
    }
    return child;
  }

  const { code, stdout, stderr } = await manager.runSshOutput(parsed, args);
  if (code !== 0) {
    throw new Error((stderr || stdout || `Failed to configure extra SSH forward ${forward.id}`).trim());
  }
  return null;
}

/**
 * @param {Pick<SshManager, 'appendLogWithLevel' | 'processErrorDetail' | 'spawnExtraForward' | 'spawnMainForward'>} manager
 * @param {import('./ssh-manager.mjs').SshSession} session
 */
export async function configureForwards(manager, session, instance, remotePort) {
  const { parsed, controlPath } = session;
  const { id } = instance;
  const bindHost = sanitizeBindHost(instance.localForward?.bindHost);
  let localPort = Number(instance.localForward?.preferredLocalPort) || 0;
  if (!localPort) {
    localPort = await pickUnusedLocalPort();
  }
  if (!(await isLocalPortAvailable(bindHost, localPort))) {
    localPort = await pickUnusedLocalPort();
  }

  const mainForward = await manager.spawnMainForward(parsed, controlPath, bindHost, localPort, remotePort);
  session.mainForward = mainForward;
  if (mainForward) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (typeof mainForward.exitCode === 'number' || hasSshProcessError(mainForward)) {
      throw new Error(manager.processErrorDetail(mainForward, `Failed to start main port forward (status: ${mainForward.exitCode ?? 'spawn error'})`));
    }
  } else {
    manager.appendLogWithLevel(id, 'INFO', 'Main tunnel forwarded through ControlMaster');
  }

  const extraErrors = [];
  for (const forward of instance.portForwards.filter((item) => item.enabled)) {
    try {
      const extraForward = await manager.spawnExtraForward(parsed, controlPath, forward);
      if (extraForward) session.extraForwards.push({ id: forward.id, child: extraForward });
      if (forward.type === 'local' && forward.localPort) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (!(await isLocalTunnelReachable(forward.localPort))) {
          extraErrors.push(`${forward.id}: local listener 127.0.0.1:${forward.localPort} is not reachable`);
        }
      }
    } catch (error) {
      extraErrors.push(`${forward.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  await waitLocalForwardReady(localPort);
  return { localPort, extraErrors };
}

/**
 * @param {Pick<SshManager, 'processErrorDetail'>} manager
 * @param {import('./ssh-manager.mjs').SshSession} session
 */
export function forwardFailure(manager, session) {
  const { mainForward, extraForwards } = session;
  if (mainForward) {
    if (typeof mainForward.exitCode === 'number') {
      return manager.processErrorDetail(mainForward, `Main SSH forward exited (${mainForward.exitCode})`);
    }
    if (hasSshProcessError(mainForward)) return manager.processErrorDetail(mainForward, 'Main SSH forward failed');
  }

  const stopped = extraForwards.find(({ child }) => typeof child.exitCode === 'number' || hasSshProcessError(child));
  return stopped ? manager.processErrorDetail(stopped.child, `Extra SSH forward ${stopped.id} exited`) : null;
}
