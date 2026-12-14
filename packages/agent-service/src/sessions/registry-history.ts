import { dirname, join } from 'node:path';
import { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import type { HistoryPageRequest, SessionRecapEntry } from '@ohpichamber/agent-contract';
import { listSessionRecaps } from '@oh-my-pi/pi-coding-agent/session/session-index';
import { WorkerProjection } from '../worker/projection.ts';
import { failedTurnDiff, mutationEvidenceInMessages, readTurnDiffArtifacts, TurnDiffNotFoundError } from './turn-diff.ts';
import { ProjectionError, SessionJournal } from '../projection/journal.ts';
import { WorkerOperationError } from '../supervisor/workers.ts';
import type { SessionReference } from './references.ts';
import type { ChildRecord } from './subagent-lifecycle.ts';
import type { Entry, RegistryState } from './registry-state.ts';
import { nativeTime } from './registry-native.ts';

type ColdRoot = { reference: SessionReference; child?: ChildRecord };

export function coldRoot(registry: RegistryState, sessionId: string): ColdRoot {
  const child = [...registry.subagents.values()].find(record => record.childSessionId === sessionId);
  const rootId = child?.rootSessionId ?? sessionId;
  const entry = registry.entries.get(rootId);
  if (entry?.state === 'unloaded') return { reference: entry.reference, child };
  const native = registry.nativeCold.get(sessionId);
  if (native) {
    const reference = {
      rootSessionId: native.identity.rootSessionId, projectId: native.workspace.projectId, workspaceId: native.workspace.workspaceId,
      cwd: native.workspace.cwd, agentDirectory: native.workspace.agentDirectory, displayPath: 'workspace',
      sessionFile: native.info.path, sessionsDirectory: dirname(native.info.path),
      createdAt: nativeTime(native.info.created, nativeTime(native.info.modified, 0)),
      updatedAt: Math.max(nativeTime(native.info.created, 0), nativeTime(native.info.modified, 0)),
    } satisfies SessionReference;
    return { reference: native.identity.parentSessionId === undefined ? reference : { ...reference, parentSessionId: native.identity.parentSessionId } };
  }
  throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The native session record is missing');
}

export async function coldProjection(registry: RegistryState, sessionId: string): Promise<{ manager: SessionManager; projection: WorkerProjection }> {
  const { reference, child } = coldRoot(registry, sessionId);
  const file = child?.sessionFile ?? reference.sessionFile;
  const manager = await SessionManager.open(file, reference.sessionsDirectory, undefined, { initialCwd: reference.cwd, throwIfMissing: true, suppressBreadcrumb: true });
  try { return { manager, projection: new WorkerProjection(manager, sessionId) }; }
  catch (error) { await manager.close(); throw error; }
}

async function coldHistory(registry: RegistryState, request: HistoryPageRequest) {
  const { projection, manager } = await coldProjection(registry, request.sessionId);
  try { return projection.history(request); } finally { await manager.close(); }
}

export async function sessionSnapshot(registry: RegistryState, sessionId: string) {
  registry.ensureOpen();
  const child = [...registry.subagents.values()].find(record => record.childSessionId === sessionId);
  const rootSessionId = child?.rootSessionId ?? sessionId;
  const entry = registry.entries.get(rootSessionId);
  if (!entry && registry.nativeCold.has(sessionId)) return openNativeColdSnapshot(registry, sessionId, rootSessionId, child);
  if (entry?.state !== 'unloaded') return registry.journal(sessionId).snapshot();
  return openColdReadSnapshot(registry, sessionId, rootSessionId, entry, child);
}

/** Snapshot an unloaded session from its JSONL without starting a worker or retaining a journal. */
async function openColdReadSnapshot(registry: RegistryState, sessionId: string, rootSessionId: string, entry: Extract<Entry, { state: 'unloaded' }>, child: ChildRecord | undefined) {
  const { projection, manager } = await coldProjection(registry, sessionId);
  try {
    if (registry.closing || registry.deleting.has(rootSessionId) || registry.entries.get(rootSessionId) !== entry) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session entry left service while its snapshot was restored');
    const journal = new SessionJournal({
      sessionId, rootSessionId: entry.reference.rootSessionId,
      parentSessionId: child?.parentSessionId ?? entry.reference.parentSessionId, projectId: entry.reference.projectId, workspaceId: entry.reference.workspaceId, displayPath: entry.reference.displayPath
    }, projection.seed());
    journal.unavailable();
    return journal.snapshot();
  } finally { await manager.close(); }
}

async function openNativeColdSnapshot(registry: RegistryState, sessionId: string, rootSessionId: string, child: ChildRecord | undefined) {
  const native = registry.nativeCold.get(sessionId);
  if (!native) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The native cold session record is missing');
  const { projection, manager } = await coldProjection(registry, sessionId);
  try {
    if (registry.closing || registry.deleting.has(rootSessionId) || registry.nativeCold.get(sessionId) !== native) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session entry left service while its native snapshot was restored');
    const journal = new SessionJournal({
      sessionId, rootSessionId: native.identity.rootSessionId,
      parentSessionId: child?.parentSessionId ?? native.identity.parentSessionId, projectId: native.workspace.projectId,
      workspaceId: native.workspace.workspaceId, displayPath: 'workspace'
    }, projection.seed());
    journal.unavailable();
    return journal.snapshot();
  } finally { await manager.close(); }
}

/** Journaled idle recaps for one session, newest first, in epoch milliseconds. */
export async function listRecaps(registry: RegistryState, sessionId: string): Promise<SessionRecapEntry[]> {
  registry.warmingScope(sessionId);
  const native = registry.nativeCold.get(sessionId);
  const child = [...registry.subagents.values()].find(record => record.childSessionId === sessionId);
  const reference = registry.references.get(child?.rootSessionId ?? sessionId);
  const sessionFile = child?.sessionFile ?? reference?.sessionFile ?? native?.info.path;
  const cwd = reference?.cwd ?? native?.workspace.cwd;
  const sessionIds = [sessionId];
  if (sessionFile) {
    const match = /_([a-zA-Z0-9_-]+)\.jsonl$/.exec(sessionFile);
    if (match && match[1] && !sessionIds.includes(match[1])) sessionIds.push(match[1]);
  }
  const agentDirectory = reference?.agentDirectory ?? native?.workspace.agentDirectory;
  const journalPath = agentDirectory ? join(agentDirectory, 'history.db') : undefined;
  const rows = listSessionRecaps({ sessionIds, ...(cwd ? { cwd } : {}), limit: 100 }, journalPath);
  return rows.map(row => ({ sessionId, cwd: row.cwd, recap: row.recap, createdAt: row.createdAt * 1000 }));
}

export async function sessionHistory(registry: RegistryState, request: HistoryPageRequest) {
  registry.ensureOpen();
  const child = [...registry.subagents.values()].find(record => record.childSessionId === request.sessionId);
  const rootEntry = registry.entries.get(child?.rootSessionId ?? request.sessionId);
  if (rootEntry?.state === 'unloaded' || (!rootEntry && registry.nativeCold.has(request.sessionId))) return coldHistory(registry, request);
  if (child) {
    const rootEntry = registry.get(child.rootSessionId);
    const manager = await SessionManager.open(child.sessionFile, undefined, undefined, { initialCwd: rootEntry.state === 'unloaded' ? rootEntry.reference.cwd : rootEntry.input.cwd, throwIfMissing: true });
    try { return new WorkerProjection(manager, child.childSessionId).history(request); }
    finally { await manager.close(); }
  }
  registry.get(request.sessionId);
  const result = await registry.workers.request(request.sessionId, { type: 'history', request });
  if (result.type !== 'history') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested history operation.');
  return result.history;
}

export async function turnDiff(registry: RegistryState, sessionId: string, turnId: string) {
  registry.ensureOpen();
  const child = [...registry.subagents.values()].find(record => record.childSessionId === sessionId);
  if (!child) {
    const entry = registry.entries.get(sessionId);
    if (entry && entry.state !== 'unloaded') {
      registry.get(sessionId);
      const result = await registry.workers.request(sessionId, { type: 'turn.diff', turnId });
      if (result.type !== 'turn.diff') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested turn.diff operation.');
      return result.diff;
    }
    const { reference } = coldRoot(registry, sessionId);
    return coldTurnDiff(reference.sessionFile, reference.sessionsDirectory, reference.cwd, sessionId, turnId, reference.sessionFile, record => record.parent === undefined, undefined);
  }
  const rootEntry = registry.entries.get(child.rootSessionId);
  const rootReference = registry.references.get(child.rootSessionId);
  const rootSessionFile = rootEntry?.state === 'live'
    ? rootEntry.opened.sessionFile
    : rootReference?.sessionFile;
  if (rootSessionFile === undefined) {
    return failedTurnDiff(sessionId, turnId, new Error(`The root session reference for ${child.rootSessionId} is not registered`));
  }
  const rootCwd = rootEntry && rootEntry.state !== 'unloaded'
    ? rootEntry.input.cwd
    : rootReference?.cwd ?? '';
  const directory = rootReference?.sessionsDirectory;
  return coldTurnDiff(child.sessionFile, directory, rootCwd, sessionId, turnId, rootSessionFile, record => record.agent === child.subagentId, undefined);
}

async function coldTurnDiff(
  sessionFile: string,
  sessionsDirectory: string | undefined,
  workspaceCwd: string,
  sessionId: string,
  turnId: string,
  rootSessionFile: string,
  ownsRecord: (record: { agent: string; parent?: string }) => boolean,
  privateRoots: ConstructorParameters<typeof WorkerProjection>[2],
) {
  let manager: SessionManager;
  try {
    manager = await SessionManager.open(sessionFile, sessionsDirectory, undefined, { initialCwd: workspaceCwd, throwIfMissing: true, suppressBreadcrumb: true });
  } catch (error) {
    return failedTurnDiff(sessionId, turnId, error);
  }
  try {
    const projection = new WorkerProjection(manager, sessionId, privateRoots);
    const artifactsDir = rootSessionFile.endsWith('.jsonl') ? rootSessionFile.slice(0, -'.jsonl'.length) : null;
    try {
      const seed = projection.seed();
      return await readTurnDiffArtifacts({
        sessionId, turnId, turns: seed.turns, artifactsDir,
        ownsRecord, workspaceCwd,
        turnHasMutationEvidence: mutationEvidenceInMessages(seed.messages, turnId),
      });
    } catch (error) {
      if (error instanceof TurnDiffNotFoundError) throw new ProjectionError(410, 'RESYNC_REQUIRED', 'The turn is not part of the session branch');
      return failedTurnDiff(sessionId, turnId, error);
    }
  } finally { await manager.close(); }
}
