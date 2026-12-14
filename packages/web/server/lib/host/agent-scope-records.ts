import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { z } from 'zod';
import { DisplayPathSchema, EntityIdSchema, type Project } from '@ohpichamber/agent-contract';
import {
  HostMetadataError, MetadataCorruptError, MetadataReadError, MetadataWriteError,
} from './metadata-sqlite.js';

export const DirectorySchema = z.string().min(1).refine((directory) => path.isAbsolute(directory));
export const WorkspaceInputSchema = z.strictObject({
  hostProjectId: EntityIdSchema,
  projectId: EntityIdSchema.optional(),
  workspaceId: EntityIdSchema.optional(),
  projectDirectory: DirectorySchema,
  workspaceDirectory: DirectorySchema,
  agentDirectory: DirectorySchema,
  name: z.string().min(1),
  displayPath: DisplayPathSchema.optional(),
});
export const ProjectRowSchema = z.strictObject({
  projectId: EntityIdSchema,
  hostProjectId: EntityIdSchema,
  projectDirectory: DirectorySchema,
  name: z.string(),
  displayPath: DisplayPathSchema.nullable(),
});
export const WorkspaceRowSchema = ProjectRowSchema.extend({
  workspaceId: EntityIdSchema,
  cwd: DirectorySchema,
  agentDirectoryId: EntityIdSchema,
  agentDirectory: DirectorySchema,
});
export const SessionInputSchema = z.strictObject({
  sessionId: EntityIdSchema,
  rootSessionId: EntityIdSchema,
  workspaceId: EntityIdSchema,
  agentDirectoryId: EntityIdSchema.optional(),
});
export const SessionRowSchema = WorkspaceRowSchema.extend({
  sessionId: EntityIdSchema,
  rootSessionId: EntityIdSchema,
});
export const RelocationSchema = z.strictObject({
  rootSessionId: EntityIdSchema,
  transactionId: EntityIdSchema,
  sourceWorkspaceId: EntityIdSchema,
  destinationWorkspaceId: EntityIdSchema,
});
export const WorktreeArchiveKeySchema = z.strictObject({
  hostProjectId: EntityIdSchema,
  archiveId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
});
export const WorktreeArchiveCreateSchema = WorktreeArchiveKeySchema.extend({
  archiveRef: z.string().min(1),
  snapshotCommit: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/),
  anchorWorkspaceId: EntityIdSchema,
  claimId: EntityIdSchema,
  claimGeneration: EntityIdSchema,
  branchName: z.string(),
  branchOid: z.string().nullable(),
});

export const ErrorCodeSchema = z.object({ code: z.string() });
export const WorkspaceIdRowSchema = z.object({ workspace_id: z.string() });
export const WorkspaceCamelIdRowSchema = z.object({ workspaceId: z.string() });
export const AgentDirectoryIdRowSchema = z.object({ agent_directory_id: z.string() });
export const SessionIdCamelRowSchema = z.object({ sessionId: z.string() });
export const WorktreeScopeRowSchema = z.object({
  claimId: z.string().nullable(),
  phase: z.string(),
  sourceCwd: z.string(),
  targetCwd: z.string().nullable(),
});
export const AdmissionRowSchema = z.object({ workspaceId: z.string() });
export const PriorAdmissionRowSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  rootSessionId: z.string(),
});
export const RelocationScanRowSchema = z.object({
  rootId: z.string(),
  sourceId: z.string(),
  destinationId: z.string(),
});
export const ArchiveRelocationOwnerRowSchema = z.object({
  anchorWorkspaceId: z.string(),
  targetWorkspaceId: z.string().nullable(),
  sourceWorkspaceId: z.string(),
});
export const WorktreeArchiveBindingRowSchema = z.object({
  hostProjectId: z.string(),
  archiveId: z.string(),
  archiveRef: z.string(),
  snapshotCommit: z.string(),
  projectId: z.string(),
  anchorWorkspaceId: z.string(),
  phase: z.string(),
  revision: z.number(),
  claimId: z.string().nullable(),
  claimGeneration: z.string().nullable(),
  targetWorkspaceId: z.string().nullable(),
  preapplyHead: z.string().nullable(),
  preapplyFingerprint: z.string().nullable(),
  expectedFingerprint: z.string().nullable(),
  applyAttempted: z.number(),
  branchName: z.string(),
  branchOid: z.string().nullable(),
  deleteBranchRequested: z.number(),
  deleteCasCompleted: z.number(),
  restoreCasStarted: z.number(),
  restoreCasCompleted: z.number(),
});
export const WorktreeArchiveSessionRowSchema = z.object({
  sessionId: z.string(),
  rootSessionId: z.string(),
  workspaceId: z.string(),
  agentDirectoryId: z.string(),
  originalArchiveRevision: z.string().nullable(),
  originalArchivedAt: z.number().nullable(),
  expectedArchiveRevision: z.string().nullable(),
  targetWorkspaceId: z.string().nullable(),
  progress: z.string(),
  deleteOperationId: z.string().nullable(),
});
export const SessionArchiveRowSchema = z.object({
  revision: z.union([z.number(), z.bigint()]),
  archived_at: z.number().nullable(),
});
export const RevisionOnlyRowSchema = z.object({ revision: z.union([z.number(), z.bigint()]) });
export const CountRowSchema = z.object({ count: z.number() });
export const ProjectIdOnlySchema = z.object({ projectId: z.string() });
export const RestoreFingerprintSchema = z.strictObject({
  head: z.string(),
  tree: z.string(),
  index: z.string(),
  unmerged: z.string(),
  status: z.string(),
  conflicts: z.boolean(),
});

export type WorkspaceScopeInput = z.infer<typeof WorkspaceInputSchema>;
export type HostWorkspaceScopeRecord = z.infer<typeof WorkspaceRowSchema>;
export type SessionScopeInput = z.infer<typeof SessionInputSchema>;
export type HostSessionScopeRecord = z.infer<typeof SessionRowSchema>;
export type SessionRelocationRecord = z.infer<typeof RelocationSchema>;
export type WorktreeArchiveKey = z.infer<typeof WorktreeArchiveKeySchema>;
export type WorktreeArchiveCreateInput = z.infer<typeof WorktreeArchiveCreateSchema>;
export type WorktreeArchiveSessionBinding = z.infer<typeof WorktreeArchiveSessionRowSchema>;
export type RestoreFingerprintInput = z.infer<typeof RestoreFingerprintSchema>;

export interface WorktreeArchiveBinding extends z.infer<typeof WorktreeArchiveBindingRowSchema> {
  anchorDirectory: string;
  sessions: WorktreeArchiveSessionBinding[];
}

export interface AgentScopeStoreFs {
  realpath: typeof fs.promises.realpath;
  stat: typeof fs.promises.stat;
}

export interface AgentScopeStoreOptions {
  database: DatabaseSync;
  fsPromises?: AgentScopeStoreFs | undefined;
}

export interface ClaimWorktreeArchiveInput {
  claimId: string;
  claimGeneration: string;
  revision: number;
  phase: 'restoring' | 'deleting';
}

export interface PinWorktreeRestoreInput {
  claimId: string;
  revision: number;
  targetWorkspaceId: string;
  preapplyHead: string;
  preapplyFingerprint: RestoreFingerprintInput;
  expectedFingerprint: RestoreFingerprintInput;
  recovery?: boolean | undefined;
}

export interface ReserveWorktreeArchiveDeleteResult {
  action: 'delete' | 'done' | 'skip';
  binding: WorktreeArchiveBinding | null;
  operationId?: string | null;
}

export interface AgentScopeStore {
  ensureWorkspace(input: WorkspaceScopeInput): Promise<HostWorkspaceScopeRecord>;
  getWorkspace(workspaceId: string): Promise<HostWorkspaceScopeRecord | null>;
  bindSession(input: SessionScopeInput): Promise<HostSessionScopeRecord>;
  getSession(sessionId: string): Promise<HostSessionScopeRecord | null>;
  removeSessionFamily(rootSessionId: string): Promise<number>;
  listSessionFamily(rootSessionId: string): Promise<HostSessionScopeRecord[]>;
  rebindSessionRoot(sessionId: string, rootSessionId: string): Promise<HostSessionScopeRecord | null>;
  getRelocation(rootSessionId: string): Promise<SessionRelocationRecord | null>;
  createRelocation(input: SessionRelocationRecord, claimId?: string): Promise<SessionRelocationRecord>;
  rebindSessionFamily(input: SessionRelocationRecord, claimId?: string): Promise<HostSessionScopeRecord[]>;
  rollbackSessionFamily(input: SessionRelocationRecord, claimId?: string): Promise<HostSessionScopeRecord[]>;
  clearRelocation(input: SessionRelocationRecord): Promise<void>;
  listProjects(): Promise<{ items: Project[]; errors: Record<string, string> }>;
  listWorkspaces(projectId?: string): Promise<{ items: HostWorkspaceScopeRecord[]; errors: Record<string, string> }>;
  listArchivedWorktreeWorkspaces(): Promise<string[]>;
  listWorkspacesWithArchivedSessions(): Promise<string[]>;
  hasArchivedSessions(workspaceId: string): Promise<boolean>;
  isWorktreeArchived(workspaceId: string): Promise<boolean>;
  createWorktreeArchive(input: WorktreeArchiveCreateInput): Promise<WorktreeArchiveBinding | null>;
  getWorktreeArchive(key: WorktreeArchiveKey): Promise<WorktreeArchiveBinding | null>;
  claimWorktreeArchive(key: WorktreeArchiveKey, input: ClaimWorktreeArchiveInput): Promise<WorktreeArchiveBinding | null>;
  pinWorktreeRestore(key: WorktreeArchiveKey, input: PinWorktreeRestoreInput): Promise<WorktreeArchiveBinding | null>;
  markWorktreeRestoreAttempted(key: WorktreeArchiveKey, claimId: string, revision: number): Promise<WorktreeArchiveBinding | null>;
  releaseWorktreeArchiveClaim(key: WorktreeArchiveKey, claimId: string): Promise<WorktreeArchiveBinding | null>;
  markWorktreeRestoreMove(key: WorktreeArchiveKey, claimId: string, rootSessionId: string): Promise<WorktreeArchiveBinding | null>;
  completeWorktreeRestoreFamily(key: WorktreeArchiveKey, claimId: string, rootSessionId: string): Promise<WorktreeArchiveBinding | null>;
  reserveWorktreeArchiveDeleteFamily(key: WorktreeArchiveKey, claimId: string, rootSessionId: string): Promise<ReserveWorktreeArchiveDeleteResult>;
  completeWorktreeArchiveDeleteFamily(key: WorktreeArchiveKey, claimId: string, rootSessionId: string, deletedIds: string[]): Promise<WorktreeArchiveBinding | null>;
  recheckWorktreeArchive(key: WorktreeArchiveKey, claimId: string): Promise<WorktreeArchiveBinding>;
  setWorktreeArchivePhase(key: WorktreeArchiveKey, claimId: string, revision: number, phase: string): Promise<WorktreeArchiveBinding | null>;
  archiveWorktreeSessions(key: WorktreeArchiveKey, claimId: string, archivedAt: number): Promise<WorktreeArchiveBinding | null>;
  rollbackWorktreeSessions(key: WorktreeArchiveKey, claimId: string, partial: boolean): Promise<WorktreeArchiveBinding | null>;
  finishWorktreeArchive(key: WorktreeArchiveKey, claimId: string): Promise<WorktreeArchiveBinding | null>;
  markWorktreeArchiveDeleteFinalizing(key: WorktreeArchiveKey, claimId: string, revision: number, deleteBranch: boolean): Promise<WorktreeArchiveBinding | null>;
  markWorktreeArchiveDeleteCasCompleted(key: WorktreeArchiveKey, claimId: string, revision: number): Promise<WorktreeArchiveBinding | null>;
  markWorktreeArchiveRestoreCasStarted(key: WorktreeArchiveKey, claimId: string, revision: number): Promise<WorktreeArchiveBinding | null>;
  markWorktreeArchiveRestoreCasCompleted(key: WorktreeArchiveKey, claimId: string, revision: number): Promise<WorktreeArchiveBinding | null>;
  discardWorktreeArchive(key: WorktreeArchiveKey): Promise<void>;
  checkWorktreeScope(directory: string, claimId?: string): Promise<void>;
  assertSessionWritable(sessionId: string): void;
  reserveSessionDelete(sessionId: string): Promise<string>;
  releaseSessionDelete(id: string): void;
  reserveSessionAdmission(workspaceId: string, operation: 'create' | 'fork' | 'reopen' | 'discovery', rootSessionId: string): Promise<string>;
  releaseSessionAdmission(id: string): Promise<void>;
  markSessionAdmissionUncertain(id: string, answered?: boolean): void;
  listPriorSessionAdmissions(workspaceId: string): Promise<Array<{ id: string; workspaceId: string; rootSessionId: string }>>;
  close(): Promise<void>;
  flush(): Promise<void>;
}

export const isInsideOrSame = (root: string, directory: string): boolean => {
  const relative = path.relative(root, directory);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

export const scopesOverlap = (left: string, right: string): boolean =>
  isInsideOrSame(left, right) || isInsideOrSame(right, left);

export const projectColumns = `p.project_id AS projectId, p.host_project_id AS hostProjectId,
  p.directory AS projectDirectory, p.name, p.display_path AS displayPath`;
export const workspaceColumns = `${projectColumns}, w.workspace_id AS workspaceId, w.cwd,
  d.agent_directory_id AS agentDirectoryId, d.directory AS agentDirectory`;
export const workspaceJoin = `host_agent_workspaces w
  JOIN host_agent_projects p ON p.project_id = w.project_id
  JOIN host_agent_directories d ON d.agent_directory_id = w.agent_directory_id`;
export const unpinnedRestore = `phase = 'restoring' AND target_workspace_id IS NULL
  AND preapply_head IS NULL AND preapply_fingerprint IS NULL AND expected_fingerprint IS NULL
  AND apply_attempted = 0 AND restore_cas_started = 0 AND restore_cas_completed = 0
  AND NOT EXISTS (SELECT 1 FROM host_worktree_archive_sessions s
    WHERE s.host_project_id = host_worktree_archives.host_project_id AND s.archive_id = host_worktree_archives.archive_id
      AND (s.progress NOT IN ('pending', 'archived') OR s.target_workspace_id IS NOT NULL))`;

export const parseRow = <Schema extends z.ZodType>(schema: Schema, row: Record<string, SQLOutputValue>): z.infer<Schema> => {
  const parsed = schema.safeParse(row);
  if (!parsed.success) throw new MetadataCorruptError('Canonical Host scope has an invalid shape');
  return parsed.data;
};

export const readFailure = (error: Error | string): HostMetadataError =>
  error instanceof MetadataCorruptError || error instanceof MetadataReadError
    ? error
    : new MetadataReadError('Could not read canonical Host scope', error);

export const writeFailure = (error: Error | string): HostMetadataError =>
  error instanceof MetadataCorruptError || error instanceof MetadataWriteError
    ? error
    : new MetadataWriteError('Could not persist canonical Host scope', error);
