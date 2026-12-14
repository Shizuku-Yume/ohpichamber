import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { EntityIdSchema, ProjectSchema, type Project } from '@ohpichamber/agent-contract';
import { MetadataCorruptError, MetadataWriteError, withTransaction } from './metadata-sqlite.js';
import {
  DirectorySchema, WorkspaceInputSchema, ProjectRowSchema, SessionInputSchema, RelocationSchema,
  WorkspaceIdRowSchema, WorkspaceCamelIdRowSchema, AgentDirectoryIdRowSchema, PriorAdmissionRowSchema,
  ProjectIdOnlySchema, scopesOverlap, projectColumns, parseRow, readFailure, writeFailure, type WorkspaceScopeInput,
  type HostWorkspaceScopeRecord, type SessionScopeInput, type HostSessionScopeRecord, type SessionRelocationRecord,
  type AgentScopeStoreOptions, type AgentScopeStore,
} from './agent-scope-records.js';
import { createScopeAccess } from './agent-scope-access.js';
import { createArchiveClaims } from './agent-scope-archive-claims.js';
import { createArchiveTransitions } from './agent-scope-archive-transitions.js';

export type {
  WorkspaceScopeInput, HostWorkspaceScopeRecord, SessionScopeInput, HostSessionScopeRecord, SessionRelocationRecord,
  WorktreeArchiveKey, WorktreeArchiveCreateInput, WorktreeArchiveSessionBinding, RestoreFingerprintInput,
  WorktreeArchiveBinding, AgentScopeStoreFs, AgentScopeStoreOptions, ClaimWorktreeArchiveInput,
  PinWorktreeRestoreInput, ReserveWorktreeArchiveDeleteResult, AgentScopeStore,
} from './agent-scope-records.js';

export const createAgentScopeStore = (options: AgentScopeStoreOptions): AgentScopeStore => {
  const access = createScopeAccess(options);
  const {
    db, lifecycle, pendingSessionDeletes, pendingDiscoveries, readWorkspace, readSession, readFamily,
    readRelocation, matchingRelocation, matchingFamily, assertWorktreeScopeAvailable, assertSessionWritable,
    assertArchiveRelocationOwner, captureDirectory,
  } = access;

  const liveAdmissions = new Set<string>();
  const uncertainAdmissions = new Set<string>();
  const answeredAdmissions = new Set<string>();
  const ensureWorkspace = (input: WorkspaceScopeInput): Promise<HostWorkspaceScopeRecord> => lifecycle.run(async () => {
    try {
      const selected = WorkspaceInputSchema.safeParse(input);
      if (!selected.success) throw new MetadataWriteError('Canonical workspace registration has an invalid shape');
      const value = selected.data;
      const [projectDirectory, cwd, agentDirectory] = await Promise.all([
        captureDirectory(value.projectDirectory),
        captureDirectory(value.workspaceDirectory),
        captureDirectory(value.agentDirectory),
      ]);
      return withTransaction(db, () => {
        assertWorktreeScopeAvailable(cwd);
        const rawProjectRow = db.prepare(`SELECT ${projectColumns} FROM host_agent_projects p WHERE p.directory = ?`).get(projectDirectory);
        const parsedProject = rawProjectRow ? parseRow(ProjectRowSchema, rawProjectRow) : null;
        const projectId = value.projectId ?? (parsedProject ? parsedProject.projectId : `pro_${randomUUID()}`);
        if (parsedProject && parsedProject.projectId !== projectId) throw new MetadataWriteError('A project directory cannot change its canonical identity');
        if (!parsedProject) {
          db.prepare('INSERT INTO host_agent_projects (project_id, host_project_id, directory, name, display_path) VALUES (?, ?, ?, ?, ?)')
            .run(projectId, value.hostProjectId, projectDirectory, value.name, value.displayPath ?? null);
        } else {
          db.prepare('UPDATE host_agent_projects SET name = ?, display_path = ? WHERE project_id = ?')
            .run(value.name, value.displayPath ?? parsedProject.displayPath, projectId);
        }
        const existingRaw = db.prepare('SELECT workspace_id FROM host_agent_workspaces WHERE project_id = ? AND cwd = ?').get(projectId, cwd);
        if (existingRaw) {
          const existing = WorkspaceIdRowSchema.parse(existingRaw);
          const scope = readWorkspace(existing.workspace_id);
          if (!scope) throw new MetadataCorruptError('Canonical workspace refers to a missing scope owner');
          if (scope.agentDirectory !== agentDirectory || (value.workspaceId && scope.workspaceId !== value.workspaceId)) {
            throw new MetadataWriteError('An existing workspace cannot change its selected Host identity');
          }
          return scope;
        }
        const directoryRaw = db.prepare('SELECT agent_directory_id FROM host_agent_directories WHERE directory = ?').get(agentDirectory);
        const agentDirectoryId = directoryRaw ? EntityIdSchema.parse(AgentDirectoryIdRowSchema.parse(directoryRaw).agent_directory_id) : `agd_${randomUUID()}`;
        if (!directoryRaw) db.prepare('INSERT INTO host_agent_directories (agent_directory_id, directory) VALUES (?, ?)').run(agentDirectoryId, agentDirectory);
        const workspaceId = value.workspaceId ?? `ws_${randomUUID()}`;
        if (db.prepare('SELECT workspace_id FROM host_agent_workspaces WHERE workspace_id = ?').get(workspaceId)) {
          throw new MetadataWriteError('The requested canonical workspace identity is already assigned');
        }
        db.prepare('INSERT INTO host_agent_workspaces (workspace_id, project_id, cwd, agent_directory_id) VALUES (?, ?, ?, ?)')
          .run(workspaceId, projectId, cwd, agentDirectoryId);
        const created = readWorkspace(workspaceId);
        if (!created) throw new MetadataCorruptError('Canonical workspace could not be read after insert');
        return created;
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const getWorkspace = (workspaceId: string): Promise<HostWorkspaceScopeRecord | null> => lifecycle.run(() => {
    try { return readWorkspace(EntityIdSchema.parse(workspaceId)); } catch (error) { throw readFailure(error instanceof Error ? error : String(error)); }
  });
  const getSession = (sessionId: string): Promise<HostSessionScopeRecord | null> => lifecycle.run(() => {
    try { return readSession(EntityIdSchema.parse(sessionId)); } catch (error) { throw readFailure(error instanceof Error ? error : String(error)); }
  });
  const bindSession = (input: SessionScopeInput): Promise<HostSessionScopeRecord> => lifecycle.run(() => {
    try {
      const parsed = SessionInputSchema.safeParse(input);
      if (!parsed.success) throw new MetadataWriteError('Canonical session binding has an invalid shape');
      const value = parsed.data;
      return withTransaction(db, () => {
        const workspace = readWorkspace(value.workspaceId);
        if (!workspace || (value.agentDirectoryId && value.agentDirectoryId !== workspace.agentDirectoryId)) {
          throw new MetadataWriteError('Canonical session workspace does not match its selected agent directory');
        }
        assertWorktreeScopeAvailable(workspace.cwd);
        const existing = readSession(value.sessionId);
        if (existing) {
          if (existing.rootSessionId !== value.rootSessionId || existing.workspaceId !== value.workspaceId
            || existing.agentDirectoryId !== workspace.agentDirectoryId) {
            throw new MetadataWriteError('An admitted session cannot change its captured Host scope');
          }
          return existing;
        }
        if (value.rootSessionId !== value.sessionId) {
          const root = readSession(value.rootSessionId);
          if (!root || root.rootSessionId !== value.rootSessionId || root.workspaceId !== value.workspaceId
            || root.agentDirectoryId !== workspace.agentDirectoryId) {
            throw new MetadataWriteError('A child session must retain its admitted root scope');
          }
        }
        db.prepare('INSERT INTO host_agent_sessions (session_id, root_session_id, workspace_id, agent_directory_id) VALUES (?, ?, ?, ?)')
          .run(value.sessionId, value.rootSessionId, value.workspaceId, workspace.agentDirectoryId);
        const created = readSession(value.sessionId);
        if (!created) throw new MetadataCorruptError('Canonical session could not be read after insert');
        return created;
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const removeSessionFamily = (rootSessionId: string): Promise<number> => lifecycle.run(() => {
    try {
      return withTransaction(db, () => {
        const id = EntityIdSchema.parse(rootSessionId);
        for (const session of readFamily(id)) assertWorktreeScopeAvailable(session.cwd);
        return Number(db.prepare('DELETE FROM host_agent_sessions WHERE root_session_id = ?').run(id).changes);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const listSessionFamily = (rootSessionId: string): Promise<HostSessionScopeRecord[]> => lifecycle.run(() => {
    try { return readFamily(EntityIdSchema.parse(rootSessionId)); } catch (error) { throw readFailure(error instanceof Error ? error : String(error)); }
  });
  const rebindSessionRoot = (sessionId: string, rootSessionId: string): Promise<HostSessionScopeRecord | null> => lifecycle.run(() => {
    try {
      const from = EntityIdSchema.parse(sessionId);
      const to = EntityIdSchema.parse(rootSessionId);
      if (from === to) throw new MetadataWriteError('A session rekey must name a new identity');
      return withTransaction(db, () => {
        const existing = readSession(from);
        if (!existing || existing.sessionId !== from) throw new MetadataWriteError('The addressed session scope is not registered');
        if (existing.rootSessionId !== from) throw new MetadataWriteError('Only a root session can be rekeyed');
        const family = readFamily(from);
        if (!family.some((member) => member.sessionId === from)) throw new MetadataWriteError('The addressed session scope is not its family root');
        if (readSession(to)) throw new MetadataWriteError('The new session identity is already registered');
        assertWorktreeScopeAvailable(existing.cwd);
        for (const member of family) if (member.sessionId !== from) {
          db.prepare('UPDATE host_agent_sessions SET root_session_id = ? WHERE session_id = ? AND root_session_id = ?')
            .run(to, member.sessionId, from);
        }
        db.prepare('UPDATE host_agent_sessions SET session_id = ?, root_session_id = ? WHERE session_id = ? AND root_session_id = ?')
          .run(to, to, from, from);
        db.prepare(`UPDATE session_metadata SET session_id = ?, payload = CASE
          WHEN json_extract(CASE WHEN json_valid(payload) THEN payload END, '$.ohpichamber.multirun.sessionID') = ?
          THEN json_set(payload, '$.ohpichamber.multirun.sessionID', ?)
          ELSE payload END WHERE session_id = ?`).run(to, from, to, from);
        return readSession(to);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const getRelocation = (rootSessionId: string): Promise<SessionRelocationRecord | null> => lifecycle.run(() => {
    try { return readRelocation(EntityIdSchema.parse(rootSessionId)); } catch (error) { throw readFailure(error instanceof Error ? error : String(error)); }
  });
  const createRelocation = (input: SessionRelocationRecord, claimId?: string): Promise<SessionRelocationRecord> => lifecycle.run(() => {
    try {
      const value = RelocationSchema.parse(input);
      return withTransaction(db, () => {
        matchingFamily(value.rootSessionId, value.sourceWorkspaceId);
        assertArchiveRelocationOwner(claimId, value.rootSessionId, value.sourceWorkspaceId, value.destinationWorkspaceId);
        const source = readWorkspace(value.sourceWorkspaceId);
        const destination = readWorkspace(value.destinationWorkspaceId);
        if (!source || !destination || source.projectId !== destination.projectId || source.agentDirectoryId !== destination.agentDirectoryId) {
          throw new MetadataWriteError('Canonical relocation destination does not match its source owner');
        }
        assertWorktreeScopeAvailable(source.cwd, claimId);
        assertWorktreeScopeAvailable(destination.cwd, claimId);
        const existing = readRelocation(value.rootSessionId);
        if (existing) { matchingRelocation(value); return existing; }
        db.prepare('INSERT INTO host_agent_relocations (root_session_id, transaction_id, source_workspace_id, destination_workspace_id) VALUES (?, ?, ?, ?)')
          .run(value.rootSessionId, value.transactionId, value.sourceWorkspaceId, value.destinationWorkspaceId);
        return value;
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const moveFamily = (input: SessionRelocationRecord, rollback: boolean, claimId?: string): Promise<HostSessionScopeRecord[]> => lifecycle.run(() => {
    try {
      return withTransaction(db, () => {
        const value = matchingRelocation(input);
        assertArchiveRelocationOwner(claimId, value.rootSessionId, value.sourceWorkspaceId, value.destinationWorkspaceId);
        const from = rollback ? value.destinationWorkspaceId : value.sourceWorkspaceId;
        const to = rollback ? value.sourceWorkspaceId : value.destinationWorkspaceId;
        const family = matchingFamily(value.rootSessionId, from);
        const source = readWorkspace(from);
        const destination = readWorkspace(to);
        if (!source || !destination || source.projectId !== destination.projectId || source.agentDirectoryId !== destination.agentDirectoryId) {
          throw new MetadataWriteError('Canonical relocation destination does not match its source owner');
        }
        assertWorktreeScopeAvailable(source.cwd, claimId);
        assertWorktreeScopeAvailable(destination.cwd, claimId);
        const changed = db.prepare('UPDATE host_agent_sessions SET workspace_id = ?, agent_directory_id = ? WHERE root_session_id = ? AND workspace_id = ? AND agent_directory_id = ?')
          .run(to, destination.agentDirectoryId, value.rootSessionId, from, source.agentDirectoryId);
        if (changed.changes !== family.length) throw new MetadataWriteError('Canonical relocation Host family changed during compare-and-set');
        return readFamily(value.rootSessionId);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const rebindSessionFamily = (input: SessionRelocationRecord, claimId?: string): Promise<HostSessionScopeRecord[]> => moveFamily(input, false, claimId);
  const rollbackSessionFamily = (input: SessionRelocationRecord, claimId?: string): Promise<HostSessionScopeRecord[]> => moveFamily(input, true, claimId);
  const clearRelocation = (input: SessionRelocationRecord): Promise<void> => lifecycle.run(() => {
    try {
      return withTransaction(db, () => {
        const value = matchingRelocation(input);
        db.prepare('DELETE FROM host_agent_relocations WHERE root_session_id = ? AND transaction_id = ?').run(value.rootSessionId, value.transactionId);
      });
    } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const reserveSessionDelete = (sessionId: string): Promise<string> => lifecycle.run(() => {
    const id = EntityIdSchema.parse(sessionId);
    const session = readSession(id);
    if (!session) throw new MetadataWriteError('Session scope is unavailable');
    assertWorktreeScopeAvailable(session.cwd);
    if (pendingSessionDeletes.has(session.rootSessionId)) throw new MetadataWriteError('Session deletion is already in progress');
    pendingSessionDeletes.set(session.rootSessionId, session.cwd);
    return session.rootSessionId;
  });
  const releaseSessionDelete = (id: string): void => { pendingSessionDeletes.delete(id); };
  const reserveSessionAdmission = (
    workspaceId: string,
    operation: 'create' | 'fork' | 'reopen' | 'discovery',
    rootSessionId: string,
  ): Promise<string> => lifecycle.run(() => {
    const id = randomUUID();
    return withTransaction(db, () => {
      const workspace = readWorkspace(EntityIdSchema.parse(workspaceId));
      if (!workspace) throw new MetadataWriteError('Session admission scope is unavailable');
      assertWorktreeScopeAvailable(workspace.cwd);
      for (const raw of db.prepare('SELECT admission_id AS id, workspace_id AS workspaceId FROM host_session_admissions').all()) {
        const pending = z.object({ id: z.string(), workspaceId: z.string() }).parse(raw);
        const owner = readWorkspace(pending.workspaceId);
        if (!owner || (!liveAdmissions.has(pending.id) && scopesOverlap(workspace.cwd, owner.cwd))) {
          throw Object.assign(new MetadataWriteError('A prior native session admission requires recovery before another admission'), { code: 'COMMAND_IN_FLIGHT', status: 409 });
        }
      }
      const kind = z.enum(['create', 'fork', 'reopen', 'discovery']).parse(operation);
      if (kind === 'discovery') pendingDiscoveries.set(id, workspace.cwd);
      else {
        db.prepare('INSERT INTO host_session_admissions (admission_id, workspace_id, operation, root_session_id) VALUES (?, ?, ?, ?)')
          .run(id, workspace.workspaceId, kind, EntityIdSchema.parse(rootSessionId));
      }
      if (kind !== 'discovery') liveAdmissions.add(id);
      return id;
    });
  });
  const releaseSessionAdmission = (id: string): Promise<void> => lifecycle.run(() => {
    if (pendingDiscoveries.delete(id)) return;
    db.prepare('DELETE FROM host_session_admissions WHERE admission_id = ?').run(EntityIdSchema.parse(id));
    liveAdmissions.delete(id);
    uncertainAdmissions.delete(id);
    answeredAdmissions.delete(id);
  });
  const markSessionAdmissionUncertain = (id: string, answered = false): void => {
    liveAdmissions.delete(id);
    uncertainAdmissions.add(id);
    if (answered) answeredAdmissions.add(id);
  };
  const listPriorSessionAdmissions = (workspaceId: string): Promise<Array<{ id: string; workspaceId: string; rootSessionId: string }>> => lifecycle.run(() => {
    const workspace = readWorkspace(EntityIdSchema.parse(workspaceId));
    if (!workspace) return [];
    const rows = db.prepare("SELECT admission_id AS id, workspace_id AS workspaceId, root_session_id AS rootSessionId FROM host_session_admissions WHERE operation IN ('create', 'reopen')").all();
    return rows
      .map((raw) => PriorAdmissionRowSchema.parse(raw))
      .filter((row) => {
        if (liveAdmissions.has(row.id) || (uncertainAdmissions.has(row.id) && !answeredAdmissions.has(row.id))) return false;
        const owner = readWorkspace(row.workspaceId);
        return Boolean(owner && scopesOverlap(workspace.cwd, owner.cwd));
      });
  });
  const checkWorktreeScope = (directory: string, claimId?: string): Promise<void> => lifecycle.run(() => {
    try { assertWorktreeScopeAvailable(DirectorySchema.parse(directory), claimId); } catch (error) { throw writeFailure(error instanceof Error ? error : String(error)); }
  });
  const listWorkspaces = (projectId?: string): Promise<{ items: HostWorkspaceScopeRecord[]; errors: Record<string, string> }> => lifecycle.run(() => {
    try {
      const rows = projectId === undefined
        ? db.prepare('SELECT workspace_id FROM host_agent_workspaces ORDER BY workspace_id').all()
        : db.prepare('SELECT workspace_id FROM host_agent_workspaces WHERE project_id = ? ORDER BY workspace_id').all(EntityIdSchema.parse(projectId));
      const items: HostWorkspaceScopeRecord[] = [];
      const errors: Record<string, string> = {};
      for (const raw of rows) {
        const row = WorkspaceIdRowSchema.parse(raw);
        try {
          const workspace = readWorkspace(row.workspace_id);
          if (workspace) items.push(workspace);
        } catch (error) { errors[row.workspace_id] = readFailure(error instanceof Error ? error : String(error)).code; }
      }
      return { items, errors };
    } catch (error) { throw readFailure(error instanceof Error ? error : String(error)); }
  });
  const listArchivedWorktreeWorkspaces = (): Promise<string[]> => lifecycle.run(() => {
    try {
      const rows = db.prepare(`SELECT DISTINCT w.workspace_id AS workspaceId
        FROM host_agent_workspaces w
        JOIN host_worktree_archive_sessions s ON s.workspace_id = w.workspace_id
        JOIN host_worktree_archives a ON a.host_project_id = s.host_project_id AND a.archive_id = s.archive_id
        WHERE a.phase = 'archived' AND s.progress = 'archived'`).all();
      return rows.map((row) => WorkspaceCamelIdRowSchema.parse(row).workspaceId);
    } catch (error) { throw readFailure(error instanceof Error ? error : String(error)); }
  });
  const listWorkspacesWithArchivedSessions = (): Promise<string[]> => lifecycle.run(() => {
    try {
      const rows = db.prepare(`SELECT DISTINCT s.workspace_id AS workspaceId
        FROM host_agent_sessions s
        JOIN session_archive a ON a.session_id = s.session_id
        WHERE a.archived_at IS NOT NULL`).all();
      return rows.map((row) => WorkspaceCamelIdRowSchema.parse(row).workspaceId);
    } catch (error) { throw readFailure(error instanceof Error ? error : String(error)); }
  });
  const hasArchivedSessions = (workspaceId: string): Promise<boolean> => lifecycle.run(() => {
    try {
      const row = db.prepare(`SELECT 1 FROM host_agent_sessions s
        JOIN session_archive a ON a.session_id = s.session_id
        WHERE s.workspace_id = ? AND a.archived_at IS NOT NULL LIMIT 1`).get(workspaceId);
      return Boolean(row);
    } catch (error) { throw readFailure(error instanceof Error ? error : String(error)); }
  });
  const isWorktreeArchived = (workspaceId: string): Promise<boolean> => lifecycle.run(() => {
    try {
      const row = db.prepare(`SELECT 1 FROM host_worktree_archive_sessions s
        JOIN host_worktree_archives a ON a.host_project_id = s.host_project_id AND a.archive_id = s.archive_id
        WHERE s.workspace_id = ? AND a.phase = 'archived' AND s.progress = 'archived' LIMIT 1`).get(workspaceId);
      return Boolean(row);
    } catch (error) { throw readFailure(error instanceof Error ? error : String(error)); }
  });
  const listProjects = (): Promise<{ items: Project[]; errors: Record<string, string> }> => lifecycle.run(() => {
    try {
      const rows = db.prepare(`SELECT ${projectColumns} FROM host_agent_projects p ORDER BY p.name, p.project_id`).all();
      const items: Project[] = [];
      const errors: Record<string, string> = {};
      for (const row of rows) {
        const parsedId = ProjectIdOnlySchema.safeParse(row);
        const errorKey = parsedId.success ? parsedId.data.projectId : 'unknown';
        try {
          const project = parseRow(ProjectRowSchema, row);
          const workspaceIds: string[] = [];
          for (const rawWorkspace of db.prepare('SELECT workspace_id FROM host_agent_workspaces WHERE project_id = ? ORDER BY workspace_id').all(project.projectId)) {
            const workspace = WorkspaceIdRowSchema.parse(rawWorkspace);
            try {
              const resolved = readWorkspace(workspace.workspace_id);
              if (resolved) workspaceIds.push(resolved.workspaceId);
            } catch (error) { errors[workspace.workspace_id] = readFailure(error instanceof Error ? error : String(error)).code; }
          }
          const itemInput = project.displayPath === null
            ? { projectId: project.projectId, name: project.name, workspaceIds }
            : { projectId: project.projectId, name: project.name, workspaceIds, displayPath: project.displayPath };
          items.push(ProjectSchema.parse(itemInput));
        } catch (error) { errors[errorKey] = readFailure(error instanceof Error ? error : String(error)).code; }
      }
      return { items, errors };
    } catch (error) { throw readFailure(error instanceof Error ? error : String(error)); }
  });
  return {
    ensureWorkspace,
    getWorkspace,
    bindSession,
    getSession,
    removeSessionFamily,
    listSessionFamily,
    rebindSessionRoot,
    getRelocation,
    createRelocation,
    rebindSessionFamily,
    rollbackSessionFamily,
    clearRelocation,
    listProjects,
    listWorkspaces,
    listArchivedWorktreeWorkspaces,
    listWorkspacesWithArchivedSessions,
    hasArchivedSessions,
    isWorktreeArchived,
    ...createArchiveClaims(access),
    ...createArchiveTransitions(access),
    checkWorktreeScope,
    assertSessionWritable,
    reserveSessionDelete,
    releaseSessionDelete,
    reserveSessionAdmission,
    releaseSessionAdmission,
    markSessionAdmissionUncertain,
    listPriorSessionAdmissions,
    close: lifecycle.close,
    flush: lifecycle.flush,
  };
};
