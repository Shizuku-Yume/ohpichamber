import type { ChildProcess } from 'node:child_process';
import type { CompletionWorkerBootstrap, WorkerBootstrap, WorkerInfo, WorkerOperation, WorkerOperationResult, WorkerInteraction } from '../protocol.ts';
import type { ProjectionSeed, ProjectionInput } from '../projection/protocol.ts';
import type { HostActionRequest, HostActionResult } from './host-protocol.ts';
import type { JsonObject, ProblemCode } from '@ohpichamber/agent-contract';

/** `message` is the cause a reader sees in the problem response; it is required
 * and never a placeholder. Argument order matches `ProjectionError`. */
export class WorkerOperationError extends Error {
  constructor(readonly status: number, readonly code: ProblemCode, message: string, readonly details?: JsonObject) { super(message); }
}

interface WorkerLifecycleCallbacks {
  onOpened?: (rootSessionId: string, generation: string, sessionFile: string, seed: ProjectionSeed) => void;
  onEvents?: (rootSessionId: string, generation: string, inputs: ProjectionInput[]) => void;
  onInteraction?: (rootSessionId: string, generation: string, interaction: WorkerInteraction) => void;
  onSubagent?: (rootSessionId: string, generation: string, subagent: { subagentId: string; toolCallId?: string; status: 'started' | 'completed' | 'failed' | 'aborted'; role: string; description?: string; task?: string; solutionSpace?: string; sessionFile?: string }) => void;
  onExit?: (rootSessionId: string, generation: string) => void;
}

export type StatelessWorkerInput = Omit<CompletionWorkerBootstrap, 'type' | 'workerGeneration' | 'authorizationRootId'> & {
  rootSessionId: string;
  env?: Record<string, string>;
};
export type RegisteredWorkerInfo = WorkerInfo & { kind: 'session' | 'stateless' | 'usage' };
export type WorkerAuthorizationScope = Pick<WorkerBootstrap, 'rootSessionId' | 'projectId' | 'workspaceId' | 'cwd' | 'agentDirectory' | 'agentDirectoryId'> & { workerGeneration: string };

export type WorkerInput = { kind: 'session'; input: WorkerBootstrap } | { kind: 'stateless'; input: StatelessWorkerInput } | { kind: 'usage'; input: StatelessWorkerInput };
export type WorkerEntry = WorkerInput & {
  info: WorkerInfo;
  child: ChildProcess;
  ready: Promise<void>;
  rejectReady: (error: Error) => void;
  exited: Promise<void>;
  stopping?: Promise<boolean>;
  pending: Map<string, { resolve: (result: WorkerOperationResult) => void; reject: (error: Error) => void; type?: WorkerOperation['type'] }>;
  environment: NodeJS.ProcessEnv;
  lastActivityAt: number;
};
export type ActionHandle = { entry: WorkerEntry; controller: AbortController };
/**
 * A worker process booted ahead of a session, waiting for a bootstrap.
 *
 * `retired` marks a spare this registry removed on purpose (another workspace
 * needs the slot, the pool closed, a lease took the directory). Its `close`
 * handler must not read that as "the spawn target is broken", because the
 * refusal it would record lasts until the next reaper sweep.
 */
export type SpareWorker = { child: ChildProcess; environment: NodeJS.ProcessEnv; cwd: string; createdAt: number; loaded: boolean; warm: boolean; adopted: boolean; retired?: boolean; readyPromise?: Promise<void> };

/** The Task17 measurement fixes these production values; tests may override them. */
export const WORKER_CAPACITY_POLICY = {
  maxActiveRootWorkers: 5,
  idleEvictionTimeoutMs: 600_000,
  reapIntervalMs: 30_000,
} as const;
export type WorkerCapacityPolicy = { readonly [K in keyof typeof WORKER_CAPACITY_POLICY]: number };

export type WorkerDiagnostic = { level: 'error' | 'warn' | 'info'; rootSessionId: string; workerGeneration: string; message: string };

/** The Host supplies the id; the service never mints one, so a lost 201 still names what to release. */
export type WorktreeLeaseAcquireResult = { leaseId: string; released: string[] };

export interface WorkerRegistryOptions {
  workerEntrypoint: string;
  workerRuntime?: string;
  onDiagnostic?: (entry: WorkerDiagnostic) => void;
  startupTimeoutMs?: number;
  stopTimeoutMs?: number;
  /**
   * Bound on one worker operation reply (default 120s; callers may pass a
   * tighter `timeoutMs` for reads). The worker drops in-flight operations
   * silently while it is stopping or when the generation does not match its
   * bootstrap, so a dispatched request that never hears back must fail on its
   * own clock instead of pinning its caller forever.
   */
  operationTimeoutMs?: number;
  invokeHostAction?: (rootSessionId: string, request: HostActionRequest, signal: AbortSignal) => Promise<HostActionResult>;
  prepareBootstrap?: (input: WorkerBootstrap) => Promise<WorkerBootstrap>;
  callbacks?: WorkerLifecycleCallbacks;
  /** Absent only in registry tests that model no session activity. */
  isSessionIdle?: (rootSessionId: string) => boolean;
  sessionOpening?: (rootSessionId: string) => Promise<unknown> | undefined;
  /** Returns true when a session's per-session warming mode keeps it alive past the background idle timeout. */
  isSessionKeptWarm?: (rootSessionId: string) => boolean;
  /** Test seam for the asynchronous path canonicalization race. */
  canonicalizeDirectory?: (directory: string) => Promise<string>;
  capacityPolicy?: WorkerCapacityPolicy;
  /** Lifecycle values for the spare pool; production uses the defaults, tests and measurement harnesses override them. */
  sparePolicy?: { spareLifetimeMs?: number; sparePoolSize?: number };
  /** Idle bound for workspace catalog and usage workers; defaults to the production session idle bound, independent of `capacityPolicy` overrides. */
  statelessIdleTimeoutMs?: number;
}
