import type { Session, SessionMetadata } from "@ohpichamber/agent-contract"
import { toast } from "sonner"
import { draftSessionMetadata } from "./draft-session-metadata"
import { problemMessage } from "@/lib/problemMessage"
import { useConfigStore } from "@/stores/useConfigStore"
import { useProjectsStore } from "@/stores/useProjectsStore"
import { resolveGlobalSessionDirectory } from "@/stores/useGlobalSessionsStore"
import { normalizePath } from "@/lib/pathNormalization"
import { deleteChatDirectory, getChatsRootFromDirectory } from "@/lib/chatDirectories"
import { noteDraftSendWaiting, waitForPendingDraftWorktreeRequest } from "@/lib/worktrees/pendingDraftWorktree"
import { waitForWorktreeBootstrap } from "@/lib/worktrees/worktreeBootstrap"
import { isCheckoutRoot } from "@/lib/worktrees/integrateCheckouts"
import { resolveWorktreeStartDirectory } from "@/lib/worktrees/worktreeStartDirectory"
import { getWorktreeSetupWaitEnabled } from "@/lib/ohpichamberConfig"
import { resolveProjectForSessionDirectory } from "@/lib/projectResolution"
import { getSyncSessionDirectory } from "./sync-refs"
import { createSession as createSessionAction, type SessionCreateSelection } from "./session-lifecycle"
import { type SyntheticContextPart } from "./input-store"
import { useSelectionStore } from "./selection-store"
import { useSessionWorktreeStore } from "./session-worktree-store"
import { getRuntimeKey, getRuntimeSwitchRevision } from "@/lib/runtime-switch"
import { assertSendRuntime } from "./session-send-path"
import { activateConfigForDirectory } from "./session-selection"
import { useSessionFoldersStore } from "@/stores/useSessionFoldersStore"
import { useSessionUIStore } from "./session-ui-store"
import { cloneDraft } from "./draft-session-state"
import type { NewSessionDraftState } from "./draft-session-state"
import {
  clearPendingDraftPreparation,
  persistDraftTarget,
  resolveCreatableDraftDirectory,
  resolveDraftWorkspace,
} from "./draft-session"

export type MaterializedDraftSession = {
  sessionId: string
  directory: string | null
  agent?: string
  syntheticParts?: SyntheticContextPart[]
}

const resolveProjectRefForWorktreeDirectory = (directory: string | null, projectId?: string | null): { id: string; path: string } | null => {
  const projectsState = useProjectsStore.getState()
  if (projectId) {
    const project = projectsState.projects.find((entry) => entry.id === projectId)
    if (project?.path) return { id: project.id, path: project.path }
  }
  const resolved = resolveProjectForSessionDirectory(projectsState.projects, useSessionWorktreeStore.getState().availableWorktreesByProject, directory)
  return resolved?.path ? { id: resolved.id, path: resolved.path } : null
}

const waitForWorktreeBootstrapIfConfigured = async (directory: string | null, projectId?: string | null, runtimeKey = getRuntimeKey(), runtimeRevision = getRuntimeSwitchRevision()): Promise<void> => {
  assertSendRuntime(runtimeKey, runtimeRevision)
  if (!directory) return
  const project = resolveProjectRefForWorktreeDirectory(directory, projectId)
  const waitEnabled = project ? await getWorktreeSetupWaitEnabled(project) : false
  assertSendRuntime(runtimeKey, runtimeRevision)
  if (waitEnabled) {
    await waitForWorktreeBootstrap(directory)
    assertSendRuntime(runtimeKey, runtimeRevision)
  }
}

const resolveDraftStartDirectory = async (directory: string | null, projectId?: string | null): Promise<string | null> => {
  if (!directory) return directory
  const target = normalizePath(directory)
  if (!target) return directory
  const isRoot = isCheckoutRoot(useSessionWorktreeStore.getState().availableWorktreesByProject, target)
  if (!isRoot) return directory
  const project = resolveProjectRefForWorktreeDirectory(directory, projectId)
  if (!project) return directory
  return resolveWorktreeStartDirectory(project, directory)
}

const resolveVariantToRecord = (
  agentName: string | undefined,
  providerID: string,
  modelID: string,
  sentVariant: string | undefined,
): string | null | undefined => {
  const config = useConfigStore.getState()
  const describesThisSend = config.currentProviderId === providerID
    && config.currentModelId === modelID
    && config.currentAgentName === agentName
  return describesThisSend ? config.currentVariantSelection.override : sentVariant
}

export const createSessionWithDraftLifecycle = async (
  title?: string,
  directoryOverride?: string | null,
  metadata?: SessionMetadata,
  selectionTransition?: "submitted-draft",
  selection?: SessionCreateSelection,
  draftSnapshot?: NewSessionDraftState,
  runtimeKey = getRuntimeKey(),
  selectedSessionId = useSessionUIStore.getState().currentSessionId,
  runtimeRevision = getRuntimeSwitchRevision(),
): Promise<Session | null> => {
  assertSendRuntime(runtimeKey, runtimeRevision)
  const store = useSessionUIStore.getState()
  const draft = draftSnapshot ?? store.newSessionDraft
  const targetFolderId = draft.targetFolderId

  try {
    const resolved = await resolveCreatableDraftDirectory(draft, directoryOverride, Boolean(draftSnapshot))
    assertSendRuntime(runtimeKey, runtimeRevision)
    if (resolved.status === "aborted") return null
    const directory = resolved.directory
    const session = await createSessionAction(title, directory, metadata, selectionTransition, selection, "preserve",
      (target) => resolveDraftWorkspace(draft.draftId, target))
    assertSendRuntime(runtimeKey, runtimeRevision)
    if (!session) return null

    if (selectionTransition === "submitted-draft" && selection?.model) {
      const selectionStore = useSelectionStore.getState()
      selectionStore.saveSessionModelSelection(session.sessionId, selection.model.providerId, selection.model.modelId)
      if (selection.agent) {
        selectionStore.saveSessionAgentSelection(session.sessionId, selection.agent)
      }
    }

    const current = useSessionUIStore.getState()
    if (current.newSessionDraft.draftId === draft.draftId
      && (current.currentSessionId === selectedSessionId || current.currentSessionId === `draft_${draft.draftId}`)) {
      current.setCurrentSession(session.sessionId, directory, selectionTransition)
    }

    if (targetFolderId) {
      const sessionDirectory = getSyncSessionDirectory(session.sessionId)
        ?? resolveGlobalSessionDirectory(session)
      const scopeDirectory = directory || sessionDirectory
      const scopeKey = getChatsRootFromDirectory(scopeDirectory) ?? scopeDirectory
      if (scopeKey) {
        useSessionFoldersStore.getState().addSessionToFolder(scopeKey, targetFolderId, session.sessionId)
      }
    }

    return session
  } catch (error) {
    assertSendRuntime(runtimeKey, runtimeRevision)
    console.error("[session-ui-store] createSession failed", error)
    toast.error(problemMessage(error, 'The session could not be created.'))
    return null
  }
}

export async function materializeOpenDraftSession(
  selection: {
    providerId: string
    modelId: string
    agent?: string
    variant?: string
    reasoningEffort?: string
  },
  draftOverride?: NewSessionDraftState,
  runtimeKey = getRuntimeKey(),
  runtimeRevision = getRuntimeSwitchRevision(),
  selectedSessionId = useSessionUIStore.getState().currentSessionId,
): Promise<MaterializedDraftSession | null> {
  assertSendRuntime(runtimeKey, runtimeRevision)
  const store = useSessionUIStore.getState()
  const draft = draftOverride ?? cloneDraft(store.newSessionDraft)
  if (!draft?.open) return null
  const draftPermissionMode = draft.permissionMode
  const configState = useConfigStore.getState()
  const effectiveDraftAgent = selection.agent?.trim() || undefined
  const variantOverride = resolveVariantToRecord(effectiveDraftAgent, selection.providerId, selection.modelId, selection.variant)
  let draftDirectoryOverride = draft.bootstrapPendingDirectory ?? draft.directoryOverride ?? null
  const draftProjectId = draft.selectedProjectId ?? null

  if (draft.pendingWorktreeRequestId) {
    const requestId = draft.pendingWorktreeRequestId
    noteDraftSendWaiting(requestId, true)
    try {
      draftDirectoryOverride = await waitForPendingDraftWorktreeRequest(requestId)
    } finally {
      noteDraftSendWaiting(requestId, false)
    }
    assertSendRuntime(runtimeKey, runtimeRevision)
    store.resolvePendingDraftWorktreeTarget(requestId, draftDirectoryOverride)
  }

  const isChatDraft = draft.target === "chat"
  if (isChatDraft) {
    draftDirectoryOverride = await store.prepareChatDraftDirectory(draft, runtimeKey, runtimeRevision)
    assertSendRuntime(runtimeKey, runtimeRevision)
    if (!draftDirectoryOverride) throw new Error("Failed to prepare chat directory")
    const currentDraft = useSessionUIStore.getState().newSessionDraft
    if (currentDraft.draftId === draft.draftId) {
      useSessionUIStore.setState({
        newSessionDraft: { ...currentDraft, preparedChatDirectory: null },
      })
    }
  }

  await waitForWorktreeBootstrapIfConfigured(draftDirectoryOverride, draftProjectId, runtimeKey, runtimeRevision)
  assertSendRuntime(runtimeKey, runtimeRevision)
  draftDirectoryOverride = await resolveDraftStartDirectory(draftDirectoryOverride, draftProjectId)
  assertSendRuntime(runtimeKey, runtimeRevision)
  clearPendingDraftPreparation(draft.draftId)

  // Native admission and the first prompt use the same captured selection.
  const created = await createSessionWithDraftLifecycle(
    draft.title,
    draftDirectoryOverride,
    draftSessionMetadata(draft),
    "submitted-draft",
    {
      model: { providerId: selection.providerId, modelId: selection.modelId },
      agent: effectiveDraftAgent,
      variant: selection.variant,
      reasoningEffort: selection.reasoningEffort,
    },
    draft,
    runtimeKey,
    selectedSessionId,
    runtimeRevision,
  )
  assertSendRuntime(runtimeKey, runtimeRevision)
  if (!created?.sessionId) {
    if (isChatDraft && draftDirectoryOverride) {
      await deleteChatDirectory(draftDirectoryOverride).catch(() => undefined)
      assertSendRuntime(runtimeKey, runtimeRevision)
    }
    throw new Error("Failed to create session")
  }

  // The server response is authoritative. Resolve its workspace directory from
  // sync/global indexes; native Session deliberately carries no Host path.
  const createdDirectory = normalizePath(
    getSyncSessionDirectory(created.sessionId)
    ?? resolveGlobalSessionDirectory(created)
    ?? draftDirectoryOverride
    ?? null,
  )

  if (useSessionUIStore.getState().newSessionDraft.draftId === draft.draftId) {
    persistDraftTarget({
      projectId: draftProjectId,
      directory: createdDirectory,
      target: draft.target,
    })
  }

  const draftSyntheticParts = draft.syntheticParts
  if (useSessionUIStore.getState().currentSessionId === created.sessionId) {
    void activateConfigForDirectory(createdDirectory, { preserveManualModel: true }).catch((error) => {
      console.warn("Failed to activate directory after creating session:", error)
    })
  }

  useSelectionStore.getState().saveSessionModelSelection(created.sessionId, selection.providerId, selection.modelId)

  if (effectiveDraftAgent) {
    useSelectionStore.getState().saveSessionAgentSelection(created.sessionId, effectiveDraftAgent)
    if (configState.selectionSource === "manual") {
      useSelectionStore.getState().saveAgentModelForSession(created.sessionId, effectiveDraftAgent, selection.providerId, selection.modelId)
    }
    useSelectionStore.getState().saveAgentModelVariantForSession(created.sessionId, effectiveDraftAgent, selection.providerId, selection.modelId, variantOverride)
  }


  // Without a choice in the draft the server writes the default mode itself.
  if (draftPermissionMode) {
    void import("@/stores/permissionStore")
      .then(({ usePermissionStore }) => {
        assertSendRuntime(runtimeKey, runtimeRevision)
        return usePermissionStore.getState().setSessionMode(created.sessionId, draftPermissionMode)
      })
      .catch((error) => {
        console.warn("Failed to apply the draft permission mode to the new session:", error)
      })
  }

  return {
    sessionId: created.sessionId,
    directory: createdDirectory,
    agent: effectiveDraftAgent,
    syntheticParts: draftSyntheticParts,
  }
}
