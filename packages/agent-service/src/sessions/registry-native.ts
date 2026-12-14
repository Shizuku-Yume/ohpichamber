import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import { isEmptySession, listSessionsReadOnly, type SessionInfo } from '@oh-my-pi/pi-coding-agent/session/session-listing';
import { FileSessionStorage } from '@oh-my-pi/pi-coding-agent/session/session-storage';
import { RuntimeSessionSchema, type RuntimeSession, type UsageQueryResult } from '@ohpichamber/agent-contract';
import type { UsageSessionReference } from '../protocol.ts';
import { WorkerOperationError } from '../supervisor/workers.ts';
import type { SessionReference } from './references.ts';
import type { SessionBootstrap, SessionList, SessionWorkspaceScope, NativeSessionIdentity, RegistryState } from './registry-state.ts';

const nativeTitle = (info: SessionInfo): string | undefined => {
  const title = info.title?.trim();
  return title ? title : undefined;
};
export const nativeTime = (value: Date, fallback: number): number => {
  const time = value.getTime();
  return Number.isFinite(time) && time >= 0 ? Math.trunc(time) : fallback;
};
const sameScope = (scope: Pick<SessionReference, 'workspaceId' | 'projectId' | 'cwd' | 'agentDirectory'>, workspace: SessionWorkspaceScope): boolean =>
  scope.workspaceId === workspace.workspaceId && scope.projectId === workspace.projectId
  && resolve(scope.cwd) === resolve(workspace.cwd) && resolve(scope.agentDirectory) === resolve(workspace.agentDirectory);

/** Promote a listed native session into a persisted reference before its first worker starts. */
export async function ensureNativeReference(registry: RegistryState, sessionId: string, requested: SessionBootstrap): Promise<void> {
  if (registry.references.get(sessionId)) return;
  const native = registry.nativeCold.get(sessionId);
  if (!native) return;
  // A child's list identity points at its root; promoting the child under its
  // own id would write an ancestor reference to the child file. The Host
  // reopens a child through its root, so refuse this shape rather than guess.
  if (native.identity.rootSessionId !== sessionId || native.info.parentSessionPath !== undefined)
    throw new WorkerOperationError(409, 'INVALID_REQUEST', 'Native child sessions must reopen through their root');
  if (!sameScope(native.workspace, requested)
    || (requested.agentDirectoryId !== undefined && native.workspace.agentDirectoryId !== undefined
      && requested.agentDirectoryId !== native.workspace.agentDirectoryId))
    throw new WorkerOperationError(403, 'UNAUTHORIZED', 'Native session scope does not match its listed workspace');
  const createdAt = nativeTime(native.info.created, nativeTime(native.info.modified, 0));
  const reference = {
    rootSessionId: native.identity.rootSessionId, projectId: native.workspace.projectId, workspaceId: native.workspace.workspaceId,
    cwd: native.workspace.cwd, agentDirectory: native.workspace.agentDirectory, agentDirectoryId: native.workspace.agentDirectoryId,
    displayPath: 'workspace', sessionFile: native.info.path, sessionsDirectory: dirname(native.info.path), createdAt,
    updatedAt: Math.max(createdAt, nativeTime(native.info.modified, createdAt)),
  } satisfies SessionReference;
  await registry.references.put(native.identity.parentSessionId === undefined ? reference : { ...reference, parentSessionId: native.identity.parentSessionId });
}

export async function listSessions(registry: RegistryState, workspace: SessionWorkspaceScope): Promise<SessionList> {
  const inventory = registry.references.list();
  const errors = inventory.errors;
  const items = new Map<string, RuntimeSession>();
  for (const [id, entry] of registry.entries) {
    const scope = entry.state === 'unloaded' ? entry.reference : entry.input;
    if (scope.workspaceId !== workspace.workspaceId || entry.state === 'opening') continue;
    if (registry.controls.has(id) || registry.references.relocation(id)) { errors.push({ sessionId: id, code: 'COMMAND_IN_FLIGHT' }); continue; }
    items.set(id, registry.runtime(id));
  }
  const native = await readNativeSessions(workspace);
  const nativeByPath = new Map(native.map(info => [resolve(info.path), info]));
  const ownerByFile = new Map<string, { id: string; child: boolean }>();
  for (const reference of inventory.items) ownerByFile.set(resolve(reference.sessionFile), { id: reference.rootSessionId, child: false });
  for (const child of registry.subagents.values()) ownerByFile.set(resolve(child.sessionFile), { id: child.rootSessionId, child: true });
  for (const info of native) {
    const owner = ownerByFile.get(resolve(info.path));
    if (owner?.child) continue;
    if (owner) {
      const current = items.get(owner.id);
      if (current) items.set(owner.id, withNativeFacts(current, info));
      continue;
    }
    if (items.has(info.id)) continue;
    const identity = nativeIdentity(registry, info, nativeByPath, ownerByFile);
    registry.nativeCold.set(info.id, { workspace, info, identity });
    items.set(info.id, nativeRuntime(workspace, info, identity));
  }
  const values = [...items.values()];
  return { items: [...values.filter(session => !session.parentSessionId), ...values.filter(session => session.parentSessionId)], errors };
}

export async function renameSession(registry: RegistryState, sessionId: string, workspace: SessionWorkspaceScope, title: string): Promise<RuntimeSession> {
  registry.ensureOpen();
  const opening = registry.openings.get(sessionId);
  if (opening) await opening;
  const entry = registry.entries.get(sessionId);
  if (entry?.state === 'opening' || registry.controls.has(sessionId) || registry.references.relocation(sessionId))
    throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is opening, controlled, or relocating');
  const scope = entry?.state === 'unloaded' ? entry.reference : entry?.input;
  if (scope && !sameScope(scope, workspace)) throw new WorkerOperationError(403, 'UNAUTHORIZED', 'The entry scope does not match the listed workspace');
  const reference = registry.references.get(sessionId);
  if (reference) registry.assertWritable(sessionId);
  if (entry?.state === 'live') {
    const result = await registry.workers.request(sessionId, { type: 'session.rename', title });
    if (result.type !== 'session.rename') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested session.rename operation.');
    return RuntimeSessionSchema.parse({ ...entry.opened.journal.runtime(), title: result.title });
  }
  if (reference) {
    const applied = await writeNativeTitle(reference.sessionFile, reference.sessionsDirectory, reference.cwd, title);
    const base = entry?.state === 'unloaded' ? structuredClone(entry.runtime) : registry.runtime(sessionId);
    return RuntimeSessionSchema.parse({ ...base, title: applied });
  }
  const native = await readNativeSessions(workspace);
  const info = native.find(candidate => candidate.id === sessionId);
  if (!info) throw new WorkerOperationError(404, 'SESSION_NOT_FOUND', 'The native session is not listed in its workspace');
  const nativeByPath = new Map(native.map(candidate => [resolve(candidate.path), candidate]));
  const ownerByFile = new Map<string, { id: string; child: boolean }>();
  for (const candidate of registry.references.list().items) ownerByFile.set(resolve(candidate.sessionFile), { id: candidate.rootSessionId, child: false });
  for (const child of registry.subagents.values()) ownerByFile.set(resolve(child.sessionFile), { id: child.rootSessionId, child: true });
  const applied = await writeNativeTitle(info.path, dirname(info.path), info.cwd || workspace.cwd, title);
  return nativeRuntime(workspace, info, nativeIdentity(registry, info, nativeByPath, ownerByFile), applied);
}

async function readNativeSessions(workspace: SessionWorkspaceScope): Promise<SessionInfo[]> {
  const directory = SessionManager.getDefaultSessionDir(workspace.cwd, workspace.agentDirectory);
  try {
    await access(directory);
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'OMP session storage is unavailable');
  }
  try {
    return (await listSessionsReadOnly(directory, new FileSessionStorage())).filter(info => !isEmptySession(info));
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'OMP session storage is unavailable');
  }
}

function withNativeFacts(current: RuntimeSession, info: SessionInfo): RuntimeSession {
  const createdAt = nativeTime(info.created, current.createdAt);
  const runtime: RuntimeSession = {
    ...current, createdAt,
    updatedAt: Math.max(createdAt, nativeTime(info.modified, current.updatedAt)),
  };
  const title = nativeTitle(info);
  if (title !== undefined) runtime.title = title;
  return RuntimeSessionSchema.parse(runtime);
}

function nativeRuntime(workspace: SessionWorkspaceScope, info: SessionInfo, identity: NativeSessionIdentity, title = nativeTitle(info)): RuntimeSession {
  const createdAt = nativeTime(info.created, nativeTime(info.modified, 0));
  const runtime: RuntimeSession = {
    sessionId: info.id, rootSessionId: identity.rootSessionId, projectId: workspace.projectId, workspaceId: workspace.workspaceId,
    displayPath: 'workspace', createdAt, updatedAt: Math.max(createdAt, nativeTime(info.modified, createdAt)),
    epoch: randomUUID(), headSequence: '0', runtimeStatus: 'unavailable', activeRunId: null, mode: { kind: 'main' },
  };
  if (identity.parentSessionId !== undefined) runtime.parentSessionId = identity.parentSessionId;
  if (title !== undefined) runtime.title = title;
  return RuntimeSessionSchema.parse(runtime);
}

function nativeIdentity(registry: RegistryState, info: SessionInfo, nativeByPath: ReadonlyMap<string, SessionInfo>, ownerByFile: ReadonlyMap<string, { id: string; child: boolean }>, seen = new Set<string>()): NativeSessionIdentity {
  if (seen.has(info.id)) return { rootSessionId: info.id };
  seen.add(info.id);
  const parentPath = info.parentSessionPath === undefined ? undefined : resolve(info.parentSessionPath);
  if (parentPath === undefined) return { rootSessionId: info.id };
  const owner = ownerByFile.get(parentPath);
  if (owner && !owner.child) {
    const root = registry.entries.get(owner.id);
    const rootSessionId = root?.state === 'unloaded' ? root.runtime.rootSessionId
      : root?.state === 'live' ? root.opened.journal.runtime().rootSessionId : owner.id;
    return { rootSessionId, parentSessionId: owner.id };
  }
  const parent = nativeByPath.get(parentPath);
  if (!parent || parent.id === info.id) return { rootSessionId: info.id };
  const ancestry = nativeIdentity(registry, parent, nativeByPath, ownerByFile, seen);
  return { rootSessionId: ancestry.rootSessionId, parentSessionId: parent.id };
}

async function writeNativeTitle(sessionFile: string, sessionsDirectory: string | undefined, cwd: string, title: string): Promise<string> {
  const manager = await SessionManager.open(sessionFile, sessionsDirectory, undefined,
    { initialCwd: cwd, throwIfMissing: true, suppressBreadcrumb: true });
  try {
    if (!await manager.setSessionName(title, 'user')) throw new WorkerOperationError(400, 'INVALID_REQUEST', 'Session title is empty');
    await manager.flush();
    const applied = manager.getSessionName();
    if (!applied) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'Session title was not persisted');
    return applied;
  } finally { await manager.close(); }
}

/**
 * Transcripts of the Host-authorized roots and their subagents in a workspace or project scope.
 *
 * The scope is an exact file set, not the folders those files sit in: a sessions folder can hold
 * transcripts of workspaces the caller was not authorized for, and a directory prefix would sweep
 * them in. Unlike `usageReferences` this never refuses an active root — a running session must not
 * hide the usage scope it belongs to — and it never refuses a relocating root for the same reason.
 */
export function usageSessionFiles(registry: RegistryState, authorized: readonly { workspaceId: string; projectId: string }[], query: UsageQueryResult): { file: string; sessionId: string; role: 'root' | 'subagent' }[] {
  registry.ensureOpen();
  const scopes = new Map(authorized.map(scope => [scope.workspaceId, scope.projectId]));
  const files = new Map<string, { sessionId: string; role: 'root' | 'subagent' }>();
  const inventory = registry.references.list();
  if (inventory.errors.length) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session inventory reported restore errors');
  for (const root of inventory.items) {
    if (scopes.get(root.workspaceId) !== root.projectId
      || (query.workspaceId !== undefined && query.workspaceId !== root.workspaceId)
      || (query.projectId !== undefined && query.projectId !== root.projectId)) continue;
    files.set(root.sessionFile, { sessionId: root.rootSessionId, role: 'root' });
    for (const child of registry.references.listSubagents(root.rootSessionId)) {
      if (child.rootSessionId !== root.rootSessionId || child.workspaceId !== root.workspaceId || child.projectId !== root.projectId)
        throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The subagent reference does not belong to this root session');
      // A fork's child transcript can share a file with its root; the root role wins.
      if (files.get(child.sessionFile)?.role !== 'root') files.set(child.sessionFile, { sessionId: child.childSessionId, role: 'subagent' });
    }
  }
  return [...files].map(([file, entry]) => ({ file, sessionId: entry.sessionId, role: entry.role }));
}

export function usageReferences(registry: RegistryState, authorized: readonly { workspaceId: string; projectId: string }[], query: UsageQueryResult): UsageSessionReference[] {
  registry.ensureOpen();
  const scopes = new Map(authorized.map(scope => [scope.workspaceId, scope.projectId]));
  const result: UsageSessionReference[] = [];
  const inventory = registry.references.list();
  if (inventory.errors.length) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session inventory reported restore errors');
  for (const root of inventory.items) {
    if (scopes.get(root.workspaceId) !== root.projectId
      || (query.workspaceId !== undefined && query.workspaceId !== root.workspaceId)
      || (query.projectId !== undefined && query.projectId !== root.projectId)) continue;
    if (registry.controls.has(root.rootSessionId) || registry.references.relocation(root.rootSessionId)) throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The root session is controlled or relocating');
    const common = {
      rootSessionId: root.rootSessionId, workspaceId: root.workspaceId, projectId: root.projectId,
      cwd: root.cwd, agentDirectory: root.agentDirectory, sessionsDirectory: root.sessionsDirectory
    };
    result.push({ ...common, sessionId: root.rootSessionId, sessionFile: root.sessionFile, parentSessionId: root.parentSessionId });
    for (const child of registry.references.listSubagents(root.rootSessionId)) {
      if (child.rootSessionId !== root.rootSessionId || child.workspaceId !== root.workspaceId || child.projectId !== root.projectId)
        throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The subagent reference does not belong to this root session');
      result.push({ ...common, sessionId: child.childSessionId, sessionFile: child.sessionFile, parentSessionId: child.parentSessionId });
    }
  }
  return result;
}
