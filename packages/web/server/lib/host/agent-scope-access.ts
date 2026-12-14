import fs from 'node:fs';
import { EntityIdSchema } from '@ohpichamber/agent-contract';
import {
  MetadataCorruptError, MetadataWriteError, createMetadataLifecycle, withTransaction,
} from './metadata-sqlite.js';
import {
  WorkspaceRowSchema, SessionRowSchema, RelocationSchema, WorktreeArchiveKeySchema, SessionIdCamelRowSchema,
  WorktreeScopeRowSchema, AdmissionRowSchema, RelocationScanRowSchema, ArchiveRelocationOwnerRowSchema,
  WorktreeArchiveBindingRowSchema, WorktreeArchiveSessionRowSchema, isInsideOrSame, scopesOverlap, workspaceColumns,
  workspaceJoin, unpinnedRestore, parseRow, type HostWorkspaceScopeRecord, type HostSessionScopeRecord,
  type SessionRelocationRecord, type WorktreeArchiveKey, type WorktreeArchiveBinding, type AgentScopeStoreOptions,
} from './agent-scope-records.js';

export const createScopeAccess = ({
  database,
  fsPromises = fs.promises,
}: AgentScopeStoreOptions) => {
  const db = database;
  const lifecycle = createMetadataLifecycle(db, false);
  withTransaction(db, () => db.prepare(`UPDATE host_worktree_archives SET phase = 'archived', revision = revision + 1
    WHERE claim_id IS NULL AND claim_generation IS NULL AND ${unpinnedRestore}`).run());
  const pendingSessionDeletes = new Map<string, string>();
  const pendingDiscoveries = new Map<string, string>();
  const workspaceStatement = db.prepare(`SELECT ${workspaceColumns} FROM ${workspaceJoin} WHERE w.workspace_id = ?`);
  const sessionStatement = db.prepare(`SELECT ${workspaceColumns}, s.session_id AS sessionId, s.root_session_id AS rootSessionId
    FROM ${workspaceJoin} JOIN host_agent_sessions s ON w.workspace_id = s.workspace_id
    WHERE s.session_id = ? AND s.agent_directory_id = w.agent_directory_id`);
  const readWorkspace = (workspaceId: string): HostWorkspaceScopeRecord | null => {
    const row = workspaceStatement.get(workspaceId);
    if (row) return parseRow(WorkspaceRowSchema, row);
    if (db.prepare('SELECT workspace_id FROM host_agent_workspaces WHERE workspace_id = ?').get(workspaceId)) {
      throw new MetadataCorruptError('Canonical workspace refers to a missing scope owner');
    }
    return null;
  };
  const readSession = (sessionId: string): HostSessionScopeRecord | null => {
    const row = sessionStatement.get(sessionId);
    if (row) return parseRow(SessionRowSchema, row);
    if (db.prepare('SELECT session_id FROM host_agent_sessions WHERE session_id = ?').get(sessionId)) {
      throw new MetadataCorruptError('Canonical session refers to a missing or conflicting scope owner');
    }
    return null;
  };
  const readFamily = (rootSessionId: string): HostSessionScopeRecord[] => {
    const rows = db.prepare('SELECT session_id AS sessionId FROM host_agent_sessions WHERE root_session_id = ? ORDER BY session_id').all(rootSessionId);
    const members: HostSessionScopeRecord[] = [];
    for (const raw of rows) {
      const row = SessionIdCamelRowSchema.parse(raw);
      const session = readSession(EntityIdSchema.parse(row.sessionId));
      if (!session) throw new MetadataCorruptError('Canonical session family refers to a missing member');
      members.push(session);
    }
    return members;
  };
  const readRelocation = (rootSessionId: string): SessionRelocationRecord | null => {
    const row = db.prepare('SELECT root_session_id AS rootSessionId, transaction_id AS transactionId, source_workspace_id AS sourceWorkspaceId, destination_workspace_id AS destinationWorkspaceId FROM host_agent_relocations WHERE root_session_id = ?').get(rootSessionId);
    return row ? parseRow(RelocationSchema, row) : null;
  };
  const matchingRelocation = (input: SessionRelocationRecord): SessionRelocationRecord => {
    const value = RelocationSchema.parse(input);
    const pending = readRelocation(value.rootSessionId);
    if (!pending || pending.transactionId !== value.transactionId || pending.sourceWorkspaceId !== value.sourceWorkspaceId || pending.destinationWorkspaceId !== value.destinationWorkspaceId) {
      throw new MetadataWriteError('Canonical relocation intent is stale');
    }
    return value;
  };
  const matchingFamily = (rootSessionId: string, workspaceId: string): HostSessionScopeRecord[] => {
    const family = readFamily(rootSessionId);
    if (!family.some((member) => member.sessionId === rootSessionId) || family.some((member) => member.workspaceId !== workspaceId)) {
      throw new MetadataWriteError('Canonical relocation family does not match its admitted Host owner');
    }
    return family;
  };
  const assertWorktreeScopeAvailable = (directory: string, claimId?: string, subtree = false): void => {
    const rows = db.prepare(`SELECT a.claim_id AS claimId, a.phase,
      source.cwd AS sourceCwd, target.cwd AS targetCwd
      FROM host_worktree_archives a
      JOIN host_agent_workspaces source ON source.workspace_id = a.anchor_workspace_id
      LEFT JOIN host_agent_workspaces target ON target.workspace_id = a.target_workspace_id
      WHERE a.claim_id IS NOT NULL OR a.phase IN ('capturing', 'archiving', 'removal_pending', 'restoring', 'deleting', 'finalizing')`).all();
    for (const raw of rows) {
      const row = WorktreeScopeRowSchema.parse(raw);
      if (row.claimId === claimId && claimId) continue;
      if (isInsideOrSame(row.sourceCwd, directory) || (row.targetCwd && isInsideOrSame(row.targetCwd, directory))
        || (subtree && (isInsideOrSame(directory, row.sourceCwd) || (row.targetCwd && isInsideOrSame(directory, row.targetCwd))))) {
        throw Object.assign(new MetadataWriteError('The worktree archive owns this Host scope'), { code: 'COMMAND_IN_FLIGHT', status: 409 });
      }
    }
  };
  const assertNoPendingScopeMutation = (directory: string, binding: WorktreeArchiveBinding | null = null): void => {
    for (const cwd of pendingDiscoveries.values()) {
      if (scopesOverlap(directory, cwd)) throw Object.assign(new MetadataWriteError('Session discovery is in progress in this worktree'), { code: 'COMMAND_IN_FLIGHT', status: 409 });
    }
    const admissions = db.prepare('SELECT workspace_id AS workspaceId FROM host_session_admissions').all();
    for (const raw of admissions) {
      const admission = AdmissionRowSchema.parse(raw);
      const workspace = readWorkspace(admission.workspaceId);
      if (!workspace || scopesOverlap(directory, workspace.cwd)) throw Object.assign(new MetadataWriteError('A session admission is in progress or requires recovery in this worktree'), { code: 'COMMAND_IN_FLIGHT', status: 409 });
    }
    for (const cwd of pendingSessionDeletes.values()) {
      if (scopesOverlap(directory, cwd)) throw Object.assign(new MetadataWriteError('A session deletion is in progress in this worktree'), { code: 'COMMAND_IN_FLIGHT', status: 409 });
    }
    const relocations = db.prepare('SELECT root_session_id AS rootId, source_workspace_id AS sourceId, destination_workspace_id AS destinationId FROM host_agent_relocations').all();
    for (const raw of relocations) {
      const relocation = RelocationScanRowSchema.parse(raw);
      if (binding?.phase === 'restoring' && binding.targetWorkspaceId === relocation.destinationId
        && binding.sessions.some((item) => item.sessionId === relocation.rootId && item.rootSessionId === relocation.rootId
          && item.workspaceId === relocation.sourceId && item.progress === 'move_intent')) continue;
      const source = readWorkspace(relocation.sourceId);
      const destination = readWorkspace(relocation.destinationId);
      if (!source || !destination || scopesOverlap(directory, source.cwd) || scopesOverlap(directory, destination.cwd)) {
        throw Object.assign(new MetadataWriteError('A session relocation is in progress in this worktree'), { code: 'COMMAND_IN_FLIGHT', status: 409 });
      }
    }
  };
  const assertSessionWritable = (sessionId: string): void => {
    const session = readSession(EntityIdSchema.parse(sessionId));
    if (session) assertWorktreeScopeAvailable(session.cwd);
  };
  const assertArchiveRelocationOwner = (
    claimId: string | undefined,
    rootSessionId: string,
    sourceWorkspaceId: string,
    destinationWorkspaceId: string,
  ): void => {
    if (!claimId) return;
    const raw = db.prepare(`SELECT a.anchor_workspace_id AS anchorWorkspaceId, a.target_workspace_id AS targetWorkspaceId,
      s.workspace_id AS sourceWorkspaceId FROM host_worktree_archives a
      JOIN host_worktree_archive_sessions s ON s.host_project_id = a.host_project_id AND s.archive_id = a.archive_id
      WHERE a.claim_id = ? AND a.phase = 'restoring' AND s.session_id = ? AND s.root_session_id = ?`).get(
      EntityIdSchema.parse(claimId),
      rootSessionId,
      rootSessionId,
    );
    const row = raw ? ArchiveRelocationOwnerRowSchema.safeParse(raw).data : null;
    if (!row || row.sourceWorkspaceId !== sourceWorkspaceId || row.targetWorkspaceId !== destinationWorkspaceId) {
      throw new MetadataWriteError('Archive relocation is outside its claimed session and target');
    }
  };
  const captureDirectory = async (directory: string): Promise<string> => {
    const realDirectory = await fsPromises.realpath(directory);
    if (!(await fsPromises.stat(realDirectory)).isDirectory()) {
      throw new MetadataWriteError('Canonical Host scope requires an existing directory');
    }
    return realDirectory;
  };
  const readWorktreeArchive = (key: WorktreeArchiveKey): WorktreeArchiveBinding | null => {
    const value = WorktreeArchiveKeySchema.parse(key);
    const rawBinding = db.prepare(`SELECT host_project_id AS hostProjectId, archive_id AS archiveId,
      archive_ref AS archiveRef, snapshot_commit AS snapshotCommit, project_id AS projectId,
      anchor_workspace_id AS anchorWorkspaceId, phase, revision, claim_id AS claimId,
      claim_generation AS claimGeneration, target_workspace_id AS targetWorkspaceId,
      preapply_head AS preapplyHead, preapply_fingerprint AS preapplyFingerprint,
      expected_fingerprint AS expectedFingerprint, apply_attempted AS applyAttempted,
      branch_name AS branchName, branch_oid AS branchOid, delete_branch_requested AS deleteBranchRequested, delete_cas_completed AS deleteCasCompleted, restore_cas_started AS restoreCasStarted, restore_cas_completed AS restoreCasCompleted FROM host_worktree_archives
      WHERE host_project_id = ? AND archive_id = ?`).get(value.hostProjectId, value.archiveId);
    if (!rawBinding) return null;
    const binding = parseRow(WorktreeArchiveBindingRowSchema, rawBinding);
    const anchor = readWorkspace(binding.anchorWorkspaceId);
    if (!anchor) throw new MetadataCorruptError('Archive anchor workspace is missing');
    const rawSessions = db.prepare(`SELECT session_id AS sessionId, root_session_id AS rootSessionId,
      workspace_id AS workspaceId, agent_directory_id AS agentDirectoryId,
      original_archive_revision AS originalArchiveRevision, original_archived_at AS originalArchivedAt,
      expected_archive_revision AS expectedArchiveRevision, target_workspace_id AS targetWorkspaceId, progress, delete_operation_id AS deleteOperationId
      FROM host_worktree_archive_sessions WHERE host_project_id = ? AND archive_id = ? ORDER BY session_id`)
      .all(value.hostProjectId, value.archiveId);
    const sessions = rawSessions.map((row) => parseRow(WorktreeArchiveSessionRowSchema, row));
    return { ...binding, anchorDirectory: anchor.cwd, sessions };
  };
  const listCheckoutSessions = (anchor: HostWorkspaceScopeRecord): HostSessionScopeRecord[] => {
    const rows = db.prepare(`SELECT s.session_id AS sessionId
      FROM host_agent_sessions s JOIN host_agent_workspaces w ON w.workspace_id = s.workspace_id
      WHERE w.project_id = ? ORDER BY s.session_id`).all(anchor.projectId);
    const result: HostSessionScopeRecord[] = [];
    for (const raw of rows) {
      const { sessionId } = SessionIdCamelRowSchema.parse(raw);
      const session = readSession(sessionId);
      if (session && session.hostProjectId === anchor.hostProjectId && isInsideOrSame(anchor.cwd, session.cwd)) {
        result.push(session);
      }
    }
    return result;
  };

  return {
    db, lifecycle, pendingSessionDeletes, pendingDiscoveries, readWorkspace, readSession, readFamily,
    readRelocation, matchingRelocation, matchingFamily, assertWorktreeScopeAvailable, assertNoPendingScopeMutation,
    assertSessionWritable, assertArchiveRelocationOwner, captureDirectory, readWorktreeArchive,
    listCheckoutSessions,
  };
};

export type ScopeAccess = ReturnType<typeof createScopeAccess>;
