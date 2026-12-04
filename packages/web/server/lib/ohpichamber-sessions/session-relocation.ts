import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  RuntimeSessionSchema,
  SessionSchema,
  SessionRelocateRequestSchema,
  SessionRelocateResultSchema,
} from '@ohpichamber/agent-contract';
import type {
  RuntimeSession,
  Session,
  SessionRelocateResult,
} from '@ohpichamber/agent-contract';
import {
  HostSessionRelocationPrepareSchema,
  HostSessionRelocationPreparedSchema,
  HostSessionRelocationFinalizeSchema,
  HostSessionRelocationFinalizedSchema,
  HostSessionRelocationPendingSchema,
} from '@ohpichamber/agent-service/private-protocol';
import { OhPiChamberControlError } from '../ohpichamber-control/error.js';
import { asNonEmptyString } from '../shared/guards.js';
import type { JsonValue } from '../shared/json-values.js';
import { createSessionWorktreeMover as createDefaultSessionWorktreeMover } from './worktree-move.js';
import type {
  MoveWorktreeResult,
  WorktreeMoverDependencies,
  WorktreeSetupResult,
} from './worktree-move.js';
import { createStartDirectoryResolver } from './worktree-start-directory.js';
import {
  assertWritableScope,
  parseCommand,
  MoveToWorktreeEnvelopeSchema,
} from './session-service-types.js';
import type {
  AgentScopeStore,
  DestinationRelocationScope,
  MoveToWorktreeOptions,
  OhPiChamberSessionServiceDependencies,
  SessionArchiveStorePort,
  SessionMetadataStorePort,
  SessionRelocationIntent,
} from './session-service-types.js';

type ResolveWorkspaceScope = OhPiChamberSessionServiceDependencies['resolveWorkspaceScope'];
type ResolveHostRelocationScope = OhPiChamberSessionServiceDependencies['resolveHostRelocationScope'];

export interface SessionRelocationDependencies {
  request: (pathname: string, init?: RequestInit) => Promise<JsonValue | null>;
  forgetLive: (rootSessionId: string) => void;
  agentScopeStore: AgentScopeStore | undefined;
  resolveWorkspaceScope: ResolveWorkspaceScope;
  resolveHostRelocationScope: ResolveHostRelocationScope;
  sessionMetadataStore: SessionMetadataStorePort;
  archiveStore: SessionArchiveStorePort;
  relocationControls: Set<string>;
  resolveWorkspaceDirectory: OhPiChamberSessionServiceDependencies['resolveWorkspaceDirectory'];
  resolveHostWorkspaceScope: OhPiChamberSessionServiceDependencies['resolveHostWorkspaceScope'];
  resolveWorktreeTopLevel: OhPiChamberSessionServiceDependencies['resolveWorktreeTopLevel'];
  validateWorktreeDirectory: OhPiChamberSessionServiceDependencies['validateWorktreeDirectory'];
  readWorktreeSetup: OhPiChamberSessionServiceDependencies['readWorktreeSetup'];
  resolveProjectDirectory: OhPiChamberSessionServiceDependencies['resolveProjectDirectory'];
  worktreeSetupOf: OhPiChamberSessionServiceDependencies['worktreeSetupOf'];
  worktreeMove: OhPiChamberSessionServiceDependencies['worktreeMove'];
  createSessionWorktreeMover: OhPiChamberSessionServiceDependencies['createSessionWorktreeMover'];
}

export const createSessionRelocation = (dependencies: SessionRelocationDependencies) => {
  const {
    request,
    forgetLive,
    agentScopeStore,
    resolveWorkspaceScope,
    resolveHostRelocationScope,
    sessionMetadataStore,
    archiveStore,
    relocationControls,
  } = dependencies;

  let worktreeMover: ReturnType<typeof createDefaultSessionWorktreeMover> | undefined;

  const pendingRelocation = async (
    rootSessionId: string,
  ): Promise<Omit<SessionRelocationIntent, 'rootSessionId'> | null> =>
    HostSessionRelocationPendingSchema.parse(
      await request(`/internal/sessions/${encodeURIComponent(rootSessionId)}/relocation`),
    ).relocation;

  const sameIntent = (
    intent: SessionRelocationIntent,
    pending: Omit<SessionRelocationIntent, 'rootSessionId'> | null,
  ): boolean =>
    Boolean(
      pending
      && pending.transactionId === intent.transactionId
      && pending.sourceWorkspaceId === intent.sourceWorkspaceId
      && pending.destinationWorkspaceId === intent.destinationWorkspaceId,
    );

  const familyOwner = async (intent: SessionRelocationIntent): Promise<'source' | 'destination'> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host relocation authority is unavailable', 503);
    const family = await agentScopeStore.listSessionFamily(intent.rootSessionId);
    if (!family.some((member) => member.sessionId === intent.rootSessionId)) {
      throw new OhPiChamberControlError('Relocation family is unavailable', 503);
    }
    if (family.every((member) => member.workspaceId === intent.sourceWorkspaceId)) return 'source';
    if (family.every((member) => member.workspaceId === intent.destinationWorkspaceId)) return 'destination';
    throw new OhPiChamberControlError('Relocation Host ownership has changed', 503);
  };

  const assertRelocationRuntime = async (
    intent: SessionRelocationIntent,
    runtime: RuntimeSession,
    workspaceId: string,
  ): Promise<void> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host relocation authority is unavailable', 503);
    const scope = await agentScopeStore.getWorkspace(workspaceId);
    if (!scope
      || runtime.sessionId !== intent.rootSessionId
      || runtime.rootSessionId !== intent.rootSessionId
      || runtime.workspaceId !== workspaceId
      || runtime.projectId !== scope.projectId
      || (workspaceId === intent.destinationWorkspaceId && runtime.activeRunId !== null)) {
      throw new OhPiChamberControlError('Relocation acknowledgement is outside its captured Host owner', 502);
    }
  };

  const finalizeRelocation = async (intent: SessionRelocationIntent, action: 'commit' | 'rollback'): Promise<RuntimeSession> => {
    const result = HostSessionRelocationFinalizedSchema.parse(
      await request(`/internal/sessions/${encodeURIComponent(intent.rootSessionId)}/relocation/finalize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(HostSessionRelocationFinalizeSchema.parse({ transactionId: intent.transactionId, action })),
      }),
    );
    await assertRelocationRuntime(
      intent,
      result.session,
      action === 'commit' ? intent.destinationWorkspaceId : intent.sourceWorkspaceId,
    );
    return result.session;
  };

  const recoverRelocation = async (rootSessionId: string): Promise<void> => {
    if (!agentScopeStore) return;
    const intent = await agentScopeStore.getRelocation(rootSessionId);
    if (!intent) return;
    const owner = await familyOwner(intent);
    const pending = await pendingRelocation(rootSessionId);
    if (pending && !sameIntent(intent, pending)) {
      throw new OhPiChamberControlError('Native relocation intent does not match its Host owner', 503);
    }
    if (pending) {
      await finalizeRelocation(intent, owner === 'destination' ? 'commit' : 'rollback');
    } else {
      const runtime = RuntimeSessionSchema.parse(await request(`/api/agent/v1/sessions/${encodeURIComponent(rootSessionId)}`));
      await assertRelocationRuntime(
        intent,
        runtime,
        owner === 'destination' ? intent.destinationWorkspaceId : intent.sourceWorkspaceId,
      );
    }
    await agentScopeStore.clearRelocation(intent);
  };

  const relocationResult = async (rootSessionId: string, workspaceId: string): Promise<SessionRelocateResult> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host relocation authority is unavailable', 503);
    const family = await agentScopeStore.listSessionFamily(rootSessionId);
    const sessions = await Promise.all(family.map(async (member) => {
      const runtime = RuntimeSessionSchema.parse(
        await request(`/api/agent/v1/sessions/${encodeURIComponent(member.sessionId)}`),
      );
      if (member.workspaceId !== workspaceId
        || runtime.sessionId !== member.sessionId
        || runtime.rootSessionId !== rootSessionId
        || runtime.workspaceId !== workspaceId
        || runtime.projectId !== member.projectId) {
        throw new OhPiChamberControlError('Relocation family projection is outside its destination owner', 502);
      }
      const [stored, archiveState] = await Promise.all([
        sessionMetadataStore.getState(member.sessionId),
        archiveStore.getState(member.sessionId),
      ]);
      const projectedInput: z.input<typeof SessionSchema> = {
        ...runtime,
        metadata: stored?.metadata ?? null,
        metadataRevision: stored?.revision ?? '0',
        archiveRevision: archiveState?.revision ?? '0',
      };
      if (archiveState?.archivedAt != null) projectedInput.archivedAt = archiveState.archivedAt;
      return SessionSchema.parse(projectedInput);
    }));
    return SessionRelocateResultSchema.parse({ sessions });
  };

  const relocate = async (
    sessionId: string,
    payload: JsonValue | undefined = {},
    archiveClaimId?: string,
  ): Promise<SessionRelocateResult> => {
    const input = parseCommand(SessionRelocateRequestSchema, payload);
    if (!agentScopeStore || !resolveHostRelocationScope) {
      throw new OhPiChamberControlError('Host relocation authority is unavailable', 503);
    }
    let source = archiveClaimId ? await agentScopeStore.getSession(sessionId) : await resolveHostRelocationScope(sessionId);
    if (!source || source.sessionId !== sessionId) throw new OhPiChamberControlError('Session scope was not found', 404);
    assertWritableScope(source);
    await agentScopeStore.checkWorktreeScope(source.cwd, archiveClaimId);
    const rootSessionId = source.rootSessionId;
    if (relocationControls.has(rootSessionId)) {
      throw new OhPiChamberControlError('Session relocation is in progress', 409, { code: 'COMMAND_IN_FLIGHT' });
    }
    forgetLive(rootSessionId);
    relocationControls.add(rootSessionId);
    try {
      await recoverRelocation(rootSessionId);
      source = archiveClaimId ? await agentScopeStore.getSession(sessionId) : await resolveHostRelocationScope(sessionId);
      if (!source) throw new OhPiChamberControlError('Session scope was not found', 404);
      assertWritableScope(source);
      await agentScopeStore.checkWorktreeScope(source.cwd, archiveClaimId);
      const destination = await resolveWorkspaceScope(input.workspaceId, archiveClaimId);
      if (!destination || destination.projectId !== source.projectId || destination.agentDirectoryId !== source.agentDirectoryId) {
        throw new OhPiChamberControlError('Relocation destination is outside the source Host owner', 403);
      }
      assertWritableScope(destination);
      await agentScopeStore.checkWorktreeScope(destination.cwd, archiveClaimId);
      if (destination.workspaceId === source.workspaceId) {
        return relocationResult(rootSessionId, destination.workspaceId);
      }
      const intent: SessionRelocationIntent = {
        rootSessionId,
        transactionId: randomUUID(),
        sourceWorkspaceId: source.workspaceId,
        destinationWorkspaceId: destination.workspaceId,
      };
      await agentScopeStore.createRelocation(intent, archiveClaimId);
      try {
        const destinationScope: DestinationRelocationScope = {
          rootSessionId,
          projectId: destination.projectId,
          workspaceId: destination.workspaceId,
          cwd: destination.cwd,
          agentDirectory: destination.agentDirectory,
          agentDirectoryId: destination.agentDirectoryId,
          displayPath: destination.displayPath ?? 'workspace',
        };
        if (destination.env) destinationScope.env = destination.env;
        const prepared = HostSessionRelocationPreparedSchema.parse(
          await request(`/internal/sessions/${encodeURIComponent(rootSessionId)}/relocation/prepare`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(HostSessionRelocationPrepareSchema.parse({
              transactionId: intent.transactionId,
              sourceWorkspaceId: source.workspaceId,
              destination: destinationScope,
            })),
          }),
        );
        if (prepared.transactionId !== intent.transactionId) {
          throw new OhPiChamberControlError('Relocation acknowledgement identified another transaction', 502);
        }
        await assertRelocationRuntime(intent, prepared.session, destination.workspaceId);
        await agentScopeStore.rebindSessionFamily(intent, archiveClaimId);
        await finalizeRelocation(intent, 'commit');
        await agentScopeStore.clearRelocation(intent);
      } catch (error) {
        const pending = await pendingRelocation(rootSessionId);
        if (pending && !sameIntent(intent, pending)) {
          throw new OhPiChamberControlError('Native relocation recovery owner has changed', 503);
        }
        const owner = await familyOwner(intent);
        if (!pending && owner === 'destination') {
          const runtime = RuntimeSessionSchema.parse(await request(`/api/agent/v1/sessions/${encodeURIComponent(rootSessionId)}`));
          await assertRelocationRuntime(intent, runtime, destination.workspaceId);
          await agentScopeStore.clearRelocation(intent);
          return relocationResult(rootSessionId, destination.workspaceId);
        }
        if (pending) {
          if (owner === 'destination') await agentScopeStore.rollbackSessionFamily(intent, archiveClaimId);
          await finalizeRelocation(intent, 'rollback');
        } else {
          const runtime = RuntimeSessionSchema.parse(await request(`/api/agent/v1/sessions/${encodeURIComponent(rootSessionId)}`));
          await assertRelocationRuntime(intent, runtime, source.workspaceId);
        }
        await agentScopeStore.clearRelocation(intent);
        throw error;
      }
      return relocationResult(rootSessionId, destination.workspaceId);
    } finally {
      relocationControls.delete(rootSessionId);
    }
  };


  const resolveMoveStartDirectory = createStartDirectoryResolver({
    resolveWorktreeTopLevel: (directory) => {
      if (!dependencies.resolveWorktreeTopLevel) {
        throw new OhPiChamberControlError('Worktree start directory resolution is unavailable', 503);
      }
      return dependencies.resolveWorktreeTopLevel(directory);
    },
    validateWorktreeDirectory: (directory, worktreeRoot) => {
      if (!dependencies.validateWorktreeDirectory) {
        throw new OhPiChamberControlError('Worktree directory validation is unavailable', 503);
      }
      return dependencies.validateWorktreeDirectory(directory, worktreeRoot);
    },
  });

  const resolveMoveSetup = async (sourceDirectory: string): Promise<WorktreeSetupResult> => {
    if (!dependencies.readWorktreeSetup
      || !dependencies.resolveProjectDirectory
      || !dependencies.worktreeSetupOf) {
      return { startCommand: '', untrustedSkipped: [] };
    }
    const project = await dependencies.resolveProjectDirectory(sourceDirectory).catch(() => null);
    if (!project?.projectId) return { startCommand: '', untrustedSkipped: [] };
    const setup = await dependencies.readWorktreeSetup(project.projectId);
    if (!setup) return { startCommand: '', untrustedSkipped: [] };
    return dependencies.worktreeSetupOf(setup, project.projectDirectory ?? sourceDirectory);
  };

  const moveToWorktree = async (
    sessionId: string,
    payload: JsonValue | {
      worktree: { name?: string; branchName?: string; startRef?: string; existingBranch?: string };
      carry: JsonValue[];
    } | undefined = {},
    options: MoveToWorktreeOptions = {},
  ): Promise<MoveWorktreeResult> => {
    const parsedEnvelope = MoveToWorktreeEnvelopeSchema.safeParse(payload);
    const worktreeInput = parsedEnvelope.success ? parsedEnvelope.data.worktree : undefined;
    const name = asNonEmptyString(worktreeInput?.name);
    if (!name) throw new OhPiChamberControlError('worktree.name is required', 400);
    const hasControlChars = Array.from(name).some((ch) => ch.charCodeAt(0) < 0x20);
    if (name.length > 200 || name === '.' || name === '..' || /[\\/]/.test(name) || hasControlChars || /[<>:"|?*]/.test(name)) {
      throw new OhPiChamberControlError('worktree.name must be one folder name, relative to the worktree root', 400);
    }
    const existingBranch = asNonEmptyString(worktreeInput?.existingBranch);
    const branchName = asNonEmptyString(worktreeInput?.branchName);
    const startRef = asNonEmptyString(worktreeInput?.startRef);
    if (existingBranch && (branchName || startRef)) {
      throw new OhPiChamberControlError(
        'existingBranch checks out that branch as it is; do not combine it with branchName or startRef',
        400,
      );
    }
    const rawCarry = parsedEnvelope.success ? parsedEnvelope.data.carry : undefined;
    const carryListSchema = z.array(z.string().trim().min(1));
    const parsedCarry = carryListSchema.safeParse(rawCarry ?? []);
    if (!parsedCarry.success) {
      throw new OhPiChamberControlError('carry is a list of file paths', 400);
    }

    if (!resolveHostRelocationScope) throw new OhPiChamberControlError('Host relocation authority is unavailable', 503);
    const source = await resolveHostRelocationScope(sessionId);
    if (!source || source.sessionId !== sessionId) throw new OhPiChamberControlError('Session scope was not found', 404);
    assertWritableScope(source);
    if (agentScopeStore) await agentScopeStore.checkWorktreeScope(source.cwd);
    const caller = asNonEmptyString(options.contextSessionId);
    if (caller && caller !== source.rootSessionId) {
      throw new OhPiChamberControlError('Only the session itself may move into a worktree', 403);
    }

    const carry = [...new Set(parsedCarry.data)];
    for (const entry of carry) {
      if (path.isAbsolute(entry) || entry.startsWith('..')) {
        throw new OhPiChamberControlError('carry entries are workspace-relative file paths', 400);
      }
      const resolved = path.resolve(source.cwd, entry);
      if (!resolved.startsWith(path.resolve(source.cwd) + path.sep)) {
        throw new OhPiChamberControlError('carry entries stay inside the session workspace', 400);
      }
    }

    const setup = await resolveMoveSetup(source.cwd);
    const moveSession = async (
      _sessionId: string,
      _startDirectory: string,
      { worktreeRoot }: { worktreeRoot: string },
    ): Promise<{ workspaceId: string; sessions: Session[] }> => {
      if (!dependencies.resolveWorkspaceDirectory) {
        throw new OhPiChamberControlError('Host workspace discovery is unavailable', 503);
      }
      const destination = await dependencies.resolveWorkspaceDirectory(worktreeRoot);
      if (!destination) throw new OhPiChamberControlError('The new worktree was not admitted as a Host workspace', 503);
      if (destination.projectId !== source.projectId) {
        throw new OhPiChamberControlError('The new worktree belongs to another Host project', 403);
      }
      const destinationScope = await (dependencies.resolveHostWorkspaceScope ?? resolveWorkspaceScope)(destination.workspaceId);
      if (!destinationScope
        || destinationScope.projectId !== source.projectId
        || path.resolve(destinationScope.cwd) !== path.resolve(worktreeRoot)) {
        throw new OhPiChamberControlError('The new worktree Host scope is unavailable', 503);
      }
      const relocated = await relocate(sessionId, { workspaceId: destination.workspaceId });
      return { workspaceId: destination.workspaceId, sessions: relocated.sessions };
    };

    if (!worktreeMover) {
      const moveDependencies = dependencies.worktreeMove;
      if (!moveDependencies
        || !moveDependencies.createWorktree
        || !moveDependencies.removeWorktree
        || !moveDependencies.waitForWorktreeReady
        || !moveDependencies.hydrateCheckout
        || !moveDependencies.bootstrapStore
        || !moveDependencies.stashPush
        || !moveDependencies.getPathsWithoutChanges
        || !moveDependencies.stashApply
        || !moveDependencies.stashDrop
        || !moveDependencies.listStashes
        || !moveDependencies.getBranches
        || !moveDependencies.resolvePrimaryWorktreeRoot) {
        throw new OhPiChamberControlError('Worktree creation is not available on this server', 503);
      }
      const resolvedMoveDependencies: WorktreeMoverDependencies = {
        createWorktree: moveDependencies.createWorktree,
        removeWorktree: moveDependencies.removeWorktree,
        waitForWorktreeReady: moveDependencies.waitForWorktreeReady,
        hydrateCheckout: moveDependencies.hydrateCheckout,
        bootstrapStore: moveDependencies.bootstrapStore,
        stashPush: moveDependencies.stashPush,
        getPathsWithoutChanges: moveDependencies.getPathsWithoutChanges,
        stashApply: moveDependencies.stashApply,
        stashDrop: moveDependencies.stashDrop,
        listStashes: moveDependencies.listStashes,
        getBranches: moveDependencies.getBranches,
        resolvePrimaryWorktreeRoot: moveDependencies.resolvePrimaryWorktreeRoot,
      };
      if (moveDependencies.warn) resolvedMoveDependencies.warn = moveDependencies.warn;
      worktreeMover = dependencies.createSessionWorktreeMover
        ? dependencies.createSessionWorktreeMover(resolvedMoveDependencies)
        : createDefaultSessionWorktreeMover(resolvedMoveDependencies);
    }

    const moveInput: Parameters<typeof worktreeMover.move>[0] = {
      sessionId,
      directory: source.cwd,
      name,
      carry,
      startDirectory: ({ worktreeRoot }) => resolveMoveStartDirectory({ projectPath: source.cwd, worktreeRoot }),
      setup,
      moveSession,
    };
    if (branchName) moveInput.branchName = branchName;
    if (startRef) moveInput.startRef = startRef;
    if (existingBranch) moveInput.existingBranch = existingBranch;

    return await worktreeMover.move(moveInput);
  };


  return {
    recoverRelocation,
    relocate,
    moveToWorktree,
  };
};
