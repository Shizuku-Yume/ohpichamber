import { randomUUID } from 'node:crypto';
import { OhPiChamberControlError, asControlError } from '../ohpichamber-control/error.js';
import type { WorktreeArchiveOwner, WorktreeArchiveOwnerKey } from '../ohpichamber-control/error.js';
import type { JsonValue } from '../shared/json-values.js';
import { ArchiveDeleteAckSchema, RecoverySchema } from './session-service-types.js';
import type {
  AgentScopeStore,
  ArchivedWorktreeSessionSummary,
  ArchivedWorktreeSessionsQuery,
  ClaimedWorktreeArchiveDeleteOwner,
  HostSessionScope,
  OhPiChamberSessionServiceDependencies,
  SessionArchiveStorePort,
  SessionMetadataStorePort,
  WorktreeArchiveBinding,
  WorktreeArchiveDeleteOwner,
  WorktreeArchiveRestoreFingerprints,
  WorktreeArchiveRestoreOwner,
} from './session-service-types.js';
import type { SessionRelocateResult } from '@ohpichamber/agent-contract';

export interface WorktreeArchiveLifecycleDependencies {
  agentScopeStore: AgentScopeStore | undefined;
  archiveStore: SessionArchiveStorePort;
  sessionMetadataStore: SessionMetadataStorePort;
  request: (pathname: string, init?: RequestInit) => Promise<JsonValue | null>;
  relocate: (sessionId: string, payload: JsonValue | undefined, archiveClaimId?: string) => Promise<SessionRelocateResult>;
  resolveHostSessionScope: (sessionId: string) => Promise<HostSessionScope | null>;
  resolveWorkspaceScope: OhPiChamberSessionServiceDependencies['resolveWorkspaceScope'];
  resolveWorkspaceDirectory: OhPiChamberSessionServiceDependencies['resolveWorkspaceDirectory'];
  resolveHostWorkspaceScope: OhPiChamberSessionServiceDependencies['resolveHostWorkspaceScope'];
  onSessionArchiveChanged: OhPiChamberSessionServiceDependencies['onSessionArchiveChanged'];
  onSessionDeleted: OhPiChamberSessionServiceDependencies['onSessionDeleted'];
}

export const createWorktreeArchiveLifecycle = (dependencies: WorktreeArchiveLifecycleDependencies) => {
  const {
    agentScopeStore,
    archiveStore,
    sessionMetadataStore,
    request,
    relocate,
    resolveHostSessionScope,
    resolveWorkspaceScope,
    onSessionArchiveChanged,
    onSessionDeleted,
  } = dependencies;

  const worktreeArchiveGeneration = `host_${process.pid}_${randomUUID()}`;

  const pendingWorktreeArchives = new Map<string, { archived: Array<{ id: string; archivedAt: number; directory: string }> }>();

  const captureWorktreeArchive = async ({
    projectDirectory,
    worktreeDirectory,
    archiveId,
    archiveRef,
    snapshotCommit,
    claimId,
    branchName,
    branchOid,
    archivedAt,
  }: {
    projectDirectory: string;
    worktreeDirectory: string;
    archiveId: string;
    archiveRef: string;
    snapshotCommit: string;
    claimId: string;
    branchName: string;
    branchOid: string | null;
    archivedAt: number;
  }): Promise<{ key: WorktreeArchiveOwnerKey; claimId: string; revision: number }> => {
    if (!agentScopeStore || !dependencies.resolveWorkspaceDirectory || !archiveStore.listAll) {
      throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    }
    const [project, workspace] = await Promise.all([
      dependencies.resolveWorkspaceDirectory(projectDirectory),
      dependencies.resolveWorkspaceDirectory(worktreeDirectory),
    ]);
    if (!project || !workspace || project.projectId !== workspace.projectId) {
      throw new OhPiChamberControlError('Worktree does not belong to the Host project', 403);
    }
    const scope = await (dependencies.resolveHostWorkspaceScope ?? resolveWorkspaceScope)(workspace.workspaceId);
    if (!scope || !scope.hostProjectId || scope.projectId !== project.projectId) {
      throw new OhPiChamberControlError('Worktree Host scope is unavailable', 503);
    }
    const archiveState = await archiveStore.listAll();
    if (archiveState.conversion?.code || Object.keys(archiveState.errors).length > 0) {
      throw new OhPiChamberControlError('Host archive state is unavailable', 503);
    }
    const key: WorktreeArchiveOwnerKey = { hostProjectId: scope.hostProjectId, archiveId };
    let binding = await agentScopeStore.createWorktreeArchive({
      ...key,
      archiveRef,
      snapshotCommit,
      anchorWorkspaceId: scope.workspaceId,
      claimId,
      claimGeneration: worktreeArchiveGeneration,
      branchName,
      branchOid,
    });
    try {
      binding = await agentScopeStore.archiveWorktreeSessions(key, claimId, archivedAt);
      if (!binding) throw new OhPiChamberControlError('Worktree archive binding is unavailable', 503);
      pendingWorktreeArchives.set(claimId, {
        archived: binding.sessions
          .filter((item) => item.progress === 'archived')
          .map((item) => ({ id: item.sessionId, archivedAt, directory: worktreeDirectory })),
      });
      return { key, claimId, revision: binding.revision };
    } catch (error) {
      pendingWorktreeArchives.delete(claimId);
      await agentScopeStore.rollbackWorktreeSessions(key, claimId, false);
      const controlError = asControlError(error, 'Failed to archive worktree sessions');
      controlError.worktreeArchiveOwner = { key, claimId };
      throw controlError;
    }
  };

  const prepareWorktreeArchiveRemoval = async (owner: WorktreeArchiveOwner): Promise<WorktreeArchiveBinding | null> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    const binding = await agentScopeStore.recheckWorktreeArchive(owner.key, owner.claimId);
    return agentScopeStore.setWorktreeArchivePhase(owner.key, owner.claimId, binding.revision, 'removal_pending');
  };

  const finishWorktreeArchive = async (owner: WorktreeArchiveOwner): Promise<WorktreeArchiveBinding> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    const pending = pendingWorktreeArchives.get(owner.claimId);
    try {
      const binding = await agentScopeStore.finishWorktreeArchive(owner.key, owner.claimId);
      if (!binding) throw new OhPiChamberControlError('Archive binding is unavailable', 503);
      if (pending && pending.archived.length > 0) {
        try {
          onSessionArchiveChanged?.({ archived: pending.archived });
        } catch { void 0; }
      }
      return binding;
    } finally {
      pendingWorktreeArchives.delete(owner.claimId);
    }
  };

  const rollbackWorktreeArchive = (owner: WorktreeArchiveOwner, partial: boolean): Promise<WorktreeArchiveBinding | null> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    pendingWorktreeArchives.delete(owner.claimId);
    return agentScopeStore.rollbackWorktreeSessions(owner.key, owner.claimId, partial);
  };

  const discardWorktreeArchive = (owner: WorktreeArchiveOwner): Promise<void> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    pendingWorktreeArchives.delete(owner.claimId);
    return agentScopeStore.discardWorktreeArchive(owner.key);
  };


  const resolveWorktreeArchivePinnedTarget = async ({
    projectDirectory,
    archiveId,
    revision,
  }: {
    projectDirectory: string;
    archiveId: string;
    revision: number;
  }): Promise<string> => {
    if (!agentScopeStore || !dependencies.resolveWorkspaceDirectory) {
      throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    }
    const project = await dependencies.resolveWorkspaceDirectory(projectDirectory);
    const scope = project ? await agentScopeStore.getWorkspace(project.workspaceId) : null;
    const binding = scope?.hostProjectId
      ? await agentScopeStore.getWorktreeArchive({ hostProjectId: scope.hostProjectId, archiveId })
      : null;
    if (!binding || binding.phase !== 'restoring' || binding.revision !== revision || !binding.targetWorkspaceId) {
      throw new OhPiChamberControlError('Restore target is unavailable or changed', 409, {
        code: 'WORKTREE_ARCHIVE_TARGET_CHANGED',
      });
    }
    const target = await agentScopeStore.getWorkspace(binding.targetWorkspaceId);
    if (!target || target.projectId !== binding.projectId) {
      throw new OhPiChamberControlError('Restore target is unavailable', 409, {
        code: 'WORKTREE_ARCHIVE_TARGET_CHANGED',
      });
    }
    return target.cwd;
  };

  const prepareWorktreeArchiveRestore = async ({
    projectDirectory,
    targetDirectory,
    archiveId,
    recovery,
    expectedRevision,
  }: {
    projectDirectory: string;
    targetDirectory: string;
    archiveId: string;
    recovery?: unknown;
    expectedRevision?: number | undefined;
  }): Promise<WorktreeArchiveRestoreOwner | null> => {
    if (!agentScopeStore || !dependencies.resolveWorkspaceDirectory) {
      throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    }
    const project = await dependencies.resolveWorkspaceDirectory(projectDirectory);
    if (!project) throw new OhPiChamberControlError('Host project scope is unavailable', 503);
    const projectScope = await agentScopeStore.getWorkspace(project.workspaceId);
    if (!projectScope || !projectScope.hostProjectId) {
      throw new OhPiChamberControlError('Host project scope is unavailable', 503);
    }
    const key: WorktreeArchiveOwnerKey = { hostProjectId: projectScope.hostProjectId, archiveId };
    let binding = await agentScopeStore.getWorktreeArchive(key);
    if (!binding) return null;
    const recoveringRemoval = binding.phase === 'removal_pending';
    if (expectedRevision !== undefined && binding.revision !== expectedRevision) {
      throw new OhPiChamberControlError('Restore revision changed', 409, { code: 'WORKTREE_ARCHIVE_TARGET_CHANGED' });
    }
    const parsedRecovery = recovery === undefined ? null : RecoverySchema.safeParse(recovery);
    const recovering = parsedRecovery?.success === true;
    if (recovery !== undefined && (
      !parsedRecovery?.success
      || parsedRecovery.data.revision !== binding.revision
      || !binding.targetWorkspaceId
      || binding.sessions.some((item) => ['move_intent', 'restored'].includes(item.progress))
    )) {
      throw new OhPiChamberControlError('Restore recovery intent is stale or sessions have moved', 409, {
        code: 'WORKTREE_ARCHIVE_TARGET_CHANGED',
      });
    }
    let target = !recovering && binding.targetWorkspaceId
      ? await agentScopeStore.getWorkspace(binding.targetWorkspaceId)
      : null;
    if (!target) {
      const found = await dependencies.resolveWorkspaceDirectory(targetDirectory);
      target = found ? await agentScopeStore.getWorkspace(found.workspaceId) : null;
    }
    if (recovering && target?.workspaceId === binding.targetWorkspaceId) {
      throw new OhPiChamberControlError('Recovery requires a different checkout', 409, {
        code: 'WORKTREE_ARCHIVE_TARGET_CHANGED',
      });
    }
    const previousTarget = recovering && binding.targetWorkspaceId
      ? await agentScopeStore.getWorkspace(binding.targetWorkspaceId)
      : null;
    if (recovering && !previousTarget) {
      throw new OhPiChamberControlError('Previous restore target is unavailable', 409, {
        code: 'WORKTREE_ARCHIVE_TARGET_CHANGED',
      });
    }
    if (!target || target.cwd !== targetDirectory || target.projectId !== binding.projectId) {
      throw new OhPiChamberControlError('Restore target does not match the Host archive owner', 409, {
        code: 'WORKTREE_ARCHIVE_TARGET_CHANGED',
      });
    }
    const claimId = randomUUID();
    binding = await agentScopeStore.claimWorktreeArchive(key, {
      claimId,
      claimGeneration: worktreeArchiveGeneration,
      revision: binding.revision,
      phase: 'restoring',
    });
    if (!binding) throw new OhPiChamberControlError('Restore claim could not be recorded', 503);
    return {
      key,
      claimId,
      binding,
      targetWorkspaceId: target.workspaceId,
      recovering,
      recoveringRemoval,
      previousTargetDirectory: previousTarget?.cwd,
    };
  };

  const finishWorktreeArchiveRestore = async (owner: WorktreeArchiveOwner): Promise<WorktreeArchiveBinding> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    let binding = await agentScopeStore.getWorktreeArchive(owner.key);
    if (!binding) throw new OhPiChamberControlError('Archive binding is unavailable', 503);
    for (const rootId of new Set(binding.sessions.map((item) => item.rootSessionId))) {
      const rows = binding.sessions.filter((item) => item.rootSessionId === rootId);
      if (rows.every((item) => item.progress === 'restored')) continue;
      for (const item of rows) {
        const scope = await agentScopeStore.getSession(item.sessionId);
        const state = await archiveStore.getState(item.sessionId);
        if (!scope
          || scope.projectId !== binding.projectId
          || scope.agentDirectoryId !== item.agentDirectoryId
          || (scope.workspaceId !== item.workspaceId && scope.workspaceId !== binding.targetWorkspaceId)
          || (state?.archivedAt != null && state.revision !== (item.expectedArchiveRevision ?? item.originalArchiveRevision))) {
          throw new OhPiChamberControlError('Archived session scope or state changed', 409);
        }
      }
      const nextAfterMove = await agentScopeStore.markWorktreeRestoreMove(owner.key, owner.claimId, rootId);
      if (!nextAfterMove || !nextAfterMove.targetWorkspaceId) {
        throw new OhPiChamberControlError('Restore target workspace is unavailable', 503);
      }
      await relocate(rootId, { workspaceId: nextAfterMove.targetWorkspaceId }, owner.claimId);
      const nextAfterComplete = await agentScopeStore.completeWorktreeRestoreFamily(owner.key, owner.claimId, rootId);
      if (!nextAfterComplete) throw new OhPiChamberControlError('Restore family completion failed', 503);
      binding = nextAfterComplete;
    }
    return binding;
  };

  const pinWorktreeArchiveRestore = async (
    owner: { key: WorktreeArchiveOwnerKey; claimId: string; binding: { revision: number }; targetWorkspaceId: string; recovering?: boolean | undefined },
    fingerprints: WorktreeArchiveRestoreFingerprints,
  ): Promise<WorktreeArchiveBinding> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    const binding = await agentScopeStore.pinWorktreeRestore(owner.key, {
      ...fingerprints,
      claimId: owner.claimId,
      revision: owner.binding.revision,
      targetWorkspaceId: owner.targetWorkspaceId,
      recovery: Boolean(owner.recovering),
    });
    if (!binding) throw new OhPiChamberControlError('Archive binding is unavailable', 503);
    return binding;
  };

  const markWorktreeArchiveRestoreAttempted = async (
    owner: WorktreeArchiveOwner,
    revision: number,
  ): Promise<WorktreeArchiveBinding> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    const binding = await agentScopeStore.markWorktreeRestoreAttempted(owner.key, owner.claimId, revision);
    if (!binding) throw new OhPiChamberControlError('Archive binding is unavailable', 503);
    return binding;
  };

  const releaseWorktreeArchiveRestore = (owner: WorktreeArchiveOwner): Promise<WorktreeArchiveBinding | null> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    return agentScopeStore.releaseWorktreeArchiveClaim(owner.key, owner.claimId);
  };

  const finalizeWorktreeArchiveRestore = async (
    owner: WorktreeArchiveOwner,
    revision: number,
  ): Promise<WorktreeArchiveBinding> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    const binding = await agentScopeStore.setWorktreeArchivePhase(owner.key, owner.claimId, revision, 'finalizing');
    if (!binding) throw new OhPiChamberControlError('Archive binding is unavailable', 503);
    return binding;
  };

  const cleanupWorktreeArchiveRestore = (owner: WorktreeArchiveOwner): Promise<void> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    return agentScopeStore.discardWorktreeArchive(owner.key);
  };

  const prepareWorktreeArchiveDelete = async ({
    projectDirectory,
    archiveId,
  }: {
    projectDirectory: string;
    archiveId: string;
  }): Promise<WorktreeArchiveDeleteOwner | null> => {
    if (!agentScopeStore || !dependencies.resolveWorkspaceDirectory) {
      throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    }
    const project = await dependencies.resolveWorkspaceDirectory(projectDirectory);
    const scope = project ? await agentScopeStore.getWorkspace(project.workspaceId) : null;
    if (!scope || !scope.hostProjectId) throw new OhPiChamberControlError('Host project scope is unavailable', 503);
    const key: WorktreeArchiveOwnerKey = { hostProjectId: scope.hostProjectId, archiveId };
    const binding = await agentScopeStore.getWorktreeArchive(key);
    if (!binding) return null;
    const recoveringRemoval = binding.phase === 'removal_pending';
    return { key, binding, recoveringRemoval };
  };

  const claimWorktreeArchiveDelete = async (owner: { key: WorktreeArchiveOwnerKey; binding: { revision: number }; recoveringRemoval: boolean }): Promise<ClaimedWorktreeArchiveDeleteOwner> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    const claimId = randomUUID();
    const binding = await agentScopeStore.claimWorktreeArchive(owner.key, {
      claimId,
      claimGeneration: worktreeArchiveGeneration,
      revision: owner.binding.revision,
      phase: 'deleting',
    });
    if (!binding) throw new OhPiChamberControlError('Delete claim could not be recorded', 503);
    return { key: owner.key, recoveringRemoval: owner.recoveringRemoval, claimId, binding };
  };

  const deleteWorktreeArchiveSessions = async (owner: WorktreeArchiveOwner): Promise<WorktreeArchiveBinding> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    let binding = await agentScopeStore.getWorktreeArchive(owner.key);
    if (!binding) throw new OhPiChamberControlError('Archive binding is unavailable', 503);
    for (const rootId of new Set(binding.sessions.map((item) => item.rootSessionId))) {
      const reservation = await agentScopeStore.reserveWorktreeArchiveDeleteFamily(owner.key, owner.claimId, rootId);
      if (!reservation.binding) throw new OhPiChamberControlError('Archive binding is unavailable', 503);
      binding = reservation.binding;
      const rows = binding.sessions.filter((item) => item.rootSessionId === rootId);
      if (reservation.action === 'skip') continue;
      const operationId = reservation.operationId ?? rows[0]?.deleteOperationId;
      const root = rows.find((item) => item.sessionId === rootId);
      if (reservation.action === 'done' && !operationId) continue;
      if (!root || !operationId) throw new OhPiChamberControlError('Archived root session is unavailable', 503);
      const nativeDelete = {
        operationId,
        projectId: binding.projectId,
        workspaceId: root.workspaceId,
        agentDirectoryId: root.agentDirectoryId,
        sessionIds: rows.map((item) => item.sessionId),
      };
      if (reservation.action === 'done') {
        await request(`/internal/sessions/${encodeURIComponent(rootId)}/worktree-archive-delete/retire`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(nativeDelete),
        });
        continue;
      }
      const ack = ArchiveDeleteAckSchema.parse(
        await request(`/internal/sessions/${encodeURIComponent(rootId)}/worktree-archive-delete`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(nativeDelete),
        }),
      );
      if (ack.sessionId !== rootId || ack.operationId !== operationId) {
        throw new OhPiChamberControlError('Session deletion acknowledgement identified another operation', 502);
      }
      const familyDirectory = await resolveHostSessionScope(rootId).then((scope) => scope?.cwd || null).catch(() => null);
      const completed = await agentScopeStore.completeWorktreeArchiveDeleteFamily(
        owner.key,
        owner.claimId,
        rootId,
        ack.deletedSessionIds,
      );
      if (!completed) throw new OhPiChamberControlError('Archive deletion completion failed', 503);
      binding = completed;
      try {
        onSessionDeleted?.({ sessionIds: [rootId, ...ack.deletedSessionIds], directory: familyDirectory });
      } catch { void 0; }
      await request(`/internal/sessions/${encodeURIComponent(rootId)}/worktree-archive-delete/retire`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(nativeDelete),
      });
    }
    return binding;
  };

  const finalizeWorktreeArchiveDelete = async (
    owner: WorktreeArchiveOwner,
    revision: number,
    deleteBranch: boolean,
  ): Promise<WorktreeArchiveBinding> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    const binding = await agentScopeStore.markWorktreeArchiveDeleteFinalizing(owner.key, owner.claimId, revision, deleteBranch);
    if (!binding) throw new OhPiChamberControlError('Archive binding is unavailable', 503);
    return binding;
  };


  const listArchivedWorktreeSessions = async ({
    projectDirectory,
    archiveId,
  }: ArchivedWorktreeSessionsQuery): Promise<{ sessions: ArchivedWorktreeSessionSummary[] }> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    const resolveProject = dependencies.resolveWorkspaceDirectory;
    const project = resolveProject ? await resolveProject(projectDirectory) : null;
    if (!project || !project.hostProjectId) throw new OhPiChamberControlError('Project directory is unavailable', 404);
    const binding = await agentScopeStore.getWorktreeArchive({ hostProjectId: project.hostProjectId, archiveId });
    if (!binding) return { sessions: [] };
    const sessions = await Promise.all(binding.sessions.map(async (item) => {
      const metadataState = await sessionMetadataStore.getState(item.sessionId);
      const archiveState = await archiveStore.getState(item.sessionId);
      return {
        sessionId: item.sessionId,
        rootSessionId: item.rootSessionId,
        workspaceId: item.workspaceId,
        metadata: metadataState?.metadata ?? null,
        archivedAt: archiveState?.archivedAt ?? null,
        progress: item.progress,
      };
    }));
    return { sessions };
  };


  const resolveAdmissionRecovery = (owner: { recoveringRemoval: boolean }): boolean => owner.recoveringRemoval;

  const markWorktreeArchiveDeleteCasCompleted = (owner: WorktreeArchiveOwner, revision: number) => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    return agentScopeStore.markWorktreeArchiveDeleteCasCompleted(owner.key, owner.claimId, revision);
  };

  const markWorktreeArchiveRestoreCasStarted = async (owner: WorktreeArchiveOwner, revision: number): Promise<WorktreeArchiveBinding> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    const binding = await agentScopeStore.markWorktreeArchiveRestoreCasStarted(owner.key, owner.claimId, revision);
    if (!binding) throw new OhPiChamberControlError('Archive binding is unavailable', 503);
    return binding;
  };

  const markWorktreeArchiveRestoreCasCompleted = (owner: WorktreeArchiveOwner, revision: number) => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host archive authority is unavailable', 503);
    return agentScopeStore.markWorktreeArchiveRestoreCasCompleted(owner.key, owner.claimId, revision);
  };

  return {
    captureWorktreeArchive,
    prepareWorktreeArchiveRemoval,
    finishWorktreeArchive,
    rollbackWorktreeArchive,
    discardWorktreeArchive,
    resolveWorktreeArchivePinnedTarget,
    prepareWorktreeArchiveRestore,
    finishWorktreeArchiveRestore,
    pinWorktreeArchiveRestore,
    markWorktreeArchiveRestoreAttempted,
    releaseWorktreeArchiveRestore,
    finalizeWorktreeArchiveRestore,
    cleanupWorktreeArchiveRestore,
    prepareWorktreeArchiveDelete,
    claimWorktreeArchiveDelete,
    deleteWorktreeArchiveSessions,
    finalizeWorktreeArchiveDelete,
    listArchivedWorktreeSessions,
    resolveAdmissionRecovery,
    markWorktreeArchiveDeleteCasCompleted,
    markWorktreeArchiveRestoreCasStarted,
    markWorktreeArchiveRestoreCasCompleted,
  };
};
