import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { EntityIdSchema } from '@ohpichamber/agent-contract';
import { MetadataCorruptError, MetadataWriteError, withTransaction } from './metadata-sqlite.js';
import {
  WorktreeArchiveKeySchema, WorktreeArchiveCreateSchema, ErrorCodeSchema, SessionArchiveRowSchema, CountRowSchema,
  RestoreFingerprintSchema, unpinnedRestore, readFailure, writeFailure, type WorktreeArchiveKey,
  type WorktreeArchiveCreateInput, type WorktreeArchiveBinding, type ClaimWorktreeArchiveInput,
  type PinWorktreeRestoreInput, type ReserveWorktreeArchiveDeleteResult,
} from './agent-scope-records.js';
import type { ScopeAccess } from './agent-scope-access.js';

export const createArchiveClaims = (access: ScopeAccess) => {
  const {
    db, lifecycle, readWorkspace, readFamily, assertWorktreeScopeAvailable, assertNoPendingScopeMutation,
    readWorktreeArchive, listCheckoutSessions,
  } = access;

  const createWorktreeArchive = (input: WorktreeArchiveCreateInput): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveCreateSchema.parse(input);
      if (value.archiveRef !== `refs/ohpichamber/archive/${value.archiveId}`) {
        throw new MetadataWriteError('Archive ref does not match its identity');
      }
      return withTransaction(db, () => {
        const anchor = readWorkspace(value.anchorWorkspaceId);
        if (!anchor || anchor.hostProjectId !== value.hostProjectId) {
          throw new MetadataWriteError('Archive anchor is outside its Host project');
        }
        const key = { hostProjectId: value.hostProjectId, archiveId: value.archiveId };
        const existing = readWorktreeArchive(key);
        if (existing) {
          if (existing.archiveRef !== value.archiveRef || existing.snapshotCommit !== value.snapshotCommit
            || existing.anchorWorkspaceId !== value.anchorWorkspaceId || existing.claimId !== value.claimId) {
            throw new MetadataWriteError('Archive identity is already bound to another operation');
          }
          return existing;
        }
        assertNoPendingScopeMutation(anchor.cwd);
        assertWorktreeScopeAvailable(anchor.cwd, undefined, true);
        db.prepare(`INSERT INTO host_worktree_archives
          (host_project_id, archive_id, archive_ref, snapshot_commit, project_id, anchor_workspace_id,
           phase, revision, claim_id, claim_generation, branch_name, branch_oid)
          VALUES (?, ?, ?, ?, ?, ?, 'capturing', 1, ?, ?, ?, ?)`)
          .run(value.hostProjectId, value.archiveId, value.archiveRef, value.snapshotCommit, anchor.projectId,
            anchor.workspaceId, value.claimId, value.claimGeneration, value.branchName, value.branchOid);
        const insert = db.prepare(`INSERT INTO host_worktree_archive_sessions
          (host_project_id, archive_id, session_id, root_session_id, workspace_id, agent_directory_id,
           original_archive_revision, original_archived_at, progress) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`);
        for (const session of listCheckoutSessions(anchor)) {
          const rawArchive = db.prepare('SELECT revision, archived_at FROM session_archive WHERE session_id = ?').get(session.sessionId);
          const archive = rawArchive ? SessionArchiveRowSchema.parse(rawArchive) : null;
          insert.run(value.hostProjectId, value.archiveId, session.sessionId, session.rootSessionId,
            session.workspaceId, session.agentDirectoryId, archive ? String(archive.revision) : null, archive?.archived_at ?? null);
        }
        return readWorktreeArchive(key);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const getWorktreeArchive = (key: WorktreeArchiveKey): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try { return readWorktreeArchive(key); } catch (error) { throw readFailure(error instanceof Error ? error : String(error)); }
  });
  const claimWorktreeArchive = (
    key: WorktreeArchiveKey,
    { claimId, claimGeneration, revision, phase }: ClaimWorktreeArchiveInput,
  ): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      const id = EntityIdSchema.parse(claimId);
      const generation = EntityIdSchema.parse(claimGeneration);
      const nextPhase = z.enum(['restoring', 'deleting']).parse(phase);
      return withTransaction(db, () => {
        const binding = readWorktreeArchive(value);
        if (!binding || binding.revision !== revision || !['archived', 'partial', nextPhase, 'finalizing', 'removal_pending'].includes(binding.phase)
          || (binding.phase === 'removal_pending' && nextPhase !== 'restoring' && nextPhase !== 'deleting')) {
          throw new MetadataWriteError('Archive claim or revision is stale');
        }
        if (binding.phase === 'removal_pending') {
          const match = /^host_(\d+)_/.exec(binding.claimGeneration ?? '');
          const pid = match ? Number(match[1]) : 0;
          if (!Number.isSafeInteger(pid) || pid <= 0) throw new MetadataWriteError('Archive removal owner cannot be verified');
          try { process.kill(pid, 0); throw new MetadataWriteError('Archive removal owner is still alive'); } catch (error) {
            const code = ErrorCodeSchema.safeParse(error);
            if (!code.success || code.data.code !== 'ESRCH') throw error;
          }
          const source = readWorkspace(binding.anchorWorkspaceId);
          const pending = CountRowSchema.parse(
            db.prepare("SELECT COUNT(*) AS count FROM host_worktree_archive_sessions WHERE host_project_id = ? AND archive_id = ? AND progress NOT IN ('archived', 'deleted', 'skipped') AND original_archived_at IS NULL")
              .get(value.hostProjectId, value.archiveId),
          );
          if (!source || fs.existsSync(source.cwd) || pending.count !== 0) throw new MetadataWriteError('Archive removal outcome is not recoverable');
        }
        const source = readWorkspace(binding.anchorWorkspaceId);
        const target = binding.targetWorkspaceId ? readWorkspace(binding.targetWorkspaceId) : null;
        if ((!source && binding.phase !== 'removal_pending') || (binding.targetWorkspaceId && !target)) throw new MetadataWriteError('Archive scope is unavailable');
        if (source) assertNoPendingScopeMutation(source.cwd, binding);
        if (target) assertNoPendingScopeMutation(target.cwd, binding);
        if (binding.claimId !== null) {
          const match = /^host_(\d+)_/.exec(binding.claimGeneration ?? '');
          const pid = match ? Number(match[1]) : 0;
          if (!Number.isSafeInteger(pid) || pid <= 0) throw new MetadataWriteError('Archive claim owner cannot be verified');
          try { process.kill(pid, 0); throw new MetadataWriteError('Archive claim owner is still alive'); } catch (error) {
            const code = ErrorCodeSchema.safeParse(error);
            if (!code.success || code.data.code !== 'ESRCH') throw error;
          }
        }
        const updated = db.prepare(`UPDATE host_worktree_archives SET claim_id = ?, claim_generation = ?, phase = ?, revision = revision + 1
          WHERE host_project_id = ? AND archive_id = ? AND revision = ? AND claim_id IS ?`)
          .run(id, generation, binding.phase === 'finalizing' && nextPhase === 'restoring' ? 'finalizing' : nextPhase, value.hostProjectId, value.archiveId, revision, binding.claimId);
        if (updated.changes !== 1) throw new MetadataWriteError('Archive claim or revision is stale');
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const pinWorktreeRestore = (
    key: WorktreeArchiveKey,
    { claimId, revision, targetWorkspaceId, preapplyHead, preapplyFingerprint, expectedFingerprint, recovery = false }: PinWorktreeRestoreInput,
  ): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      const id = EntityIdSchema.parse(claimId);
      const targetId = EntityIdSchema.parse(targetWorkspaceId);
      const head = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/).parse(preapplyHead);
      const before = RestoreFingerprintSchema.parse(preapplyFingerprint);
      const expected = RestoreFingerprintSchema.parse(expectedFingerprint);
      if (before.head !== head || expected.head !== head) throw new MetadataWriteError('Restore fingerprints do not match target HEAD');
      return withTransaction(db, () => {
        const binding = readWorktreeArchive(value);
        const source = binding ? readWorkspace(binding.anchorWorkspaceId) : null;
        const target = readWorkspace(targetId);
        if (!binding || binding.claimId !== id || binding.revision !== revision || binding.phase !== 'restoring'
          || (!recovery && binding.targetWorkspaceId !== null) || !source || !target || source.projectId !== target.projectId
          || source.agentDirectoryId !== target.agentDirectoryId
          || (recovery && (!binding.targetWorkspaceId || binding.targetWorkspaceId === targetId || binding.preapplyHead !== head
            || binding.preapplyFingerprint !== JSON.stringify(before) || binding.expectedFingerprint !== JSON.stringify(expected)
            || binding.sessions.some((item) => ['move_intent', 'restored'].includes(item.progress))))) {
          throw new MetadataWriteError('Restore target or archive claim is stale');
        }
        assertNoPendingScopeMutation(target.cwd);
        assertWorktreeScopeAvailable(target.cwd, id, true);
        const updated = db.prepare(`UPDATE host_worktree_archives SET target_workspace_id = ?, preapply_head = ?,
          preapply_fingerprint = ?, expected_fingerprint = ?, apply_attempted = 0, revision = revision + 1
          WHERE host_project_id = ? AND archive_id = ? AND claim_id = ? AND revision = ? AND target_workspace_id IS ?`)
          .run(targetId, head, JSON.stringify(before), JSON.stringify(expected), value.hostProjectId, value.archiveId, id, revision, binding.targetWorkspaceId);
        if (updated.changes !== 1) throw new MetadataWriteError('Restore target or archive claim is stale');
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const markWorktreeRestoreAttempted = (key: WorktreeArchiveKey, claimId: string, revision: number): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      return withTransaction(db, () => {
        const result = db.prepare(`UPDATE host_worktree_archives SET apply_attempted = 1, revision = revision + 1
          WHERE host_project_id = ? AND archive_id = ? AND claim_id = ? AND revision = ?
            AND phase = 'restoring' AND target_workspace_id IS NOT NULL AND apply_attempted = 0`)
          .run(value.hostProjectId, value.archiveId, EntityIdSchema.parse(claimId), revision);
        if (result.changes !== 1) throw new MetadataWriteError('Restore attempt or archive claim is stale');
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const releaseWorktreeArchiveClaim = (key: WorktreeArchiveKey, claimId: string): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      return withTransaction(db, () => {
        db.prepare(`UPDATE host_worktree_archives SET phase = CASE WHEN ${unpinnedRestore} THEN 'archived' ELSE phase END,
          claim_id = NULL, claim_generation = NULL, revision = revision + 1
          WHERE host_project_id = ? AND archive_id = ? AND claim_id = ?`).run(value.hostProjectId, value.archiveId, EntityIdSchema.parse(claimId));
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const markWorktreeRestoreMove = (key: WorktreeArchiveKey, claimId: string, rootSessionId: string): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      const root = EntityIdSchema.parse(rootSessionId);
      return withTransaction(db, () => {
        const binding = readWorktreeArchive(value);
        if (!binding || binding.claimId !== EntityIdSchema.parse(claimId) || binding.phase !== 'restoring' || !binding.targetWorkspaceId) {
          throw new MetadataWriteError('Restore claim is stale');
        }
        const rows = binding.sessions.filter((item) => item.rootSessionId === root);
        if (!rows.length || rows.some((item) => !['pending', 'archived', 'move_intent'].includes(item.progress))) {
          throw new MetadataWriteError('Restore family progress changed');
        }
        db.prepare("UPDATE host_worktree_archive_sessions SET progress = 'move_intent' WHERE host_project_id = ? AND archive_id = ? AND root_session_id = ?")
          .run(value.hostProjectId, value.archiveId, root);
        db.prepare('UPDATE host_worktree_archives SET revision = revision + 1 WHERE host_project_id = ? AND archive_id = ?').run(value.hostProjectId, value.archiveId);
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const completeWorktreeRestoreFamily = (key: WorktreeArchiveKey, claimId: string, rootSessionId: string): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      const root = EntityIdSchema.parse(rootSessionId);
      return withTransaction(db, () => {
        const binding = readWorktreeArchive(value);
        if (!binding || binding.claimId !== EntityIdSchema.parse(claimId) || binding.phase !== 'restoring' || !binding.targetWorkspaceId) {
          throw new MetadataWriteError('Restore claim is stale');
        }
        const captured = binding.sessions.filter((item) => item.rootSessionId === root);
        const family = readFamily(root);
        if (!captured.length || family.length !== captured.length || captured.some((item) => {
          const scope = family.find((member) => member.sessionId === item.sessionId);
          return !scope || scope.workspaceId !== binding.targetWorkspaceId || scope.projectId !== binding.projectId || scope.agentDirectoryId !== item.agentDirectoryId;
        })) throw new MetadataWriteError('Restored session family does not match its Host target');
        for (const item of captured) {
          if (item.progress === 'restored') continue;
          const rawCurrent = db.prepare('SELECT revision, archived_at FROM session_archive WHERE session_id = ?').get(item.sessionId);
          const current = rawCurrent ? SessionArchiveRowSchema.parse(rawCurrent) : null;
          const expected = item.expectedArchiveRevision ?? item.originalArchiveRevision;
          const restoredAlone = current?.archived_at == null;
          if (!restoredAlone && String(current.revision) !== expected) {
            throw new MetadataWriteError('Restored session archive state changed');
          }
          if (!restoredAlone && item.originalArchivedAt === null) {
            const updated = db.prepare('UPDATE session_archive SET archived_at = NULL, revision = revision + 1 WHERE session_id = ? AND revision = ? AND archived_at IS NOT NULL')
              .run(item.sessionId, expected);
            if (updated.changes !== 1) throw new MetadataWriteError('Restored session archive state changed');
          } else if (!restoredAlone && current.archived_at !== item.originalArchivedAt) {
            throw new MetadataWriteError('Previously archived session changed');
          }
          db.prepare(`UPDATE host_worktree_archive_sessions SET progress = 'restored', target_workspace_id = ?
            WHERE host_project_id = ? AND archive_id = ? AND session_id = ?`)
            .run(binding.targetWorkspaceId, value.hostProjectId, value.archiveId, item.sessionId);
        }
        db.prepare('UPDATE host_worktree_archives SET revision = revision + 1 WHERE host_project_id = ? AND archive_id = ?').run(value.hostProjectId, value.archiveId);
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const reserveWorktreeArchiveDeleteFamily = (key: WorktreeArchiveKey, claimId: string, rootSessionId: string): Promise<ReserveWorktreeArchiveDeleteResult> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      const root = EntityIdSchema.parse(rootSessionId);
      return withTransaction(db, () => {
        const binding = readWorktreeArchive(value);
        if (!binding || binding.claimId !== EntityIdSchema.parse(claimId) || binding.phase !== 'deleting') throw new MetadataWriteError('Delete claim is stale');
        const captured = binding.sessions.filter((item) => item.rootSessionId === root);
        const firstCaptured = captured[0];
        if (!firstCaptured) throw new MetadataWriteError('Delete family is not bound');
        if (captured.some((item) => item.progress === 'delete_intent')) {
          const operationId = firstCaptured.deleteOperationId;
          if (!operationId || captured.some((item) => item.progress !== 'delete_intent' || item.deleteOperationId !== operationId)) {
            throw new MetadataWriteError('Native deletion intent is inconsistent');
          }
          return { action: 'delete', binding, operationId };
        }
        if (captured.every((item) => item.progress === 'deleted' || item.progress === 'skipped')) return { action: 'done', binding };
        const family = readFamily(root);
        const eligible = family.length === captured.length && captured.every((item) => {
          const scope = family.find((member) => member.sessionId === item.sessionId);
          const rawState = db.prepare('SELECT revision, archived_at FROM session_archive WHERE session_id = ?').get(item.sessionId);
          const state = rawState ? SessionArchiveRowSchema.parse(rawState) : null;
          const other = db.prepare('SELECT 1 FROM host_worktree_archive_sessions WHERE session_id = ? AND NOT (host_project_id = ? AND archive_id = ?) LIMIT 1')
            .get(item.sessionId, value.hostProjectId, value.archiveId);
          return scope && scope.projectId === binding.projectId && scope.workspaceId === item.workspaceId && scope.agentDirectoryId === item.agentDirectoryId
            && state?.archived_at != null && String(state.revision) === (item.expectedArchiveRevision ?? item.originalArchiveRevision) && !other;
        });
        const progress = eligible ? 'delete_intent' : 'skipped';
        const operationId = eligible ? randomUUID() : null;
        db.prepare('UPDATE host_worktree_archive_sessions SET progress = ?, delete_operation_id = ? WHERE host_project_id = ? AND archive_id = ? AND root_session_id = ?')
          .run(progress, operationId, value.hostProjectId, value.archiveId, root);
        db.prepare('UPDATE host_worktree_archives SET revision = revision + 1 WHERE host_project_id = ? AND archive_id = ?').run(value.hostProjectId, value.archiveId);
        return { action: eligible ? 'delete' : 'skip', binding: readWorktreeArchive(value), operationId };
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const completeWorktreeArchiveDeleteFamily = (key: WorktreeArchiveKey, claimId: string, rootSessionId: string, deletedIds: string[]): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      const root = EntityIdSchema.parse(rootSessionId);
      const ids = z.array(EntityIdSchema).parse(deletedIds).sort();
      return withTransaction(db, () => {
        const binding = readWorktreeArchive(value);
        if (!binding || binding.claimId !== EntityIdSchema.parse(claimId) || binding.phase !== 'deleting') throw new MetadataWriteError('Delete claim is stale');
        const rows = binding.sessions.filter((item) => item.rootSessionId === root);
        if (!rows.length || rows.some((item) => item.progress !== 'delete_intent') || JSON.stringify(rows.map((item) => item.sessionId).sort()) !== JSON.stringify(ids)) {
          throw new MetadataWriteError('Native deletion acknowledgement does not match the captured family');
        }
        db.prepare("UPDATE host_worktree_archive_sessions SET progress = 'deleted' WHERE host_project_id = ? AND archive_id = ? AND root_session_id = ?")
          .run(value.hostProjectId, value.archiveId, root);
        db.prepare('DELETE FROM host_agent_sessions WHERE root_session_id = ?').run(root);
        db.prepare('UPDATE host_worktree_archives SET revision = revision + 1 WHERE host_project_id = ? AND archive_id = ?').run(value.hostProjectId, value.archiveId);
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const recheckWorktreeArchive = (key: WorktreeArchiveKey, claimId: string): Promise<WorktreeArchiveBinding> => lifecycle.run(() => {
    try {
      return withTransaction(db, () => {
        const binding = readWorktreeArchive(key);
        if (!binding || binding.claimId !== EntityIdSchema.parse(claimId)) throw new MetadataWriteError('Archive claim is stale');
        const anchor = readWorkspace(binding.anchorWorkspaceId);
        if (!anchor) throw new MetadataCorruptError('Archive anchor is missing');
        const current = listCheckoutSessions(anchor);
        if (current.length !== binding.sessions.length || current.some((session, index) => {
          const captured = binding.sessions[index];
          if (!captured) return true;
          const rawState = db.prepare('SELECT revision, archived_at FROM session_archive WHERE session_id = ?').get(session.sessionId);
          const state = rawState ? SessionArchiveRowSchema.parse(rawState) : null;
          const expectedRevision = captured.expectedArchiveRevision ?? captured.originalArchiveRevision;
          return session.sessionId !== captured.sessionId || session.rootSessionId !== captured.rootSessionId
            || session.workspaceId !== captured.workspaceId || session.agentDirectoryId !== captured.agentDirectoryId
            || (state ? String(state.revision) : null) !== expectedRevision
            || (captured.progress === 'archived' ? state?.archived_at == null : (state?.archived_at ?? null) !== captured.originalArchivedAt);
        })) throw new MetadataWriteError('The archive session scope or state changed');
        return binding;
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });

  return {
    createWorktreeArchive, getWorktreeArchive, claimWorktreeArchive, pinWorktreeRestore,
    markWorktreeRestoreAttempted, releaseWorktreeArchiveClaim, markWorktreeRestoreMove,
    completeWorktreeRestoreFamily, reserveWorktreeArchiveDeleteFamily, completeWorktreeArchiveDeleteFamily,
    recheckWorktreeArchive,
  };
};
