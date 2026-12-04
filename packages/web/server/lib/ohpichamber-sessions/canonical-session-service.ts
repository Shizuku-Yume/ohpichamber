import { z } from 'zod';
import { ProblemDetailsSchema, ProblemCodeSchema } from '@ohpichamber/agent-contract';
import { OhPiChamberControlError } from '../ohpichamber-control/error.js';
import type { JsonValue } from '../shared/json-values.js';
import type { OhPiChamberSessionServiceDependencies } from './session-service-types.js';
import { createSessionServiceCore } from './session-service-core.js';
import { createSessionRelocation } from './session-relocation.js';
import { createWorktreeArchiveLifecycle } from './worktree-archive-lifecycle.js';

const ErrorBodySchema = z.object({
  detail: z.string().optional(),
  error: z.string().optional(),
  code: ProblemCodeSchema.optional(),
});

const createCanonicalSessionService = (dependencies: OhPiChamberSessionServiceDependencies) => {
  const {
    service,
    resolveWorkspaceScope,
    resolveSessionScope,
    resolveHostSessionScope,
    listWorkspaceScopes,
    registerSessionScope,
    resolveAttachments,
    capturePrompt,
    beforeDispatch,
    onPromptAccepted,
    directCommandAdmissionStore,
    publishSessionEvent,
    archiveStore,
    sessionMetadataStore,
    persistSessionMetadata,
    updateSessionMetadata,
    broadcastGlobalUiEvent,
    onArchiveDeleted,
    onSessionsRetired,
    onSessionArchiveChanged,
    onSessionDeleted,
    agentScopeStore,
    resolveHostRelocationScope,
  } = dependencies;

  const requiredFunctions = [
    service?.request,
    resolveWorkspaceScope,
    resolveSessionScope,
    resolveHostSessionScope,
    registerSessionScope,
    resolveAttachments,
    capturePrompt,
    beforeDispatch,
    onPromptAccepted,
    directCommandAdmissionStore?.claim,
    directCommandAdmissionStore?.accept,
  ];
  if (!service || requiredFunctions.some((candidate) => !z.function().safeParse(candidate).success)) {
    throw new Error(
      'session routes require the Agent service, Host scope resolvers, registration, attachment, delivery and direct command admission owners',
    );
  }

  const request = async (pathname: string, init: RequestInit = {}): Promise<JsonValue | null> => {
    const response = await service.request(pathname, {
      ...init,
      headers: { accept: 'application/json', ...(init.headers ?? {}) },
    });
    const body = z.json().nullable().catch(null).parse(await response.json().catch(() => null));
    if (!response.ok) {
      const problem = ProblemDetailsSchema.safeParse(body);
      const parsedBody = ErrorBodySchema.safeParse(body);
      const fallbackMessage = parsedBody.success
        ? (parsedBody.data.detail || parsedBody.data.error || 'Agent service request failed')
        : 'Agent service request failed';
      const error = new OhPiChamberControlError(
        problem.success ? problem.data.detail : fallbackMessage,
        response.status,
      );
      error.code = problem.success ? problem.data.code : (parsedBody.success ? parsedBody.data.code : undefined);
      error.refusalVerified = problem.success;
      error.retryable = problem.success ? problem.data.retryable : false;
      if (problem.success && problem.data.details) error.details = problem.data.details;
      throw error;
    }
    return body;
  };

  const relocationControls = new Set<string>();
  const liveRootSessions = new Set<string>();
  const forgetLive = (rootSessionId: string): void => { liveRootSessions.delete(rootSessionId); };

  const relocation = createSessionRelocation({
    request,
    forgetLive,
    agentScopeStore,
    resolveWorkspaceScope,
    resolveHostRelocationScope,
    sessionMetadataStore,
    archiveStore,
    relocationControls,
    resolveWorkspaceDirectory: dependencies.resolveWorkspaceDirectory,
    resolveHostWorkspaceScope: dependencies.resolveHostWorkspaceScope,
    resolveWorktreeTopLevel: dependencies.resolveWorktreeTopLevel,
    validateWorktreeDirectory: dependencies.validateWorktreeDirectory,
    readWorktreeSetup: dependencies.readWorktreeSetup,
    resolveProjectDirectory: dependencies.resolveProjectDirectory,
    worktreeSetupOf: dependencies.worktreeSetupOf,
    worktreeMove: dependencies.worktreeMove,
    createSessionWorktreeMover: dependencies.createSessionWorktreeMover,
  });

  const lifecycle = createWorktreeArchiveLifecycle({
    agentScopeStore,
    archiveStore,
    sessionMetadataStore,
    request,
    relocate: relocation.relocate,
    resolveHostSessionScope,
    resolveWorkspaceScope,
    resolveWorkspaceDirectory: dependencies.resolveWorkspaceDirectory,
    resolveHostWorkspaceScope: dependencies.resolveHostWorkspaceScope,
    onSessionArchiveChanged,
    onSessionDeleted,
  });

  const core = createSessionServiceCore({
    resolveWorkspaceScope,
    resolveSessionScope,
    resolveHostSessionScope,
    listWorkspaceScopes,
    registerSessionScope,
    resolveAttachments,
    capturePrompt,
    beforeDispatch,
    onPromptAccepted,
    directCommandAdmissionStore,
    publishSessionEvent,
    archiveStore,
    sessionMetadataStore,
    persistSessionMetadata,
    updateSessionMetadata,
    broadcastGlobalUiEvent,
    onArchiveDeleted,
    onSessionsRetired,
    onSessionArchiveChanged,
    onSessionDeleted,
    agentScopeStore,
    resolveHostRelocationScope,
    resolveHostTools: dependencies.resolveHostTools,
    readSettings: dependencies.readSettings,
    request,
    recoverRelocation: relocation.recoverRelocation,
    relocationControls,
    liveRootSessions,
  });

  return {
    getAgentServicePhase: () => service.getState().phase,
    create: core.create,
    prepare: core.prepare,
    discardPrepared: core.discardPrepared,
    close: core.close,
    send: core.send,
    steer: core.steer,
    followUp: core.followUp,
    fork: core.fork,
    selectBranch: core.selectBranch,
    relocate: relocation.relocate,
    moveToWorktree: relocation.moveToWorktree,
    delete: core.delete,
    open: core.open,
    history: core.history,
    promptReceipt: core.promptReceipt,
    list: core.list,
    listArchivedWorktreeSessions: lifecycle.listArchivedWorktreeSessions,
    control: core.control,
    rename: core.rename,
    resolveDirectory: core.resolveDirectory,
    archive: core.archive,
    unarchive: core.unarchive,
    getMetadata: core.getMetadata,
    setMetadata: core.setMetadata,
    setSessionLinks: core.setSessionLinks,
    sessionMetadataStore,
    archiveStore,
    unloadWorker: core.unloadWorker,
    captureWorktreeArchive: lifecycle.captureWorktreeArchive,
    prepareWorktreeArchiveRemoval: lifecycle.prepareWorktreeArchiveRemoval,
    finishWorktreeArchive: lifecycle.finishWorktreeArchive,
    rollbackWorktreeArchive: lifecycle.rollbackWorktreeArchive,
    discardWorktreeArchive: lifecycle.discardWorktreeArchive,
    resolveWorktreeArchivePinnedTarget: lifecycle.resolveWorktreeArchivePinnedTarget,
    prepareWorktreeArchiveRestore: lifecycle.prepareWorktreeArchiveRestore,
    pinWorktreeArchiveRestore: lifecycle.pinWorktreeArchiveRestore,
    markWorktreeArchiveRestoreAttempted: lifecycle.markWorktreeArchiveRestoreAttempted,
    finishWorktreeArchiveRestore: lifecycle.finishWorktreeArchiveRestore,
    finalizeWorktreeArchiveRestore: lifecycle.finalizeWorktreeArchiveRestore,
    releaseWorktreeArchiveRestore: lifecycle.releaseWorktreeArchiveRestore,
    cleanupWorktreeArchiveRestore: lifecycle.cleanupWorktreeArchiveRestore,
    prepareWorktreeArchiveDelete: lifecycle.prepareWorktreeArchiveDelete,
    claimWorktreeArchiveDelete: lifecycle.claimWorktreeArchiveDelete,
    deleteWorktreeArchiveSessions: lifecycle.deleteWorktreeArchiveSessions,
    finalizeWorktreeArchiveDelete: lifecycle.finalizeWorktreeArchiveDelete,
    resolveAdmissionRecovery: lifecycle.resolveAdmissionRecovery,
    markWorktreeArchiveDeleteCasCompleted: lifecycle.markWorktreeArchiveDeleteCasCompleted,
    markWorktreeArchiveRestoreCasStarted: lifecycle.markWorktreeArchiveRestoreCasStarted,
    markWorktreeArchiveRestoreCasCompleted: lifecycle.markWorktreeArchiveRestoreCasCompleted,
  };
};

export type OhPiChamberSessionService = ReturnType<typeof createCanonicalSessionService>;

export const createOhPiChamberSessionService = (
  dependencies: OhPiChamberSessionServiceDependencies,
): OhPiChamberSessionService => createCanonicalSessionService(dependencies);
