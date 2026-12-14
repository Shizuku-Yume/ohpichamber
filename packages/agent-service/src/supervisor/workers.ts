import { isDeepStrictEqual } from 'node:util';
import { WorkerBootstrapSchema, WorkerOperationSchema } from '../protocol.ts';
import type { WorkerBootstrap, WorkerInfo, WorkerOperation, WorkerOperationResult } from '../protocol.ts';
import { reapLeftoverWorkers } from './stop-escalation.ts';
import { WorkerLeases, isInsideOrSameDirectory } from './worker-leases.ts';
import { WorkerProcesses } from './worker-processes.ts';
import { waitForWorkerProcessTree, waitWithin } from './worker-process-tree.ts';
import {
  WORKER_CAPACITY_POLICY, WorkerOperationError, type RegisteredWorkerInfo, type StatelessWorkerInput,
  type WorkerAuthorizationScope, type WorkerCapacityPolicy, type WorkerEntry, type WorkerRegistryOptions,
  type WorktreeLeaseAcquireResult,
} from './worker-registry-types.ts';

export {
  WORKER_CAPACITY_POLICY, WorkerOperationError, type RegisteredWorkerInfo, type StatelessWorkerInput,
  type WorkerAuthorizationScope, type WorkerCapacityPolicy, type WorkerDiagnostic, type WorkerRegistryOptions,
  type WorktreeLeaseAcquireResult,
} from './worker-registry-types.ts';
export {
  cleanupWorkerDescendants, listWindowsWorkerProcesses, snapshotWorkerDescendants, stopWorkerProcess,
  terminateWorkerProcessTree, waitForWorkerProcessTree, windowsProcessTreeKillArgs, type WindowsWorkerProcess,
} from './worker-process-tree.ts';

interface RestartReservation {
  release: () => void;
  assertIdle: () => Promise<void>;
}

/**
 * Worker operations that read state without running anything the user asked
 * for. A lease, eviction or relocation must not be refused because one of them
 * happens to be in flight: the service issues them itself during startup
 * (`mcp.configuration.read`), catalog refreshes and session inspection, so
 * counting them as "a command in flight" made admission depend on which
 * prewarm happened to still be running.
 */
const PASSIVE_WORKER_OPERATIONS: Record<string, true> = { mcp: true, catalog: true, 'mcp.configuration.read': true };
const hasActiveWork = (pending: Iterable<{ type?: string }>): boolean => {
  for (const operation of pending) if (!(operation.type && PASSIVE_WORKER_OPERATIONS[operation.type])) return true;
  return false;
};

export class WorkerRegistry extends WorkerProcesses {
  private readonly leases: WorkerLeases;
  private readonly mutations = new Map<string, Promise<void>>();
  private readonly restartReservations = new Map<string, string>();
  private readonly pendingRootAdmissions = new Set<string>();
  private capacityQueue: Promise<void> = Promise.resolve();
  private readonly capacityPolicy: WorkerCapacityPolicy;
  private readonly reapTimer: NodeJS.Timeout;
  private reaping = false;
  private readonly statelessIdleTimeoutMs: number;

  constructor(options: WorkerRegistryOptions) {
    super(options);
    this.leases = new WorkerLeases(this.workerEntries, this.spareWorkers,
      (entry, directory) => this.stopLeasedWorker(entry, directory), options.canonicalizeDirectory);
    this.capacityPolicy = options.capacityPolicy ?? WORKER_CAPACITY_POLICY;
    this.statelessIdleTimeoutMs = options.statelessIdleTimeoutMs ?? WORKER_CAPACITY_POLICY.idleEvictionTimeoutMs;
    this.reapTimer = setInterval(() => { void this.reapIdleWorkers(); }, this.capacityPolicy.reapIntervalMs);
    this.reapTimer.unref();
  }

  list(): RegisteredWorkerInfo[] {
    return [...this.workerEntries.values()].map(entry => ({ ...entry.info, kind: entry.kind }));
  }
  async broadcastOperation(operation: WorkerOperation): Promise<void> {
    const active = this.list();
    await Promise.allSettled(active.map(w => this.request(w.rootSessionId, operation)));
  }

  info(rootSessionId: string): WorkerInfo | undefined {
    const entry = this.workerEntries.get(rootSessionId);
    return entry === undefined ? undefined : { ...entry.info };
  }

  bootstrap(rootSessionId: string): WorkerBootstrap | undefined {
    const entry = this.workerEntries.get(rootSessionId);
    return entry?.kind === 'session' ? structuredClone(entry.input) : undefined;
  }
  rekey(oldRootSessionId: string, newRootSessionId: string): void {
    if (oldRootSessionId === newRootSessionId) return;
    const entry = this.workerEntries.get(oldRootSessionId);
    if (!entry) return;
    this.workerEntries.delete(oldRootSessionId);
    entry.info.rootSessionId = newRootSessionId;
    if (entry.kind === 'session') {
      this.retiredSessionIds.set(newRootSessionId, [...(this.retiredSessionIds.get(oldRootSessionId) ?? []), oldRootSessionId]);
      this.retiredSessionIds.delete(oldRootSessionId);
      entry.input.rootSessionId = newRootSessionId;
    }
    this.workerEntries.set(newRootSessionId, entry);
  }

  authorizationScope(rootSessionId: string): WorkerAuthorizationScope | undefined {
    const entry = this.workerEntries.get(rootSessionId);
    if (this.closing || !entry || entry.kind === 'usage' || !entry.child.connected || (entry.info.state !== 'starting' && entry.info.state !== 'ready')) return undefined;
    const { projectId, workspaceId, cwd, agentDirectory, agentDirectoryId } = entry.input;
    return { rootSessionId, workerGeneration: entry.info.workerGeneration, projectId, workspaceId, cwd, agentDirectory, agentDirectoryId };
  }

  override assertWorktreeLeaseAllows(cwd: string): void {
    this.leases.assertWorktreeLeaseAllows(cwd);
  }

  acquireWorktreeLease(leaseId: string, directory: string): Promise<WorktreeLeaseAcquireResult> {
    return this.leases.acquireWorktreeLease(leaseId, directory);
  }

  releaseWorktreeLease(leaseId: string): Promise<void> {
    return this.leases.releaseWorktreeLease(leaseId);
  }

  acquireRelocationFence(sessionId: string, sourceDirectory: string, destinationDirectory: string): Promise<{ release: () => Promise<void> }> {
    return this.leases.acquireRelocationFence(sessionId, sourceDirectory, destinationDirectory);
  }

  private async stopLeasedWorker(entry: WorkerEntry, leaseDirectory: string): Promise<string | null> {
    const refuse = (code: 'RUN_ACTIVE' | 'COMMAND_IN_FLIGHT') => new WorkerOperationError(409, code, code === 'RUN_ACTIVE' ? 'The session still has an active run'
      : 'The session still has a command in flight', { sessionId: entry.info.rootSessionId });
    if (entry.kind === 'session') {
      const opening = this.options.sessionOpening?.(entry.info.rootSessionId);
      if (opening) {
        await waitWithin(opening.then(() => { }, () => { }), this.options.startupTimeoutMs ?? 15_000)
          .catch(() => { throw refuse('COMMAND_IN_FLIGHT'); });
      }
    }
    return this.withRoot(entry.info.rootSessionId, async () => {
      const current = this.workerEntries.get(entry.info.rootSessionId);
      if (current !== entry) return null;
      const pendingWork = (candidate: WorkerEntry): boolean => hasActiveWork(candidate.pending.values())
        || [...this.actions.values()].some(action => action.entry === candidate);
      if (entry.kind === 'session') {
        // Removing the folder would delete session storage inside it.
        for (const stored of [entry.input.sessionsDirectory, entry.input.sessionFile]) {
          if (stored && isInsideOrSameDirectory(leaseDirectory, stored)) throw refuse('COMMAND_IN_FLIGHT');
        }
        if (current.info.state === 'starting') {
          try { await waitWithin(current.ready, this.options.startupTimeoutMs ?? 15_000); } catch { /* starting settles */ }
        }
        if (current.info.state === 'starting' || this.restartReservations.has(current.info.rootSessionId) || pendingWork(current)) {
          throw refuse('COMMAND_IN_FLIGHT');
        }
        if (!this.sessionIsIdle(current.info.rootSessionId)) throw refuse('RUN_ACTIVE');
        // A background shell job outlives its start operation; its own snapshot
        // is the authority, and a missing or failed probe is not proven idle.
        if (!(await this.hasNoRunningShellJobs(current))) throw refuse('COMMAND_IN_FLIGHT');
      } else {
        // A start admitted just before the lease is not a command in flight: it
        // is the startup every other caller already waits for, so it gets the
        // registry's configured budget. A shorter fixed wait turned a lease over
        // a just-registered workspace into a 409 against its prewarmed catalog
        // worker whenever module loading ran long.
        if (current.info.state === 'starting') {
          try { await waitWithin(current.ready, this.options.startupTimeoutMs ?? 15_000); } catch { /* starting settles */ }
        }
        if (current.info.state === 'starting' || pendingWork(current)) {
          throw refuse('COMMAND_IN_FLIGHT');
        }
      }
      // Re-read after the probes: a start, run or operation may have arrived.
      const again = this.workerEntries.get(entry.info.rootSessionId);
      if (again !== current) return null;
      if (again.info.state === 'starting' || this.restartReservations.has(entry.info.rootSessionId) || pendingWork(again)) {
        throw refuse('COMMAND_IN_FLIGHT');
      }
      if (entry.kind === 'session' && !this.sessionIsIdle(entry.info.rootSessionId)) throw refuse('RUN_ACTIVE');
      await this.stopEntry(again);
      // `stopEntry` answers `child.exitCode === 0`, false for a normal SIGTERM
      // exit, so prove the stop from the registry and the process tree instead.
      const exited = again.child.exitCode !== null || again.child.signalCode !== null;
      // Windows: waitForWorkerProcessTree returns true unconditionally; there
      // only entry removal and child exit are proved, not the process group.
      const groupGone = await waitForWorkerProcessTree(again.child.pid);
      if (this.workerEntries.get(entry.info.rootSessionId) === again || !exited || !groupGone) {
        throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The worker did not stop within the lease release', { sessionId: entry.info.rootSessionId });
      }
      return entry.info.rootSessionId;
    });
  }

  reserveRestart(rootSessionId: string, generation: string): RestartReservation {
    const entry = this.workerEntries.get(rootSessionId);
    if (this.closing || !entry || entry.kind !== 'session' || entry.info.state !== 'ready' || !entry.child.connected)
      throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The worker is not ready to restart');
    if (entry.info.workerGeneration !== generation) throw new WorkerOperationError(409, 'CATALOG_CONFLICT', 'The worker generation does not match the restart target');
    if (this.restartReservations.has(rootSessionId) || this.mutations.has(rootSessionId) || entry.pending.size > 0
      || [...this.actions.values()].some(action => action.entry === entry))
      throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The worker has pending work, so the restart is refused');
    this.restartReservations.set(rootSessionId, generation);
    return {
      release: () => {
        if (this.restartReservations.get(rootSessionId) === generation) this.restartReservations.delete(rootSessionId);
      },
      assertIdle: async () => {
        if (this.workerEntries.get(rootSessionId) !== entry || entry.info.state !== 'ready' || this.restartReservations.get(rootSessionId) !== generation)
          throw new WorkerOperationError(409, 'CATALOG_CONFLICT', 'The worker generation or reservation changed during the restart');
        const result = await this.dispatch(entry, { type: 'shell', operation: { type: 'snapshot' } });
        if (this.workerEntries.get(rootSessionId) !== entry || entry.info.state !== 'ready') throw new WorkerOperationError(409, 'CATALOG_CONFLICT', 'The worker left the registry during the restart');
        if (result.type !== 'shell' || result.result.type !== 'snapshot') throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The worker reply did not match the requested shell snapshot operation.');
        if (result.result.snapshot.running.length > 0 || [...this.actions.values()].some(action => action.entry === entry))
          throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The worker still runs a shell job or a Host action');
      },
    };
  }

  async request(rootSessionId: string, operation: WorkerOperation, expectedGeneration?: string, timeoutMs?: number): Promise<WorkerOperationResult> {
    const parsed = WorkerOperationSchema.parse(operation);
    const entry = this.workerEntries.get(rootSessionId);
    if (entry && this.restartReservations.get(rootSessionId) === entry.info.workerGeneration)
      throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The worker already has a restart reservation');
    if (entry && expectedGeneration !== undefined && expectedGeneration !== entry.info.workerGeneration) throw new WorkerOperationError(409, 'CATALOG_CONFLICT', 'The request generation does not match the worker generation');
    if (this.closing || !entry || entry.info.state !== 'ready' || !entry.child.connected) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The worker left service before the request was admitted');
    return this.dispatch(entry, parsed, timeoutMs);
  }

  /**
   * Serialize with root lifecycle mutations. Shell start uses this so a
   * background job cannot be admitted between the idle probe and stopEntry.
   */
  requestSerialized(rootSessionId: string, operation: WorkerOperation, expectedGeneration?: string, timeoutMs?: number): Promise<WorkerOperationResult> {
    return this.withRoot(rootSessionId, () => this.request(rootSessionId, operation, expectedGeneration, timeoutMs));
  }

  /** Serialize capacity decisions so two roots cannot both claim the same free slot or evict past the cap. */
  private withCapacity<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.capacityQueue.then(operation, operation);
    this.capacityQueue = run.then(() => { }, () => { });
    return run;
  }

  /**
   * A root may start only when fewer than the measured cap of session workers
   * are live. At the cap, the least recently active idle worker is evicted; a
   * busy-only cap still fails with the capacity outcome. The pending set closes
   * the gap between this check and the asynchronous launch. Stateless catalog
   * workers are per-workspace overhead and never count.
   */
  private async reserveSessionCapacity(rootSessionId: string): Promise<void> {
    const maxActiveRootWorkers = this.capacityPolicy.maxActiveRootWorkers;
    for (; ;) {
      const active = new Set<string>();
      for (const entry of this.workerEntries.values()) {
        if (entry.kind === 'session' && entry.info.rootSessionId !== rootSessionId
          && entry.child.exitCode === null && entry.child.signalCode === null) active.add(entry.info.rootSessionId);
      }
      for (const pending of this.pendingRootAdmissions) if (pending !== rootSessionId) active.add(pending);
      if (active.size < maxActiveRootWorkers) {
        this.pendingRootAdmissions.add(rootSessionId);
        return;
      }
      const candidates = [...this.workerEntries.values()]
        .filter(entry => entry.kind === 'session' && entry.info.rootSessionId !== rootSessionId
          && active.has(entry.info.rootSessionId) && entry.info.state === 'ready' && entry.child.connected
          && !this.restartReservations.has(entry.info.rootSessionId) && entry.pending.size === 0
          && ![...this.actions.values()].some(action => action.entry === entry))
        .sort((left, right) => left.lastActivityAt - right.lastActivityAt);
      let evicted = false;
      for (const candidate of candidates) {
        if (await this.evictCandidate(candidate, false)) { evicted = true; break; }
      }
      if (evicted) continue;
      throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', `Session capacity is full (${active.size} of ${maxActiveRootWorkers} active). Every worker is busy; finish or close one before sending another message.`, {
        reason: 'worker_capacity', activeRootWorkers: active.size, maxActiveRootWorkers,
      });
    }
  }

  private async reapIdleWorkers(): Promise<void> {
    if (this.closing || this.reaping) return;
    this.reaping = true;
    try {
      const now = Date.now();
      const candidates = [...this.workerEntries.values()].filter(entry => entry.kind === 'session'
        && entry.info.state === 'ready' && entry.child.connected
        && !this.sessionIsKeptWarm(entry.info.rootSessionId)
        && now - entry.lastActivityAt >= this.capacityPolicy.idleEvictionTimeoutMs);
      for (const candidate of candidates) {
        try { await this.evictIfIdle(candidate); } catch { /* one failed candidate must not stop the scan */ }
      }
      // Workspace catalog and usage workers are as large as a session worker
      // (~290 MB each) and the Host keeps one per registered workspace, so an
      // idle service otherwise holds one per project forever. They carry no
      // transcript; every catalog or usage request starts them again, so after
      // `statelessIdleTimeoutMs` (by default the production session idle bound)
      // they are stopped rather than kept. Pending work, an open action or a
      // queued mutation keeps one.
      const stateless = [...this.workerEntries.values()].filter(entry => (entry.kind === 'stateless' || entry.kind === 'usage')
        && entry.info.state === 'ready' && now - entry.lastActivityAt >= this.statelessIdleTimeoutMs);
      for (const candidate of stateless) {
        try { await this.retireIdleStateless(candidate); } catch { /* one failed candidate must not stop the scan */ }
      }
      this.sweepSpares(now);
    } finally { this.reaping = false; }
  }

  private async evictIfIdle(candidate: WorkerEntry): Promise<void> {
    if (candidate.kind !== 'session' || this.closing || !this.sessionIsIdle(candidate.info.rootSessionId) || this.sessionIsKeptWarm(candidate.info.rootSessionId)) return;
    if (Date.now() - candidate.lastActivityAt < this.capacityPolicy.idleEvictionTimeoutMs) return;
    await this.evictCandidate(candidate, true);
  }

  private async retireIdleStateless(candidate: WorkerEntry): Promise<void> {
    const rootSessionId = candidate.info.rootSessionId;
    // A queued lifecycle mutation is checked before taking the root lock,
    // because `withRoot` registers this retirement as one.
    if (this.mutations.has(rootSessionId)) return;
    await this.withRoot(rootSessionId, async () => {
      if (this.closing || this.workerEntries.get(rootSessionId) !== candidate || candidate.info.state !== 'ready') return;
      if (candidate.pending.size > 0) return;
      if ([...this.actions.values()].some(action => action.entry === candidate)) return;
      if (Date.now() - candidate.lastActivityAt < this.statelessIdleTimeoutMs) return;
      await this.stopEntry(candidate);
    });
  }

  /**
   * Evict one idle worker under its root lock. Admission eviction skips the
   * idle timeout but keeps every safety gate: a busy root, pending operation,
   * restart reservation, action or running shell job is never evicted.
   */
  private async evictCandidate(candidate: WorkerEntry, enforceIdleTimeout: boolean): Promise<boolean> {
    if (candidate.kind !== 'session' || this.closing || !this.sessionIsIdle(candidate.info.rootSessionId)) return false;
    return this.withRoot(candidate.info.rootSessionId, async () => {
      const entry = this.workerEntries.get(candidate.info.rootSessionId);
      if (entry !== candidate || entry.kind !== 'session' || this.closing || entry.info.state !== 'ready' || !entry.child.connected) return false;
      if (enforceIdleTimeout && (Date.now() - entry.lastActivityAt < this.capacityPolicy.idleEvictionTimeoutMs || this.sessionIsKeptWarm(entry.info.rootSessionId))) return false;
      if (this.restartReservations.has(entry.info.rootSessionId) || entry.pending.size > 0
        || [...this.actions.values()].some(action => action.entry === entry)) return false;
      if (!this.sessionIsIdle(entry.info.rootSessionId)) return false;
      // A background shell job outlives its start operation, so it is invisible
      // to the pending/action checks above. The worker's own snapshot is the
      // authority; a missing or failed snapshot means "not proven idle".
      if (!(await this.hasNoRunningShellJobs(entry))) return false;
      if (this.workerEntries.get(entry.info.rootSessionId) !== entry || entry.info.state !== 'ready' || this.closing
        || this.restartReservations.has(entry.info.rootSessionId) || entry.pending.size > 0
        || [...this.actions.values()].some(action => action.entry === entry)
        || !this.sessionIsIdle(entry.info.rootSessionId)) return false;
      const stopped = await this.stopEntry(entry);
      return stopped || this.workerEntries.get(entry.info.rootSessionId) !== entry;
    });
  }

  private sessionIsIdle(rootSessionId: string): boolean {
    try { return this.options.isSessionIdle?.(rootSessionId) ?? true; }
    catch { return false; }
  }

  private sessionIsKeptWarm(rootSessionId: string): boolean {
    try { return this.options.isSessionKeptWarm?.(rootSessionId) ?? false; }
    catch { return false; }
  }

  async start(input: WorkerBootstrap, replace = false, restartGeneration?: string): Promise<WorkerInfo> {
    return this.withRoot(input.rootSessionId, async () => {
      if (this.closing) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The supervisor is shutting down');
      const previous = this.workerEntries.get(input.rootSessionId);
      const reserved = this.restartReservations.get(input.rootSessionId);
      if (reserved !== undefined && (restartGeneration !== reserved || previous?.info.workerGeneration !== reserved))
        throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The restart reservation does not match the held generation');
      if (restartGeneration !== undefined && (reserved !== restartGeneration || previous?.info.workerGeneration !== restartGeneration))
        throw new WorkerOperationError(409, 'CATALOG_CONFLICT', 'The reserved restart generation does not match the worker generation');
      if (restartGeneration !== undefined && previous && (previous.pending.size > 0 || [...this.actions.values()].some(action => action.entry === previous)))
        throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The previous worker has pending work, so the restart is refused');
      if (previous && previous.kind !== 'session') throw new WorkerOperationError(409, 'CATALOG_CONFLICT', 'The previous worker is not a session worker');
      if (previous?.info.state === 'ready' && !replace) return { ...previous.info };
      await this.withCapacity(() => this.reserveSessionCapacity(input.rootSessionId));
      try {
        if (previous) {
          const clean = await this.stopEntry(previous);
          if (restartGeneration !== undefined && !clean) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The previous worker did not stop cleanly');
        }
        if (this.closing) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The supervisor is shutting down');
        const prepared = WorkerBootstrapSchema.parse(this.options.prepareBootstrap ? await this.options.prepareBootstrap(input) : input);
        if (prepared.rootSessionId !== input.rootSessionId) throw new WorkerOperationError(409, 'CATALOG_CONFLICT', 'The prepared bootstrap names a different root session');
        if (this.closing) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The supervisor is shutting down');
        return await this.launch({ kind: 'session', input: prepared });
      } finally {
        this.pendingRootAdmissions.delete(input.rootSessionId);
      }
    });
  }

  async startStateless(input: StatelessWorkerInput, replace = false): Promise<WorkerInfo> {
    const environment = this.workerEnvironment(input);
    const current = this.workerEntries.get(input.rootSessionId);
    if (current?.kind === 'stateless' && this.mutations.has(input.rootSessionId)
      && (replace || !this.sameStatelessIdentity(current, input, environment)))
      throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The stateless worker identity changed under a pending mutation');
    return this.withRoot(input.rootSessionId, async () => {
      if (this.closing) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The supervisor is shutting down');
      const previous = this.workerEntries.get(input.rootSessionId);
      if (previous && previous.kind !== 'stateless') throw new WorkerOperationError(409, 'CATALOG_CONFLICT', 'The previous worker is not a stateless worker');
      if (previous?.info.state === 'ready' && !replace && this.sameStatelessIdentity(previous, input, environment)) return { ...previous.info };
      if (previous) {
        if (previous.pending.size > 0 || [...this.actions.values()].some(action => action.entry === previous))
          throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The previous worker has pending work, so the start is refused');
        if (!await this.stopEntry(previous)) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The previous stateless worker did not stop');
      }
      if (this.closing) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The supervisor is shutting down');
      return this.launch({ kind: 'stateless', input: structuredClone(input) }, environment);
    });
  }

  private sameStatelessIdentity(entry: Extract<WorkerEntry, { kind: 'stateless' }>, input: StatelessWorkerInput, environment: NodeJS.ProcessEnv): boolean {
    const previous = entry.input;
    // Revision cursors describe persisted catalogs, not the process's execution identity.
    return previous.rootSessionId === input.rootSessionId && previous.projectId === input.projectId
      && previous.workspaceId === input.workspaceId && previous.cwd === input.cwd
      && previous.agentDirectory === input.agentDirectory && previous.agentDirectoryId === input.agentDirectoryId
      && previous.mcpConfigPath === input.mcpConfigPath && isDeepStrictEqual(entry.environment, environment)
      && isDeepStrictEqual(previous.hostTools, input.hostTools);
  }

  async startUsage(input: StatelessWorkerInput): Promise<WorkerInfo> {
    return this.withRoot(input.rootSessionId, async () => {
      if (this.closing) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The supervisor is shutting down');
      const previous = this.workerEntries.get(input.rootSessionId);
      if (previous && previous.kind !== 'usage') throw new WorkerOperationError(409, 'CATALOG_CONFLICT', 'The previous worker is not a usage worker');
      if (previous?.info.state === 'ready') return { ...previous.info };
      if (previous) await this.stopEntry(previous);
      if (this.closing) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The supervisor is shutting down');
      return this.launch({ kind: 'usage', input: structuredClone(input) });
    });
  }

  async stop(rootSessionId: string, { cooperativeGraceMs = 0 } = {}): Promise<boolean> {
    return this.withRoot(rootSessionId, async () => {
      const entry = this.workerEntries.get(rootSessionId);
      if (entry && this.restartReservations.get(rootSessionId) === entry.info.workerGeneration)
        throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The restart of this session is already reserved');
      return entry ? this.stopEntry(entry, cooperativeGraceMs) : true;
    });
  }
  async stopGeneration(rootSessionId: string, expectedGeneration: string): Promise<boolean> {
    return this.withRoot(rootSessionId, async () => {
      const entry = this.workerEntries.get(rootSessionId);
      if (!entry || entry.info.workerGeneration !== expectedGeneration) return true;
      if (this.restartReservations.get(rootSessionId) === entry.info.workerGeneration)
        throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The restart of this session is already reserved');
      return this.stopEntry(entry);
    });
  }
  async withStoppedRoot<T>(rootSessionId: string, operation: () => Promise<T>): Promise<T> {
    return this.withRoot(rootSessionId, async () => {
      if (this.closing || this.workerEntries.has(rootSessionId) || this.restartReservations.has(rootSessionId))
        throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The worker is already registered or a restart is reserved');
      return operation();
    });
  }

  async evict(rootSessionId: string): Promise<boolean> {
    return this.withRoot(rootSessionId, async () => {
      const entry = this.workerEntries.get(rootSessionId);
      if (!entry || entry.kind !== 'session' || this.closing) return true;
      if (!this.sessionIsIdle(rootSessionId)) {
        throw new WorkerOperationError(409, 'RUN_ACTIVE', 'The session still has an active run');
      }
      const hasActiveSessionCommand = hasActiveWork(entry.pending.values());
      if (entry.info.state === 'starting' || this.restartReservations.has(rootSessionId) || hasActiveSessionCommand
        || [...this.actions.values()].some(action => action.entry === entry)) {
        throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is being deleted, so its worker cannot restart');
      }
      if (!(await this.hasNoRunningShellJobs(entry))) {
        throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is controlled, so its worker cannot restart');
      }
      if (this.workerEntries.get(rootSessionId) !== entry || entry.info.state !== 'ready' || this.closing
        || this.restartReservations.has(rootSessionId) || hasActiveWork(entry.pending.values())
        || [...this.actions.values()].some(action => action.entry === entry)
        || !this.sessionIsIdle(rootSessionId)) {
        throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is relocating, so its worker cannot restart');
      }
      return this.stopEntry(entry);
    });
  }

  async close(): Promise<void> {
    clearInterval(this.reapTimer);
    this.closing = true;
    this.leases.clear();
    for (const spare of this.spareWorkers.splice(0)) {
      spare.retired = true;
      if (spare.child.exitCode === null && spare.child.signalCode === null) spare.child.kill('SIGTERM');
    }
    await Promise.all([...this.workerEntries.values()].map(entry => this.stopEntry(entry)));
    reapLeftoverWorkers(this.leftoverWorkers);
    this.leftoverWorkers.clear();
    await Promise.all(this.mutations.values());
  }

  private async withRoot<T>(rootSessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.mutations.get(rootSessionId);
    const finished = Promise.withResolvers<void>();
    this.mutations.set(rootSessionId, finished.promise);
    try {
      if (previous) await previous;
      return await operation();
    } finally {
      finished.resolve();
      if (this.mutations.get(rootSessionId) === finished.promise) this.mutations.delete(rootSessionId);
    }
  }
}
