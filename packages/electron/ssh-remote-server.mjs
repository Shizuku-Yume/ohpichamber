import { sanitizeProcessDiagnostic, shellQuote } from './ssh-command.mjs';

/** @typedef {import('./ssh-manager.mjs').ElectronSshManager} SshManager */

const REMOTE_USER_PREFIX = '$HOME/.ohpichamber/npm-global';
const REMOTE_BUN_CANDIDATE = '"${BUN_INSTALL:-$HOME/.bun}/bin/bun"';
const REMOTE_NVM_BIN = '${NVM_DIR:-$HOME/.nvm}/versions/node/v$(ls -1 "${NVM_DIR:-$HOME/.nvm}/versions/node" 2>/dev/null | sed "s/^v//" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)/bin';
const REMOTE_PATH_PREFIX = `\${BUN_INSTALL:-$HOME/.bun}/bin:\${XDG_CACHE_HOME:-$HOME/.cache}/.bun/bin:$HOME/.local/bin:$HOME/.ohpichamber/npm-global/bin:${REMOTE_NVM_BIN}`;
const REMOTE_BIN_CANDIDATES = [
  '"$HOME/.ohpichamber/npm-global/bin/ohpichamber"',
  '"${BUN_INSTALL:-$HOME/.bun}/bin/ohpichamber"',
  '"${XDG_CACHE_HOME:-$HOME/.cache}/.bun/bin/ohpichamber"',
];

const randomPortCandidate = (seed) => {
  let hash = 0;
  const source = `${seed}:${Date.now()}`;
  for (let index = 0; index < source.length; index += 1) {
    hash = ((hash << 5) - hash + source.charCodeAt(index)) | 0;
  }
  const base = 20000;
  const span = 30000;
  return base + Math.abs(hash % span);
};

const parseVersionToken = (raw) => {
  for (const token of String(raw).split(/\s+/)) {
    let candidate = token.trim().replace(/^v/, '');
    candidate = candidate.replace(/[,)]+$/g, '');
    // A pre-release version such as 1.0.0-beta.1 is still a version token.
    if (/^\d+(\.\d+)+(-[0-9A-Za-z.]+)?$/.test(candidate)) {
      return candidate;
    }
  }
  return null;
};

const parseProbeStatusLine = (line, prefix) => {
  if (!line || !line.startsWith(prefix)) return null;
  const value = Number.parseInt(line.slice(prefix.length).trim(), 10);
  return Number.isFinite(value) ? value : null;
};

const isAuthHttpStatus = (status) => status === 401 || status === 403;
const isLivenessHttpStatus = (status) => (status >= 200 && status <= 299) || isAuthHttpStatus(status);

/** @param {Pick<SshManager, 'runRemoteCommand'>} manager */
export async function resolveRemoteTool(manager, parsed, controlPath, commandName, extraCandidates = []) {
  const candidateList = [...extraCandidates, `"$(command -v ${commandName} 2>/dev/null)"`].join(' ');
  const script = [
    `for candidate in ${candidateList}; do`,
    '  [ -n "$candidate" ] || continue;',
    '  [ -x "$candidate" ] || continue;',
    `  printf '%s' "$candidate";`,
    '  exit 0;',
    'done',
  ].join(' ');

  try {
    const output = await manager.runRemoteCommand(parsed, controlPath, script);
    return output.trim() || null;
  } catch {
    return null;
  }
}

/** @param {Pick<SshManager, 'runRemoteCommand'>} manager */
export async function remoteOhPiChamberCandidates(manager, parsed, controlPath) {
  const script = [
    `for candidate in ${REMOTE_BIN_CANDIDATES.join(' ')} "$(command -v ohpichamber 2>/dev/null)"; do`,
    '  [ -n "$candidate" ] || continue;',
    '  [ -x "$candidate" ] || continue;',
    `  printf '%s\t%s\n' "$candidate" "$("$candidate" --version 2>/dev/null | head -n 1)";`,
    'done',
  ].join(' ');

  let output = '';
  try {
    output = await manager.runRemoteCommand(parsed, controlPath, script);
  } catch {
    return [];
  }

  const candidates = [];
  const seen = new Set();
  for (const line of output.split(/\r?\n/)) {
    const [binPath, versionRaw] = line.split('\t');
    const trimmed = (binPath || '').trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    candidates.push({ binPath: trimmed, version: parseVersionToken(versionRaw || '') });
  }
  return candidates;
}

/** @param {Pick<SshManager, 'resolveRemoteTool' | 'runRemoteCommand'>} manager */
export async function installOhPiChamberManaged(manager, parsed, controlPath, version, preferred) {
  const bunPath = await manager.resolveRemoteTool(parsed, controlPath, 'bun', [
    REMOTE_BUN_CANDIDATE,
    '"${XDG_CACHE_HOME:-$HOME/.cache}/.bun/bin/bun"',
  ]);
  const npmPath = await manager.resolveRemoteTool(parsed, controlPath, 'npm', [`"${REMOTE_NVM_BIN}/npm"`]);

  // bun's global install targets `~/.bun` or `${XDG_CACHE_HOME:-~/.cache}/.bun` (bun 1.3.x XDG-aware);
  // npm is pinned to a prefix in the user's home so it never touches the root-owned global directory.
  const bunCommand = bunPath ? `${shellQuote(bunPath)} add -g ohpichamber@${version}` : null;
  const npmCommand = npmPath
    // npm is a node script: an nvm npm finds its node only next to itself.
    ? `mkdir -p "${REMOTE_USER_PREFIX}" && PATH="$(dirname ${shellQuote(npmPath)}):$PATH" ${shellQuote(npmPath)} install -g --prefix "${REMOTE_USER_PREFIX}" ohpichamber@${version}`
    : null;

  const commands = [];
  if (preferred === 'npm') {
    if (npmCommand) commands.push(npmCommand);
    if (bunCommand) commands.push(bunCommand);
  } else {
    if (bunCommand) commands.push(bunCommand);
    if (npmCommand) commands.push(npmCommand);
  }

  if (commands.length === 0) {
    throw new Error('Remote host has neither bun nor npm available');
  }

  /** @type {unknown} */
  let lastError = null;
  for (const command of commands) {
    try {
      await manager.runRemoteCommand(parsed, controlPath, command);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('Failed to install OhPiChamber on remote host');
}

/** @param {Pick<SshManager, 'probeRemoteServer'>} manager */
export async function probeRemoteSystemInfo(manager, parsed, controlPath, port, ohpichamberPassword) {
  return (await manager.probeRemoteServer(parsed, controlPath, port, ohpichamberPassword)).info;
}

/** @param {Pick<SshManager, 'runRemoteCommand'>} manager */
export async function probeRemoteServer(manager, parsed, controlPath, port, ohpichamberPassword, { environmentPassword = false } = {}) {
  const authRequest = `curl -sS --max-time 3 -o /dev/null --write-out '%{http_code}' -c "$COOKIE_FILE"`;
  /** @type {string | null} */
  let authCommand = null;
  if (ohpichamberPassword) {
    authCommand = `${authRequest} -H 'content-type: application/json' --data ${shellQuote(JSON.stringify({ password: ohpichamberPassword }))} http://127.0.0.1:${port}/auth/session`;
  } else if (environmentPassword) {
    authCommand = `[ -n "$OHPICHAMBER_UI_PASSWORD" ] && printf '%s' "$OHPICHAMBER_UI_PASSWORD" | ${authRequest} --data-urlencode password@- http://127.0.0.1:${port}/auth/session`;
  }
  const authEnabled = authCommand ? '1' : '0';
  const script = `AUTH_STATUS=0; INFO_STATUS=0; HEALTH_STATUS=0; BODY_FILE="$(mktemp)"; COOKIE_FILE="$(mktemp)"; cleanup(){ rm -f "$BODY_FILE" "$COOKIE_FILE"; }; trap cleanup EXIT; if command -v curl >/dev/null 2>&1; then if [ "${authEnabled}" = "1" ]; then AUTH_STATUS="$(${authCommand || 'true'} || true)"; if [ "$AUTH_STATUS" = "200" ]; then INFO_STATUS="$(curl -sS --max-time 3 -b "$COOKIE_FILE" -o "$BODY_FILE" --write-out '%{http_code}' http://127.0.0.1:${port}/api/system/info || true)"; else INFO_STATUS="$(curl -sS --max-time 3 -o "$BODY_FILE" --write-out '%{http_code}' http://127.0.0.1:${port}/api/system/info || true)"; fi; else INFO_STATUS="$(curl -sS --max-time 3 -o "$BODY_FILE" --write-out '%{http_code}' http://127.0.0.1:${port}/api/system/info || true)"; fi; HEALTH_STATUS="$(curl -sS --max-time 3 -o /dev/null --write-out '%{http_code}' http://127.0.0.1:${port}/health || true)"; elif command -v wget >/dev/null 2>&1; then wget -qO "$BODY_FILE" http://127.0.0.1:${port}/api/system/info >/dev/null 2>&1; if [ $? -eq 0 ]; then INFO_STATUS=200; fi; wget -qO- http://127.0.0.1:${port}/health >/dev/null 2>&1; if [ $? -eq 0 ]; then HEALTH_STATUS=200; fi; else exit 127; fi; printf 'INFO_STATUS=%s\\nAUTH_STATUS=%s\\nHEALTH_STATUS=%s\\n' "$INFO_STATUS" "$AUTH_STATUS" "$HEALTH_STATUS"; cat "$BODY_FILE" 2>/dev/null || true`;
  const output = await manager.runRemoteCommand(parsed, controlPath, script);
  const lines = output.split(/\r?\n/);
  const infoStatus = parseProbeStatusLine(lines[0], 'INFO_STATUS=') || 0;
  const authStatus = parseProbeStatusLine(lines[1], 'AUTH_STATUS=') || 0;
  const healthStatus = parseProbeStatusLine(lines[2], 'HEALTH_STATUS=') || 0;
  const body = lines.slice(3).join('\n');
  const passwordAccepted = authStatus === 200;

  if (isLivenessHttpStatus(infoStatus)) {
    if (isAuthHttpStatus(infoStatus)) {
      if (ohpichamberPassword && authStatus !== 200) {
        throw new Error(`Remote OhPiChamber requires UI authentication and configured password was rejected (auth status ${authStatus})`);
      }
      if (isLivenessHttpStatus(healthStatus)) return { info: {}, passwordAccepted, authStatus };
      throw new Error('Remote OhPiChamber requires UI authentication on /api/system/info; configure OhPiChamber UI password');
    }
  } else if (isLivenessHttpStatus(healthStatus)) {
    return { info: {}, passwordAccepted, authStatus };
  } else {
    throw new Error(`Remote OhPiChamber probe failed (info status ${infoStatus}, health status ${healthStatus})`);
  }

  try {
    return { info: JSON.parse(body), passwordAccepted, authStatus };
  } catch {
    return { info: {}, passwordAccepted, authStatus };
  }
}

/** @param {Pick<SshManager, 'probeRemoteSystemInfo'>} manager */
export async function remoteServerRunning(manager, parsed, controlPath, port, ohpichamberPassword) {
  try {
    await manager.probeRemoteSystemInfo(parsed, controlPath, port, ohpichamberPassword);
    return true;
  } catch {
    return false;
  }
}

/** @param {Pick<SshManager, 'configuredOhPiChamberPassword' | 'runRemoteCommand'>} manager */
export async function startRemoteServerManaged(manager, parsed, controlPath, instance, desiredPort, binPath) {
  const secret = manager.configuredOhPiChamberPassword(instance);
  const remoteBindHost = instance.remoteOhpichamber?.bindHost === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';

  let envPrefix = `PATH="${REMOTE_PATH_PREFIX}:$PATH" OHPICHAMBER_RUNTIME=ssh-remote`;
  if (secret) {
    envPrefix += ` OHPICHAMBER_UI_PASSWORD=${shellQuote(secret)}`;
  }
  const output = await manager.runRemoteCommand(parsed, controlPath, `${envPrefix} ${shellQuote(binPath)} serve --hostname ${remoteBindHost} --port ${desiredPort}`);
  const port = output.split(/\s+/).map((token) => Number.parseInt(token, 10)).find((value) => Number.isFinite(value));
  return port || desiredPort;
}

// `ohpichamber stop` owns the daemon lifecycle. The HTTP shutdown route sits
// behind UI authentication, so it cannot stop a password-protected server.
/** @param {Pick<SshManager, 'runRemoteCommand'>} manager */
export async function stopRemoteServerBestEffort(manager, parsed, controlPath, remotePort, remoteBinPath) {
  if (!remoteBinPath) return;
  try {
    await manager.runRemoteCommand(parsed, controlPath, `${shellQuote(remoteBinPath)} stop --port ${remotePort}`);
  } catch {
    void 0;
  }
}

/** @param {Pick<SshManager, 'runRemoteCommand'>} manager */
export async function listRemoteServers(manager, parsed, controlPath, binPath) {
  const output = await manager.runRemoteCommand(parsed, controlPath, `${shellQuote(binPath)} status --json`);
  const payload = JSON.parse(output.slice(output.indexOf('{')));
  return payload.instances
    .filter((entry) => entry.runtime === 'cli' && Number.isInteger(entry.port))
    .map((entry) => ({
      port: entry.port,
      launchMode: entry.launchMode,
      bindHost: entry.bindHost ?? null,
      passwordProtected: entry.passwordProtected ?? null,
    }));
}

// A managed server outlives the SSH session on purpose, so every connect has
// to look for it before starting another: servers nobody reconnects to pile
// up until the host runs out of memory. Returns the server to reuse, or null
// when a new one is needed.
// `daemon` marks a server the remote CLI started in the background, the only
// kind this manager may stop.
/**
 * @param {Pick<SshManager,
 *   | 'appVersion' | 'appendLogWithLevel' | 'configuredOhPiChamberPassword' | 'listRemoteServers'
 *   | 'probeRemoteServer' | 'remoteServerRunning' | 'stopRemoteServerBestEffort'
 * >} manager
 */
export async function adoptRunningRemoteServer(manager, instance, parsed, controlPath, binPath) {
  const password = manager.configuredOhPiChamberPassword(instance);
  const preferredPort = instance.remoteOhpichamber.preferredPort || null;
  const wantsNetwork = instance.remoteOhpichamber.bindHost === '0.0.0.0';

  let servers = [];
  try {
    servers = await manager.listRemoteServers(parsed, controlPath, binPath);
  } catch (error) {
    manager.appendLogWithLevel(instance.id, 'WARN', `Could not list OhPiChamber servers on the remote host; an already running one will not be reused: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (preferredPort) {
    servers = [servers.find((server) => server.port === preferredPort) || { port: preferredPort, launchMode: null, bindHost: null, passwordProtected: null }];
  }

  for (const server of servers) {
    const checksPassword = Boolean(password) || server.passwordProtected === true;
    let probe;
    try {
      probe = await manager.probeRemoteServer(parsed, controlPath, server.port, password, { environmentPassword: !password && checksPassword });
    } catch (error) {
      manager.appendLogWithLevel(instance.id, 'INFO', `Not reusing the server on remote port ${server.port}: ${sanitizeProcessDiagnostic(error instanceof Error ? error.message : String(error), password)}`);
      continue;
    }
    const passwordFits = checksPassword ? probe.passwordAccepted : true;
    if (!passwordFits) {
      manager.appendLogWithLevel(instance.id, 'INFO', `Not reusing the server on remote port ${server.port}: it does not take this instance's UI password (auth status ${probe.authStatus})`);
      continue;
    }
    const { info } = probe;
    const adopted = { port: server.port, daemon: server.launchMode === 'daemon' };
    const runningVersion = parseVersionToken(info.ohpichamberVersion || '');
    const otherVersion = Boolean(runningVersion) && runningVersion !== manager.appVersion;
    const bindFits = !server.bindHost || (wantsNetwork ? server.bindHost === '0.0.0.0' : ['127.0.0.1', '::1', 'localhost'].includes(server.bindHost));
    if (!otherVersion && bindFits) {
      return adopted;
    }
    if (!adopted.daemon) {
      if (server.port === preferredPort) return adopted;
      manager.appendLogWithLevel(instance.id, 'INFO', `Not reusing the server on remote port ${server.port}: it runs in the foreground with another version or bind address and is left to its process manager`);
      continue;
    }
    manager.appendLogWithLevel(instance.id, 'INFO', `Replacing the managed server on remote port ${server.port}: ${otherVersion ? `it runs OhPiChamber ${runningVersion}` : `it is bound to ${server.bindHost}`}`);
    await manager.stopRemoteServerBestEffort(parsed, controlPath, server.port, binPath);
    if (await manager.remoteServerRunning(parsed, controlPath, server.port, password)) {
      manager.appendLogWithLevel(instance.id, 'WARN', `The managed server on remote port ${server.port} did not stop and keeps running`);
      if (server.port === preferredPort) return adopted;
    }
  }
  return null;
}

/**
 * @param {Pick<SshManager,
 *   | 'adoptRunningRemoteServer' | 'appVersion' | 'configuredOhPiChamberPassword' | 'installOhPiChamberManaged'
 *   | 'probeRemoteSystemInfo' | 'remoteOhPiChamberCandidates' | 'remoteServerRunning' | 'setStatus'
 *   | 'startRemoteServerManaged'
 * >} manager
 */
export async function ensureRemoteServer(manager, instance, parsed, controlPath) {
  if (instance.remoteOhpichamber.mode === 'external') {
    if (!instance.remoteOhpichamber.preferredPort) {
      throw new Error('External mode requires a preferred remote OhPiChamber port');
    }
    const port = instance.remoteOhpichamber.preferredPort;
    manager.setStatus(instance.id, 'server_detecting', 'Probing external OhPiChamber server', null, null, port, false, 0, false);
    await manager.probeRemoteSystemInfo(parsed, controlPath, port, manager.configuredOhPiChamberPassword(instance));
    return { remotePort: port, startedByUs: false, ownsRemoteServer: false, remoteBinPath: null };
  }

  manager.setStatus(instance.id, 'remote_probe', 'Checking remote OhPiChamber installation');
  const installed = await manager.remoteOhPiChamberCandidates(parsed, controlPath);
  let binary = installed.find((candidate) => candidate.version === manager.appVersion) || null;

  if (!binary) {
    const existing = installed[0] || null;
    if (existing) {
      manager.setStatus(instance.id, 'updating', `Updating remote OhPiChamber from ${existing.version || 'unknown'} to ${manager.appVersion}`);
    } else {
      manager.setStatus(instance.id, 'installing', 'Installing OhPiChamber on remote host');
    }
    await manager.installOhPiChamberManaged(parsed, controlPath, manager.appVersion, instance.remoteOhpichamber.installMethod);

    const afterInstall = await manager.remoteOhPiChamberCandidates(parsed, controlPath);
    binary = afterInstall.find((candidate) => candidate.version === manager.appVersion) || afterInstall[0] || existing;
    if (!binary) {
      throw new Error('OhPiChamber was installed on the remote host but no ohpichamber binary could be found');
    }
  }

  manager.setStatus(instance.id, 'server_detecting', 'Detecting managed OhPiChamber server');
  const adopted = await manager.adoptRunningRemoteServer(instance, parsed, controlPath, binary.binPath);
  let remotePort = adopted?.port || null;
  let startedByUs = false;
  if (!remotePort) {
    manager.setStatus(instance.id, 'server_starting', 'Starting managed OhPiChamber server');
    const desiredPort = instance.remoteOhpichamber.preferredPort || randomPortCandidate(instance.id);
    remotePort = await manager.startRemoteServerManaged(parsed, controlPath, instance, desiredPort, binary.binPath);
    startedByUs = true;
  }
  if (!(await manager.remoteServerRunning(parsed, controlPath, remotePort, manager.configuredOhPiChamberPassword(instance)))) {
    throw new Error('Managed OhPiChamber server failed to become reachable');
  }
  return { remotePort, startedByUs, ownsRemoteServer: startedByUs || adopted?.daemon === true, remoteBinPath: binary.binPath };
}
