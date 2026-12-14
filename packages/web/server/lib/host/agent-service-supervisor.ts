import { spawn as nodeSpawn, type ChildProcess, type Serializable, type SpawnOptions } from 'node:child_process';
import crypto from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type {
  HostActionRequest,
  HostActionResult,
  HostAuthorizationScope,
  HostSkillSourceOperation,
  HostSkillSourceResult,
} from '@ohpichamber/agent-service/private-protocol';
import { probeReadiness, SECRET_HEADER, SpawnFailureSchema, waitWithin } from './agent-service-process.js';
import { createManagedServiceChildren, buildServiceEnvironment } from './agent-service-supervisor-children.js';
import { createServiceDiagnostics, DIAGNOSTICS_LEVEL_ENV } from './agent-service-supervisor-diagnostics.js';
import { createServiceIpc, IpcMessageHeaderSchema } from './agent-service-supervisor-ipc.js';
import { createServiceRequests } from './agent-service-supervisor-requests.js';
import { resolveHostPermissionMode } from '../permission-auto-accept/host-channel.js';
import type { JsonValue } from '../shared/json-values.js';
import { createHostActionChannel, type HostActionChild } from './host-action-channel.js';
import { openApprovalPolicyStore, type ApprovalPolicyStore } from './approval-policy-store.js';
import { MANAGED_PROCESS_TOKEN_ENV } from './managed-process-registry.js';
import type { registerManagedProcess, unregisterManagedProcess, reapOrphanedProcesses } from './managed-process-registry.js';
import { terminateProcessTree, processTreeAlive, waitForProcessTreeExit } from './pidfd-terminator.js';

export type AgentServicePhase = 'stopped' | 'starting' | 'restarting' | 'ready' | 'stopping' | 'failed';
export type AgentServiceDiagnosticLevel = 'off' | 'error' | 'warn' | 'info';

export interface AgentServiceDiagnostic {
  at: string;
  level: 'error' | 'warn' | 'info';
  source: 'worker' | 'service';
  message: string;
  rootSessionId?: string | undefined;
  workerGeneration?: string | undefined;
}

export interface AgentServiceSupervisorState {
  phase: AgentServicePhase;
  pid: number | null;
  port: number | null;
  ompVersion: string | null;
}

export interface AgentServiceRegistry {
  registerManagedProcess: typeof registerManagedProcess;
  unregisterManagedProcess: typeof unregisterManagedProcess;
  reapOrphanedProcesses: typeof reapOrphanedProcesses;
  terminateManagedProcess: (pid: number, signal?: 'SIGTERM' | 'SIGKILL') => Promise<boolean>;
}

export interface AgentServiceSupervisorOptions {
  bunPath?: string | undefined;
  entrypoint: string;
  dataDir?: string | undefined;
  env?: Record<string, string> | undefined;
  startupTimeoutMs?: number | undefined;
  stopTimeoutMs?: number | undefined;
  restartBaseDelayMs?: number | undefined;
  restartMaxDelayMs?: number | undefined;
  restartMaxAttempts?: number | undefined;
  restartStabilityMs?: number | undefined;
  diagnosticsLevel?: AgentServiceDiagnosticLevel | string | undefined;
  maxDiagnostics?: number | undefined;
  logDiagnostic?: ((message: string) => void) | null | undefined;
  spawn?: ((file: string, args: readonly string[], options: SpawnOptions) => ChildProcess) | undefined;
  fetchImpl?: typeof fetch | undefined;
  registry?: AgentServiceRegistry | null | undefined;
  randomBytes?: ((size: number) => Uint8Array) | undefined;
  approvalPolicyStore?: ApprovalPolicyStore | null | undefined;
  invokeHostAction?: ((
    scope: HostAuthorizationScope,
    request: HostActionRequest,
    signal: AbortSignal,
  ) => Promise<HostActionResult>) | undefined;
  handleSkillSource?: ((
    operation: HostSkillSourceOperation,
    scope: Readonly<{
      projectId: string;
      workspaceId: string;
      agentDirectoryId: string;
      cwd: string;
      agentDirectory: string;
    }>,
  ) => Promise<HostSkillSourceResult>) | undefined;
}

export interface AgentServiceSupervisor {
  start(): Promise<AgentServiceSupervisorState>;
  stop(): Promise<void>;
  restart(): Promise<AgentServiceSupervisorState>;
  request(path: string, init?: RequestInit): Promise<Response>;
  holdRestarts(): void;
  resumeRestarts(): void;
  getState(): AgentServiceSupervisorState;
  getDiagnostics(): AgentServiceDiagnostic[];
}

const STARTUP_TIMEOUT_MS = 15_000;
const STOP_TIMEOUT_MS = 5_000;
const SECRET_REQUEST_TYPE = 'agent-service.internal-secret.request';
const SECRET_MESSAGE_TYPE = 'agent-service.internal-secret';

export const createAgentServiceSupervisor = (options: AgentServiceSupervisorOptions): AgentServiceSupervisor => {
  const {
    bunPath = 'bun',
    entrypoint,
    dataDir,
    env = {},
    startupTimeoutMs = STARTUP_TIMEOUT_MS,
    stopTimeoutMs = STOP_TIMEOUT_MS,
    spawn = nodeSpawn,
    fetchImpl = globalThis.fetch,
    registry = null,
    randomBytes = crypto.randomBytes,
    restartBaseDelayMs = 1_000,
    restartMaxDelayMs = 15_000,
    restartMaxAttempts = 3,
    restartStabilityMs = 60_000,
    diagnosticsLevel = process.env.OHPICHAMBER_AGENT_DIAGNOSTICS_LEVEL ?? 'error',
    maxDiagnostics = 100,
    logDiagnostic = null,
    approvalPolicyStore = null,
    invokeHostAction,
    handleSkillSource,
  } = options;
  const { processRegistry, reapPreviousManagedChildren, registerManagedChild, unregisterManagedChild } =
    createManagedServiceChildren(bunPath, entrypoint, dataDir, registry);
  let phase: AgentServicePhase = 'stopped';
  let child: ChildProcess | null = null;
  let port: number | null = null;
  let secret: string | null = null;
  let ompVersion: string | null = null;
  let startupPromise: Promise<AgentServiceSupervisorState> | null = null;
  let stopPromise: Promise<void> | null = null;
  let lifecycle = 0;
  let startupController: AbortController | null = null;
  let accepting = false;
  let restartAttempts = 0;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let restartStabilityTimer: ReturnType<typeof setTimeout> | null = null;
  let terminating: ChildProcess | null = null;
  let restartHolds = 0;
  const { resolvedDiagnosticLevelName, observeServiceOutput, clearSuppressionTimer, getDiagnostics } =
    createServiceDiagnostics(diagnosticsLevel, maxDiagnostics, logDiagnostic);
  let policyStore: ApprovalPolicyStore | null = approvalPolicyStore;
  let ownsPolicyStore = false;
  const state = (): AgentServiceSupervisorState => ({ phase, pid: child?.pid ?? null, port, ompVersion });
  const assertAdmitted = (): void => { if (!accepting || phase !== 'ready' || !child) throw new Error('Agent service is not accepting requests'); };
  const pushPermissionMode = async (sessionId: string): Promise<void> => {
    if (!port || !secret || !accepting) return;
    try {
      const mode = await resolveHostPermissionMode(sessionId);
      await fetchImpl(`http://127.0.0.1:${port}/internal/sessions/${encodeURIComponent(sessionId)}/permission-mode`, {
        method: 'POST',
        headers: { [SECRET_HEADER]: secret, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
    } catch { void 0; }
  };
  const requests = createServiceRequests({
    get child() { return child; },
    get lifecycle() { return lifecycle; },
    get accepting() { return accepting; },
    get port() { return port; },
    get secret() { return secret; },
  }, assertAdmitted, fetchImpl, pushPermissionMode);
  const { request, scopes, forkTickets, relocationScopes, workspaceScopes } = requests;
  const { handlePolicyMessage, handleSkillSourceMessage } = createServiceIpc({
    get child() { return child; },
    get accepting() { return accepting; },
    get phase() { return phase; },
    get policyStore() { return policyStore; },
  }, requests, handleSkillSource);
  const hostActions = createHostActionChannel({
    isCurrentChild: (launched: HostActionChild) => child === launched && accepting && phase === 'ready',
    capturedScope: (rootSessionId: string) => scopes.get(rootSessionId),
    readLiveScope: async (launched: HostActionChild, rootSessionId: string, signal: AbortSignal): Promise<JsonValue> => {
      if (child !== launched || !secret || !port) throw new Error('Agent service authorization unavailable');
      const response = await fetchImpl(`http://127.0.0.1:${port}/internal/authorizations/${encodeURIComponent(rootSessionId)}`, {
        headers: { [SECRET_HEADER]: secret },
        signal,
      });
      if (!response.ok) throw new Error('Agent worker authorization scope unavailable');
      return z.json().parse(await response.json());
    },
    invokeHostAction,
  });

  const clearRestartTimer = (): void => {
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    if (restartStabilityTimer) { clearTimeout(restartStabilityTimer); restartStabilityTimer = null; }
    clearSuppressionTimer();
  };

  const killChild = async (pendingRegistration?: Promise<void>): Promise<void> => {
    if (!child) return;
    const current = child;
    const currentPid = current.pid;
    terminating = current;
    const exited = new Promise<void>((resolve) => {
      if (current.exitCode !== null || current.signalCode !== null) resolve();
      else current.once('close', () => resolve());
    });
    if (current.exitCode === null && current.signalCode === null && currentPid !== undefined) {
      let signalled = false;
      if (process.platform === 'linux') {
        try { signalled = await processRegistry.terminateManagedProcess(currentPid, 'SIGTERM'); } catch { void 0; }
      } else signalled = await terminateProcessTree(currentPid, 'SIGTERM');
      if (!signalled) current.kill('SIGTERM');
    }
    try {
      await waitWithin(exited, stopTimeoutMs, 'Agent service stop timed out');
    } catch {
      if (process.platform === 'linux') {
        if (current.exitCode === null && current.signalCode === null && currentPid !== undefined) {
          try { await processRegistry.terminateManagedProcess(currentPid, 'SIGKILL'); } catch { void 0; }
        }
      } else if (current.exitCode === null && current.signalCode === null && currentPid !== undefined) {
        const terminated = await terminateProcessTree(currentPid, 'SIGKILL');
        if (!terminated) current.kill('SIGKILL');
      }
      await waitWithin(exited, 500, 'Agent service did not exit after termination');
    }
    if (process.platform === 'darwin' && currentPid !== undefined) {
      if (processTreeAlive(currentPid)) await terminateProcessTree(currentPid, 'SIGKILL');
      await waitForProcessTreeExit(currentPid, { graceMs: 500 });
    }
    if (currentPid !== undefined && Number.isInteger(currentPid)) {
      await unregisterManagedChild(currentPid, pendingRegistration);
    }
    if (child === current) child = null;
    if (terminating === current) terminating = null;
  };

  const scheduleRestart = (): void => {
    if (phase === 'stopping' || phase === 'stopped' || restartTimer || startupPromise) return;
    if (restartHolds > 0) return;
    if (restartAttempts >= restartMaxAttempts) { phase = 'failed'; return; }
    const delay = Math.min(restartBaseDelayMs * 2 ** restartAttempts, restartMaxDelayMs);
    const scheduledLifecycle = lifecycle;
    restartAttempts += 1;
    phase = 'restarting';
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (lifecycle !== scheduledLifecycle || phase === 'stopping' || phase === 'stopped') return;
      if (startupPromise || phase === 'ready') return;
      void start(true).catch(() => { void 0; });
    }, Math.max(0, delay));
    restartTimer.unref?.();
  };

  const start = async (fromRestart = false): Promise<AgentServiceSupervisorState> => {
    if (!fromRestart) { clearRestartTimer(); restartAttempts = 0; }
    if (fromRestart && (phase === 'stopping' || phase === 'stopped')) return state();
    if (fromRestart && restartHolds > 0) return state();
    if (stopPromise) { await stopPromise; return fromRestart ? state() : start(); }
    if (phase === 'ready') return state();
    if (startupPromise) return startupPromise;
    const myLifecycle = lifecycle;
    let pendingRegistration: Promise<void> | undefined;
    const controller = new AbortController();
    startupController = controller;
    startupPromise = (async () => {
      if (child) await killChild();
      if (lifecycle !== myLifecycle) throw new Error('Agent service startup cancelled');
      phase = 'starting';
      accepting = false;
      await reapPreviousManagedChildren();
      if (lifecycle !== myLifecycle) throw new Error('Agent service startup cancelled');
      const deadline = Date.now() + startupTimeoutMs;
      const remaining = () => Math.max(1, deadline - Date.now());
      if (!policyStore && dataDir) { policyStore = openApprovalPolicyStore({ dataDir }); ownsPolicyStore = true; }
      const bytes = randomBytes(32);
      secret = Buffer.from(bytes).toString('hex');
      const ownershipToken = Buffer.from(randomBytes(16)).toString('hex');
      const childEnv: NodeJS.ProcessEnv = {
        ...buildServiceEnvironment(env),
        [MANAGED_PROCESS_TOKEN_ENV]: ownershipToken,
        [DIAGNOSTICS_LEVEL_ENV]: resolvedDiagnosticLevelName,
      };
      let launched: ChildProcess;
      try {
        launched = spawn(bunPath, ['--no-env-file', entrypoint, '--port', '0'], {
          cwd: dataDir,
          env: childEnv,
          detached: process.platform !== 'win32',
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        });
      } catch (error) { throw SpawnFailureSchema.parse(error); }
      child = launched;
      const onPolicyMessage = (rawMessage: Serializable) => {
        const header = IpcMessageHeaderSchema.safeParse(rawMessage);
        if (header.success && header.data.type === SECRET_REQUEST_TYPE) {
          if (child !== launched || phase === 'stopping') return;
          try { launched.send?.({ type: SECRET_MESSAGE_TYPE, secret }); } catch { void 0; }
          return;
        }
        handlePolicyMessage(launched, rawMessage);
        hostActions.handleMessage(launched, rawMessage);
        void handleSkillSourceMessage(launched, rawMessage);
      };
      launched.on('message', onPolicyMessage);
      launched.once('disconnect', () => hostActions.closeChild(launched));
      launched.once('close', () => { launched.removeListener('message', onPolicyMessage); hostActions.closeChild(launched); });
      const { announced, isListening } = observeServiceOutput(
        launched, controller, () => child === launched && phase === 'starting', () => phase,
      );
      launched.once('error', (error) => {
        if (child !== launched || phase !== 'starting') return;
        if (launched.pid === undefined) child = null;
        controller.abort(SpawnFailureSchema.parse(error));
      });
      launched.once('exit', (code, signal) => {
        if (child !== launched || phase === 'stopping' || terminating === launched) return;
        if (phase === 'starting') {
          const stage = isListening() ? 'readiness' : 'listening';
          controller.abort(new Error(`Agent service exited before ${stage} (${code ?? signal ?? 'unknown'})`));
        }
        if (restartStabilityTimer) { clearTimeout(restartStabilityTimer); restartStabilityTimer = null; }
        child = null;
        port = null;
        secret = null;
        ompVersion = null;
        phase = 'failed';
        relocationScopes.clear();
        forkTickets.clear();
        scopes.clear();
        workspaceScopes.clear();
        hostActions.closeChild(launched);
        accepting = false;
        const pid = launched.pid;
        if (pid !== undefined && Number.isInteger(pid)) {
          void unregisterManagedChild(pid, pendingRegistration);
        }
        scheduleRestart();
      });
      pendingRegistration = Promise.resolve().then(() => registerManagedChild(launched, ownershipToken))
        .finally(() => { pendingRegistration = undefined; });
      const [discovered] = await waitWithin(Promise.all([announced, pendingRegistration]), remaining(), 'Agent service startup timed out', controller.signal);
      controller.signal.throwIfAborted();
      port = discovered;
      while (Date.now() < deadline && lifecycle === myLifecycle) {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.min(1500, remaining()))]);
        const result = await waitWithin(
          probeReadiness(fetchImpl, discovered, secret, signal),
          remaining(), 'Agent service readiness timed out', controller.signal,
        );
        controller.signal.throwIfAborted();
        if (Date.now() >= deadline) break;
        if (result instanceof Error) throw result;
        if (result && child === launched && lifecycle === myLifecycle) {
          ompVersion = result.ompVersion ?? null;
          phase = 'ready';
          accepting = true;
          if (fromRestart) {
            if (!restartStabilityTimer) {
              restartStabilityTimer = setTimeout(() => { restartAttempts = 0; restartStabilityTimer = null; }, restartStabilityMs);
              restartStabilityTimer.unref?.();
            }
          } else {
            restartAttempts = 0;
          }
          return state();
        }
        await sleep(Math.min(100, remaining()), undefined, { signal: controller.signal })
          .catch(() => controller.signal.throwIfAborted());
      }
      throw new Error(lifecycle === myLifecycle ? 'Agent service readiness timed out' : 'Agent service startup cancelled');
    })().catch(async (error) => {
      controller.abort();
      if (lifecycle === myLifecycle) phase = 'failed';
      accepting = false;
      secret = null;
      port = null;
      ompVersion = null;
      await killChild(pendingRegistration);
      throw error;
    }).finally(() => {
      const startupFinished = startupPromise;
      startupPromise = null;
      startupController = null;
      if (fromRestart && startupFinished !== null && phase === 'failed' && lifecycle === myLifecycle) scheduleRestart();
    });
    return startupPromise;
  };

  const holdRestarts = (): void => {
    restartHolds += 1;
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  };
  const resumeRestarts = (): void => {
    if (restartHolds === 0) return;
    restartHolds -= 1;
    if (restartHolds > 0) return;
    if (phase === 'stopping' || phase === 'stopped' || child || startupPromise) return;
    void start(true).catch(() => { void 0; });
  };

  const stop = async (): Promise<void> => {
    lifecycle += 1;
    clearRestartTimer();
    restartHolds = 0;
    restartAttempts = 0;
    accepting = false;
    hostActions.close();
    startupController?.abort(new Error('Agent service startup cancelled'));
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      phase = 'stopping';
      if (startupPromise) { try { await startupPromise; } catch { void 0; } }
      await killChild();
      secret = null;
      port = null;
      ompVersion = null;
      relocationScopes.clear();
      forkTickets.clear();
      scopes.clear();
      workspaceScopes.clear();
      if (ownsPolicyStore && policyStore) { policyStore.close(); policyStore = null; ownsPolicyStore = false; }
      phase = 'stopped';
    })().finally(() => { stopPromise = null; });
    return stopPromise;
  };
  const restart = async (): Promise<AgentServiceSupervisorState> => { await stop(); return start(); };
  return {
    start,
    stop,
    restart,
    request,
    holdRestarts,
    resumeRestarts,
    getState: state,
    getDiagnostics,
  };
};
