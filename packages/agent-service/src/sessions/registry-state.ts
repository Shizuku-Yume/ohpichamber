import type { SessionInfo } from '@oh-my-pi/pi-coding-agent/session/session-listing';
import type { z } from 'zod';
import { RuntimeSessionSchema, type ProblemCode, type RuntimeSession } from '@ohpichamber/agent-contract';
import type { WorkerBootstrap, WorkerOperation } from '../protocol.ts';
import type { HostSessionBootstrapSchema } from '../supervisor/host-protocol.ts';
import { ProjectionError, type SessionJournal } from '../projection/journal.ts';
import { InteractionManager, type ApprovalPolicyCommit, type ApprovalPolicyLoad, type PermissionAuthority } from '../interaction/manager.ts';
import { WorkerOperationError, type WorkerRegistry, type WorkerDiagnostic } from '../supervisor/workers.ts';
import type { SessionReferences, SessionReference } from './references.ts';
import type { ChildRecord, Opened } from './subagent-lifecycle.ts';

export type RelocationAdmission = (input: WorkerBootstrap, launch: (bootstrap: WorkerBootstrap) => Promise<RuntimeSession>) => Promise<RuntimeSession>;
export type SessionBootstrap = z.infer<typeof HostSessionBootstrapSchema>;
type NativeCold = { workspace: SessionWorkspaceScope; info: SessionInfo; identity: NativeSessionIdentity };
export interface SessionList { items: RuntimeSession[]; errors: { sessionId: string; code: ProblemCode }[]; }
export type SessionWorkspaceScope = Readonly<{ workspaceId: string; projectId: string; cwd: string; agentDirectory: string; agentDirectoryId?: string }>;
export type SessionWarmingScope = Readonly<{ rootSessionId: string; workspaceId: string }>;
export type PromptOperation = Extract<WorkerOperation, { type: 'prompt' }>;
export interface SessionForkResult { sessionId: string; rootSessionId: string; sessionFile: string; sourceSessionId: string; entryId: string | null; mode: 'selected' | 'full' }
export interface NativeEntryResult { entryId: string }
export interface IdleSessionRestartTarget { rootSessionId: string; workerGeneration: string }
export type IdleSessionRestartOutcome =
  | { rootSessionId: string; previousGeneration: string; outcome: 'restarted'; workerGeneration: string }
  | { rootSessionId: string; previousGeneration: string; outcome: 'failed'; error: { status: number; code: ProblemCode } };
export type Entry =
  | { state: 'unloaded'; reference: SessionReference; runtime: RuntimeSession }
  | { state: 'opening'; input: SessionBootstrap; opened?: Opened }
  | { state: 'live'; input: SessionBootstrap; opened: Opened };

export type NativeSessionIdentity = { rootSessionId: string; parentSessionId?: string };

export class RegistryState {
  readonly interactions: InteractionManager;
  readonly subagents = new Map<string, ChildRecord>();
  readonly subagentLifecycleTails = new Map<string, Promise<void>>();
  readonly openings = new Map<string, Promise<RuntimeSession>>();
  readonly pendingRuns = new Set<string>();
  readonly deleting = new Set<string>();
  readonly controls = new Set<string>();
  readonly nativeCold = new Map<string, NativeCold>();
  closing = false;

  constructor(
    readonly references: SessionReferences,
    readonly entries: Map<string, Entry>,
    readonly workers: WorkerRegistry,
    policyCommit?: ApprovalPolicyCommit,
    readonly policyLoad?: ApprovalPolicyLoad,
    permission?: PermissionAuthority,
    readonly onSessionDeleted?: (sessionIds: readonly string[]) => Promise<void> | void,
    readonly onSessionRekeyed?: (previousSessionId: string, sessionId: string) => Promise<void> | void,
    readonly onDiagnostic?: (entry: WorkerDiagnostic) => void,
  ) {
    this.interactions = new InteractionManager(undefined, policyCommit, permission);
  }

  runtime(sessionId: string): RuntimeSession {
    const child = [...this.subagents.values()].find(record => record.childSessionId === sessionId);
    if (child) {
      this.get(child.rootSessionId);
      const root = this.runtime(child.rootSessionId);
      const runtimeStatus = root.runtimeStatus === 'unavailable' ? 'unavailable'
        : child.status === 'running' && root.activeRunId !== null ? root.runtimeStatus : 'idle';
      const activeRunId = runtimeStatus === 'idle' || runtimeStatus === 'unavailable' ? null : root.activeRunId;
      return RuntimeSessionSchema.parse({ ...root, sessionId: child.childSessionId, rootSessionId: child.rootSessionId, parentSessionId: child.parentSessionId, runtimeStatus, activeRunId });
    }
    const entry = this.get(sessionId);
    if (entry.state === 'unloaded') return structuredClone(entry.runtime);
    if (!entry.opened) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The live session has no opened projection');
    return entry.opened.journal.runtime();
  }

  journal(sessionId: string): SessionJournal {
    const child = [...this.subagents.values()].find(record => record.childSessionId === sessionId);
    const entry = this.get(child?.rootSessionId ?? sessionId);
    if (entry.state === 'unloaded' || !entry.opened) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session is unloaded and has no opened projection');
    return entry.opened.journal;
  }

  assertWritable(sessionId: string): void {
    this.ensureOpen();
    this.references.assertWritable(sessionId);
  }

  assertBootstrapWritable(input: WorkerBootstrap): void {
    this.assertWritable(input.rootSessionId);
  }

  assertControlAvailable(sessionId: string): void {
    if (this.controls.has(sessionId) || this.references.relocation(sessionId)) throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is controlled or relocating');
  }

  warmingScope(sessionId: string): SessionWarmingScope {
    this.ensureOpen();
    const child = [...this.subagents.values()].find(record => record.childSessionId === sessionId);
    const rootSessionId = child?.rootSessionId ?? sessionId;
    if (this.deleting.has(sessionId) || this.deleting.has(rootSessionId)) {
      throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is being deleted');
    }
    this.assertControlAvailable(sessionId);
    if (rootSessionId !== sessionId) this.assertControlAvailable(rootSessionId);
    const entry = this.entries.get(rootSessionId);
    if (entry) {
      this.references.get(rootSessionId);
      const workspaceId = entry.state === 'unloaded' ? entry.reference.workspaceId : entry.input.workspaceId;
      return { rootSessionId, workspaceId };
    }
    const native = this.nativeCold.get(sessionId);
    if (native) {
      return { rootSessionId: native.identity.rootSessionId, workspaceId: native.workspace.workspaceId };
    }
    throw new ProjectionError(404, 'SESSION_NOT_FOUND', 'Session not found');
  }

  openInteractions(sessionId: string, opened: Opened, workspaceId: string): void {
    this.interactions.openSession(sessionId, opened.journal.runtime().epoch, opened.generation, workspaceId,
      async operation => {
        const result = await this.workers.request(sessionId, operation);
        if (operation.type === 'approval.resolve' && result.type !== 'approval.resolve') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested approval.resolve operation.');
        if (operation.type === 'question.resolve' && result.type !== 'question.resolve') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested question.resolve operation.');
      }, input => opened.journal.append([input]));
  }

  get(sessionId: string): Entry {
    this.ensureOpen();
    if (this.deleting.has(sessionId)) throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is being deleted');
    this.assertControlAvailable(sessionId);
    this.references.get(sessionId);
    const entry = this.entries.get(sessionId);
    if (!entry) throw new ProjectionError(404, 'SESSION_NOT_FOUND', 'Session not found');
    return entry;
  }

  ensureOpen(): void {
    if (this.closing) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The session registry is closed');
  }
}
