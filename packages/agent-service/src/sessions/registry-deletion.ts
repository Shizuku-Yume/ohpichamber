import { access, lstat, realpath, rm } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import { WorkerOperationError } from '../supervisor/workers.ts';
import { readSubagentIdentity, subagentKey } from './subagent-lifecycle.ts';
import type { RegistryState } from './registry-state.ts';
import { coldRoot } from './registry-history.ts';

export async function deleteWorktreeArchiveFamily(registry: RegistryState, sessionId: string, expected: { operationId: string; projectId: string; workspaceId: string; agentDirectoryId: string; sessionIds: string[] }) {
  registry.ensureOpen();
  if (registry.deleting.has(sessionId) || registry.controls.has(sessionId) || registry.openings.has(sessionId) || registry.pendingRuns.has(sessionId)
    || registry.subagentLifecycleTails.has(sessionId) || registry.workers.info(sessionId)) throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session has a control, opening, run, subagent lifecycle, or worker in flight');
  const saved = registry.references.worktreeDelete(sessionId);
  const reference = saved?.reference ?? registry.references.get(sessionId);
  if (!reference) throw new WorkerOperationError(404, 'SESSION_NOT_FOUND', 'The session reference is not registered');
  const children = saved?.children ?? registry.references.listSubagents(sessionId);
  const ids = [sessionId, ...children.map(child => child.childSessionId)].sort();
  if ((saved && saved.operationId !== expected.operationId) || registry.references.relocation(sessionId)
    || reference.projectId !== expected.projectId || reference.workspaceId !== expected.workspaceId
    || reference.agentDirectoryId !== expected.agentDirectoryId || new Set(ids).size !== ids.length
    || JSON.stringify(ids) !== JSON.stringify([...expected.sessionIds].sort())
    || children.some(child => child.rootSessionId !== sessionId || child.projectId !== reference.projectId || child.workspaceId !== reference.workspaceId))
    throw new WorkerOperationError(409, 'SESSION_RELOCATION_CONFLICT', 'The worktree delete request does not match the recorded reference');
  if (saved?.state === 'completed') {
    await registry.onSessionDeleted?.(ids);
    return { operationId: expected.operationId, sessionId, deletedSessionIds: ids };
  }
  registry.deleting.add(sessionId);
  try {
    return await registry.workers.withStoppedRoot(sessionId, async () => {
      try { await access(reference.cwd); throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The workspace directory is still reachable, so the delete is refused'); }
      catch (error) {
        if (error instanceof WorkerOperationError) throw error;
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session directory could not be inspected');
      }
      const entry = registry.entries.get(sessionId);
      if (entry?.state !== 'unloaded' && entry?.opened?.journal.runtime().activeRunId !== null && entry?.opened) throw new WorkerOperationError(409, 'RUN_ACTIVE', 'The session has an active run');
      const rootFile = reference.sessionFile;
      if (!isAbsolute(rootFile) || !rootFile.endsWith('.jsonl')) throw new WorkerOperationError(409, 'SESSION_RELOCATION_CONFLICT', 'The session file is not an absolute .jsonl path');
      const storage = reference.sessionsDirectory ?? SessionManager.getDefaultSessionDir(reference.cwd, reference.agentDirectory);
      const storagePath = await realpath(storage);
      const storageRelative = relative(storagePath, rootFile);
      if (!storageRelative || storageRelative === '..' || storageRelative.startsWith(`..${sep}`) || isAbsolute(storageRelative))
        throw new WorkerOperationError(409, 'SESSION_RELOCATION_CONFLICT', 'The session file is outside the session storage directory');
      let rootExists = true;
      try { await access(rootFile); } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session file could not be inspected');
        rootExists = false;
      }
      if (!rootExists && !saved) throw new WorkerOperationError(409, 'SESSION_RELOCATION_CONFLICT', 'The root session file and its record are both gone');
      if (rootExists) {
        if (await realpath(rootFile) !== rootFile) throw new WorkerOperationError(409, 'SESSION_RELOCATION_CONFLICT', 'The session file path is not canonical');
        const rootIdentity = await readSubagentIdentity(rootFile);
        if (!rootIdentity || (saved && rootIdentity.childSessionId !== saved.nativeSessionId)
          || registry.references.list().items.some(other => other.rootSessionId !== sessionId && other.sessionFile === rootFile))
          throw new WorkerOperationError(409, 'SESSION_RELOCATION_CONFLICT', 'The root session identity does not match its recorded reference');
        const paths = new Map<string, string>([[sessionId, rootFile], ...children.map(child => [child.childSessionId, child.sessionFile] as const)]);
        const artifacts = rootFile.slice(0, -6);
        for (const child of children) {
          const childRelative = relative(artifacts, child.sessionFile);
          if (!childRelative || childRelative === '..' || childRelative.startsWith(`..${sep}`) || isAbsolute(childRelative)
            || await realpath(child.sessionFile) !== child.sessionFile) throw new WorkerOperationError(409, 'SESSION_RELOCATION_CONFLICT', 'The subagent session file is outside the artifact directory or not canonical');
          const identity = await readSubagentIdentity(child.sessionFile);
          if (!identity || identity.childSessionId !== child.childSessionId || identity.parentSessionFile !== paths.get(child.parentSessionId))
            throw new WorkerOperationError(409, 'SESSION_RELOCATION_CONFLICT', 'The subagent identity does not match its recorded reference');
        }
        if (!saved) {
          let artifactIdentity = null;
          try {
            const stat = await lstat(artifacts, { bigint: true });
            if (!stat.isDirectory() || await realpath(artifacts) !== artifacts) throw new WorkerOperationError(409, 'SESSION_RELOCATION_CONFLICT', 'The artifact directory is not canonical');
            artifactIdentity = { device: stat.dev.toString(), inode: stat.ino.toString() };
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
          }
          await registry.references.beginWorktreeDelete({ operationId: expected.operationId, nativeSessionId: rootIdentity.childSessionId, reference, children, artifacts: artifactIdentity, state: 'pending' });
        }
        const manager = SessionManager.create(reference.cwd, reference.sessionsDirectory);
        try { await manager.dropSession(rootFile); } finally { await manager.close(); }
      }
      // The SDK unlinks the transcript before removing its sibling artifact tree.
      // Resume that cleanup only for the exact directory captured before deletion.
      try {
        const artifactPath = rootFile.slice(0, -6);
        const stat = await lstat(artifactPath, { bigint: true });
        const identity = (saved ?? registry.references.worktreeDelete(sessionId))?.artifacts;
        if (!identity || !stat.isDirectory() || stat.dev.toString() !== identity.device || stat.ino.toString() !== identity.inode
          || await realpath(artifactPath) !== artifactPath) throw new WorkerOperationError(409, 'SESSION_RELOCATION_CONFLICT', 'The artifact path does not match its recorded identity');
        await rm(artifactPath, { recursive: true });
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
      await registry.references.completeWorktreeDelete(sessionId, expected.operationId);
      if (entry?.state !== 'unloaded') entry?.opened?.journal.close();
      registry.interactions.closeSession(sessionId);
      registry.entries.delete(sessionId);
      for (const child of children) registry.subagents.delete(subagentKey(child.rootSessionId, child.subagentId));
      await registry.onSessionDeleted?.(ids);
      return { operationId: expected.operationId, sessionId, deletedSessionIds: ids };
    });
  } finally { registry.deleting.delete(sessionId); }
}

export async function retireWorktreeArchiveDelete(registry: RegistryState, sessionId: string, expected: { operationId: string; projectId: string; workspaceId: string; agentDirectoryId: string; sessionIds: string[] }): Promise<void> {
  const intent = registry.references.worktreeDelete(sessionId);
  if (intent && (intent.state !== 'completed' || intent.operationId !== expected.operationId || intent.reference.projectId !== expected.projectId
    || intent.reference.workspaceId !== expected.workspaceId || intent.reference.agentDirectoryId !== expected.agentDirectoryId
    || JSON.stringify([sessionId, ...intent.children.map(child => child.childSessionId)].sort()) !== JSON.stringify([...expected.sessionIds].sort())))
    throw new WorkerOperationError(409, 'SESSION_RELOCATION_CONFLICT', 'The recorded relocation intent does not match this request');
  await registry.references.retireWorktreeDelete(sessionId, expected.operationId);
  await registry.onSessionDeleted?.([sessionId, ...expected.sessionIds]);
}

export async function deleteSession(registry: RegistryState, sessionId: string) {
  registry.ensureOpen();
  registry.assertWritable(sessionId);
  const opening = registry.openings.get(sessionId);
  if (opening) await opening;
  registry.assertControlAvailable(sessionId);
  // A live worker holds unflushed transcript writes, so it must flush and
  // stop before its file is dropped. Without one there is nothing to flush:
  // the eviction and exit paths settle persistence before the worker leaves,
  // and spawning a replacement only to stop it again doubles the delete cost
  // and evicts an unrelated warm worker at capacity.
  if (!registry.workers.info(sessionId)) return dropColdSession(registry, sessionId);
  const reference = registry.references.get(sessionId);
  const journal = registry.journal(sessionId);
  if (journal.runtime().activeRunId !== null || registry.pendingRuns.has(sessionId)) throw new WorkerOperationError(409, 'RUN_ACTIVE', 'The session already has an active or pending run');
  registry.controls.add(sessionId);
  registry.deleting.add(sessionId);
  try {
    await registry.subagentLifecycleTails.get(sessionId);
    if (!reference) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session reference is not registered');
    const result = await registry.workers.request(sessionId, { type: 'delete.prepare' });
    if (result.type !== 'delete.prepare' || result.sessionFile !== reference.sessionFile) throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested session deletion.');
    await registry.workers.stop(sessionId);
    // Native disposal can write exit diagnostics to the transcript.
    await registry.workers.withStoppedRoot(sessionId, async () => {
      // Inside the worker root lock: an open that slipped past the entry
      // check during the stop — its admission began before the openings
      // registration — must refuse this drop rather than lose its transcript
      // underneath the worker it is about to spawn.
      if (registry.openings.has(sessionId)) throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is being reopened');
      const manager = SessionManager.create(reference.cwd, reference.sessionsDirectory);
      try { await manager.dropSession(reference.sessionFile); } finally { await manager.close(); }
    });
    registry.entries.delete(sessionId);
    for (const [key, record] of registry.subagents) if (record.rootSessionId === sessionId || record.childSessionId === sessionId) registry.subagents.delete(key);
    await registry.references.removeSubagents(sessionId);
    registry.interactions.closeSession(sessionId);
    journal.close();
    await registry.references.remove(sessionId);
    // A listed native record must not outlive its deleted transcript and
    // resurrect a reference on the next reopen.
    registry.nativeCold.delete(sessionId);
    const deletedSessionIds = [sessionId];
    await registry.onSessionDeleted?.(deletedSessionIds);
    return { sessionId, deletedSessionIds };
  } finally {
    registry.deleting.delete(sessionId);
    registry.controls.delete(sessionId);
  }
}

/**
 * Delete a session whose worker is not running: nothing exists that could
 * flush transcript writes, so the transcript is dropped directly. The run
 * check is structural instead of projected — a pending admission is the only
 * run a workerless session can still gain, and `withStoppedRoot` refuses the
 * drop if a worker registers for this root while it is in flight.
 */
async function dropColdSession(registry: RegistryState, sessionId: string) {
  if (registry.pendingRuns.has(sessionId)) throw new WorkerOperationError(409, 'RUN_ACTIVE', 'The session already has an active or pending run');
  const reference = registry.references.get(sessionId) ?? (registry.nativeCold.has(sessionId) ? coldRoot(registry, sessionId).reference : undefined);
  if (!reference) throw new WorkerOperationError(404, 'SESSION_NOT_FOUND', 'Session not found');
  registry.controls.add(sessionId);
  registry.deleting.add(sessionId);
  try {
    await registry.subagentLifecycleTails.get(sessionId);
    await registry.workers.withStoppedRoot(sessionId, async () => {
      // Inside the worker root lock, no open of this root may be in flight:
      // one that registered after the entry check would spawn its worker on
      // the transcript this drop is about to remove.
      if (registry.openings.has(sessionId)) throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session is being reopened');
      const manager = SessionManager.create(reference.cwd, reference.sessionsDirectory);
      try { await manager.dropSession(reference.sessionFile); } finally { await manager.close(); }
    });
    const entry = registry.entries.get(sessionId);
    if (entry?.state !== 'unloaded') entry?.opened?.journal.close();
    registry.entries.delete(sessionId);
    for (const [key, record] of registry.subagents) if (record.rootSessionId === sessionId || record.childSessionId === sessionId) registry.subagents.delete(key);
    await registry.references.removeSubagents(sessionId);
    registry.interactions.closeSession(sessionId);
    await registry.references.remove(sessionId);
    // A listed native record must not outlive its deleted transcript and
    // resurrect a reference on the next reopen.
    registry.nativeCold.delete(sessionId);
    const deletedSessionIds = [sessionId];
    await registry.onSessionDeleted?.(deletedSessionIds);
    return { sessionId, deletedSessionIds };
  } finally {
    registry.deleting.delete(sessionId);
    registry.controls.delete(sessionId);
  }
}
