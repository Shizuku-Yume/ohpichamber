import { join } from 'node:path';
import { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import type { z } from 'zod';
import type { RuntimeSession } from '@ohpichamber/agent-contract';
import type { WorkerBootstrapSchema } from '../protocol.ts';
import { HostSessionBootstrapSchema } from '../supervisor/host-protocol.ts';
import { nativePrivateRootContext, rememberPrivateRoots, resolveCanonicalMessage } from '../worker/projection.ts';
import type { ProjectionSeed } from '../projection/protocol.ts';
import { SessionJournal } from '../projection/journal.ts';
import type { ApprovalPolicyLoadRequest, ApprovalPolicyRecord } from '../interaction/manager.ts';
import { WorkerOperationError } from '../supervisor/workers.ts';
import { SessionReferenceError } from './references.ts';
import type { Opened } from './subagent-lifecycle.ts';
import type {
  RelocationAdmission, SessionBootstrap, SessionForkResult, NativeEntryResult, IdleSessionRestartTarget,
  IdleSessionRestartOutcome, Entry, RegistryState,
} from './registry-state.ts';
import { ensureNativeReference } from './registry-native.ts';

export async function openSession(registry: RegistryState, input: SessionBootstrap, replace = false, forkOf?: string, forkTicketId?: string, expectReference = false): Promise<RuntimeSession> {
  registry.ensureOpen();
  const parsed = HostSessionBootstrapSchema.parse(input);
  registry.assertBootstrapWritable(parsed);
  registry.assertControlAvailable(parsed.rootSessionId);
  if (registry.deleting.has(parsed.rootSessionId)) throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is being deleted');
  const existing = registry.entries.get(parsed.rootSessionId);
  const scope = existing?.state === 'unloaded' ? existing.reference : existing?.input;
  if (scope && (scope.projectId !== parsed.projectId || scope.workspaceId !== parsed.workspaceId || scope.cwd !== parsed.cwd || scope.agentDirectory !== parsed.agentDirectory || (scope.agentDirectoryId !== undefined && scope.agentDirectoryId !== parsed.agentDirectoryId) || (scope.mcpConfigPath !== undefined && parsed.mcpConfigPath !== undefined && scope.mcpConfigPath !== parsed.mcpConfigPath))) {
    throw new SessionReferenceError(409, 'INVALID_REQUEST', 'Session scope cannot be changed');
  }
  const pending = registry.openings.get(parsed.rootSessionId);
  if (pending) return pending;
  const operation = openResolved(registry, parsed, replace, undefined, true, undefined, forkOf, forkTicketId, expectReference);
  registry.openings.set(parsed.rootSessionId, operation);
  void operation.finally(() => { registry.openings.delete(parsed.rootSessionId); }).catch(() => { });
  return operation;
}

export async function createInitialSession(registry: RegistryState, input: SessionBootstrap, openPromise: () => Promise<RuntimeSession>): Promise<RuntimeSession> {
  registry.ensureOpen();
  const parsed = HostSessionBootstrapSchema.parse(input);
  registry.assertBootstrapWritable(parsed);
  registry.assertControlAvailable(parsed.rootSessionId);
  if (registry.deleting.has(parsed.rootSessionId)) throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is being deleted');

  const sessionsDir = parsed.sessionsDirectory ?? SessionManager.getDefaultSessionDir(parsed.cwd, parsed.agentDirectory);
  let sessionFile = parsed.sessionFile;
  if (!sessionFile) {
    const diskManager = SessionManager.create(parsed.cwd, sessionsDir);
    await diskManager.ensureOnDisk();
    sessionFile = diskManager.getSessionFile() ?? join(sessionsDir, `${parsed.rootSessionId}.jsonl`);
    await diskManager.close();
  }
  const now = Date.now();
  const seed: ProjectionSeed = {
    createdAt: now,
    updatedAt: now,
    branch: { branchId: 'main', branchVersion: '1', leafMessageId: null },
    turns: [],
    messages: [],
    mode: { kind: 'main' },
  };
  const journal = new SessionJournal({
    sessionId: parsed.rootSessionId, rootSessionId: parsed.rootSessionId, projectId: parsed.projectId,
    workspaceId: parsed.workspaceId, displayPath: parsed.displayPath,
    parentSessionId: parsed.parentSessionId,
  }, seed);
  const opened: Opened = {
    generation: '',
    sessionFile,
    journal,
  };
  const entry: Extract<Entry, { state: 'opening' }> = {
    state: 'opening',
    input: parsed,
    opened,
  };
  registry.entries.set(parsed.rootSessionId, entry);
  await registry.references.put({
    rootSessionId: parsed.rootSessionId, projectId: parsed.projectId, workspaceId: parsed.workspaceId,
    cwd: parsed.cwd, agentDirectory: parsed.agentDirectory,
    agentDirectoryId: parsed.agentDirectoryId, mcpConfigPath: parsed.mcpConfigPath,
    sessionsDirectory: sessionsDir, options: parsed.options,
    sessionFile, displayPath: parsed.displayPath,
    createdAt: journal.runtime().createdAt, updatedAt: journal.runtime().updatedAt,
    parentSessionId: parsed.parentSessionId,
  });

  const operation = openPromise();
  registry.openings.set(parsed.rootSessionId, operation);
  void operation.finally(() => { registry.openings.delete(parsed.rootSessionId); }).catch(() => { });

  return journal.runtime();
}

export async function openWorker(registry: RegistryState, input: SessionBootstrap): Promise<RuntimeSession> {
  const parsed = HostSessionBootstrapSchema.parse(input);
  return openResolved(registry, parsed, false, undefined, true);
}

export async function reopenSession(registry: RegistryState, input: SessionBootstrap): Promise<RuntimeSession> {
  registry.ensureOpen();
  const parsed = HostSessionBootstrapSchema.parse(input);
  await assertReopenable(registry, parsed.rootSessionId);
  await ensureNativeReference(registry, parsed.rootSessionId, parsed);
  return openSession(registry, parsed, false, undefined, undefined, true);
}

/** Returns the live runtime for an already-open healthy root; callers keep admission for anything else. */
export async function liveReopenRuntime(registry: RegistryState, input: SessionBootstrap): Promise<RuntimeSession | undefined> {
  registry.ensureOpen();
  const parsed = HostSessionBootstrapSchema.parse(input);
  await assertReopenable(registry, parsed.rootSessionId);
  // Native-only sessions have no entry until promotion; a live check must not
  // turn that expected cold state into SESSION_NOT_FOUND before admission.
  const entry = registry.entries.get(parsed.rootSessionId);
  if (entry?.state !== 'live' || !liveRuntime(entry)) return undefined;
  // A stopping, disconnected or replaced worker still has a live entry until exit; its captured generation is gone.
  if (registry.workers.authorizationScope(parsed.rootSessionId)?.workerGeneration !== entry.opened.generation) return undefined;
  // `open` keeps the existing captured-scope comparison and returns the live runtime without restarting it.
  return openSession(registry, parsed);
}

function liveRuntime(entry: Entry | undefined): RuntimeSession | undefined {
  if (entry?.state !== 'live') return undefined;
  const runtime = entry.opened.journal.runtime();
  return runtime.runtimeStatus === 'unavailable' ? undefined : runtime;
}

async function assertReopenable(registry: RegistryState, sessionId: string): Promise<void> {
  registry.assertWritable(sessionId);
  if (!registry.references.get(sessionId) && !registry.nativeCold.has(sessionId)) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session reference is not registered');
}

export async function restartSession(registry: RegistryState, input: z.infer<typeof WorkerBootstrapSchema>): Promise<boolean> {
  registry.assertWritable(input.rootSessionId);
  const pending = registry.openings.get(input.rootSessionId);
  if (pending) await pending;
  const entry = registry.entries.get(input.rootSessionId);
  if (!entry) return false;
  const displayPath = entry.state === 'unloaded' ? entry.reference.displayPath : entry.input.displayPath;
  await openSession(registry, { ...input, displayPath }, true);
  return true;
}

export async function restartIdleSessions(registry: RegistryState, targets: IdleSessionRestartTarget[], admit: RelocationAdmission): Promise<IdleSessionRestartOutcome[]> {
  registry.ensureOpen();
  const reserved: { target: IdleSessionRestartTarget; input: SessionBootstrap; release: () => void; assertIdle: () => Promise<void> }[] = [];
  try {
    // Reserve the entire selection synchronously before the first admission or retirement.
    for (const target of targets) {
      registry.assertWritable(target.rootSessionId);
      const entry = registry.get(target.rootSessionId);
      if (registry.openings.has(target.rootSessionId) || registry.subagentLifecycleTails.has(target.rootSessionId))
        throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'A session open or subagent lifecycle update is already in flight');
      if (entry.state !== 'live' || entry.opened.generation !== target.workerGeneration)
        throw new WorkerOperationError(409, 'CATALOG_CONFLICT', 'The live worker generation no longer matches the requested one');
      const runtime = entry.opened.journal.runtime();
      if (runtime.activeRunId !== null || registry.pendingRuns.has(target.rootSessionId))
        throw new WorkerOperationError(409, 'RUN_ACTIVE', 'The session already has an active run');
      if (runtime.runtimeStatus !== 'idle') throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The session runtime is not idle');
      if (registry.interactions.approvals(target.rootSessionId).length > 0 || registry.interactions.questions(target.rootSessionId).length > 0)
        throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'A pending approval or question blocks this operation');
      const bootstrap = registry.workers.bootstrap(target.rootSessionId);
      if (!bootstrap || !registry.references.get(target.rootSessionId)) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session references were not captured for this target');
      const reservation = registry.workers.reserveRestart(target.rootSessionId, target.workerGeneration);
      registry.controls.add(target.rootSessionId);
      reserved.push({ target, input: { ...entry.input, ...bootstrap, sessionFile: entry.opened.sessionFile }, ...reservation });
    }
    // Snapshot while reservations deny new worker commands; a background Shell is busy too.
    for (const reservation of reserved) await reservation.assertIdle();
    const outcomes: IdleSessionRestartOutcome[] = [];
    for (const { target, input } of reserved) {
      try {
        // Admission builds a strict worker bootstrap; displayPath belongs to the registry/reference only.
        const { displayPath: _displayPath, ...admissionInput } = input;
        await admit(admissionInput, bootstrap => openResolved(registry, { ...input, ...bootstrap }, true, undefined, true, target.workerGeneration));
        const current = registry.workers.info(target.rootSessionId);
        if (!current || current.state !== 'ready' || current.workerGeneration === target.workerGeneration)
          throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The replacement worker generation is not ready');
        outcomes.push({
          rootSessionId: target.rootSessionId, previousGeneration: target.workerGeneration,
          outcome: 'restarted', workerGeneration: current.workerGeneration
        });
      } catch (error) {
        outcomes.push({
          rootSessionId: target.rootSessionId, previousGeneration: target.workerGeneration,
          outcome: 'failed', error: error instanceof WorkerOperationError || error instanceof SessionReferenceError
            ? { status: error.status, code: error.code } : { status: 503, code: 'SESSION_RESTORE_FAILED' }
        });
      }
    }
    return outcomes;
  } finally {
    for (const { target, release } of reserved) {
      registry.controls.delete(target.rootSessionId);
      release();
    }
  }
}

export async function openResolved(registry: RegistryState, input: SessionBootstrap, replace: boolean, reference = registry.references.get(input.rootSessionId), persistReference = true, restartGeneration?: string, forkOf?: string, forkTicketId?: string, expectReference = false): Promise<RuntimeSession> {
  registry.assertBootstrapWritable(input);
  const previous = registry.entries.get(input.rootSessionId);
  const previousRuntime = replace ? undefined : liveRuntime(previous);
  if (previousRuntime) return previousRuntime;
  const resolved = { ...input };
  if (reference) {
    resolved.sessionFile = reference.sessionFile;
    if (resolved.sessionsDirectory === undefined && reference.sessionsDirectory !== undefined) resolved.sessionsDirectory = reference.sessionsDirectory;
    if (resolved.mcpConfigPath === undefined && reference.mcpConfigPath !== undefined) resolved.mcpConfigPath = reference.mcpConfigPath;
    if (resolved.options === undefined && reference.options !== undefined) resolved.options = reference.options;
    if (resolved.parentSessionId === undefined && reference.parentSessionId !== undefined) resolved.parentSessionId = reference.parentSessionId;
  }
  const entry: Extract<Entry, { state: 'opening' }> = { state: 'opening', input: resolved };
  if (previous?.state === 'live' || previous?.state === 'opening') entry.opened = previous.opened;
  registry.entries.set(input.rootSessionId, entry);
  let workerStarted = false;
  try {
    const { displayPath, ...bootstrap } = resolved;
    let policies: ApprovalPolicyRecord[] = [];
    if (registry.policyLoad) {
      const policyRequest: ApprovalPolicyLoadRequest = { sessionId: input.rootSessionId, workspaceId: input.workspaceId };
      if (forkOf !== undefined) policyRequest.forkOf = forkOf;
      if (forkTicketId !== undefined) policyRequest.forkTicketId = forkTicketId;
      policies = await registry.policyLoad(policyRequest);
    }
    registry.interactions.loadPolicies(input.rootSessionId, input.workspaceId, policies);
    // Re-verify deletion state after the asynchronous policy load, at the
    // last point before the worker start: the admission that led here ran
    // before this open was registered, so a delete may have started — or
    // already finished — in that window. `deleting` covers the in-flight
    // delete; the reference check covers one that already completed, because
    // a finished delete removes both the flag and the reference. A reopen
    // that overtakes its own deletion must fail here instead of spawning a
    // worker that recreates the dropped transcript.
    if (registry.deleting.has(input.rootSessionId)) throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is being deleted');
    if (expectReference && !registry.references.get(input.rootSessionId)) throw new WorkerOperationError(404, 'SESSION_NOT_FOUND', 'The session was deleted while it was reopening');
    await registry.workers.start(bootstrap, replace || previous?.state === 'live', restartGeneration);
    workerStarted = true;
    if (!entry.opened) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The live session has no opened projection');
    const runtime = entry.opened.journal.runtime();
    if (persistReference) await registry.references.put({
      rootSessionId: bootstrap.rootSessionId, projectId: bootstrap.projectId, workspaceId: bootstrap.workspaceId,
      cwd: bootstrap.cwd, agentDirectory: bootstrap.agentDirectory,
      agentDirectoryId: bootstrap.agentDirectoryId, mcpConfigPath: bootstrap.mcpConfigPath,
      sessionsDirectory: bootstrap.sessionsDirectory, options: bootstrap.options,
      sessionFile: entry.opened.sessionFile, displayPath,
      createdAt: runtime.createdAt, updatedAt: runtime.updatedAt,
      parentSessionId: bootstrap.parentSessionId ?? reference?.parentSessionId,
    });
    registry.entries.set(input.rootSessionId, { state: 'live', input: resolved, opened: entry.opened });
    return runtime;
  } catch (error) {
    // WorkerRegistry cleans up a rejected start; only a successful launch is ours to stop.
    if (workerStarted) await registry.workers.stop(input.rootSessionId);
    if (previous?.state === 'unloaded' || (previous?.state === 'live'
      && entry.opened === previous.opened
      && previous.opened.journal.runtime().runtimeStatus !== 'unavailable')) {
      registry.entries.set(input.rootSessionId, previous);
    } else if (entry.opened) {
      entry.opened.journal.unavailable();
      registry.entries.set(input.rootSessionId, { state: 'live', input: resolved, opened: entry.opened });
    } else registry.entries.delete(input.rootSessionId);
    throw error;
  }
}

export async function forkSession(registry: RegistryState, sessionId: string, entryId: string | null, mode: 'selected' | 'full', forkTicketId?: string): Promise<SessionForkResult> {
  registry.assertWritable(sessionId);
  registry.ensureOpen();
  const entry = registry.get(sessionId);
  const source = entry.state === 'unloaded' ? entry.reference : entry.input;
  const sourceFile = entry.state === 'live' ? entry.opened.sessionFile : source.sessionFile;
  if (!sourceFile) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session has no source file to branch');
  if (mode === 'selected' && !entryId) throw new WorkerOperationError(400, 'INVALID_REQUEST', 'A selected branch requires an entry id');
  registry.controls.add(sessionId);
  let manager: SessionManager | undefined;
  try {
    if (mode === 'selected') {
      manager = await SessionManager.open(sourceFile, source.sessionsDirectory, undefined, { initialCwd: source.cwd, throwIfMissing: true });
      const privateRoots = nativePrivateRootContext(manager);
      const childFile = manager.createBranchedSession(entryId!, { copyArtifacts: true });
      if (!childFile) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The branch did not produce a child session file');
      await rememberPrivateRoots(manager, source, privateRoots);
    } else {
      manager = await SessionManager.forkFrom(sourceFile, source.cwd, source.sessionsDirectory, undefined, { copyArtifacts: true });
    }
    const childFile = manager.getSessionFile();
    const childSessionId = manager.getSessionId();
    if (!childFile || !childSessionId) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The branch child session has no file or id');
    const childInput: SessionBootstrap = {
      rootSessionId: childSessionId, projectId: source.projectId, workspaceId: source.workspaceId,
      cwd: source.cwd, agentDirectory: source.agentDirectory, displayPath: source.displayPath,
      sessionFile: childFile,
    };
    if (source.sessionsDirectory) childInput.sessionsDirectory = source.sessionsDirectory;
    if (source.agentDirectoryId) childInput.agentDirectoryId = source.agentDirectoryId;
    if (source.mcpConfigPath) childInput.mcpConfigPath = source.mcpConfigPath;
    if (source.options) childInput.options = source.options;
    if (source.hostTools) childInput.hostTools = source.hostTools;
    const runtime = await openSession(registry, childInput, false, sessionId, forkTicketId);
    return { sessionId: runtime.sessionId, rootSessionId: runtime.rootSessionId, sessionFile: childFile, sourceSessionId: sessionId, entryId, mode };
  } finally {
    try { await manager?.close(); } finally { registry.controls.delete(sessionId); }
  }
}

export async function resolveNativeEntry(registry: RegistryState, sessionId: string, messageId: string): Promise<NativeEntryResult> {
  registry.ensureOpen();
  const entry = registry.get(sessionId);
  const source = entry.state === 'unloaded' ? entry.reference : entry.input;
  const sourceFile = entry.state === 'live' ? entry.opened.sessionFile : source.sessionFile;
  if (!sourceFile) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session has no source file to relocate');
  registry.controls.add(sessionId);
  let manager: SessionManager | undefined;
  try {
    manager = await SessionManager.open(sourceFile, source.sessionsDirectory, undefined, { initialCwd: source.cwd, throwIfMissing: true });
    const entryId = resolveCanonicalMessage(manager, sessionId, messageId);
    if (entryId) return { entryId };
  } finally { try { await manager?.close(); } finally { registry.controls.delete(sessionId); } }
  throw new WorkerOperationError(404, 'RUN_NOT_FOUND', 'The message is not part of the session');
}
