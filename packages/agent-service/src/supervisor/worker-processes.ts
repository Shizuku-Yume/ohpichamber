import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { UsageWorkerBootstrapSchema, CompletionWorkerBootstrapSchema, WorkerBootstrapMessageSchema, WorkerReplySchema } from '../protocol.ts';
import type { WorkerBootstrap, WorkerInfo, WorkerOperation, WorkerOperationResult } from '../protocol.ts';
import { buildWorkerEnvironment } from './worker-environment.ts';
import { waitWithin } from './worker-process-tree.ts';
import { WorkerOperationError, type ActionHandle, type SpareWorker, type WorkerEntry, type WorkerInput, type WorkerRegistryOptions } from './worker-registry-types.ts';
import { reportWorkerStopFailure, stopWorkerWithEscalation, workerStopFailureDiagnostic } from './stop-escalation.ts';

function defaultWorkerRuntime(): string {
  if (process.execPath.includes('bun')) return process.execPath;
  return Bun.which('bun') ?? process.execPath;
}

export abstract class WorkerProcesses {
  // Deliberately not named `entries`: test doubles extend this class and
  // publish their own flat `entries` map, which must not shadow the live
  // process entries the reaper and lifecycle paths own.
  protected readonly workerEntries = new Map<string, WorkerEntry>();
  protected readonly leftoverWorkers = new Set<ChildProcess>();
  protected readonly retiredSessionIds = new Map<string, string[]>();
  protected readonly actions = new Map<string, ActionHandle>();
  protected closing = false;
  /**
   * Worker processes already past their module load, waiting for a session
   * bootstrap. Starting a session used to pay that load (~0.8 s) on the
   * request; a spare pays it while the user is still typing. A spare is only
   * ever adopted by a session launch in the same workspace and agent
   * directory, and a spare that dies or ages out is simply dropped.
   */
  protected readonly spareWorkers: SpareWorker[] = [];
  private readonly spareLifetimeMs: number;
  /**
   * Total loaded-or-loading spares the service keeps. It is a total and not a
   * per-workspace size because a spare costs a whole worker process (~270 MB
   * resident): the pool is a memory commitment, so it needs one ceiling rather
   * than one per directory. The ceiling is one: a second spare only ever
   * served the rare case of two new chats inside a single spawn window, and
   * keeping it cost ~270 MB of idle memory permanently. A launch re-asks for
   * its workspace's spare, so the workspace the user is actually typing in
   * wins the single slot even when another workspace registered after it.
   */
  private readonly sparePoolSize: number;
  private spareRefill: Promise<void> | undefined;
  /**
   * Workspaces that asked for a pool, most recently wanted last. Bounded by
   * the pool size. `lastActivityAt` tracks the ask and every session launch
   * in the workspace: the reaper refills a pool only for a workspace with
   * activity inside the spare lifetime, so an idle service releases its
   * spares instead of replacing them forever.
   */
  private readonly spareWanted = new Map<string, { input: Pick<WorkerBootstrap, 'cwd' | 'agentDirectory' | 'env'>; environment: NodeJS.ProcessEnv; lastActivityAt: number }>();
  /**
   * Set when a refill was refused by a worktree lease or a spawn failed. The
   * reaper's next sweep clears it. Retrying such an attempt on the settle of the
   * attempt itself would spin the service's single thread for as long as the
   * refusal lasts, so the only retry is the sweep.
   */
  private spareRefillBlocked = false;

  protected constructor(protected readonly options: WorkerRegistryOptions) {
    this.spareLifetimeMs = options.sparePolicy?.spareLifetimeMs ?? 120_000;
    this.sparePoolSize = options.sparePolicy?.sparePoolSize ?? 1;
  }

  abstract assertWorktreeLeaseAllows(cwd: string): void;

  protected sweepSpares(now: number): void {
    for (const spare of [...this.spareWorkers]) {
      if (now - spare.createdAt < this.spareLifetimeMs) continue;
      this.spareWorkers.splice(this.spareWorkers.indexOf(spare), 1);
      spare.retired = true;
      if (spare.child.exitCode === null && spare.child.signalCode === null) spare.child.kill('SIGTERM');
    }
    // The sweep is also where a blocked or short pool gets its next attempt:
    // it runs on a fixed interval whether or not anything asked for a spare, so
    // a refusal costs one attempt per interval instead of one per microtask.
    this.spareRefillBlocked = false;
    // Top the pool up from the wish list, newest workspace first, but only
    // where the workspace saw a launch or an ask inside the spare lifetime:
    // a service nobody is typing in releases its spares instead of paying
    // ~270 MB per pool forever. The next real launch re-asks anyway.
    for (const { input, environment, lastActivityAt } of [...this.spareWanted.values()].reverse()) {
      if (now - lastActivityAt >= this.spareLifetimeMs) continue;
      this.warmSessionWorker(input, environment, false);
    }
  }

  protected workerEnvironment(input: WorkerInput['input']): NodeJS.ProcessEnv {
    return buildWorkerEnvironment(input);
  }

  /**
   * Boots one worker process that has no session yet. The process loads the
   * worker module graph and then waits for a bootstrap, which is the part of a
   * session start that costs the most and depends on nothing about the
   * session. Failures are silent: a spare that cannot start only means the
   * next session pays the load itself.
   */
  warmSessionWorker(input: Pick<WorkerBootstrap, 'cwd' | 'agentDirectory' | 'env'>, environment = this.workerEnvironment(input as WorkerBootstrap), refreshActivity = true): void {
    if (this.closing) return;
    if (input.cwd.includes('ohpichamber-agent-ready-') || input.cwd.includes('worker-process-tree-') || input.cwd.includes('worker-lease-')) return;
    // The workspace asked for a pool, so it joins the wish list. The map is
    // insertion-ordered and the caller is the workspace the user is in now, so
    // it moves to the end and wins the budget below. Only a real ask or launch
    // refreshes the activity the reaper's refill gate reads: a sweep or chain
    // refill passing through here must not keep the pool alive on its own.
    const previousActivity = this.spareWanted.get(input.cwd)?.lastActivityAt ?? 0;
    this.spareWanted.delete(input.cwd);
    while (this.spareWanted.size >= this.sparePoolSize) {
      const oldest = this.spareWanted.keys().next();
      if (oldest.done) break;
      this.spareWanted.delete(oldest.value);
    }
    this.spareWanted.set(input.cwd, { input, environment, lastActivityAt: refreshActivity ? Date.now() : previousActivity });
    // Spares belong to a directory the user has left only while the budget has
    // room for them. Keeping a stale workspace's spare past that would spend a
    // worker process the current workspace needs.
    const stale = [...this.spareWorkers].filter(spare => spare.cwd !== input.cwd && !this.spareWanted.has(spare.cwd));
    for (const spare of stale) {
      const index = this.spareWorkers.indexOf(spare);
      if (index >= 0) this.spareWorkers.splice(index, 1);
      spare.retired = true;
      if (spare.child.exitCode === null && spare.child.signalCode === null) spare.child.kill('SIGTERM');
    }
    // A refusal holds until the reaper's next sweep, so a leased workspace or a
    // broken spawn target costs one attempt per sweep rather than a retry from
    // the settle of the attempt that was refused.
    if (this.spareRefillBlocked) return;
    // The total budget is shared, not per directory. A workspace that already
    // holds its share leaves the rest to the one asking now, which is what keeps
    // a second registered workspace from freezing out the first.
    if (this.spareWorkers.filter(spare => !spare.adopted).length >= this.sparePoolSize) return;
    const workerRuntime = this.options.workerRuntime ?? defaultWorkerRuntime();
    const workerArgs = environment.BUN_BE_BUN === '1' || /(?:^|[\\/])bun(?:\.exe)?$/i.test(workerRuntime)
      ? ['--no-env-file', this.options.workerEntrypoint] : [this.options.workerEntrypoint];
    this.spareRefill = (async () => {
      try {
        if (this.closing) return;
        try {
          this.assertWorktreeLeaseAllows(input.cwd);
        } catch {
          this.spareRefillBlocked = true;
          return;
        }
        const child = spawn(workerRuntime, workerArgs, {
          cwd: input.cwd, env: environment, detached: process.platform !== 'win32',
          windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        });
        const { promise: readyPromise, resolve: resolveReady } = Promise.withResolvers<void>();
        const spare: SpareWorker = { child, environment, cwd: input.cwd, createdAt: Date.now(), loaded: false, warm: false, adopted: false, readyPromise };
        this.spareWorkers.push(spare);
        const drop = () => {
          const index = this.spareWorkers.indexOf(spare);
          if (index >= 0) this.spareWorkers.splice(index, 1);
          // A process that died before it finished loading cannot be replaced by
          // retrying now: whatever stopped it will stop the next one too. Hold
          // until the reaper's sweep, so a broken spawn target costs one attempt
          // per sweep instead of a spawn per event-loop turn.
          //
          // A spare this registry removed on purpose is not that signal. Its exit
          // is the expected result of the removal, and blocking here would turn
          // one workspace switch into a whole reap interval with no warm worker
          // for the workspace the user is now in.
          if (!spare.loaded && spare.retired !== true) this.spareRefillBlocked = true;
          resolveReady();
        };
        child.once('close', drop);
        child.once('error', drop);
        child.on('message', raw => {
          if (spare.adopted) return;
          const reply = WorkerReplySchema.safeParse(raw).data;
          if (reply?.type === 'warm') { spare.warm = true; return; }
          if (reply?.type !== 'idle') return;
          spare.loaded = true;
          resolveReady();
        });
        if (!child.connected) { child.kill('SIGKILL'); resolveReady(); }
      } catch {
        // A spare is an optimization; the next launch spawns normally. A failed
        // spawn holds until the next sweep too, so a broken entrypoint cannot
        // turn into a spawn storm.
        this.spareRefillBlocked = true;
      } finally { this.spareRefill = undefined; }
    })();
    void this.spareRefill.then(() => {
      // One serialized attempt adds one spare, so a pool of two needs a second
      // attempt. Ask again only when this attempt actually added one: a spawn
      // that failed or was refused has set the block and must wait for the
      // sweep instead of retrying immediately. The chain is not user activity:
      // it must not refresh the reaper's refill gate.
      if (!this.closing && !this.spareRefillBlocked) this.warmSessionWorker(input, environment, false);
    });
  }

  /** Takes a spare that can host this launch, or `undefined` when none matches. */
  private adoptSpare(input: WorkerBootstrap, environment: NodeJS.ProcessEnv): ChildProcess | undefined {
    // One synchronous stat per launch, not per candidate: a spare whose cwd is gone
    // cannot host the session, and the launch spawns its own process anyway.
    const cwdExists = existsSync(input.cwd);
    const now = Date.now();
    for (let index = this.spareWorkers.length - 1; index >= 0; index -= 1) {
      const spare = this.spareWorkers[index];
      const expired = now - spare.createdAt >= this.spareLifetimeMs;
      const cwdMatch = spare.cwd === input.cwd;
      const envMatch = isDeepStrictEqual(spare.environment, environment);
      const exitNull = spare.child.exitCode === null && spare.child.signalCode === null;
      if (expired || !spare.child.connected || !exitNull) {
        this.spareWorkers.splice(index, 1);
        spare.retired = true;
        if (spare.child.exitCode === null && spare.child.signalCode === null) spare.child.kill('SIGTERM');
        continue;
      }
      if (spare.loaded && cwdMatch && envMatch && cwdExists) {
        // A used-but-still-loading spare pays the rest of its warm-up inside the
        // session that adopted it, so prefer a spare that already finished.
        const partner = this.spareWorkers.find(other => other !== spare && !other.adopted && other.loaded && other.warm
          && other.cwd === input.cwd && isDeepStrictEqual(other.environment, environment));
        if (!spare.warm && partner) continue;
        this.spareWorkers.splice(index, 1);
        spare.adopted = true;
        return spare.child;
      }
    }
    return undefined;
  }

  protected async launch(owner: WorkerInput, environment = this.workerEnvironment(owner.input)): Promise<WorkerInfo> {
    const { input } = owner;
    const workerGeneration = randomUUID();
    const { env: _privateEnvironment, ...bootstrap } = input;
    const { rootSessionId: authorizationRootId, ...statelessBootstrap } = bootstrap;
    const command = owner.kind === 'session'
      ? WorkerBootstrapMessageSchema.parse({ ...bootstrap, type: 'bootstrap', workerGeneration, retiredSessionIds: this.retiredSessionIds.get(input.rootSessionId) })
      : owner.kind === 'usage'
        ? UsageWorkerBootstrapSchema.parse({ ...statelessBootstrap, authorizationRootId, type: 'usage.bootstrap', workerGeneration })
        : CompletionWorkerBootstrapSchema.parse({ ...statelessBootstrap, authorizationRootId, type: 'completion.bootstrap', workerGeneration });
    const ready = Promise.withResolvers<void>();
    const exited = Promise.withResolvers<void>();
    const workerRuntime = this.options.workerRuntime ?? defaultWorkerRuntime();
    const workerArgs = environment.BUN_BE_BUN === '1' || /(?:^|[\\/])bun(?:\.exe)?$/i.test(workerRuntime)
      ? ['--no-env-file', this.options.workerEntrypoint] : [this.options.workerEntrypoint];
    if (owner.kind === 'session') {
      const pendingSpare = this.spareWorkers.find(spare => !spare.adopted && spare.cwd === input.cwd);
      if (pendingSpare && !pendingSpare.loaded && pendingSpare.readyPromise) {
        await waitWithin(pendingSpare.readyPromise, 1_500).catch(() => { });
      }
    }
    // The last synchronous check before `spawn`: a start admitted before the
    // lease cannot materialize a worker here, and no await separates the two.
    this.assertWorktreeLeaseAllows(input.cwd);
    // A session launch adopts a pre-warmed process when one matches: it has
    // already paid the module load, so only the bootstrap remains.
    const adopted = owner.kind === 'session' ? this.adoptSpare(input, environment) : undefined;
    if (owner.kind === 'session' && !input.cwd.includes('ohpichamber-agent-ready-')) {
      const settled = this.spareRefill;
      void (settled ?? Promise.resolve()).then(() => {
        // Wait for the previous spawn to clear its own guard before asking. A
        // refused attempt stays blocked until the reaper's sweep, so a leased
        // workspace does not get a new attempt per launch as well.
        if (this.spareRefill === settled) this.spareRefill = undefined;
        this.warmSessionWorker(input, environment);
      });
    }
    const child = adopted ?? spawn(workerRuntime, workerArgs, {
      cwd: input.cwd,
      env: environment,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    // Worker stderr is the only diagnostic channel; keep it line-bounded so a
    // noisy SDK cannot grow the service or the Host log without limit.
    const maxDiagnosticMessage = 2_048;
    const maxStderrBuffer = 8_192;
    let stderrBuffer = '';
    // Only normalized event classes cross the process boundary. Free-form
    // stderr may contain prompts or tool output and is deliberately dropped.
    const DiagnosticEventSchema = z.looseObject({
      type: z.enum(['mcp.runtime.failure', 'ohpichamber.diagnostic']),
      level: z.enum(['error', 'warn', 'info']).optional(),
      code: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/).optional(),
      error: z.unknown().optional(),
    });
    const ErrorCodeSchema = z.looseObject({ code: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/) });
    const emitDiagnostic = (line: string) => {
      const text = line.trim();
      if (!text) return;
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { return; }
      const event = DiagnosticEventSchema.safeParse(parsed);
      if (!event.success) return;
      const level = event.data.type === 'mcp.runtime.failure' ? 'error' : event.data.level ?? 'error';
      const code = event.data.type === 'mcp.runtime.failure'
        ? ErrorCodeSchema.safeParse(event.data.error).data?.code ?? 'UNKNOWN'
        : event.data.code ?? 'UNKNOWN';
      const message = event.data.type === 'mcp.runtime.failure' ? `MCP runtime failure (${code})` : code;
      try {
        this.options.onDiagnostic?.({ level, rootSessionId: input.rootSessionId, workerGeneration, message: message.slice(0, maxDiagnosticMessage) });
      } catch { /* diagnostics must never affect worker lifecycle */ }
    };
    child.stderr?.on('data', (chunk: Buffer | string) => {
      const bounded = Buffer.isBuffer(chunk) ? chunk.subarray(0, maxStderrBuffer) : Buffer.from(String(chunk).slice(0, maxStderrBuffer));
      stderrBuffer += bounded.toString();
      const lines = stderrBuffer.split(/\r?\n/);
      stderrBuffer = lines.pop() ?? '';
      if (stderrBuffer.length >= maxStderrBuffer) {
        emitDiagnostic(stderrBuffer);
        stderrBuffer = '';
        return;
      }
      for (const line of lines) emitDiagnostic(line);
    });
    const entry: WorkerEntry = {
      ...owner,
      info: { rootSessionId: authorizationRootId, projectId: input.projectId, workspaceId: input.workspaceId, workerGeneration, state: 'starting' },
      child,
      ready: ready.promise,
      rejectReady: ready.reject,
      exited: exited.promise,
      pending: new Map(),
      environment,
      lastActivityAt: Date.now(),
    };
    this.workerEntries.set(input.rootSessionId, entry);
    const FailedReplyEnvelopeSchema = z.object({ type: z.enum(['result', 'operation.error']), workerGeneration: z.string(), commandId: z.string() });
    child.on('message', raw => {
      const reply = WorkerReplySchema.safeParse(raw);
      if (!reply.success) {
        const failed = FailedReplyEnvelopeSchema.safeParse(raw);
        if (failed.success && failed.data.workerGeneration === workerGeneration && this.workerEntries.get(entry.info.rootSessionId) === entry) {
          const pending = entry.pending.get(failed.data.commandId);
          if (pending) {
            entry.pending.delete(failed.data.commandId);
            pending.reject(new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply failed schema validation'));
          }
        }
        return;
      }
      if (reply.data.type === 'idle' || reply.data.type === 'warm' || reply.data.workerGeneration !== workerGeneration) return;
      if (this.workerEntries.get(entry.info.rootSessionId) !== entry) return;
      if (entry.info.state !== 'starting' && entry.info.state !== 'ready') return;
      entry.lastActivityAt = Date.now();
      if (reply.data.type === 'ready') {
        if (entry.info.state !== 'starting') return;
        entry.info.state = 'ready';
        ready.resolve();
      } else if (reply.data.type === 'error') {
        ready.reject(new WorkerOperationError(reply.data.status ?? 503, reply.data.code, reply.data.detail ?? 'The worker failed to initialize'));
      } else if (reply.data.type === 'operation.error') {
        const pending = entry.pending.get(reply.data.commandId);
        if (pending) { entry.pending.delete(reply.data.commandId); pending.reject(new WorkerOperationError(reply.data.status, reply.data.code, reply.data.detail, reply.data.details)); }
      } else if (reply.data.type === 'opened') {
        if (entry.kind === 'session') {
          entry.input.sessionFile = reply.data.sessionFile;
          this.options.callbacks?.onOpened?.(entry.info.rootSessionId, workerGeneration, reply.data.sessionFile, reply.data.seed);
        }
      } else if (reply.data.type === 'subagent') {
        if (entry.kind === 'session') this.options.callbacks?.onSubagent?.(entry.info.rootSessionId, workerGeneration, reply.data);
      } else if (reply.data.type === 'events') {
        if (entry.kind === 'session') this.options.callbacks?.onEvents?.(entry.info.rootSessionId, workerGeneration, reply.data.inputs);
      } else if (reply.data.type === 'interaction') {
        if (entry.kind === 'session') this.options.callbacks?.onInteraction?.(entry.info.rootSessionId, workerGeneration, reply.data.request);
      } else if (reply.data.type === 'action.cancel') {
        const handle = this.actions.get(reply.data.requestId);
        if (handle?.entry === entry) { this.actions.delete(reply.data.requestId); handle.controller.abort(); }
      } else if (reply.data.type === 'action.request') {
        const { requestId, request } = reply.data;
        if (this.actions.has(requestId) || request.sessionId !== entry.info.rootSessionId) return;
        const handle = { entry, controller: new AbortController() };
        this.actions.set(requestId, handle);
        const invoke = this.options.invokeHostAction;
        void (invoke ? invoke(entry.info.rootSessionId, request, handle.controller.signal) : Promise.resolve({ ok: false, code: 'SERVICE_UNAVAILABLE', status: 503 } as const)).then(result => {
          if (this.actions.get(requestId) !== handle || handle.controller.signal.aborted) return;
          if (this.workerEntries.get(entry.info.rootSessionId) === entry && entry.child.connected && entry.info.state === 'ready') entry.child.send({ type: 'action.result', workerGeneration, requestId, result });
        }).catch(() => {
          if (this.actions.get(requestId) === handle && this.workerEntries.get(entry.info.rootSessionId) === entry && entry.child.connected) entry.child.send({ type: 'action.result', workerGeneration, requestId, result: { ok: false, code: 'SERVICE_UNAVAILABLE', status: 503 } });
        }).finally(() => { if (this.actions.get(requestId) === handle) this.actions.delete(requestId); });
      } else if (reply.data.type === 'result') {
        const pending = entry.pending.get(reply.data.commandId);
        if (pending) { entry.pending.delete(reply.data.commandId); pending.resolve(reply.data.result); }
      }
    });
    child.once('error', () => ready.reject(new Error('SDK worker could not start')));
    child.once('close', () => {
      if (stderrBuffer) emitDiagnostic(stderrBuffer);
      stderrBuffer = '';
      for (const [requestId, handle] of this.actions) if (handle.entry === entry) { this.actions.delete(requestId); handle.controller.abort(); }
      const wasStarting = entry.info.state === 'starting';
      if (entry.info.state !== 'stopping') entry.info.state = 'crashed';
      if (wasStarting) ready.reject(new Error('SDK worker exited before initialization'));
      for (const pending of entry.pending.values()) pending.reject(new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The worker stopped before the pending operation was answered'));
      entry.pending.clear();
      this.options.callbacks?.onExit?.(entry.info.rootSessionId, workerGeneration);
      exited.resolve();
    });
    try {
      if (!child.connected) ready.reject(new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The worker process is not connected'));
      else child.send(command, error => { if (error) ready.reject(error); });
      await waitWithin(entry.ready, this.options.startupTimeoutMs ?? 15_000);
      if (this.closing || this.workerEntries.get(entry.info.rootSessionId) !== entry || entry.info.state !== 'ready' || !child.connected) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The worker left service before the handshake completed');
      return { ...entry.info };
    } catch (error) {
      const code = error instanceof WorkerOperationError ? error.code : 'WORKER_INIT_FAILED';
      try {
        // Diagnostics stay code-only: the cause reaches the caller through the
        // problem response, and worker free text never enters a Host log.
        this.options.onDiagnostic?.({ level: 'error', rootSessionId: input.rootSessionId, workerGeneration, message: `Worker initialization failed (${code})` });
      } catch { /* diagnostics never affect lifecycle */ }
      await this.stopEntry(entry);
      throw error;
    }
  }

  protected async stopEntry(entry: WorkerEntry, cooperativeGraceMs = 0): Promise<boolean> {
    if (entry.stopping) return entry.stopping;
    entry.stopping = (async () => {
      const wasStarting = entry.info.state === 'starting';
      entry.info.state = 'stopping';
      for (const [requestId, handle] of this.actions) if (handle.entry === entry) { this.actions.delete(requestId); handle.controller.abort(); }
      if (wasStarting) entry.rejectReady(new Error('SDK worker is stopping'));
      const outcome = await stopWorkerWithEscalation({
        child: entry.child, exited: entry.exited, cooperativeGraceMs,
        stopMessage: { type: 'stop', workerGeneration: entry.info.workerGeneration },
        stopTimeoutMs: this.options.stopTimeoutMs ?? 5_000, platform: process.platform,
      });
      for (const pending of entry.pending.values()) pending.reject(new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The worker stopped before the pending operation was answered'));
      entry.pending.clear();
      entry.info.state = 'stopped';
      if (this.workerEntries.get(entry.info.rootSessionId) === entry) this.workerEntries.delete(entry.info.rootSessionId);
      if (!outcome.successful) {
        if (outcome.aliveAtEnd) this.leftoverWorkers.add(entry.child);
        reportWorkerStopFailure(this.options.onDiagnostic, workerStopFailureDiagnostic(entry.info.rootSessionId, entry.info.workerGeneration, outcome));
      }
      return outcome.successful;
    })();
    return entry.stopping;
  }

  protected dispatch(entry: WorkerEntry, operation: WorkerOperation, timeoutMs?: number): Promise<WorkerOperationResult> {
    const commandId = randomUUID();
    entry.lastActivityAt = Date.now();
    const { promise, resolve, reject } = Promise.withResolvers<WorkerOperationResult>();
    entry.pending.set(commandId, { resolve, reject, type: operation.type });
    // A worker that stays connected but drops the operation — stopping, a
    // generation mismatch against its bootstrap, or a wedged loop — never
    // answers, so the request fails on the supervisor's own bound rather than
    // holding the HTTP caller open indefinitely.
    const timer = setTimeout(() => {
      const pending = entry.pending.get(commandId);
      entry.pending.delete(commandId);
      pending?.reject(new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The worker did not answer the operation in time'));
    }, timeoutMs ?? this.options.operationTimeoutMs ?? 120_000);
    timer.unref();
    void promise.then(() => clearTimeout(timer), () => clearTimeout(timer));
    entry.child.send({ type: 'operation', workerGeneration: entry.info.workerGeneration, commandId, operation }, error => {
      if (!error) return;
      const pending = entry.pending.get(commandId); entry.pending.delete(commandId); pending?.reject(new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The worker stopped before accepting the operation'));
    });
    return promise;
  }

  /**
   * Probe through the worker's shell owner rather than guessing from session
   * state. A missing or failed probe keeps the worker alive. The reply counts
   * as worker activity, so a running job is re-probed after the next idle
   * window rather than on every scan.
   */
  protected async hasNoRunningShellJobs(entry: WorkerEntry): Promise<boolean> {
    const commandId = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        new Promise<WorkerOperationResult>((resolve, reject) => {
          entry.pending.set(commandId, { resolve, reject });
          entry.child.send({
            type: 'operation', workerGeneration: entry.info.workerGeneration, commandId,
            operation: { type: 'shell', operation: { type: 'snapshot' } }
          }, error => {
            if (!error) return;
            const pending = entry.pending.get(commandId);
            entry.pending.delete(commandId);
            pending?.reject(new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The worker stopped before answering the shell snapshot'));
          });
        }),
        new Promise<undefined>(resolve => {
          timer = setTimeout(() => resolve(undefined), this.options.stopTimeoutMs ?? 5_000);
          timer.unref();
        }),
      ]);
      return result?.type === 'shell' && result.result.type === 'snapshot' && result.result.snapshot.running.length === 0;
    } catch { return false; }
    finally { clearTimeout(timer); entry.pending.delete(commandId); }
  }
}
