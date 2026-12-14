import { spawn } from 'node:child_process';

import * as askpass from './ssh-askpass.mjs';
import * as instanceConfig from './ssh-instance-config.mjs';
import * as forwarding from './ssh-forwarding.mjs';
import * as remote from './ssh-remote-server.mjs';
import * as lifecycle from './ssh-session.mjs';
import * as settings from './ssh-settings.mjs';
import * as transport from './ssh-transport.mjs';

const DEFAULT_RECONNECT_MAX_ATTEMPTS = 5;
const MAX_LOG_LINES_PER_INSTANCE = 1200;

const MONITOR_INITIAL_POLL_MS = 2000;
const MONITOR_STEADY_POLL_MS = 10000;
const MONITOR_STABILIZE_TICKS = 5;
const SSH_STATUS_EVENT = 'ohpichamber:ssh-instance-status';

const nowMillis = () => Date.now();

/**
 * @typedef {object} SshAuthEntry
 * @property {string} askpassPath
 * @property {string | null} [sshPassword]
 * @property {Set<import('node:child_process').ChildProcess>} children
 */

/**
 * @typedef {object} SshSession
 * @property {object} instance
 * @property {object} parsed
 * @property {string} sessionDir
 * @property {string} controlPath
 * @property {string[]} askpassCleanupPaths
 * @property {number | null} localPort
 * @property {number | null} remotePort
 * @property {boolean} startedByUs
 * @property {boolean} ownsRemoteServer
 * @property {string | null} [remoteBinPath]
 * @property {import('node:child_process').ChildProcess | null} master
 * @property {import('node:child_process').ChildProcess | null} mainForward
 * @property {Array<{ id: string, child: import('node:child_process').ChildProcess }>} extraForwards
 */

export class ElectronSshManager {
  constructor(options) {
    this.settingsFilePath = options.settingsFilePath;
    this.appVersion = options.appVersion;
    this.emit = options.emit;
    this.platform = options.platform || process.platform;
    this.spawnProcess = options.spawn || spawn;
    this.logs = new Map();
    this.statuses = new Map();
    this.sessions = new Map();
    this.monitorTimers = new Map();
    this.reconnectAttempts = new Map();
    this.connectAttempts = new Map();
    this.connecting = new Map();
    this.sshAuth = new WeakMap();
  }

  usesControlMaster() {
    return this.platform !== 'win32';
  }

  hiddenSpawnOptions() {
    return this.platform === 'win32' ? { windowsHide: true } : {};
  }

  authEnvironment(parsed) {
    return askpass.authEnvironment(this.sshAuth, parsed);
  }

  independentConnectionArgs() {
    return transport.independentConnectionArgs();
  }

  trackSshProcess(child, parsed) {
    return transport.trackSshProcess(this, child, parsed);
  }

  processErrorDetail(child, fallback) {
    return transport.processErrorDetail(this, child, fallback);
  }

  spawnSsh(parsed, preDestinationArgs, options, remoteCommand = null) {
    return transport.spawnSsh(this, parsed, preDestinationArgs, options, remoteCommand);
  }

  async runSshOutput(parsed, preDestinationArgs, /** @type {string | null} */ remoteCommand = null) {
    return transport.runSshOutput(this, parsed, preDestinationArgs, remoteCommand);
  }

  async runRemoteCommand(parsed, controlPath, script, timeoutSec = instanceConfig.DEFAULT_CONNECTION_TIMEOUT_SEC) {
    return transport.runRemoteCommand(this, parsed, controlPath, script, timeoutSec);
  }

  async controlMasterOperation(parsed, controlPath, op, opArgs = []) {
    return transport.controlMasterOperation(this, parsed, controlPath, op, opArgs);
  }

  async isControlMasterAlive(parsed, controlPath) {
    const { code } = await this.controlMasterOperation(parsed, controlPath, 'check');
    return code === 0;
  }

  async stopControlMasterBestEffort(parsed, controlPath) {
    if (!this.usesControlMaster()) return;
    try {
      await this.controlMasterOperation(parsed, controlPath, 'exit');
    } catch {
      void 0;
    }
  }

  async writeAskpassFiles(sessionDir) {
    return askpass.writeAskpassFiles(this.platform, sessionDir);
  }

  appendLogWithLevel(id, level, message) {
    const line = `[${nowMillis()}] [${level}] ${message}`;
    const current = this.logs.get(id) || [];
    current.push(line);
    if (current.length > MAX_LOG_LINES_PER_INSTANCE) {
      current.splice(0, current.length - MAX_LOG_LINES_PER_INSTANCE);
    }
    this.logs.set(id, current);
  }

  appendLog(id, message) {
    this.appendLogWithLevel(id, 'INFO', message);
  }

  appendAttemptSeparator(id, connectAttempt, retryAttempt) {
    const scope = retryAttempt > 0 ? `retry ${retryAttempt}` : 'manual';
    this.appendLogWithLevel(id, 'INFO', `---------------- attempt #${connectAttempt} (${scope}) ----------------`);
  }

  statusSnapshotForInstance(id) {
    return this.statuses.get(id) || {
      id,
      phase: 'idle',
      detail: null,
      localUrl: null,
      localPort: null,
      remotePort: null,
      remoteBinPath: null,
      startedByUs: false,
      retryAttempt: 0,
      requiresUserAction: false,
      updatedAtMs: nowMillis(),
    };
  }

  isForwardedApiUrl(url, instanceId = null) {
    if (!url) return false;
    try {
      const origin = new URL(url).origin;
      const matches = (status) => status?.phase === 'ready' && status.localUrl === origin;
      if (instanceId) return Boolean(matches(this.statuses.get(instanceId)));
      for (const status of this.statuses.values()) {
        if (matches(status)) return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  setStatus(id, phase, /** @type {string | null} */ detail = null, /** @type {string | null} */ localUrl = null, /** @type {number | null} */ localPort = null, /** @type {number | null} */ remotePort = null, startedByUs = false, retryAttempt = 0, requiresUserAction = false) {
    const level = phase === 'error' ? 'ERROR' : (phase === 'degraded' ? 'WARN' : 'INFO');
    this.appendLogWithLevel(
      id,
      level,
      `phase=${JSON.stringify(phase)} detail=${detail || ''} retry=${retryAttempt} requires_user_action=${requiresUserAction}`,
    );

    const status = {
      id,
      phase,
      detail,
      localUrl,
      localPort,
      remotePort,
      startedByUs,
      retryAttempt,
      requiresUserAction,
      updatedAtMs: nowMillis(),
    };
    this.statuses.set(id, status);
    this.emit(SSH_STATUS_EVENT, status);
  }

  clearRetryAttempt(id) {
    this.reconnectAttempts.delete(id);
  }

  nextRetryAttempt(id) {
    const next = (this.reconnectAttempts.get(id) || 0) + 1;
    this.reconnectAttempts.set(id, next);
    return next;
  }

  currentRetryAttempt(id) {
    return this.reconnectAttempts.get(id) || 0;
  }

  nextConnectAttempt(id) {
    const next = (this.connectAttempts.get(id) || 0) + 1;
    this.connectAttempts.set(id, next);
    return next;
  }

  logsForInstance(id, limit = 200) {
    const lines = [...(this.logs.get(id) || [])];
    return limit > 0 && lines.length > limit ? lines.slice(-limit) : lines;
  }

  diagnosticLogSnapshots() {
    const ids = [...new Set([...this.logs.keys(), ...this.statuses.keys()])];
    const entries = ids.slice(-20).map((id) => {
      const status = this.statuses.get(id);
      return {
        lines: this.logsForInstance(id),
        phase: status?.phase,
        updatedAtMs: status?.updatedAtMs,
        retryAttempt: status?.retryAttempt,
        requiresUserAction: status?.requiresUserAction,
      };
    });
    return { entries, omittedSources: Math.max(0, ids.length - entries.length) };
  }

  clearLogsForInstance(id) {
    this.logs.delete(id);
  }

  parseSshConfigCandidates(filePath, source, visited = new Set()) {
    return settings.parseSshConfigCandidates(filePath, source, visited);
  }

  async importHosts() {
    return settings.importHosts(this);
  }

  readInstances() {
    return settings.readInstances(this.settingsFilePath);
  }

  async setInstances(config) {
    return settings.setInstances(this, config);
  }

  sanitizeStoredSecret(secret) {
    return instanceConfig.sanitizeStoredSecret(secret);
  }

  sanitizeForward(forward) {
    return instanceConfig.sanitizeForward(forward);
  }

  sanitizeInstance(instance) {
    return instanceConfig.sanitizeInstance(instance);
  }

  async updateHostUrl(instanceId, label, localUrl) {
    return this.updateHostRuntime(instanceId, label, localUrl, '');
  }

  async updateHostRuntime(instanceId, label, localUrl, clientToken = '') {
    return settings.updateHostRuntime(this.settingsFilePath, instanceId, label, localUrl, clientToken);
  }

  async issueClientToken(localUrl, ohpichamberPassword) {
    return lifecycle.issueClientToken(this, localUrl, ohpichamberPassword);
  }

  extractCookieHeader(response) {
    return lifecycle.extractCookieHeader(response);
  }

  async persistLocalPort(instanceId, localPort) {
    return settings.persistLocalPort(this.settingsFilePath, instanceId, localPort);
  }

  async dumpSshConfig(destination, args) {
    return transport.dumpSshConfig(this, destination, args);
  }

  async resolveSshConfig(parsed) {
    return transport.resolveSshConfig(this, parsed);
  }

  connectedSshParsed(id) {
    return this.sessions.get(id)?.parsed ?? null;
  }

  ensureSessionDir(id) {
    return lifecycle.ensureSessionDir(this.settingsFilePath, id);
  }

  controlPathForInstance(id) {
    return transport.controlPathForInstance(id);
  }

  async spawnMasterProcess(parsed, controlPath) {
    return transport.spawnMasterProcess(this, parsed, controlPath);
  }

  async waitForMasterReady(parsed, controlPath, timeoutSec, master) {
    return transport.waitForMasterReady(this, parsed, controlPath, timeoutSec, master);
  }

  configuredOhPiChamberPassword(instance) {
    return instanceConfig.configuredOhPiChamberPassword(instance);
  }

  async resolveRemoteTool(parsed, controlPath, commandName, extraCandidates = []) {
    return remote.resolveRemoteTool(this, parsed, controlPath, commandName, extraCandidates);
  }

  async remoteOhPiChamberCandidates(parsed, controlPath) {
    return remote.remoteOhPiChamberCandidates(this, parsed, controlPath);
  }

  async installOhPiChamberManaged(parsed, controlPath, version, preferred) {
    return remote.installOhPiChamberManaged(this, parsed, controlPath, version, preferred);
  }

  async probeRemoteSystemInfo(parsed, controlPath, port, ohpichamberPassword) {
    return remote.probeRemoteSystemInfo(this, parsed, controlPath, port, ohpichamberPassword);
  }

  async probeRemoteServer(parsed, controlPath, port, ohpichamberPassword, { environmentPassword = false } = {}) {
    return remote.probeRemoteServer(this, parsed, controlPath, port, ohpichamberPassword, { environmentPassword });
  }

  async remoteServerRunning(parsed, controlPath, port, ohpichamberPassword) {
    return remote.remoteServerRunning(this, parsed, controlPath, port, ohpichamberPassword);
  }

  async startRemoteServerManaged(parsed, controlPath, instance, desiredPort, binPath) {
    return remote.startRemoteServerManaged(this, parsed, controlPath, instance, desiredPort, binPath);
  }

  async stopRemoteServerBestEffort(parsed, controlPath, remotePort, remoteBinPath) {
    return remote.stopRemoteServerBestEffort(this, parsed, controlPath, remotePort, remoteBinPath);
  }

  async spawnMainForward(parsed, controlPath, bindHost, localPort, remotePort) {
    return forwarding.spawnMainForward(this, parsed, controlPath, bindHost, localPort, remotePort);
  }

  async spawnExtraForward(parsed, controlPath, forward) {
    return forwarding.spawnExtraForward(this, parsed, controlPath, forward);
  }

  async listRemoteServers(parsed, controlPath, binPath) {
    return remote.listRemoteServers(this, parsed, controlPath, binPath);
  }

  async adoptRunningRemoteServer(instance, parsed, controlPath, binPath) {
    return remote.adoptRunningRemoteServer(this, instance, parsed, controlPath, binPath);
  }

  async ensureRemoteServer(instance, parsed, controlPath) {
    return remote.ensureRemoteServer(this, instance, parsed, controlPath);
  }

  async disconnectInternal(id, reportIdle) {
    return lifecycle.disconnectInternal(this, id, reportIdle);
  }

  async connectBlocking(instance) {
    return lifecycle.connectBlocking(this, instance);
  }

  spawnMonitor(id) {
    const existing = this.monitorTimers.get(id);
    if (existing) clearTimeout(existing);
    let healthyTicks = 0;
    const tick = async () => {
      const session = this.sessions.get(id);
      if (!session) {
        this.monitorTimers.delete(id);
        return;
      }

      let droppedReason = forwarding.forwardFailure(this, session);
      if (!droppedReason && !session.mainForward && !await forwarding.isLocalTunnelReachable(session.localPort)) {
        if (!await this.isControlMasterAlive(session.parsed, session.controlPath)) {
          droppedReason = 'SSH ControlMaster is not reachable';
        } else {
          this.appendLogWithLevel(id, 'INFO', 'Local tunnel unreachable but ControlMaster is alive');
        }
      }
      if (!droppedReason) {
        healthyTicks++;
        const pollMs = healthyTicks >= MONITOR_STABILIZE_TICKS ? MONITOR_STEADY_POLL_MS : MONITOR_INITIAL_POLL_MS;
        this.monitorTimers.set(id, setTimeout(tick, pollMs));
        return;
      }

      this.appendLogWithLevel(id, 'WARN', droppedReason);
      await this.disconnectInternal(id, false);
      const attempt = this.nextRetryAttempt(id);
      if (attempt > DEFAULT_RECONNECT_MAX_ATTEMPTS) {
        this.setStatus(id, 'error', `${droppedReason}. Retry limit reached`, null, null, null, false, attempt, true);
        return;
      }

      this.setStatus(id, 'degraded', `${droppedReason}. Reconnecting`, null, null, null, false, attempt, false);
      const delayMs = Math.min((2 ** Math.max(attempt - 1, 0)) * 1000 + (nowMillis() % 700) + 100, 30000);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      try {
        await this.connect(id);
      } catch (error) {
        this.setStatus(id, 'error', error instanceof Error ? error.message : String(error), null, null, null, false, attempt, true);
      }
    };
    this.monitorTimers.set(id, setTimeout(tick, MONITOR_INITIAL_POLL_MS));
  }

  async connect(id) {
    const trimmed = String(id || '').trim();
    if (!trimmed || trimmed === instanceConfig.LOCAL_HOST_ID) {
      throw new Error('SSH instance id is required');
    }

    if (this.connecting.has(trimmed)) {
      this.appendLogWithLevel(trimmed, 'INFO', 'Connection already in progress');
      return this.connecting.get(trimmed);
    }

    const instance = this.readInstances().instances.find((entry) => entry?.id === trimmed);
    if (!instance) {
      throw new Error('SSH instance not found');
    }

    const retryAttempt = this.currentRetryAttempt(trimmed);
    const connectAttempt = this.nextConnectAttempt(trimmed);
    this.appendAttemptSeparator(trimmed, connectAttempt, retryAttempt);
    this.appendLog(trimmed, 'Starting SSH connection');
    await this.disconnectInternal(trimmed, false);

    const task = this.connectBlocking(this.sanitizeInstance(instance))
      .catch(async (error) => {
        this.setStatus(trimmed, 'error', error instanceof Error ? error.message : String(error), null, null, null, false, 0, true);
        await this.disconnectInternal(trimmed, false);
        throw error;
      })
      .finally(() => {
        this.connecting.delete(trimmed);
      });
    this.connecting.set(trimmed, task);
    return task;
  }

  async disconnect(id) {
    const trimmed = String(id || '').trim();
    if (!trimmed || trimmed === instanceConfig.LOCAL_HOST_ID) {
      throw new Error('SSH instance id is required');
    }
    await this.disconnectInternal(trimmed, true);
  }

  async statusesWithDefaults(id) {
    if (id) {
      return [this.statusSnapshotForInstance(id)];
    }
    return this.readInstances().instances
      .map((instance) => this.statusSnapshotForInstance(instance.id))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  async shutdownAll() {
    const ids = [...new Set([...this.sessions.keys(), ...this.connecting.keys(), ...this.monitorTimers.keys()])];
    for (const id of ids) {
      await this.disconnectInternal(id, false);
    }
  }
}
