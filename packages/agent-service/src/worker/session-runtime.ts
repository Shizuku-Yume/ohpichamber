import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { EventBus } from '@oh-my-pi/pi-coding-agent/utils/event-bus';
import {
  TASK_SUBAGENT_LIFECYCLE_CHANNEL, TASK_SUBAGENT_PROGRESS_CHANNEL, TASK_SUBAGENT_EVENT_CHANNEL,
  type SubagentLifecyclePayload,
} from '@oh-my-pi/pi-coding-agent/task';
import type { AgentMessage } from '@oh-my-pi/pi-agent-core';
import type { AgentSession } from '@oh-my-pi/pi-coding-agent/session/agent-session';
import type { AuthStorage } from '@oh-my-pi/pi-coding-agent/session/auth-storage';
import { recordSessionRecap } from '@oh-my-pi/pi-coding-agent/session/session-index';
import { AgentRegistry } from '@oh-my-pi/pi-coding-agent/registry/agent-registry';
import { cfgTasksTodoClearDelay } from '@oh-my-pi/pi-coding-agent/tools/settings';
import { createTodoHudStateData, getTodoHudVisibility, TODO_HUD_STATE_CUSTOM_TYPE } from '@oh-my-pi/pi-coding-agent/tools/todo';
import { isClosedTodo } from '@oh-my-pi/pi-coding-agent/tools/details/todo';
import { RpcBtwController } from '@oh-my-pi/pi-coding-agent/modes/rpc/rpc-btw';
import type { AdvisorNote, Agent, RunOrigin, Subagent } from '@ohpichamber/agent-contract';
import { WorkerLoopController } from './loop.ts';
import { registerPersistedSubagents } from '@oh-my-pi/pi-coding-agent/registry/persisted-agents';
import { SessionObserverRegistry } from '@oh-my-pi/pi-coding-agent/task/session-observer-registry';
import type { ProjectionInput, ProjectionSeed } from '../projection/protocol.ts';
import { ProjectionError } from '../projection/journal.ts';
import {
  forwardSubagentLifecycle, SubagentEventSchema, SubagentLifecyclePayloadSchema, SubagentProjector,
  SubagentProgressSchema, type SubagentEventObservation,
} from './subagent-projection.ts';
import type { WorkerInteraction as NativeInteraction } from './interaction.ts';
import { WorkerModeController } from './mode.ts';
import { WorkerProjection } from './projection.ts';
import type { WorkerCatalogs } from './catalogs.ts';
import type { WorkerMcp } from './mcp.ts';
import type { WorkerShell } from './shell.ts';
import type { WorkerCompletion } from './completion.ts';
import type { HostToolController } from './host-tool.ts';
import { DEFERRED_TITLE_SYSTEM_PROMPT, deferredTitleContext, firstUserMessageText, generateSelectedModelTitle } from './auto-title.ts';
import type { NativePermissionBridge } from './native-permission-bridge.ts';
import { SuggestionDriver } from './suggestion.ts';
import type { PreparedPrompt } from './session-prompts.ts';
import { proposePlan } from './session-plan.ts';

export type NativeAdmission = { skillsAvailable: boolean; profile?: Agent | null };

export class SessionRuntime {
  readonly modeController: WorkerModeController;
  projection: WorkerProjection;
  readonly defaultToolNames: string[];
  readonly defaultMountedNames: string[];
  readonly defaultRegisteredNames: string[];
  readonly queuedContext = new WeakMap<AgentMessage, PreparedPrompt['context']>();
  readonly nativeQueuedPreparation: AgentSession['agent']['prepareQueuedMessages'];
  readonly btw: RpcBtwController;
  binding: Promise<void> = Promise.resolve();
  readonly titleUnsubscribe: () => void;
  pendingTitleInput: string | undefined;
  private titleGeneration: Promise<void> | undefined;
  private titleAbort: AbortController | undefined;
  promptTask: Promise<void> | undefined;
  preparation: Promise<PreparedPrompt> | undefined;
  cancellingRunId: string | undefined;
  closed = false;
  skillsApplying = false;
  failed = false;
  controllingBranch = false;
  compacting = false;
  lastEmittedCompaction: { compactionId: string; completedAt: number } | undefined;
  reviewingPlan = false;
  planRevision = 0;
  planReviewTask: Promise<void> | undefined;
  publishedContinuationPending = false;
  private todoAutoClearTimer: NodeJS.Timeout | undefined;
  private todoAutoClearGeneration = 0;
  private todoAutoClearSnapshotKey: string | undefined;
  private todoAutoClearDelaySeconds: number | undefined;
  readonly liveSubagents = new Map<string, Subagent>();
  readonly suggestionDriver: SuggestionDriver;
  private _draftPresent = false;
  readonly toolCallToSubagentId = new Map<string, string>();
  /** Tool events that arrived before their subagent's first lifecycle/progress frame. */
  private readonly pendingSubagentEvents = new Map<string, SubagentEventObservation[]>();
  readonly subagentProjector: SubagentProjector;
  // Agent Hub reads: the observer registry tracks live sessions for the tree
  // cost rollup, and the persisted roster is only awaited when the UI asks.
  private readonly observers = new SessionObserverRegistry();
  private persistedRoster: Promise<void> | undefined;
  get sessionId(): string { return this._sessionId; }
  get sessionFile(): string { return this._sessionFile; }
  readonly loop: WorkerLoopController;
  advisorActive = false;
  pendingAdvisorNotes: AdvisorNote[] = [];
  readonly activeTanSessions = new Map<string, { session: AgentSession; abort: () => Promise<void>; dispose: () => Promise<void> }>();
  lastSelectedOptions?: { key: string; modelsFileStamp: string; snapshot: AgentSession['modelRegistry']['catalogRevision'] };

  constructor(
    readonly session: AgentSession,
    readonly authStorage: AuthStorage,
    private _sessionFile: string,
    private readonly publish: (inputs: ProjectionInput[]) => void,
    private _sessionId: string,
    readonly cwd: string,
    private readonly onFatal: () => void,
    readonly interaction: NativeInteraction,
    readonly catalogs: WorkerCatalogs,
    readonly mcp: WorkerMcp | undefined,
    readonly shell: WorkerShell,
    readonly completion: WorkerCompletion,
    readonly admission: NativeAdmission,
    private readonly onSubagent: (payload: SubagentLifecyclePayload & { assignment?: string; task?: string }) => void,
    readonly subagentEventBus: EventBus,
    readonly permissionBridge: NativePermissionBridge,
    /** The shared catalog identity; a `/btw` branch rekeys its root in place. */
    private readonly workerIdentity: { rootSessionId: string },
    private readonly sanitizeProviderError: (text: string) => string,
    private readonly agentDirectory: string,
    readonly hostToolsController?: HostToolController,
  ) {
    this.modeController = new WorkerModeController(
      session,
      title => proposePlan(this, title),
      start => this.startWorkerRun('goal', start),
      () => this.publishContinuationPending(),
      mode => this.emit([{ timestamp: Date.now(), event: { type: 'session.updated', mode } }]),
      () => Boolean(this.admission.profile && this.admission.profile.allowedTools !== null && !this.admission.profile.allowedTools.includes('goal')),
    );
    this.subagentProjector = new SubagentProjector(this._sessionId, this.liveSubagents, this.pendingSubagentEvents, this.toolCallToSubagentId, inputs => this.emit(inputs), inputs => this.publish(inputs), payload => this.onSubagent(payload));
    this.projection = new WorkerProjection(session.sessionManager, this._sessionId, [], () => session.getTodoPhases(), sanitizeProviderError);
    this.loop = new WorkerLoopController({
      emit: inputs => this.emit(inputs),
      closed: () => this.closed,
      cwd: () => this.cwd,
      sessionId: () => this.sessionId,
      prompt: text => this.session.prompt(text, { throwOnDrop: true }),
      publishNotice: (notice, timestamp) => { this.emit(this.projection.publishNotice(notice, timestamp)); },
      sanitizeProviderError,
    });
    this.defaultToolNames = session.getActiveToolNames();
    this.defaultMountedNames = session.getMountedToolCommandNames();
    this.defaultRegisteredNames = session.getAllToolNames();
    this.btw = new RpcBtwController(session, frame => {
      if (frame.type === 'btw_delta') this.emit([{ timestamp: Date.now(), transient: true, event: { type: 'btw.delta', recordId: frame.recordId, delta: frame.delta } }]);
      else if (frame.type === 'btw_record') {
        if (frame.record.status !== 'running') {
          const completed = { type: 'btw.completed' as const, recordId: frame.record.id, status: frame.record.status === 'complete' ? 'completed' as const : frame.record.status === 'cancelled' ? 'cancelled' as const : 'failed' as const, text: frame.record.answer };
          this.emit([{ timestamp: frame.record.updatedAt, transient: true, event: frame.record.error === undefined ? completed : { ...completed, error: frame.record.error } }]);
        }
      }
    });
    this.nativeQueuedPreparation = session.agent.prepareQueuedMessages;
    this.titleUnsubscribe = session.sessionManager.onSessionNameChanged(() => {
      const title = session.sessionManager.getSessionName()?.trim();
      if (title) this.emit([{ timestamp: Date.now(), event: { type: 'session.updated', title } }]);
    });
    this.subagentEventBus.on(TASK_SUBAGENT_LIFECYCLE_CHANNEL, data => {
      const parsed = SubagentLifecyclePayloadSchema.safeParse(data);
      if (!parsed.success) return;
      this.onSubagent(forwardSubagentLifecycle(parsed.data, this.subagentProjector.handleSubagentLifecycle(parsed.data)));
    });
    this.subagentEventBus.on(TASK_SUBAGENT_PROGRESS_CHANNEL, data => {
      const parsed = SubagentProgressSchema.safeParse(data);
      if (!parsed.success) return;
      this.subagentProjector.handleSubagentProgress(parsed.data);
    });
    this.subagentEventBus.on(TASK_SUBAGENT_EVENT_CHANNEL, data => {
      const parsed = SubagentEventSchema.safeParse(data);
      if (!parsed.success) return;
      this.subagentProjector.handleSubagentEvent(parsed.data);
    });
    // OMP's own IdleMaintenance owns recaps now: it journals them into
    // `history.db` (`session_recaps`), and the UI reads that journal through
    // the `recaps` route. `isBlocked` keeps a recap from firing while a turn,
    // compaction or session transition is in flight.
    this.observers.subscribeToEventBus(this.subagentEventBus, this.subagentEventBus);
    this.observers.setMainSession(this._sessionFile);
    session.enableIdleMaintenance({
      isBlocked: () => this.idleRecapBlocked(),
      scheduledTurn: () => this.scheduledTurn(),
      onRecap: recap => {
        try { recordSessionRecap(this._sessionId, this.cwd, recap, join(this.agentDirectory, 'history.db')); } catch { /* best-effort recap journal */ }
        // Transient: the recap is a hint about the settled turn, not a durable
        // transcript entry, so it must not become part of the history stream.
        this.emit([{ timestamp: Date.now(), transient: true, event: { type: 'session.recap', recap, createdAt: Date.now() } }]);
      },
    });
    this.suggestionDriver = new SuggestionDriver({
      session,
      emit: events => this.emit(events),
      hasDraft: () => this.hasDraft(),
      isAborted: () => Boolean(this.cancellingRunId),
    });
    // Subagents restored from persisted transcripts become `parked` refs, so a
    // UI reload still sees the swarm the previous worker built.
    this.persistedRoster = registerPersistedSubagents(AgentRegistry.global(), this._sessionFile).catch(() => undefined);
    session.agent.prepareQueuedMessages = async (messages, signal, ...rest) => {
      const nativePreparation = await this.nativeQueuedPreparation?.(messages, signal, ...(rest as [never]));
      return {
        commit: () => {
          const nativeContext = nativePreparation?.commit();
          if (nativePreparation && nativeContext === undefined) return undefined;
          // Queued turns do not drain the SDK's direct-prompt nextTurn buffer.
          // Native preparation commits these companions with the same user delivery.
          const context: AgentMessage[] = [];
          for (const message of messages) {
            const captured = this.queuedContext.get(message);
            if (captured) context.push(...captured);
          }
          if (nativeContext) context.push(...nativeContext);
          return context;
        },
      };
    };
  }

  adoptBtwBranch(sessionFile?: string | null): string {
    if (sessionFile) this._sessionFile = sessionFile;
    const newSessionId = this.session.sessionManager.getSessionId();
    this._sessionId = newSessionId;
    // The native branch rekeys the root this worker serves. Shell jobs, the
    // Host tool scope, the MCP/skill catalog owner and the parent id of any
    // subagent all name that root, so they move with it; a stale id makes
    // the Host's root check refuse those reads with 503.
    this.shell.rekey(newSessionId);
    this.hostToolsController?.rekey(newSessionId);
    this.mcp?.rekey(newSessionId);
    this.workerIdentity.rootSessionId = newSessionId;
    this.projection = new WorkerProjection(this.session.sessionManager, newSessionId, [], () => this.session.getTodoPhases(), this.sanitizeProviderError);
    this.projection.resetSelection();
    this.syncTodoAutoClear();
    return newSessionId;
  }

  seed(): ProjectionSeed {
    const seed = this.projection.seed();
    return this.loop.active ? { ...seed, loop: this.loop.state()! } : seed;
  }
  get continuationPending(): boolean { return this.modeController.goal.continuationPending; }
  mode() { return this.modeController.mode(); }

  publishContinuationPending(): void {
    const pending = this.continuationPending;
    if (pending === this.publishedContinuationPending) return;
    this.publishedContinuationPending = pending;
    this.emit([{ timestamp: Date.now(), event: { type: 'session.updated', continuationPending: pending } }]);
  }

  emit(inputs: ProjectionInput[]): void { if (!this.closed && inputs.length !== 0) this.publish(inputs); }

  fail(cause?: unknown): void {
    if (this.failed) return;
    this.failed = true;
    try {
      const detail = cause instanceof Error ? cause.name : 'unknown';
      process.stderr.write(`${JSON.stringify({ type: 'ohpichamber.diagnostic', level: 'error', code: 'WORKER_SESSION_FAILED', detail })}\n`);
    } catch { /* diagnostics never affect lifecycle */ }
    try { this.emit(this.projection.failRun('Session projection failed', Date.now())); }
    finally { this.onFatal(); }
  }

  bind(): Promise<void> {
    this.binding = this.binding.then(async () => {
      await this.session.settleInFlightMessagePersistence();
      this.projection.bindPending();
      await this.session.sessionManager.flush();
    });
    return this.binding;
  }

  cancelTodoAutoClearTimer(): void {
    this.todoAutoClearGeneration++;
    this.todoAutoClearSnapshotKey = undefined;
    this.todoAutoClearDelaySeconds = undefined;
    if (this.todoAutoClearTimer) {
      clearTimeout(this.todoAutoClearTimer);
      this.todoAutoClearTimer = undefined;
    }
  }

  syncTodoAutoClear(): void {
    if (this.closed || this.failed) {
      this.cancelTodoAutoClearTimer();
      return;
    }
    const phases = this.session.getTodoPhases();
    const branch = this.session.sessionManager.getBranch();
    if (phases.length === 0 || getTodoHudVisibility(branch, phases) === 'dismissed') {
      this.cancelTodoAutoClearTimer();
      return;
    }
    const tasks = phases.flatMap(phase => phase.tasks);
    if (tasks.length === 0 || tasks.some(task => !isClosedTodo(task))) {
      this.cancelTodoAutoClearTimer();
      return;
    }
    const delaySeconds = cfgTasksTodoClearDelay.get(this.session.settings);
    if (typeof delaySeconds !== 'number' || !Number.isFinite(delaySeconds) || delaySeconds < 0) {
      this.cancelTodoAutoClearTimer();
      return;
    }
    const snapshotKey = JSON.stringify(phases);
    if (
      this.todoAutoClearTimer !== undefined &&
      this.todoAutoClearSnapshotKey === snapshotKey &&
      this.todoAutoClearDelaySeconds === delaySeconds
    ) {
      return;
    }
    this.cancelTodoAutoClearTimer();
    this.todoAutoClearSnapshotKey = snapshotKey;
    this.todoAutoClearDelaySeconds = delaySeconds;
    const generation = this.todoAutoClearGeneration;
    const sessionId = this.session.sessionManager.getSessionId();
    const sessionFile = this.session.sessionManager.getSessionFile();
    const isCurrent = (): boolean =>
      !this.closed &&
      !this.failed &&
      !this.controllingBranch &&
      generation === this.todoAutoClearGeneration &&
      this.session.sessionManager.getSessionId() === sessionId &&
      this.session.sessionManager.getSessionFile() === sessionFile &&
      JSON.stringify(this.session.getTodoPhases()) === snapshotKey;
    const persistAndHide = async (): Promise<void> => {
      this.todoAutoClearTimer = undefined;
      this.todoAutoClearSnapshotKey = undefined;
      this.todoAutoClearDelaySeconds = undefined;
      await this.session.settleInFlightMessagePersistence();
      await this.binding;
      if (!isCurrent()) return;
      const data = createTodoHudStateData(this.session.sessionManager.getBranch(), this.session.getTodoPhases(), 'dismissed');
      if (!data) return;
      this.session.sessionManager.appendCustomEntry(TODO_HUD_STATE_CUSTOM_TYPE, data);
      await this.session.sessionManager.flush();
      if (!isCurrent()) return;
      const todoUpdate = this.projection.syncTodosIfChanged(Date.now());
      if (todoUpdate) this.emit([todoUpdate]);
    };
    this.todoAutoClearTimer = setTimeout(() => {
      void persistAndHide().catch(() => {
        // Best-effort HUD auto-clear persistence; leave todos intact if persistence fails.
      });
    }, delaySeconds * 1000);
    this.todoAutoClearTimer.unref?.();
  }
  /**
   * A recap is only meaningful for a settled session: a pending turn, an
   * active loop iteration or a transition would describe work still in motion.
   */
  private idleRecapBlocked(): boolean {
    // No turn reference here: `promptTask` stays assigned after a turn completes
    // (hosts await it as the settled handle), so it would block every recap.
    return this.closed || this.failed || this.compacting || this.controllingBranch
      || this.planReviewTask !== undefined;
  }

  /** A loop with turns left keeps IdleMaintenance waiting rather than recapping a partial run. */
  private scheduledTurn(): boolean {
    return this.loop.active || this.publishedContinuationPending;
  }

  startWorkerRun(origin: Exclude<RunOrigin, 'host'>, start: () => Promise<boolean>): Promise<boolean> {
    if (this.closed || this.failed) throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Worker session is unavailable');
    if (this.controllingBranch) throw new ProjectionError(409, 'COMMAND_IN_FLIGHT', 'Native branch selection is in progress');
    if (this.preparation || this.projection.activeRun()) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
    const runId = randomUUID();
    this.emit(this.projection.beginRun(runId, Date.now(), [], origin));
    this.publishContinuationPending();
    const task = (async () => {
      try {
        await this.stopAutoTitle();
        this.suggestionDriver.cancel();
        await this.session.sessionManager.flush();
        const dispatched = await start();
        if (dispatched) await this.session.waitForRunEnd();
        await this.bind();
        await this.modeController.settleTransition();
        if (!dispatched && this.projection.activeRun()?.runId === runId) {
          this.emit(this.projection.completeRun(Date.now()));
          await this.session.sessionManager.flush();
        }
        return dispatched;
      } catch (error) {
        if (this.projection.activeRun()?.runId === runId) {
          this.emit(this.cancellingRunId === runId
            ? this.projection.cancelRun(Date.now(), runId) : this.projection.failRun('Agent execution failed', Date.now()));
        }
        throw error;
      }
    })();
    this.promptTask = task.then(() => { }, () => { });
    return task;
  }

  /** Stop an in-flight background title before a user turn or disposal touches provider settings. */
  async stopAutoTitle(): Promise<void> {
    this.titleAbort?.abort();
    const generation = this.titleGeneration;
    if (generation) await generation;
  }

  /** Start one best-effort title attempt once the session is idle and still unnamed. */
  scheduleAutoTitle(): void {
    if (this.closed || this.failed || process.env.PI_NO_TITLE || this.titleGeneration || this.session.isRunActive || this.projection.activeRun() || this.cancellingRunId || this.session.sessionManager.getSessionName()) return;
    const turns = this.projection.seed().turns;
    if (!turns.some(turn => turn.status === 'completed')) return;
    const text = this.pendingTitleInput || firstUserMessageText(this.session.agent.state.messages);
    const context = deferredTitleContext({
      messages: this.session.agent.state.messages,
      sessionName: this.session.sessionManager.getSessionName(),
    });
    if (!text && !context) return;
    const controller = new AbortController();
    const generation = (async () => {
      try {
        const model = this.session.model;
        if (!model) return;
        const title = text ? await this.generateTitleFrom(text, controller) : null;
        if (controller.signal.aborted || this.closed || this.session.sessionManager.getSessionName()) return;
        if (title) {
          await this.session.sessionManager.setSessionName(title, 'auto');
          await this.session.sessionManager.flush();
          this.pendingTitleInput = undefined;
          return;
        }
        if (!context) return;
        const retitled = await this.generateTitleFrom(context, controller, DEFERRED_TITLE_SYSTEM_PROMPT);
        if (!retitled || controller.signal.aborted || this.closed || this.session.sessionManager.getSessionName()) return;
        await this.session.sessionManager.setSessionName(retitled, 'auto');
        await this.session.sessionManager.flush();
        this.pendingTitleInput = undefined;
      } catch {
        // A refused or unavailable title provider leaves the session untitled; it never fails the user run.
      }
    })();
    this.titleAbort = controller;
    this.titleGeneration = generation;
    void generation.finally(() => {
      if (this.titleGeneration === generation) this.titleGeneration = undefined;
      if (this.titleAbort === controller) this.titleAbort = undefined;
    });
  }

  private async generateTitleFrom(source: string, controller: AbortController, customSystemPrompt?: string): Promise<string | null> {
    return generateSelectedModelTitle({
      session: this.session,
      settings: this.session.settings,
      firstMessage: source,
      signal: controller.signal,
      customSystemPrompt,
    });
  }

  hasDraft(): boolean {
    return this._draftPresent;
  }

  setDraft(present: boolean): void {
    this._draftPresent = present;
  }
}
