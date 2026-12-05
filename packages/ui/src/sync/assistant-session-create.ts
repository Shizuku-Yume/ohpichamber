import type { WorktreeMetadata } from '@/types/worktree';
import { normalizePath } from '@/lib/pathNormalization';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { composeForkSessionMessage } from '@/lib/messages/executionMeta';
import { resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { waitForWorktreeBootstrap } from '@/lib/worktrees/worktreeBootstrap';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSessionGoalArmStore } from '@/stores/useSessionGoalArmStore';
import { useSelectionStore } from './selection-store';
import { useSessionUIStore } from './session-ui-store';
import { useSessionWorktreeStore } from './session-worktree-store';
import { createSessionWithDraftLifecycle } from './draft-materialize';
import { cloneDraft } from './draft-session-state';
import { assertSendRuntime } from './session-send-path';
import { submitSessionMessage } from './draft-submit';

export type AssistantMessageSessionExecution = {
    providerId: string;
    modelId: string;
    variant: string;
    instructions: string;
    createWorktree?: boolean;
    runAsGoal?: boolean;
};

export type AssistantMessageSessionSource = {
    sessionId: string;
    directory: string;
    text: string;
};

export async function createSessionFromAssistantMessage(
    source: AssistantMessageSessionSource,
    executionInput: AssistantMessageSessionExecution,
): Promise<void> {
    const runtimeKey = getRuntimeKey();
    const store = useSessionUIStore.getState();
    const draftSnapshot = cloneDraft(store.newSessionDraft);
    const selectedSessionId = store.currentSessionId;
    const execution = { ...executionInput };
    if (!source.sessionId) return;
    if (!execution?.instructions?.trim()) return;
    const assistantPlanText = source.text;
    if (!assistantPlanText.trim()) return;

    const sourceDirectory = normalizePath(source.directory);
    if (!sourceDirectory) {
        throw new Error('Source session directory is unavailable');
    }
    const sourceWorktreeMetadata = useSessionWorktreeStore.getState().worktreeMetadata.get(source.sessionId);

    const providerID = execution.providerId || useSelectionStore.getState().lastUsedProvider?.providerID;
    const modelID = execution.modelId || useSelectionStore.getState().lastUsedProvider?.modelID;

    if (!providerID || !modelID) return;

    let sessionDirectory: string | null = sourceDirectory;
    let createdWorktree: WorktreeMetadata | null = null;
    let createdWorktreeProject: { id: string; path: string } | null = null;

    if (execution.createWorktree) {
        const projects = useProjectsStore.getState().projects;
        const project = resolveProjectForSessionDirectory(
            projects,
            useSessionWorktreeStore.getState().availableWorktreesByProject,
            sourceWorktreeMetadata?.projectDirectory ?? null,
        ) ?? resolveProjectForSessionDirectory(
            projects,
            useSessionWorktreeStore.getState().availableWorktreesByProject,
            sourceDirectory,
        );
        if (!project?.path) {
            throw new Error('Project is not registered in OhPiChamber');
        }

        const [branchNameModule, configModule, trustModule, createModule] = await Promise.all([
            import('@/lib/git/branchNameGenerator'),
            import('@/lib/ohpichamberConfig'),
            import('@/lib/sharedTrustConfirmation'),
            import('@/lib/worktrees/worktreeCreate'),
        ]);
        assertSendRuntime(runtimeKey);
        const branchName = branchNameModule.generateBranchName();
        createdWorktreeProject = { id: project.id, path: project.path };
        const setupCommands = await trustModule.resolveWorktreeSetupCommands(createdWorktreeProject);
        assertSendRuntime(runtimeKey);
        createdWorktree = await createModule.createWorktreeWithDefaults(createdWorktreeProject, {
            preferredName: branchName,
            mode: 'new',
            branchName,
            worktreeName: branchName,
            setupCommands,
            returnAfterDirectoryCreated: true,
        });
        assertSendRuntime(runtimeKey);
        sessionDirectory = normalizePath(createdWorktree.path);
        if (!sessionDirectory) {
            throw new Error('Worktree create missing name/path');
        }
        const waitEnabled = await configModule.getWorktreeSetupWaitEnabled(createdWorktreeProject);
        assertSendRuntime(runtimeKey);
        if (waitEnabled) {
            await waitForWorktreeBootstrap(sessionDirectory);
            assertSendRuntime(runtimeKey);
        }
    }

    assertSendRuntime(runtimeKey);
    const session = await createSessionWithDraftLifecycle(undefined, sessionDirectory, undefined, undefined, {
        model: { providerId: providerID, modelId: modelID },
        agent: null,
        variant: execution.variant || undefined,
    }, draftSnapshot, runtimeKey, selectedSessionId);
    assertSendRuntime(runtimeKey);
    if (!session) {
        if (createdWorktree && createdWorktreeProject) {
            const { removeProjectWorktree } = await import('@/lib/worktrees/worktreeManager');
            assertSendRuntime(runtimeKey);
            await removeProjectWorktree(createdWorktreeProject, createdWorktree, { deleteLocalBranch: true }).catch(() => undefined);
            assertSendRuntime(runtimeKey);
        }
        throw new Error('Failed to create session');
    }

    if (createdWorktree) {
        useSessionWorktreeStore.getState().setWorktreeMetadata(session.sessionId, {
            ...createdWorktree,
            kind: 'standard',
        });
        if (useSessionUIStore.getState().currentSessionId === session.sessionId) {
            useDirectoryStore.getState().setDirectory(createdWorktree.path, { showOverlay: false });
        }
    }

    useSessionGoalArmStore.getState().setArmed(execution.runAsGoal === true, null, true);

    await submitSessionMessage(
        composeForkSessionMessage(execution.instructions, assistantPlanText),
        providerID,
        modelID,
        undefined,
        undefined,
        undefined,
        undefined,
        execution.variant || undefined,
        undefined,
        { target: { runtimeKey, sessionId: session.sessionId, directory: sessionDirectory } },
    );
    assertSendRuntime(runtimeKey);
}
