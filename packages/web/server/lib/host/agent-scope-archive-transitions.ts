import { z } from 'zod';
import { EntityIdSchema } from '@ohpichamber/agent-contract';
import { MetadataWriteError, withTransaction } from './metadata-sqlite.js';
import {
  WorktreeArchiveKeySchema, SessionArchiveRowSchema, RevisionOnlyRowSchema, writeFailure, type WorktreeArchiveKey,
  type WorktreeArchiveBinding,
} from './agent-scope-records.js';
import type { ScopeAccess } from './agent-scope-access.js';

export const createArchiveTransitions = (access: ScopeAccess) => {
  const { db, lifecycle, readSession, readWorktreeArchive } = access;

  const setWorktreeArchivePhase = (key: WorktreeArchiveKey, claimId: string, revision: number, phase: string): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      const allowed = z.enum(['archiving', 'removal_pending', 'archived', 'partial', 'restoring', 'deleting', 'finalizing']).parse(phase);
      return withTransaction(db, () => {
        const result = db.prepare(`UPDATE host_worktree_archives SET phase = ?, revision = revision + 1
          WHERE host_project_id = ? AND archive_id = ? AND claim_id = ? AND revision = ?`)
          .run(allowed, value.hostProjectId, value.archiveId, EntityIdSchema.parse(claimId), revision);
        if (result.changes !== 1) throw new MetadataWriteError('Archive claim or revision is stale');
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const archiveWorktreeSessions = (key: WorktreeArchiveKey, claimId: string, archivedAt: number): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      const timestamp = z.number().int().positive().refine(Number.isSafeInteger).parse(archivedAt);
      return withTransaction(db, () => {
        const binding = readWorktreeArchive(value);
        if (!binding || binding.claimId !== EntityIdSchema.parse(claimId) || binding.phase !== 'capturing') {
          throw new MetadataWriteError('Archive capture claim is stale');
        }
        for (const item of binding.sessions) {
          const scope = readSession(item.sessionId);
          if (!scope || scope.workspaceId !== item.workspaceId || scope.agentDirectoryId !== item.agentDirectoryId
            || scope.rootSessionId !== item.rootSessionId || scope.projectId !== binding.projectId) {
            throw new MetadataWriteError('Archive session scope changed');
          }
          const rawCurrent = db.prepare('SELECT revision, archived_at FROM session_archive WHERE session_id = ?').get(item.sessionId);
          const current = rawCurrent ? SessionArchiveRowSchema.parse(rawCurrent) : null;
          if ((current ? String(current.revision) : null) !== item.originalArchiveRevision
            || (current?.archived_at ?? null) !== item.originalArchivedAt) {
            throw new MetadataWriteError('Archive session state changed');
          }
          if (item.originalArchivedAt !== null) continue;
          db.prepare(`INSERT INTO session_archive (session_id, revision, archived_at) VALUES (?, 1, ?)
            ON CONFLICT(session_id) DO UPDATE SET revision = session_archive.revision + 1, archived_at = excluded.archived_at`)
            .run(item.sessionId, timestamp);
          const updated = RevisionOnlyRowSchema.parse(db.prepare('SELECT revision FROM session_archive WHERE session_id = ?').get(item.sessionId));
          db.prepare(`UPDATE host_worktree_archive_sessions SET progress = 'archived', expected_archive_revision = ?
            WHERE host_project_id = ? AND archive_id = ? AND session_id = ?`)
            .run(String(updated.revision), value.hostProjectId, value.archiveId, item.sessionId);
        }
        db.prepare(`UPDATE host_worktree_archives SET phase = 'archiving', revision = revision + 1
          WHERE host_project_id = ? AND archive_id = ?`).run(value.hostProjectId, value.archiveId);
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const rollbackWorktreeSessions = (key: WorktreeArchiveKey, claimId: string, partial: boolean): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      return withTransaction(db, () => {
        const binding = readWorktreeArchive(value);
        if (!binding || binding.claimId !== EntityIdSchema.parse(claimId)) throw new MetadataWriteError('Archive rollback claim is stale');
        for (const item of binding.sessions) {
          if (item.progress !== 'archived') continue;
          const result = db.prepare(`UPDATE session_archive SET archived_at = NULL, revision = revision + 1
            WHERE session_id = ? AND revision = ? AND archived_at IS NOT NULL`).run(item.sessionId, item.expectedArchiveRevision);
          if (result.changes !== 1) throw new MetadataWriteError('Archive rollback state changed');
          db.prepare(`UPDATE host_worktree_archive_sessions SET progress = 'pending', expected_archive_revision = NULL
            WHERE host_project_id = ? AND archive_id = ? AND session_id = ?`)
            .run(value.hostProjectId, value.archiveId, item.sessionId);
        }
        db.prepare(`UPDATE host_worktree_archives SET phase = ?, revision = revision + 1, claim_id = NULL, claim_generation = NULL
          WHERE host_project_id = ? AND archive_id = ?`).run(partial ? 'partial' : 'finalizing', value.hostProjectId, value.archiveId);
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const finishWorktreeArchive = (key: WorktreeArchiveKey, claimId: string): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      return withTransaction(db, () => {
        const result = db.prepare(`UPDATE host_worktree_archives SET phase = 'archived', revision = revision + 1,
          claim_id = NULL, claim_generation = NULL WHERE host_project_id = ? AND archive_id = ?
          AND claim_id = ? AND phase = 'removal_pending'`)
          .run(value.hostProjectId, value.archiveId, EntityIdSchema.parse(claimId));
        if (result.changes !== 1) throw new MetadataWriteError('Archive completion claim is stale');
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const markWorktreeArchiveDeleteFinalizing = (key: WorktreeArchiveKey, claimId: string, revision: number, deleteBranch: boolean): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      return withTransaction(db, () => {
        const result = db.prepare(`UPDATE host_worktree_archives SET phase = 'finalizing', delete_branch_requested = ?, revision = revision + 1
          WHERE host_project_id = ? AND archive_id = ? AND claim_id = ? AND revision = ? AND phase IN ('deleting', 'finalizing')`)
          .run(deleteBranch ? 1 : 0, value.hostProjectId, value.archiveId, EntityIdSchema.parse(claimId), revision);
        if (result.changes !== 1) throw new MetadataWriteError('Archive delete finalization claim is stale');
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const markWorktreeArchiveDeleteCasCompleted = (key: WorktreeArchiveKey, claimId: string, revision: number): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      return withTransaction(db, () => {
        const result = db.prepare(`UPDATE host_worktree_archives SET delete_cas_completed = 1, revision = revision + 1
          WHERE host_project_id = ? AND archive_id = ? AND claim_id = ? AND revision = ? AND phase = 'finalizing'`)
          .run(value.hostProjectId, value.archiveId, EntityIdSchema.parse(claimId), revision);
        if (result.changes !== 1) throw new MetadataWriteError('Archive delete CAS completion is stale');
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const markWorktreeArchiveRestoreCasStarted = (key: WorktreeArchiveKey, claimId: string, revision: number): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      return withTransaction(db, () => {
        const result = db.prepare(`UPDATE host_worktree_archives SET restore_cas_started = 1, revision = revision + 1
          WHERE host_project_id = ? AND archive_id = ? AND claim_id = ? AND revision = ? AND phase = 'finalizing'`)
          .run(value.hostProjectId, value.archiveId, EntityIdSchema.parse(claimId), revision);
        if (result.changes !== 1) throw new MetadataWriteError('Archive restore CAS intent is stale');
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const markWorktreeArchiveRestoreCasCompleted = (key: WorktreeArchiveKey, claimId: string, revision: number): Promise<WorktreeArchiveBinding | null> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      return withTransaction(db, () => {
        const result = db.prepare(`UPDATE host_worktree_archives SET restore_cas_completed = 1, revision = revision + 1
          WHERE host_project_id = ? AND archive_id = ? AND claim_id = ? AND revision = ? AND phase = 'finalizing'`)
          .run(value.hostProjectId, value.archiveId, EntityIdSchema.parse(claimId), revision);
        if (result.changes !== 1) throw new MetadataWriteError('Archive restore CAS completion is stale');
        return readWorktreeArchive(value);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const discardWorktreeArchive = (key: WorktreeArchiveKey): Promise<void> => lifecycle.run(() => {
    try {
      const value = WorktreeArchiveKeySchema.parse(key);
      return withTransaction(db, () => {
        const binding = readWorktreeArchive(value);
        if (!binding || binding.phase !== 'finalizing' || binding.claimId !== null) {
          throw new MetadataWriteError('Archive cleanup is not authorized');
        }
        db.prepare('DELETE FROM host_worktree_archive_sessions WHERE host_project_id = ? AND archive_id = ?')
          .run(value.hostProjectId, value.archiveId);
        db.prepare('DELETE FROM host_worktree_archives WHERE host_project_id = ? AND archive_id = ?')
          .run(value.hostProjectId, value.archiveId);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });

  return {
    setWorktreeArchivePhase, archiveWorktreeSessions, rollbackWorktreeSessions, finishWorktreeArchive,
    markWorktreeArchiveDeleteFinalizing, markWorktreeArchiveDeleteCasCompleted,
    markWorktreeArchiveRestoreCasStarted, markWorktreeArchiveRestoreCasCompleted, discardWorktreeArchive,
  };
};
