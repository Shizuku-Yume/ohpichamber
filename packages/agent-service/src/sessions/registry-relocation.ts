import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import { z } from 'zod';
import { RuntimeSessionSchema, type RuntimeSession } from '@ohpichamber/agent-contract';
import type { WorkerBootstrap } from '../protocol.ts';
import {
  HostSessionRelocationFinalizeSchema, HostSessionRelocationPrepareSchema, type HostSessionRelocationPrepare,
} from '../supervisor/host-protocol.ts';
import { rememberPrivateRoots } from '../worker/projection.ts';
import { WorkerOperationError } from '../supervisor/workers.ts';
import type { SessionReference, SessionRelocationIntent } from './references.ts';
import { subagentKey } from './subagent-lifecycle.ts';
import type { RelocationAdmission, RegistryState } from './registry-state.ts';
import { openResolved } from './registry-opening.ts';

export function sessionRelocation(registry: RegistryState, sessionId: string) {
  registry.ensureOpen();
  if (!registry.entries.has(sessionId)) throw new WorkerOperationError(404, 'SESSION_NOT_FOUND', 'The session is not listed');
  const intent = registry.references.relocation(sessionId);
  return {
    relocation: intent ? {
      transactionId: intent.transactionId, sourceWorkspaceId: intent.source.workspaceId,
      destinationWorkspaceId: intent.destination.workspaceId
    } : null
  };
}

export async function prepareRelocation(registry: RegistryState, sessionId: string, input: HostSessionRelocationPrepare, admit: RelocationAdmission) {
  registry.assertWritable(sessionId);
  const request = HostSessionRelocationPrepareSchema.parse(input);
  const entry = registry.get(sessionId);
  const source = registry.references.get(sessionId);
  if (!source) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The relocation source reference is missing');
  const destination = request.destination;
  if (destination.rootSessionId !== sessionId || destination.projectId !== source.projectId
    || destination.agentDirectory !== source.agentDirectory || destination.agentDirectoryId !== source.agentDirectoryId
    || request.sourceWorkspaceId !== source.workspaceId) throw new WorkerOperationError(403, 'UNAUTHORIZED', 'The relocation destination does not match the captured session scope');
  if (destination.workspaceId === source.workspaceId || destination.cwd === source.cwd) throw new WorkerOperationError(400, 'INVALID_REQUEST', 'The destination workspace and directory must differ from the source');
  if (registry.openings.has(sessionId)) throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'A session opening is already in flight');
  if (registry.pendingRuns.has(sessionId) || (entry.state !== 'unloaded' && entry.opened && entry.opened.journal.runtime().activeRunId !== null)) {
    throw new WorkerOperationError(409, 'RUN_ACTIVE', 'The session has an active run');
  }
  registry.workers.assertWorktreeLeaseAllows(destination.cwd);
  registry.workers.assertWorktreeLeaseAllows(source.cwd);
  registry.controls.add(sessionId);
  let manager: SessionManager | undefined;
  let intent: SessionRelocationIntent | undefined;
  let relocationFence: { release: () => Promise<void> } | undefined;
  try {
    registry.interactions.closeSession(sessionId);
    if (entry.state !== 'unloaded') entry.opened?.journal.close();
    await registry.workers.stop(sessionId);
    await registry.subagentLifecycleTails.get(sessionId);
    relocationFence = await registry.workers.acquireRelocationFence(sessionId, source.cwd, destination.cwd);
    manager = await SessionManager.open(source.sessionFile, source.sessionsDirectory, undefined, { initialCwd: source.cwd, throwIfMissing: true });
    await manager.flush();
    await rememberPrivateRoots(manager, source);
    const header = manager.getHeader();
    if (!header) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session header is missing');
    const sessionsDirectory = SessionManager.getDefaultSessionDir(destination.cwd, destination.agentDirectory);
    intent = {
      transactionId: request.transactionId, source,
      destination: {
        ...source, workspaceId: destination.workspaceId, cwd: destination.cwd,
        displayPath: destination.displayPath, sessionsDirectory, sessionFile: join(sessionsDirectory, basename(source.sessionFile)),
        mcpConfigPath: join(destination.cwd, '.omp', 'mcp.json'), updatedAt: Date.now()
      },
      sourceHeader: { id: header.id, cwd: header.cwd, additionalDirectories: header.additionalDirectories, previousSessionFiles: header.previousSessionFiles },
      ...(destination.env ? { environment: destination.env } : undefined),
    };
    await registry.references.beginRelocation(intent);
    const sourceArtifacts = manager.getArtifactsDir();
    await manager.moveTo(destination.cwd, sessionsDirectory);
    if (manager.getSessionFile() !== intent.destination.sessionFile) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The moved session file does not match the destination');
    const destinationArtifacts = manager.getArtifactsDir();
    if (sourceArtifacts && destinationArtifacts) await relocateSubagentFiles(registry, sessionId, sourceArtifacts, destinationArtifacts, destination.workspaceId, destination.projectId);
    await manager.close(); manager = undefined;
    setUnloaded(registry, source);
    const runtime = await launchRelocation(registry, intent, admit);
    return { transactionId: request.transactionId, session: runtime };
  } catch (error) {
    await manager?.close(); manager = undefined;
    if (intent && registry.references.relocation(sessionId)) {
      try { await rollbackRelocation(registry, intent); }
      catch { throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session relocation could not be completed'); }
    } else setUnloaded(registry, source);
    throw error;
  } finally {
    await manager?.close();
    await relocationFence?.release();
    registry.controls.delete(sessionId);
  }
}

export async function finalizeRelocation(registry: RegistryState, sessionId: string, input: z.infer<typeof HostSessionRelocationFinalizeSchema>, admit: RelocationAdmission) {
  registry.assertWritable(sessionId);
  registry.ensureOpen();
  const request = HostSessionRelocationFinalizeSchema.parse(input);
  if (registry.controls.has(sessionId)) throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is controlled');
  const intent = registry.references.relocation(sessionId);
  if (!intent || intent.transactionId !== request.transactionId) throw new WorkerOperationError(409, 'SESSION_RELOCATION_CONFLICT', 'The relocation intent does not match its transaction');
  registry.controls.add(sessionId);
  let relocationFence: { release: () => Promise<void> } | undefined;
  try {
    relocationFence = await registry.workers.acquireRelocationFence(sessionId, intent.source.cwd, intent.destination.cwd);
    if (request.action === 'rollback') return { session: await rollbackRelocation(registry, intent) };
    const entry = registry.entries.get(sessionId);
    if (entry?.state !== 'live' || entry.input.workspaceId !== intent.destination.workspaceId || entry.opened.journal.runtime().runtimeStatus !== 'idle') {
      await relocateSubagentFiles(registry, sessionId, intent.source.sessionFile.slice(0, -'.jsonl'.length), intent.destination.sessionFile.slice(0, -'.jsonl'.length), intent.destination.workspaceId, intent.destination.projectId);
    }
    const runtime = entry?.state === 'live' && entry.input.workspaceId === intent.destination.workspaceId
      && entry.opened.journal.runtime().runtimeStatus === 'idle' ? entry.opened.journal.runtime() : await launchRelocation(registry, intent, admit);
    await registry.references.finishRelocation(sessionId, request.transactionId, { ...intent.destination, updatedAt: runtime.updatedAt });
    return { session: runtime };
  } finally {
    await relocationFence?.release();
    registry.controls.delete(sessionId);
  }
}

async function launchRelocation(registry: RegistryState, intent: SessionRelocationIntent, admit: RelocationAdmission): Promise<RuntimeSession> {
  const entry = registry.entries.get(intent.source.rootSessionId);
  if (entry?.state !== 'unloaded') entry?.opened?.journal.close();
  await registry.workers.stop(intent.source.rootSessionId);
  setUnloaded(registry, intent.destination);
  const { displayPath, createdAt: _createdAt, updatedAt: _updatedAt, ...input } = intent.destination;
  const launchInput: WorkerBootstrap = intent.environment === undefined ? input : { ...input, env: intent.environment };
  return admit(launchInput, next => openResolved(registry, { ...next, displayPath }, true, intent.destination, false));
}

async function rollbackRelocation(registry: RegistryState, intent: SessionRelocationIntent): Promise<RuntimeSession> {
  const id = intent.source.rootSessionId;
  const entry = registry.entries.get(id);
  if (entry?.state !== 'unloaded') entry?.opened?.journal.close();
  registry.interactions.closeSession(id);
  await registry.workers.stop(id);
  let actual = intent.source;
  let manager: SessionManager | undefined;
  try {
    let location = intent.source;
    try { await access(location.sessionFile); }
    catch (error) {
      if (!z.object({ code: z.literal('ENOENT') }).safeParse(error).success) throw error;
      location = intent.destination;
    }
    manager = await SessionManager.open(location.sessionFile, location.sessionsDirectory, undefined, { initialCwd: location.cwd, throwIfMissing: true });
    if (manager.getHeader()?.id !== intent.sourceHeader.id) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The moved session header does not match the source');
    const snapshot = manager.captureState();
    const currentArtifacts = manager.getArtifactsDir();
    await manager.rollbackMove({
      ...snapshot, cwd: intent.source.cwd, sessionDir: dirname(intent.source.sessionFile), sessionFile: intent.source.sessionFile,
      header: {
        ...snapshot.header, cwd: intent.sourceHeader.cwd, additionalDirectories: intent.sourceHeader.additionalDirectories,
        previousSessionFiles: intent.sourceHeader.previousSessionFiles
      }
    });
    const restoredArtifacts = manager.getArtifactsDir();
    if (currentArtifacts && restoredArtifacts) await relocateSubagentFiles(registry, id, currentArtifacts, restoredArtifacts, intent.source.workspaceId, intent.source.projectId);
    actual = { ...intent.source, updatedAt: Date.now() };
    await registry.references.finishRelocation(id, intent.transactionId, actual);
  } catch (error) {
    const file = manager?.getSessionFile();
    if (file) actual = { ...intent.source, sessionFile: file, sessionsDirectory: dirname(file) };
    setUnloaded(registry, actual);
    throw error;
  } finally { await manager?.close(); }
  return setUnloaded(registry, actual);
}

async function relocateSubagentFiles(registry: RegistryState, rootSessionId: string, sourceArtifacts: string, destinationArtifacts: string, workspaceId: string, projectId: string): Promise<void> {
  if (sourceArtifacts === destinationArtifacts && registry.references.listSubagents(rootSessionId).every(record => record.workspaceId === workspaceId && record.projectId === projectId)) return;
  const relocated = registry.references.listSubagents(rootSessionId).map(record => {
    const childPath = relative(sourceArtifacts, record.sessionFile);
    if (childPath === '..' || childPath.startsWith(`..${sep}`) || isAbsolute(childPath)) return { ...record, workspaceId, projectId };
    return { ...record, workspaceId, projectId, sessionFile: join(destinationArtifacts, childPath) };
  });
  await registry.references.replaceSubagents(rootSessionId, relocated);
  for (const record of relocated) registry.subagents.set(subagentKey(record.rootSessionId, record.subagentId), record);
}

function setUnloaded(registry: RegistryState, reference: SessionReference): RuntimeSession {
  const runtime = RuntimeSessionSchema.parse({
    sessionId: reference.rootSessionId, rootSessionId: reference.rootSessionId, projectId: reference.projectId,
    workspaceId: reference.workspaceId, displayPath: reference.displayPath, createdAt: reference.createdAt, updatedAt: reference.updatedAt,
    epoch: randomUUID(), headSequence: '0', runtimeStatus: 'unavailable', activeRunId: null, mode: { kind: 'main' },
  });
  if (reference.parentSessionId) runtime.parentSessionId = reference.parentSessionId;
  registry.entries.set(reference.rootSessionId, { state: 'unloaded', reference, runtime });
  const entry = registry.entries.get(reference.rootSessionId);
  if (entry?.state !== 'unloaded') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The session must be unloaded before it can be detached');
  return structuredClone(entry.runtime);
}
