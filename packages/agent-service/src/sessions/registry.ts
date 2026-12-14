import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import {
  ApprovalReplySchema, QuestionReplySchema, RuntimeSessionSchema, SubagentSchema, type ApprovalReply,
  type HistoryPageRequest, type PromptReceipt, type QuestionReply, type RuntimeSession,
  type SessionBranchRequest, type SessionRecapEntry, type SessionToolsCatalog, type Subagent,
  type SubagentTranscriptResponse, type SubagentTreeCostResponse, type UsageQueryResult,
} from '@ohpichamber/agent-contract';
import type {
  WorkerBootstrapSchema, UsageSessionReference, WorkerBootstrap, WorkerInteraction, WorkerOperation,
} from '../protocol.ts';
import type { HostSessionRelocationFinalizeSchema, HostSessionRelocationPrepare } from '../supervisor/host-protocol.ts';
import type { ProjectionInput, ProjectionSeed } from '../projection/protocol.ts';
import { SessionJournal } from '../projection/journal.ts';
import type { ApprovalPolicyCommit, ApprovalPolicyLoad, PermissionAuthority } from '../interaction/manager.ts';
import { WorkerOperationError, type WorkerRegistry, type WorkerDiagnostic } from '../supervisor/workers.ts';
import { watchCallerStop } from '../supervisor/stop-escalation.ts';
import { SessionReferences } from './references.ts';
import {
  hasRunningSubagent, queueSubagentLifecycle, settleSubagentsForExit, subagentKey, type SubagentLifecycleInput,
} from './subagent-lifecycle.ts';
import {
  type RelocationAdmission, type SessionBootstrap, type SessionList, type SessionWorkspaceScope,
  type SessionWarmingScope, type PromptOperation, type SessionForkResult, type NativeEntryResult,
  type IdleSessionRestartTarget, type IdleSessionRestartOutcome, type Entry, RegistryState,
} from './registry-state.ts';
import { listSessions, renameSession, usageSessionFiles, usageReferences } from './registry-native.ts';
import {
  openSession, createInitialSession, openWorker, reopenSession, liveReopenRuntime, restartSession,
  restartIdleSessions, forkSession, resolveNativeEntry,
} from './registry-opening.ts';
import { sessionSnapshot, listRecaps, sessionHistory, turnDiff } from './registry-history.ts';
import { promptSession, streamingPrompt, promptReceipt } from './registry-prompts.ts';
import {
  setMode, sessionGoal, branchSession, abortRun, compactSession, abortCompaction, sessionCommand, btwAsk,
  btwCancel, btwBranch, stopLoop,
} from './registry-controls.ts';
import { sessionRelocation, prepareRelocation, finalizeRelocation } from './registry-relocation.ts';
import { deleteWorktreeArchiveFamily, retireWorktreeArchiveDelete, deleteSession } from './registry-deletion.ts';

export type {
  Entry, IdleSessionRestartOutcome, IdleSessionRestartTarget, NativeEntryResult, SessionForkResult,
  SessionList, SessionWarmingScope, SessionWorkspaceScope,
} from './registry-state.ts';

export class SessionRegistry {
  private readonly references: SessionReferences;
  private readonly entries = new Map<string, Entry>();
  private readonly state: RegistryState;

  constructor(
    stateDirectory: string,
    workers: WorkerRegistry,
    policyCommit?: ApprovalPolicyCommit,
    policyLoad?: ApprovalPolicyLoad,
    permission?: PermissionAuthority,
    onSessionDeleted?: (sessionIds: readonly string[]) => Promise<void> | void,
    /** Move the owners that live outside the registry (catalog, warming) after a native session rekey. */
    onSessionRekeyed?: (previousSessionId: string, sessionId: string) => Promise<void> | void,
    onDiagnostic?: (entry: WorkerDiagnostic) => void,
  ) {
    this.references = new SessionReferences(stateDirectory);
    this.state = new RegistryState(
      this.references, this.entries, workers, policyCommit, policyLoad, permission, onSessionDeleted, onSessionRekeyed, onDiagnostic,
    );
  }

  async initialize(): Promise<void> {
    await this.references.initialize();
    for (const reference of this.references.list().items) {
      const runtime = RuntimeSessionSchema.parse({
        sessionId: reference.rootSessionId, rootSessionId: reference.rootSessionId,
        projectId: reference.projectId, workspaceId: reference.workspaceId, displayPath: reference.displayPath,
        createdAt: reference.createdAt, updatedAt: reference.updatedAt,
        epoch: randomUUID(), headSequence: '0', runtimeStatus: 'unavailable', activeRunId: null, mode: { kind: 'main' },
      });
      if (reference.parentSessionId) runtime.parentSessionId = reference.parentSessionId;
      this.entries.set(reference.rootSessionId, { state: 'unloaded', reference, runtime });
      const children = this.references.listSubagents(reference.rootSessionId);
      let settledAny = false;
      const now = Date.now();
      const settledChildren = children.map(child => {
        if (child.status !== 'running' && child.status !== 'idle') return child;
        settledAny = true;
        const createdAt = child.createdAt ?? now;
        const updatedAt = Math.max(createdAt, now);
        const durationMs = child.durationMs ?? Math.max(0, updatedAt - createdAt);
        return { ...child, status: 'cancelled' as const, createdAt, updatedAt, durationMs };
      });
      if (settledAny) {
        await this.references.replaceSubagents(reference.rootSessionId, settledChildren);
      }
      for (const child of settledChildren) this.state.subagents.set(subagentKey(child.rootSessionId, child.subagentId), child);
    }
  }

  open(input: SessionBootstrap, replace = false, forkOf?: string, forkTicketId?: string, expectReference = false): Promise<RuntimeSession> {
    return openSession(this.state, input, replace, forkOf, forkTicketId, expectReference);
  }

  openingPromise(rootSessionId: string): Promise<RuntimeSession> | undefined {
    return this.state.openings.get(rootSessionId);
  }

  createInitialSession(input: SessionBootstrap, openPromise: () => Promise<RuntimeSession>): Promise<RuntimeSession> {
    return createInitialSession(this.state, input, openPromise);
  }

  openWorker(input: SessionBootstrap): Promise<RuntimeSession> {
    return openWorker(this.state, input);
  }

  reopen(input: SessionBootstrap): Promise<RuntimeSession> {
    return reopenSession(this.state, input);
  }

  liveReopenRuntime(input: SessionBootstrap): Promise<RuntimeSession | undefined> {
    return liveReopenRuntime(this.state, input);
  }

  restart(input: z.infer<typeof WorkerBootstrapSchema>): Promise<boolean> {
    return restartSession(this.state, input);
  }

  restartIdleSessions(targets: IdleSessionRestartTarget[], admit: RelocationAdmission): Promise<IdleSessionRestartOutcome[]> {
    return restartIdleSessions(this.state, targets, admit);
  }

  runtime(sessionId: string): RuntimeSession {
    return this.state.runtime(sessionId);
  }

  list(workspace: SessionWorkspaceScope): Promise<SessionList> {
    return listSessions(this.state, workspace);
  }

  rename(sessionId: string, workspace: SessionWorkspaceScope, title: string): Promise<RuntimeSession> {
    return renameSession(this.state, sessionId, workspace, title);
  }

  usageSessionFiles(authorized: readonly { workspaceId: string; projectId: string }[], query: UsageQueryResult): { file: string; sessionId: string; role: 'root' | 'subagent' }[] {
    return usageSessionFiles(this.state, authorized, query);
  }

  usageReferences(authorized: readonly { workspaceId: string; projectId: string }[], query: UsageQueryResult): UsageSessionReference[] {
    return usageReferences(this.state, authorized, query);
  }

  async onSubagent(rootSessionId: string, generation: string, input: SubagentLifecycleInput): Promise<void> {
    if (this.state.deleting.has(rootSessionId) || this.state.controls.has(rootSessionId)) return;
    return queueSubagentLifecycle(this.subagentDeps(), rootSessionId, generation, input);
  }

  private subagentDeps() {
    return {
      entries: this.entries, subagents: this.state.subagents, tails: this.state.subagentLifecycleTails,
      references: this.references, isClosing: () => this.state.closing,
    };
  }

  listSubagents(sessionId: string): Subagent[] {
    const root = this.entries.has(sessionId) ? sessionId : [...this.state.subagents.values()].find(record => record.childSessionId === sessionId)?.rootSessionId;
    // A listed native session has no live worker and no persisted child index yet.
    if (!root && this.state.nativeCold.has(sessionId)) return [];
    if (!root) throw new WorkerOperationError(404, 'SESSION_NOT_FOUND', 'The session has no listed root');
    this.state.get(root);
    return [...this.state.subagents.values()].filter(record => record.rootSessionId === root && record.parentSessionId === sessionId).map(({ rootSessionId: _root, workspaceId: _workspace, projectId: _project, sessionFile: _file, ...publicRecord }) => SubagentSchema.parse(publicRecord));
  }

  journal(sessionId: string): SessionJournal {
    return this.state.journal(sessionId);
  }

  assertWritable(sessionId: string): void {
    return this.state.assertWritable(sessionId);
  }

  assertBootstrapWritable(input: WorkerBootstrap): void {
    return this.state.assertBootstrapWritable(input);
  }

  snapshot(sessionId: string) {
    return sessionSnapshot(this.state, sessionId);
  }

  deleteWorktreeArchiveFamily(sessionId: string, expected: { operationId: string; projectId: string; workspaceId: string; agentDirectoryId: string; sessionIds: string[] }) {
    return deleteWorktreeArchiveFamily(this.state, sessionId, expected);
  }

  retireWorktreeArchiveDelete(sessionId: string, expected: { operationId: string; projectId: string; workspaceId: string; agentDirectoryId: string; sessionIds: string[] }): Promise<void> {
    return retireWorktreeArchiveDelete(this.state, sessionId, expected);
  }

  prompt(sessionId: string, operation: PromptOperation) {
    return promptSession(this.state, sessionId, operation);
  }

  fork(sessionId: string, entryId: string | null, mode: 'selected' | 'full', forkTicketId?: string): Promise<SessionForkResult> {
    return forkSession(this.state, sessionId, entryId, mode, forkTicketId);
  }

  resolveNativeEntry(sessionId: string, messageId: string): Promise<NativeEntryResult> {
    return resolveNativeEntry(this.state, sessionId, messageId);
  }

  streamingPrompt(sessionId: string, operation: Extract<WorkerOperation, { type: 'steer' | 'follow-up' }>) {
    return streamingPrompt(this.state, sessionId, operation);
  }

  promptReceipt(sessionId: string, correlationId: string): PromptReceipt | null {
    return promptReceipt(this.state, sessionId, correlationId);
  }

  setMode(sessionId: string, mode: 'main' | 'plan' | 'vibe') {
    return setMode(this.state, sessionId, mode);
  }

  goal(sessionId: string, operation: Extract<WorkerOperation, { type: 'goal' }>) {
    return sessionGoal(this.state, sessionId, operation);
  }

  branch(sessionId: string, input: SessionBranchRequest) {
    return branchSession(this.state, sessionId, input);
  }

  relocation(sessionId: string) {
    return sessionRelocation(this.state, sessionId);
  }

  prepareRelocation(sessionId: string, input: HostSessionRelocationPrepare, admit: RelocationAdmission) {
    return prepareRelocation(this.state, sessionId, input, admit);
  }

  finalizeRelocation(sessionId: string, input: z.infer<typeof HostSessionRelocationFinalizeSchema>, admit: RelocationAdmission) {
    return finalizeRelocation(this.state, sessionId, input, admit);
  }

  abort(sessionId: string, runId: string) {
    return abortRun(this.state, sessionId, runId);
  }

  compact(sessionId: string, instructions?: string) {
    return compactSession(this.state, sessionId, instructions);
  }

  abortCompaction(sessionId: string) {
    return abortCompaction(this.state, sessionId);
  }

  command(sessionId: string, text: string) {
    return sessionCommand(this.state, sessionId, text);
  }

  btwAsk(sessionId: string, question: string, recordId?: string) {
    return btwAsk(this.state, sessionId, question, recordId);
  }

  btwCancel(sessionId: string, recordId?: string) {
    return btwCancel(this.state, sessionId, recordId);
  }

  btwBranch(sessionId: string, recordId: string) {
    return btwBranch(this.state, sessionId, recordId);
  }

  async steerSubagent(sessionId: string, subagentId: string, message: string) {
    this.state.ensureOpen(); this.state.assertWritable(sessionId);
    const subagent = [...this.state.subagents.values()].find(record => record.subagentId === subagentId && (record.rootSessionId === sessionId || record.parentSessionId === sessionId || record.childSessionId === sessionId));
    if (subagent && subagent.rootSessionId !== sessionId && subagent.parentSessionId !== sessionId) {
      throw new WorkerOperationError(404, 'SESSION_NOT_FOUND', 'The subagent belongs to a different session');
    }
    const result = await this.state.workers.request(sessionId, { type: 'subagent.steer', subagentId, message });
    if (result.type !== 'subagent.steer') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested subagent.steer operation.');
    return result;
  }
  async cancelSubagent(sessionId: string, subagentId: string) {
    this.state.ensureOpen(); this.state.assertWritable(sessionId);
    const subagent = [...this.state.subagents.values()].find(record => record.subagentId === subagentId && (record.rootSessionId === sessionId || record.parentSessionId === sessionId || record.childSessionId === sessionId));
    if (subagent && subagent.rootSessionId !== sessionId && subagent.parentSessionId !== sessionId) {
      return { type: 'subagent.cancel' as const, subagentId, cancelled: false };
    }
    const result = await this.state.workers.request(sessionId, { type: 'subagent.cancel', subagentId });
    if (result.type !== 'subagent.cancel') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested subagent.cancel operation.');
    return result;
  }
  /**
   * Agent Hub reads. All four go through the owning session's worker, so the
   * answer is scoped to that worker's artifact tree rather than the
   * process-global agent registry.
   */
  private persistedHubSubagents(sessionId: string): Subagent[] {
    const root = this.entries.has(sessionId) ? sessionId : [...this.state.subagents.values()].find(record => record.childSessionId === sessionId)?.rootSessionId;
    return [...this.state.subagents.values()]
      .filter(record => record.rootSessionId === root && record.parentSessionId === sessionId)
      .map(({ rootSessionId: _root, workspaceId: _workspace, projectId: _project, sessionFile: _file, ...publicRecord }) => {
        if (publicRecord.status !== 'running' && publicRecord.status !== 'idle') {
          return SubagentSchema.parse(publicRecord);
        }
        const now = Date.now();
        const createdAt = publicRecord.createdAt ?? now;
        const updatedAt = publicRecord.updatedAt !== undefined ? Math.max(createdAt, publicRecord.updatedAt) : now;
        const durationMs = publicRecord.durationMs ?? Math.max(0, updatedAt - createdAt);
        return SubagentSchema.parse({ ...publicRecord, status: 'cancelled' as const, createdAt, updatedAt, durationMs });
      });
  }
  async listHubSubagents(sessionId: string): Promise<Subagent[]> {
    this.state.ensureOpen(); this.state.get(sessionId);
    const persisted = this.persistedHubSubagents(sessionId);
    try {
      const result = await this.state.workers.request(sessionId, { type: 'subagents.list' }, undefined, 10_000);
      if (result.type !== 'subagents.list') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested subagents.list operation.');
      // Re-attached workers start with an empty AgentRegistry; merge the
      // persisted roster underneath disk-revived entries (`live.persisted === true`)
      // so pre-restart settled rows stay visible and keep their metadata, while
      // fresh live runs never inherit stale metrics or childSessionId.
      const merged = new Map<string, Subagent>(persisted.map(item => [item.subagentId, item]));
      for (const live of result.subagents) {
        const prior = merged.get(live.subagentId);
        if (prior !== undefined && live.persisted === true) {
          const keepPriorStatus = prior.status === 'completed' || prior.status === 'failed' || prior.status === 'cancelled';
          merged.set(live.subagentId, SubagentSchema.parse({
            ...prior,
            ...live,
            status: keepPriorStatus ? prior.status : live.status,
            childSessionId: live.childSessionId ?? prior.childSessionId,
            name: live.name ?? prior.name,
            role: prior.role || live.role,
            solutionSpace: live.solutionSpace ?? prior.solutionSpace,
            description: live.description ?? prior.description,
            toolCallId: live.toolCallId ?? prior.toolCallId,
            activeToolCallId: live.activeToolCallId ?? prior.activeToolCallId,
          }));
        } else {
          merged.set(live.subagentId, live);
        }
      }
      return [...merged.values()];
    } catch (error) {
      if (!(error instanceof WorkerOperationError) || (error.status !== 503 && error.status !== 409)) throw error;
      return persisted;
    }
  }
  async subagentTranscript(sessionId: string, subagentId: string): Promise<SubagentTranscriptResponse> {
    this.state.ensureOpen(); this.state.get(sessionId);
    const result = await this.state.workers.request(sessionId, { type: 'subagents.transcript', subagentId });
    if (result.type !== 'subagents.transcript') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested subagents.transcript operation.');
    return result.transcript;
  }
  async subagentTreeCost(sessionId: string): Promise<SubagentTreeCostResponse> {
    this.state.ensureOpen(); this.state.get(sessionId);
    const result = await this.state.workers.request(sessionId, { type: 'subagents.tree-cost' });
    if (result.type !== 'subagents.tree-cost') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested subagents.tree-cost operation.');
    return result.cost;
  }
  async tools(sessionId: string): Promise<SessionToolsCatalog> {
    this.state.ensureOpen();
    this.state.get(sessionId);
    const result = await this.state.workers.request(sessionId, { type: 'tools.catalog' });
    if (result.type !== 'tools.catalog') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested tools.catalog operation.');
    return result.catalog;
  }
  async reviveSubagent(sessionId: string, subagentId: string, message?: string) {
    this.state.ensureOpen(); this.state.assertWritable(sessionId);
    const result = await this.state.workers.request(sessionId, message === undefined
      ? { type: 'subagent.revive', subagentId }
      : { type: 'subagent.revive', subagentId, message });
    if (result.type !== 'subagent.revive') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested subagent.revive operation.');
    return result;
  }
  listRecaps(sessionId: string): Promise<SessionRecapEntry[]> {
    return listRecaps(this.state, sessionId);
  }

  stopLoop(sessionId: string) {
    return stopLoop(this.state, sessionId);
  }

  history(request: HistoryPageRequest) {
    return sessionHistory(this.state, request);
  }

  turnDiff(sessionId: string, turnId: string) {
    return turnDiff(this.state, sessionId, turnId);
  }

  /**
   * True when stopping this root's worker loses no turn, pending request,
   * subagent write or in-flight session operation. The WorkerRegistry owns the
   * process-level checks; this half owns session state.
   */
  isIdleForEviction(sessionId: string): boolean {
    if (this.state.closing || this.state.deleting.has(sessionId) || this.state.openings.has(sessionId)
      || this.state.controls.has(sessionId) || this.state.pendingRuns.has(sessionId)
      || this.state.subagentLifecycleTails.has(sessionId)
      || hasRunningSubagent(this.state.subagents, sessionId)) return false;
    const entry = this.entries.get(sessionId);
    if (!entry || entry.state === 'unloaded') return true;
    if (entry.state === 'opening') return false;
    const runtime = entry.opened.journal.runtime();
    if (runtime.runtimeStatus !== 'idle' || runtime.activeRunId !== null) return false;
    // A pending goal continuation is a run the worker owes itself: evicting
    // the process cancels work the user never asked to stop. The mode alone
    // is not an obligation — a paused or completed goal holds no wake.
    if (runtime.continuationPending === true) return false;
    return this.state.interactions.approvals(sessionId).length === 0 && this.state.interactions.questions(sessionId).length === 0;
  }

  warmingScope(sessionId: string): SessionWarmingScope {
    return this.state.warmingScope(sessionId);
  }

  approvals(sessionId: string) { this.state.get(sessionId); return this.state.interactions.approvals(sessionId); }

  questions(sessionId: string) { this.state.get(sessionId); return this.state.interactions.questions(sessionId); }

  /** The Host says a mode changed (one session's, or the default with no `sessionId`); pending execution approvals are reconsidered. */
  reconsiderPermissions(sessionId?: string): void {
    this.state.interactions.reconsiderPending(sessionId);
  }

  async resolveApproval(sessionId: string, approvalId: string, input: ApprovalReply) {
    this.state.assertWritable(sessionId);
    this.state.get(sessionId);
    return this.state.interactions.resolveApproval(sessionId, approvalId, ApprovalReplySchema.parse(input));
  }

  async resolveQuestion(sessionId: string, questionId: string, input: QuestionReply) {
    this.state.assertWritable(sessionId);
    this.state.get(sessionId);
    return this.state.interactions.resolveQuestion(sessionId, questionId, QuestionReplySchema.parse(input));
  }

  delete(sessionId: string) {
    return deleteSession(this.state, sessionId);
  }

  onOpened(sessionId: string, generation: string, sessionFile: string, seed: ProjectionSeed): void {
    const entry = this.entries.get(sessionId);
    if (entry?.state !== 'opening') return;
    const journal = entry.opened?.journal;
    if (entry.opened) this.state.interactions.invalidate(sessionId, entry.opened.generation);
    if (journal) {
      if (entry.opened?.generation === '') journal.replaceInitialSeed(seed);
      else journal.replace(seed);
    }
    const opened = {
      generation, sessionFile, journal: journal ?? new SessionJournal({
        sessionId, rootSessionId: sessionId, projectId: entry.input.projectId,
        workspaceId: entry.input.workspaceId, displayPath: entry.input.displayPath,
        parentSessionId: entry.input.parentSessionId,
      }, seed)
    };
    entry.opened = opened;
    this.state.openInteractions(sessionId, opened, entry.input.workspaceId);
  }

  onEvents(sessionId: string, generation: string, inputs: ProjectionInput[]): void {
    if (this.state.closing) return;
    const entry = this.entries.get(sessionId);
    if (entry?.state === 'unloaded' || entry?.opened?.generation !== generation) return;
    try {
      if (inputs.some(input => input.event.type === 'run.failed' || input.event.type === 'run.cancelled')) this.state.interactions.invalidate(sessionId, generation);
      entry.opened.journal.append(inputs);
    }
    catch (error) {
      entry.opened.journal.unavailable();
      watchCallerStop(this.state.workers.stop(sessionId), this.state.onDiagnostic, sessionId, generation, 'a session projection failure', error);
    }
  }
  onInteraction(sessionId: string, generation: string, interaction: WorkerInteraction): void {
    if (this.state.closing) return;
    const entry = this.entries.get(sessionId);
    if (entry?.state === 'unloaded' || entry?.opened?.generation !== generation) return;
    try { this.state.interactions.onRequest(sessionId, generation, interaction); }
    catch (error) {
      this.state.interactions.invalidate(sessionId, generation);
      entry.opened.journal.unavailable();
      watchCallerStop(this.state.workers.stop(sessionId), this.state.onDiagnostic, sessionId, generation, 'a session projection failure', error);
    }
  }

  onExit(sessionId: string, generation: string): void {
    if (this.state.closing) return;
    this.state.interactions.invalidate(sessionId, generation);
    const entry = this.entries.get(sessionId);
    if (entry?.state === 'unloaded' || entry?.opened?.generation !== generation) return;
    settleSubagentsForExit(this.subagentDeps(), sessionId, entry.opened);
    entry.opened.journal.unavailable();
  }
  /** A catalog registration that failed after admission ends the runtime with its cause, so the active run reports it. */
  registrationFailed(sessionId: string, generation: string, cause: string): void {
    if (this.state.closing) return;
    const entry = this.entries.get(sessionId);
    if (entry?.state === 'unloaded' || entry?.opened?.generation !== generation) return;
    entry.opened.journal.unavailable(cause);
  }

  async close(): Promise<void> {
    this.state.closing = true;
    for (const entry of this.entries.values()) if (entry.state !== 'unloaded') {
      this.state.interactions.closeSession(entry.input.rootSessionId);
      entry.opened?.journal.close();
    }
    await Promise.allSettled(this.state.openings.values());
    await this.state.workers.close();
    await this.references.close();
  }
}
