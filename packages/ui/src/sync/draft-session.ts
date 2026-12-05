import type { StoreApi } from "zustand"
import type { Workspace } from "@ohpichamber/agent-contract"
import type { PermissionMode } from "@/stores/utils/permissionAutoAccept"
import { canonicalClient } from "@/api/canonicalClient"
import { useConfigStore } from "@/stores/useConfigStore"
import { useProjectsStore } from "@/stores/useProjectsStore"
import { useDirectoryStore } from "@/stores/useDirectoryStore"
import { hostFilesystem } from "@/lib/host-filesystem"
import { getDeferredSafeStorage } from "@/stores/utils/safeStorage"
import { normalizePath } from "@/lib/pathNormalization"
import { CHAT_DRAFT_PROJECT_ID, createChatDirectory, deleteChatDirectory, isChatDirectoryPath, warmChatsRootDirectory } from "@/lib/chatDirectories"
import { isDirectoryInRemovingWorktree } from "@/lib/worktrees/worktreeRemovalState"
import { createSessionDraftId } from "@/stores/useSessionDraftsStore"
import { resolveProjectForSessionDirectory } from "@/lib/projectResolution"
import { useInputStore, type SyntheticContextPart } from "./input-store"
import { useUIStore } from "@/stores/useUIStore"
import { useSessionWorktreeStore } from "./session-worktree-store"
import { getRuntimeKey, getRuntimeSwitchRevision } from "@/lib/runtime-switch"
import { assertSendRuntime } from "./session-send-path"
import {
  activateConfigForDirectory,
  bumpAdmissionNavigationRevision,
  runtimeMemoryKey,
  writeRuntimeSessionMemory,
} from "./session-selection"
import { clearLastActiveSession } from "./last-session-cache"
import type { SessionUIState } from "./session-ui-store"
import { useSessionUIStore } from "./session-ui-store"

type SetState = StoreApi<SessionUIState>["setState"]
type GetState = StoreApi<SessionUIState>["getState"]

type NewSessionDraftTarget = "chat" | "project"

/** Modes a draft can hold before its session exists; Main is the absence of a value. */
export type DraftSessionMode = "plan" | "vibe" | "goal"
export type DraftGoalObjective = { objective: string; tokenBudget: number | null }

export type NewSessionDraftState = {
  draftId: number
  workDraftId?: string | null
  open: boolean
  selectedProjectId?: string | null
  directoryOverride: string | null
  permissionMode?: PermissionMode
  /** Chosen with the composer's mode dropdown; applied after the session is created. */
  mode?: DraftSessionMode
  /** Required for `mode: "goal"`; creates the native goal and its first turn instead of a prompt. */
  goalObjective?: DraftGoalObjective
  pendingWorktreeRequestId?: string | null
  bootstrapPendingDirectory?: string | null
  preserveDirectoryOverride?: boolean
  parentID: string | null
  title?: string
  initialPrompt?: string
  syntheticParts?: SyntheticContextPart[]
  targetFolderId?: string
  projectContextPins?: { notes: string[]; plans: string[] }
  target: NewSessionDraftTarget
  preparedChatDirectory?: string | null
}

export const DEFAULT_DRAFT: NewSessionDraftState = {
  draftId: 0,
  open: false,
  directoryOverride: null,
  parentID: null,
  target: "chat",
}

export const cloneDraft = (draft: NewSessionDraftState): NewSessionDraftState => ({
  ...draft,
  syntheticParts: draft.syntheticParts?.map((part) => ({ ...part, attachments: part.attachments ? [...part.attachments] : undefined })),
  projectContextPins: draft.projectContextPins
    ? { notes: [...draft.projectContextPins.notes], plans: [...draft.projectContextPins.plans] }
    : undefined,
  goalObjective: draft.goalObjective ? { ...draft.goalObjective } : undefined,
})

let nextDraftId = 1

const safeStorage = getDeferredSafeStorage()
const DRAFT_TARGET_STORAGE_KEY = "oc.chatInput.lastDraftTarget"

type PersistedDraftTarget = {
  projectId: string | null
  directory: string | null
  target: NewSessionDraftTarget | null
}

const readPersistedDraftTarget = (): PersistedDraftTarget | null => {
  try {
    const raw = safeStorage.getItem(DRAFT_TARGET_STORAGE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return null
    const record: { projectId?: unknown; directory?: unknown; target?: unknown } = parsed
    return {
      projectId: typeof record.projectId === "string" ? record.projectId : null,
      directory: normalizePath(typeof record.directory === "string" ? record.directory : null),
      target: record.target === "chat" || record.target === "project" ? record.target : null,
    }
  } catch {
    return null
  }
}

export const persistDraftTarget = (target: PersistedDraftTarget): void => {
  try {
    safeStorage.setItem(DRAFT_TARGET_STORAGE_KEY, JSON.stringify(target))
  } catch { /* ignored */ }
}

const resolveDraftProjectForDirectory = resolveProjectForSessionDirectory

const pendingChatDirectoryByDraft = new Map<string, Promise<string | null>>()
const pendingPreparationByDraft = new Map<number, Promise<unknown>>()
export const clearPendingDraftPreparation = (draftId: number): void => {
  pendingPreparationByDraft.delete(draftId)
}

/**
 * Workspace resolutions for a draft, keyed by draft and directory.
 *
 * Speculative preparation, session admission and discard each need the same
 * workspace for the same directory, and each is a Host round trip. Caching the
 * promise per draft makes one draft resolve once. A rejected resolution is
 * dropped, so a transient failure is retried instead of poisoning the draft, and
 * closing the draft clears its entries so a later reuse of the draft cannot
 * admit a session into a workspace the user has navigated away from.
 */
const workspaceByDraftDirectory = new Map<string, Promise<Workspace>>()
const workspaceDraftKey = (draftId: number, directory: string) => `${draftId}\u0000${directory}`
export const resolveDraftWorkspace = (draftId: number, directory: string): Promise<Workspace> => {
  const key = workspaceDraftKey(draftId, directory)
  const cached = workspaceByDraftDirectory.get(key)
  if (cached) return cached
  const pending = canonicalClient.resolveWorkspace(directory)
  workspaceByDraftDirectory.set(key, pending)
  pending.catch(() => { if (workspaceByDraftDirectory.get(key) === pending) workspaceByDraftDirectory.delete(key) })
  return pending
}
// The Host resolves a prepared session's scope through its folder, so the
// discard must finish before a prepared chat folder is deleted; otherwise the
// session row outlives its folder and inventory reads of it keep failing.
const discardDraftPreparation = (
  draftId: number,
  directory: string | null | undefined,
  pendingPrep: Promise<unknown> | undefined,
  chatDirectory: string | null,
): void => {
  const discard = () => {
    // The same per-draft resolution the open and admission used, so the
    // discard is the last reader of a workspace already resolved.
    const discarded = directory
      ? resolveDraftWorkspace(draftId, directory)
        .then((ws) => canonicalClient.discardPreparedSession({ workspaceId: ws.workspaceId }))
        .catch(() => undefined)
      : Promise.resolve()
    if (chatDirectory) void discarded.then(() => deleteChatDirectory(chatDirectory)).catch(() => undefined)
  }
  if (pendingPrep) void pendingPrep.finally(discard).catch(() => undefined)
  else discard()
}

const forgetDraftWorkspaces = (draftId: number): void => {
  const prefix = `${draftId}\u0000`
  for (const key of workspaceByDraftDirectory.keys()) if (key.startsWith(prefix)) workspaceByDraftDirectory.delete(key)
}

let draftDefaultsRevision = 0

const applyDraftTargetSelectionDefaults = (
  draft: NewSessionDraftState,
  availableWorktreesByProject: Map<string, import("@/types/worktree").WorktreeMetadata[]>,
  selectedProjectOverride?: {
    path?: string | null
    defaultModel?: string | null
    defaultVariant?: string | null
  } | null,
  previousDraft?: NewSessionDraftState,
): void => {
  if (!draft.open) return
  const projects = useProjectsStore.getState().projects
  const selectedProject = draft.target !== "project"
    ? null
    : (selectedProjectOverride
      ?? (draft.selectedProjectId
        ? projects.find((project) => project.id === draft.selectedProjectId) ?? null
        : resolveDraftProjectForDirectory(
          projects,
          availableWorktreesByProject,
          normalizePath(draft.directoryOverride ?? null),
        )))

  const configDirectory = normalizePath(draft.directoryOverride ?? null)
    ?? normalizePath(selectedProject?.path ?? null)

  if (previousDraft?.open && previousDraft.draftId === draft.draftId && previousDraft.target === draft.target) {
    const previousProject = previousDraft.target !== 'project' ? null
      : projects.find((project) => project.id === previousDraft.selectedProjectId)
      ?? resolveDraftProjectForDirectory(projects, availableWorktreesByProject, normalizePath(previousDraft.directoryOverride ?? null))
    const previousConfigDirectory = normalizePath(previousDraft.directoryOverride ?? null)
      ?? normalizePath(previousProject?.path ?? null)
    if (previousConfigDirectory === configDirectory) return
  }

  const runtimeKey = getRuntimeKey()
  const revision = ++draftDefaultsRevision
  const projectChanged = !previousDraft || previousDraft.target !== draft.target
    || previousDraft.selectedProjectId !== draft.selectedProjectId
  const applyDefaults = () => {
    if (!projectChanged) return
    const currentProject = selectedProject?.path
      ? useProjectsStore.getState().projects.find((project) => normalizePath(project.path) === normalizePath(selectedProject.path))
      : undefined
    useConfigStore.getState().applyDefaultModelAgentSelection({
      projectDefaultModel: draft.target === 'chat' ? useConfigStore.getState().chatsDefaultModel : currentProject?.defaultModel,
      projectDefaultVariant: draft.target === 'chat' ? useConfigStore.getState().chatsDefaultVariant : currentProject?.defaultVariant,
    })
  }
  const activation = activateConfigForDirectory(configDirectory, { preserveManualModel: !projectChanged && draft.target === 'project' })
  applyDefaults()
  void activation.then(() => {
    const current = useSessionUIStore.getState()
    if (revision !== draftDefaultsRevision || getRuntimeKey() !== runtimeKey
      || current.currentSessionId || !current.newSessionDraft.open
      || current.newSessionDraft.draftId !== draft.draftId
      || current.newSessionDraft.target !== draft.target
      || current.newSessionDraft.selectedProjectId !== draft.selectedProjectId
      || useConfigStore.getState().selectionSource === 'manual'
      || useConfigStore.getState().agentSelectionSource === 'manual'
      || useConfigStore.getState().currentVariantSelection.override !== undefined) return
    applyDefaults()
  })
}


const resolveActiveProjectDirectory = (draft: NewSessionDraftState): string | null => {
  const projectsState = useProjectsStore.getState()
  return normalizePath(
    projectsState.getActiveProject()?.path
    ?? (draft.selectedProjectId
      ? projectsState.projects.find((project) => project.id === draft.selectedProjectId)?.path
      : null)
    ?? null,
  )
}

/**
 * Regular new-chat drafts inherit the persisted current/last directory. If that
 * path is confirmed missing (deleted worktree), fall back to the active project.
 * Explicit worktree targets, in-flight worktree creation, and unknown/offline
 * probes stay unchanged so a temporary outage cannot rewrite the destination.
 * A concurrent rewrite of the same implicit draft to that fallback is accepted
 * instead of aborting create.
 */
export const resolveCreatableDraftDirectory = async (
  draft: NewSessionDraftState,
  requestedDirectory: string | null | undefined,
  submittedDraft = false,
): Promise<{ status: "ok"; directory: string | null | undefined } | { status: "aborted" }> => {
  const directory = requestedDirectory ?? useDirectoryStore.getState().currentDirectory ?? null
  const isRecoverableDraftDirectory =
    draft.open
    && draft.preserveDirectoryOverride !== true
    && !draft.pendingWorktreeRequestId
    && !draft.bootstrapPendingDirectory
    && normalizePath(draft.directoryOverride) === normalizePath(directory)

  if (!isRecoverableDraftDirectory || !directory) {
    return { status: "ok", directory }
  }

  const activeProjectDirectory = resolveActiveProjectDirectory(draft)
  if (!activeProjectDirectory || normalizePath(directory) === activeProjectDirectory) {
    return { status: "ok", directory }
  }

  const runtimeKey = getRuntimeKey()
  const draftDirectory = draft.directoryOverride
  const availability = await hostFilesystem.getDirectoryAvailability(directory)
  if (submittedDraft) {
    if (getRuntimeKey() !== runtimeKey) return { status: "aborted" }
    return { status: "ok", directory: availability === "missing" ? activeProjectDirectory : directory }
  }
  const currentDraft = useSessionUIStore.getState().newSessionDraft
  const currentDirectory = normalizePath(currentDraft.directoryOverride)
  const capturedDirectory = normalizePath(draftDirectory)
  const recoveredToActiveProject = currentDirectory === activeProjectDirectory
    && capturedDirectory !== activeProjectDirectory
  const draftChanged = !currentDraft.open
    || currentDraft.preserveDirectoryOverride !== draft.preserveDirectoryOverride
    || currentDraft.pendingWorktreeRequestId !== draft.pendingWorktreeRequestId
    || (currentDirectory !== capturedDirectory && !recoveredToActiveProject)

  if (getRuntimeKey() !== runtimeKey || draftChanged) {
    return { status: "aborted" }
  }

  if (recoveredToActiveProject) {
    return { status: "ok", directory: activeProjectDirectory }
  }

  return { status: "ok", directory: availability === "missing" ? activeProjectDirectory : directory }
}

const recoverStaleDraftDirectory = async (openedDraft: NewSessionDraftState): Promise<void> => {
  if (openedDraft.target !== "project") return

  const resolved = await resolveCreatableDraftDirectory(openedDraft, openedDraft.directoryOverride)
  if (resolved.status !== "ok") return
  const recovered = normalizePath(resolved.directory ?? null)
  const original = normalizePath(openedDraft.directoryOverride)
  if (!recovered || recovered === original) return

  const currentDraft = useSessionUIStore.getState().newSessionDraft
  if (!currentDraft.open) return
  if (currentDraft.target !== "project") return
  if (currentDraft.preserveDirectoryOverride === true) return
  if (currentDraft.pendingWorktreeRequestId) return
  if (normalizePath(currentDraft.directoryOverride) !== original) return

  const recoveredProject = useProjectsStore.getState().projects.find((project) => (
    normalizePath(project.path) === recovered
  ))
  const nextDraft: NewSessionDraftState = {
    ...currentDraft,
    selectedProjectId: recoveredProject?.id ?? currentDraft.selectedProjectId,
    directoryOverride: recovered,
  }
  useSessionUIStore.setState({ newSessionDraft: nextDraft })
  writeRuntimeSessionMemory(runtimeMemoryKey(), { draft: nextDraft })
  persistDraftTarget({ projectId: nextDraft.selectedProjectId ?? null, directory: recovered, target: nextDraft.target })
  void activateConfigForDirectory(recovered)
}


export const openNewSessionDraftImpl = (
  set: SetState,
  get: GetState,
  options?: Partial<NewSessionDraftState> & { automatic?: boolean },
): void => {
  if (!options?.automatic) bumpAdmissionNavigationRevision()
  if (!options?.automatic) {
    clearLastActiveSession(runtimeMemoryKey())
  }
  const projectsState = useProjectsStore.getState()
  const projects = projectsState.projects
  const availableWorktreesByProject = useSessionWorktreeStore.getState().availableWorktreesByProject
  const activeProject = projectsState.getActiveProject()
  const currentDirectory = normalizePath(useDirectoryStore.getState().currentDirectory ?? null)
  const persistedTarget = readPersistedDraftTarget()

  // Callers that forward "the current session's directory" forward it for
  // chat sessions too, and a chat session's scratch directory names no
  // project. Treating it as an explicit project target would force a project
  // draft rooted in scratch; it is a request for another chat.
  const rawExplicitDirectory = options?.directoryOverride !== undefined
    ? normalizePath(options.directoryOverride)
    : null
  const explicitDirectoryIsChat = rawExplicitDirectory !== null && isChatDirectoryPath(rawExplicitDirectory)
  const explicitDirectory = explicitDirectoryIsChat ? null : rawExplicitDirectory
  const persistedProjectById = persistedTarget?.projectId
    ? projects.find((p) => p.id === persistedTarget.projectId) ?? null
    : null
  const persistedProjectByDir = resolveDraftProjectForDirectory(projects, availableWorktreesByProject, persistedTarget?.directory ?? null)
  const currentDirProject = resolveDraftProjectForDirectory(projects, availableWorktreesByProject, currentDirectory)
  const isImplicitExternalChatFallback = currentDirectory !== null
    && !isChatDirectoryPath(currentDirectory)
    && currentDirProject === null
    && options?.automatic !== true
    && options?.target === undefined
    && options?.directoryOverride === undefined
    && options?.selectedProjectId === undefined
  const persistedProject = persistedProjectById ?? persistedProjectByDir

  // Nothing explicit was asked for: reopen on the side the user last worked
  // on. Only a recorded project target that still resolves to an existing
  // project beats Chat — a project removed since must not open a draft
  // pointing at a directory that is no longer registered — and the live
  // directory must not itself be an unregistered external path.
  const restoresProjectTarget = !options?.target
    && options?.directoryOverride === undefined
    && options?.selectedProjectId === undefined
    && persistedTarget?.target === "project"
    && persistedProject !== null
    && !isImplicitExternalChatFallback

  let target = options?.target
  if (!target) {
    const hasExplicitProjectTarget = (options?.directoryOverride !== undefined && !explicitDirectoryIsChat)
      || (options?.selectedProjectId !== undefined && options.selectedProjectId !== CHAT_DRAFT_PROJECT_ID)
    target = options?.selectedProjectId === CHAT_DRAFT_PROJECT_ID
      ? "chat"
      : hasExplicitProjectTarget || restoresProjectTarget
        ? "project"
        : "chat"
  }
  const explicitProject = target === "project" && options?.selectedProjectId
    ? projects.find((p) => p.id === options.selectedProjectId) ?? null
    : null

  const inferredProjectFromDir = resolveDraftProjectForDirectory(projects, availableWorktreesByProject, explicitDirectory)
  const fallbackProject = (() => {
    if (activeProject) return activeProject
    if (projectsState.activeProjectId) return projects.find((p) => p.id === projectsState.activeProjectId) ?? null
    return projects[0] ?? null
  })()

  const selectedProject = target === "chat" ? null : (() => {
    if (explicitProject) return explicitProject
    if (explicitDirectory !== null) return inferredProjectFromDir
    // A chat session leaves a managed scratch directory behind as the current
    // one; it owns no project, so it must not decide this draft's project —
    // the recorded target below knows which project the user last chose.
    if (currentDirectory && !isChatDirectoryPath(currentDirectory)) {
      // Worktree discovery may not have run yet. If the live path matches
      // the recorded target, keep its registered project across launches.
      return currentDirProject
        ?? (restoresProjectTarget && currentDirectory === persistedTarget?.directory ? persistedProject : null)
    }
    return persistedProject ?? fallbackProject
  })()

  const directory = target === "chat" ? null : (() => {
    if (explicitDirectory !== null) return explicitDirectory
    if (explicitProject) return normalizePath(explicitProject.path ?? null)
    // A chat session's directory is a managed scratch folder, never a
    // project: letting it through would open a project draft rooted in it.
    if (currentDirectory && !isChatDirectoryPath(currentDirectory)) return currentDirectory
    if (persistedTarget?.directory && !isChatDirectoryPath(persistedTarget.directory)) return persistedTarget.directory
    return normalizePath(selectedProject?.path ?? null)
  })()

  if (target === "chat") {
    warmChatsRootDirectory()
  }

  if (!(target === "chat" && isImplicitExternalChatFallback)) {
    persistDraftTarget({ projectId: selectedProject?.id ?? null, directory, target })
  }

  const nextDraft: NewSessionDraftState = {
    draftId: nextDraftId++,
    // Every project draft gets its own composer key, so two drafts in one
    // folder never share text and a caller can address a chip to this one.
    workDraftId: options?.workDraftId ?? createSessionDraftId(),
    open: true,
    target,
    preparedChatDirectory: null,
    selectedProjectId: selectedProject?.id ?? null,
    directoryOverride: directory,
    pendingWorktreeRequestId: options?.pendingWorktreeRequestId ?? null,
    bootstrapPendingDirectory: normalizePath(options?.bootstrapPendingDirectory ?? null),
    preserveDirectoryOverride: options?.preserveDirectoryOverride === true,
    parentID: options?.parentID ?? null,
    title: options?.title,
    initialPrompt: options?.initialPrompt,
    syntheticParts: options?.syntheticParts,
    targetFolderId: options?.targetFolderId,
    projectContextPins: options?.projectContextPins,
    mode: options?.mode !== undefined
      ? options.mode
      : ((() => {
        const defaultMode = useUIStore.getState().defaultSessionMode ?? 'main';
        return defaultMode === 'main' ? undefined : defaultMode;
      })()),
    goalObjective: options?.goalObjective !== undefined
      ? options.goalObjective
      : (options?.mode === 'goal' || (options?.mode === undefined && useUIStore.getState().defaultSessionMode === 'goal')
        ? { objective: '', tokenBudget: null }
        : undefined),
  }

  set({
    newSessionDraft: nextDraft,
    currentSessionId: null,
    currentSessionDirectory: null,
    error: null,
  })

  writeRuntimeSessionMemory(runtimeMemoryKey(), { sessionId: null, directory, draft: nextDraft })
  if (options?.initialPrompt) {
    useInputStore.getState().setPendingInputText(options.initialPrompt)
  }

  applyDraftTargetSelectionDefaults(nextDraft, availableWorktreesByProject, selectedProject)

  if (directory && directory !== useDirectoryStore.getState().currentDirectory) {
    useDirectoryStore.getState().setDirectory(directory)
  }

  void recoverStaleDraftDirectory(nextDraft)
  if (directory && !isDirectoryInRemovingWorktree(directory)) {
    const prep = resolveDraftWorkspace(nextDraft.draftId, directory)
      .then((ws) => isDirectoryInRemovingWorktree(directory)
        ? undefined
        : canonicalClient.prepareSession({ projectId: ws.projectId, workspaceId: ws.workspaceId }))
      .catch(() => undefined)
    pendingPreparationByDraft.set(nextDraft.draftId, prep)
  }
}

export const prepareChatDraftDirectoryImpl = async (
  get: GetState,
  set: SetState,
  draftSnapshot?: NewSessionDraftState,
  runtimeKey = getRuntimeKey(),
  runtimeRevision = getRuntimeSwitchRevision(),
): Promise<string | null> => {
  assertSendRuntime(runtimeKey, runtimeRevision)
  const draft = draftSnapshot ?? get().newSessionDraft
  if (!draft.open || draft.target !== "chat") return null
  if (draft.preparedChatDirectory) return draft.preparedChatDirectory

  const key = `${runtimeKey}:${runtimeRevision}:${draft.draftId}`
  const existing = pendingChatDirectoryByDraft.get(key)
  if (existing) return existing

  const pending = createChatDirectory().then(async (directory) => {
    assertSendRuntime(runtimeKey, runtimeRevision)
    const current = get().newSessionDraft
    const shouldPrepare = (current.open && current.target === "chat" && current.draftId === draft.draftId) || Boolean(draftSnapshot)
    if (shouldPrepare) {
      if (current.open && current.target === "chat" && current.draftId === draft.draftId) {
        set({ newSessionDraft: { ...current, preparedChatDirectory: directory } })
      }
      const prep = resolveDraftWorkspace(draft.draftId, directory)
        .then((ws) => canonicalClient.prepareSession({ projectId: ws.projectId, workspaceId: ws.workspaceId }))
        .catch(() => undefined)
      pendingPreparationByDraft.set(draft.draftId, prep)
      await prep
      return directory
    }
    await deleteChatDirectory(directory).catch(() => undefined)
    assertSendRuntime(runtimeKey, runtimeRevision)
    return null
  }).finally(() => {
    pendingChatDirectoryByDraft.delete(key)
  })
  pendingChatDirectoryByDraft.set(key, pending)
  return pending
}

export const closeNewSessionDraftImpl = (
  set: SetState,
  get: GetState,
): void => {
  const currentDraft = get().newSessionDraft
  const pendingPrep = pendingPreparationByDraft.get(currentDraft.draftId)
  pendingPreparationByDraft.delete(currentDraft.draftId)
  discardDraftPreparation(
    currentDraft.draftId,
    currentDraft.preparedChatDirectory ?? currentDraft.directoryOverride ?? useDirectoryStore.getState().currentDirectory,
    pendingPrep,
    currentDraft.preparedChatDirectory ?? null,
  )
  // The draft is over: nothing may reuse its resolutions, and leaving them
  // would let a newer draft with a recycled path read a stale workspace.
  forgetDraftWorkspaces(currentDraft.draftId)
  if (
    !currentDraft.open
    && currentDraft.selectedProjectId == null
    && currentDraft.directoryOverride == null
    && currentDraft.pendingWorktreeRequestId == null
    && currentDraft.bootstrapPendingDirectory == null
    && !currentDraft.preserveDirectoryOverride
    && currentDraft.parentID == null
    && currentDraft.title === undefined
    && currentDraft.initialPrompt === undefined
    && currentDraft.syntheticParts === undefined
    && currentDraft.targetFolderId === undefined
    && currentDraft.permissionMode === undefined
    && currentDraft.mode === undefined
    && currentDraft.goalObjective === undefined
  ) {
    return
  }
  const nextDraft: NewSessionDraftState = {
    draftId: currentDraft.draftId,
    open: false,
    target: "chat",
    preparedChatDirectory: null,
    selectedProjectId: null,
    directoryOverride: null,
    pendingWorktreeRequestId: null,
    bootstrapPendingDirectory: null,
    preserveDirectoryOverride: false,
    parentID: null,
    title: undefined,
    initialPrompt: undefined,
    syntheticParts: undefined,
    targetFolderId: undefined,
    mode: undefined,
    goalObjective: undefined,
  }
  set({
    newSessionDraft: nextDraft,
  })
  writeRuntimeSessionMemory(runtimeMemoryKey(), { draft: nextDraft })
}

export const setNewSessionDraftTargetImpl = (
  set: SetState,
  get: GetState,
  target: { projectId?: string | null; selectedProjectId?: string | null; directoryOverride?: string | null },
): void => {
  const previousDraft = get().newSessionDraft
  if (previousDraft.preparedChatDirectory && target.projectId !== CHAT_DRAFT_PROJECT_ID) {
    const pendingPrep = pendingPreparationByDraft.get(previousDraft.draftId)
    pendingPreparationByDraft.delete(previousDraft.draftId)
    discardDraftPreparation(previousDraft.draftId, previousDraft.preparedChatDirectory, pendingPrep, previousDraft.preparedChatDirectory)
  }
  let nextDirectory: string | null = null
  set((s) => {
    nextDirectory = normalizePath(target.directoryOverride ?? s.newSessionDraft.directoryOverride)
    return {
      newSessionDraft: {
        ...s.newSessionDraft,
        target: target.projectId === CHAT_DRAFT_PROJECT_ID ? "chat" : "project",
        preparedChatDirectory: target.projectId === CHAT_DRAFT_PROJECT_ID ? s.newSessionDraft.preparedChatDirectory : null,
        selectedProjectId: target.projectId ?? target.selectedProjectId ?? s.newSessionDraft.selectedProjectId,
        directoryOverride: target.projectId === CHAT_DRAFT_PROJECT_ID ? null : target.directoryOverride ?? s.newSessionDraft.directoryOverride,
      },
    }
  })

  applyDraftTargetSelectionDefaults(get().newSessionDraft, useSessionWorktreeStore.getState().availableWorktreesByProject, undefined, previousDraft)

  const nextDraft = get().newSessionDraft
  persistDraftTarget({
    projectId: nextDraft.target === "chat" ? null : nextDraft.selectedProjectId ?? null,
    directory: normalizePath(nextDraft.directoryOverride ?? null),
    target: nextDraft.target,
  })

  if (nextDirectory && nextDirectory !== useDirectoryStore.getState().currentDirectory) {
    useDirectoryStore.getState().setDirectory(nextDirectory)
  }
}

export const overrideNewSessionDraftTargetImpl = (
  set: SetState,
  get: GetState,
  options: Partial<NewSessionDraftState>,
): void => {
  const previousDraft = get().newSessionDraft
  let nextDirectory: string | null = null
  set((s) => {
    const nextDraft = { ...s.newSessionDraft, ...options }
    nextDirectory = normalizePath(nextDraft.directoryOverride ?? null)
    return { newSessionDraft: nextDraft }
  })
  applyDraftTargetSelectionDefaults(get().newSessionDraft, useSessionWorktreeStore.getState().availableWorktreesByProject, undefined, previousDraft)

  if (nextDirectory && nextDirectory !== useDirectoryStore.getState().currentDirectory) {
    useDirectoryStore.getState().setDirectory(nextDirectory)
  }
}
