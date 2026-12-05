import type { StoreApi } from "zustand"
import type { Session } from "@ohpichamber/agent-contract"
import { useConfigStore } from "@/stores/useConfigStore"
import { useProjectsStore } from "@/stores/useProjectsStore"
import { useSessionDisplayStore } from "@/stores/useSessionDisplayStore"
import { useGlobalSessionsStore, resolveGlobalSessionDirectory } from "@/stores/useGlobalSessionsStore"
import { isDirectoryUnknown, useDirectoryStore } from "@/stores/useDirectoryStore"
import { normalizePath } from "@/lib/pathNormalization"
import { getMultiRunMembership, withMultiRunMembership } from "@/lib/multirun/identity"
import { resolveProjectForSessionDirectory } from "@/lib/projectResolution"
import { getRuntimeKey, isTransientRuntimeKey } from "@/lib/runtime-switch"
import {
  getSyncMessages,
  getAllSyncSessions,
  getDirectoryState,
  getSyncSessionDirectory,
} from "./sync-refs"
import {
  resolveSessionDirectoryFromSources,
  type SessionDirectoryResolution,
  type SessionDirectorySources,
} from "./session-directory-resolution"
import { markSessionViewed } from "./notification-store"
import { releaseKeptUnreadMarks } from "./session-unread"
import { setActiveSession } from "./stream-lifecycle"
import { registerSessionDirectory } from "./sync-refs"
import { getImperativeSessionMessageLoader } from "./session-message-loader"
import { fetchMessagesForSession } from "./session-lifecycle"
import { retireRekeyedSession } from "./session-action-deps"
import { registerSessionDirectoryResolver, registerSessionNavigationHooks } from "./session-action-deps"
import { useSessionWorktreeStore, prepareWorktreeTopologyForRuntimeSwitch, restoreWorktreeTopologyForRuntimeSwitch } from "./session-worktree-store"
import { getAttachedSessionDirectory } from "./session-worktree-contract"
import { persistLastActiveSession, readLastActiveSession } from "./last-session-cache"
import { rememberRuntimeLiveStatus } from "./runtime-live-memory"
import { getViewportSessionMemory, useViewportStore } from "./viewport-store"
import { useSelectionStore } from "./selection-store"
import type { SessionUIState, NewSessionDraftState } from "./session-ui-store"
import { useSessionUIStore } from "./session-ui-store"
import { cloneDraft, DEFAULT_DRAFT } from "./draft-session"

type SetState = StoreApi<SessionUIState>["setState"]
type GetState = StoreApi<SessionUIState>["getState"]

const activeSessionByRuntime = new Map<string, string | null>()
type RuntimeSessionMemory = {
  sessionId: string | null
  directory: string | null
  draft: NewSessionDraftState
}
const runtimeSessionMemory = new Map<string, RuntimeSessionMemory>()

export const runtimeMemoryKey = (value?: string | null): string => {
  const key = (value ?? getRuntimeKey()).trim()
  return key || "default"
}

export const writeRuntimeSessionMemory = (key: string, patch: Partial<RuntimeSessionMemory>): void => {
  const current = runtimeSessionMemory.get(key)
  runtimeSessionMemory.set(key, {
    sessionId: current?.sessionId ?? null,
    directory: current?.directory ?? null,
    draft: current?.draft ? cloneDraft(current.draft) : { ...DEFAULT_DRAFT },
    ...patch,
  })
}

export const getRememberedSessionDirectory = (sessionId: string): {
  runtime: string | null
  persisted: string | null
} => {
  const key = runtimeMemoryKey()
  const runtimeMemory = runtimeSessionMemory.get(key)
  const persisted = readLastActiveSession(key)
  return {
    runtime: runtimeMemory?.sessionId === sessionId ? normalizePath(runtimeMemory.directory) : null,
    persisted: persisted?.sessionId === sessionId ? normalizePath(persisted.directory) : null,
  }
}

let guessedSelectionSessionId: string | null = null

const resolveDirectoryKey = (session: Session): string | null => {
  return normalizePath(resolveGlobalSessionDirectory(session))
    ?? normalizePath(getSyncSessionDirectory(session.sessionId))
}

const getAuthoritativeSessionDirectory = (sessionId: string): string | null => {
  const target = getAllSyncSessions().find((s) => s.sessionId === sessionId)
  const recordDirectory = target ? resolveDirectoryKey(target) : null
  if (recordDirectory) return normalizePath(recordDirectory)
  const globalSession = useGlobalSessionsStore.getState().entityById.get(sessionId)
  const globalDirectory = globalSession ? normalizePath(resolveGlobalSessionDirectory(globalSession)) : null
  if (globalDirectory) return globalDirectory
  const owningDirectory = getSyncSessionDirectory(sessionId)
  return owningDirectory ? normalizePath(owningDirectory) : null
}

const collectSessionDirectorySources = (
  sessionId: string,
  getWtMeta: (id: string) => { path?: string | null } | undefined,
  selected: string | null,
): SessionDirectorySources => ({
  authoritative: getAuthoritativeSessionDirectory(sessionId),
  selected: sessionId === guessedSelectionSessionId ? null : normalizePath(selected),
  attachment: getAttachedSessionDirectory(useSessionWorktreeStore.getState().getAttachment(sessionId)),
  worktreeMetadata: normalizePath(getWtMeta(sessionId)?.path ?? null),
  remembered: getRememberedSessionDirectory(sessionId).runtime,
})

const reportedDirectoryConflicts = new Set<string>()
const MAX_REPORTED_DIRECTORY_CONFLICTS = 200

const reportSessionDirectoryConflict = (
  sessionId: string,
  resolution: SessionDirectoryResolution,
): void => {
  if (!resolution.conflict) return
  const conflictKey = JSON.stringify([
    runtimeMemoryKey(),
    sessionId,
    resolution.directory,
    resolution.conflict.source,
    resolution.conflict.directory,
  ])
  if (reportedDirectoryConflicts.has(conflictKey)) return
  if (reportedDirectoryConflicts.size >= MAX_REPORTED_DIRECTORY_CONFLICTS) {
    reportedDirectoryConflicts.clear()
  }
  reportedDirectoryConflicts.add(conflictKey)
  console.warn(
    "[session-directory] session directory sources disagree; using the higher-authority one. "
    + "Run __opencodeDebug.diagnoseSessionDirectory() for the full picture.",
    {
      sessionId,
      using: resolution.source,
      directory: resolution.directory,
      conflictingSource: resolution.conflict.source,
      conflictingDirectory: resolution.conflict.directory,
    },
  )
}

const resolveSessionDirectory = (
  sessionId: string | null | undefined,
  getWtMeta: (id: string) => { path?: string | null } | undefined,
  selected: string | null = null,
): string | null => {
  if (!sessionId) return null
  const resolution = resolveSessionDirectoryFromSources(
    collectSessionDirectorySources(sessionId, getWtMeta, selected),
  )
  reportSessionDirectoryConflict(sessionId, resolution)
  return resolution.directory
}

export const activateConfigForDirectory = async (
  directory: string | null | undefined,
  options?: { preserveManualModel?: boolean },
): Promise<void> => {
  await useConfigStore.getState().activateDirectory(normalizePath(directory), options)
}

let admissionNavigationRevision = 0

export const getAdmissionNavigationRevision = (): number => admissionNavigationRevision

export const bumpAdmissionNavigationRevision = (): void => {
  admissionNavigationRevision += 1
}

const readDirectoryForSession = (sessionId: string): string | null => {
  const state = useSessionUIStore.getState()
  const selected = sessionId === state.currentSessionId ? state.currentSessionDirectory : null
  const resolved = resolveSessionDirectory(
    sessionId,
    (sid) => useSessionWorktreeStore.getState().worktreeMetadata.get(sid),
    selected,
  )
  if (resolved) return resolved
  const globalStore = useGlobalSessionsStore.getState()
  const globalSession = [...globalStore.activeSessions, ...globalStore.archivedSessions]
    .find((session) => session.sessionId === sessionId)
  if (globalSession) return resolveGlobalSessionDirectory(globalSession)
  return null
}

export const getDirectoryForSessionImpl = (get: GetState, sessionId: string): string | null => {
  const selected = sessionId === get().currentSessionId ? get().currentSessionDirectory : null
  const resolved = resolveSessionDirectory(
    sessionId,
    (sid) => useSessionWorktreeStore.getState().worktreeMetadata.get(sid),
    selected,
  )
  if (resolved) return resolved
  const globalStore = useGlobalSessionsStore.getState()
  const globalSession = [...globalStore.activeSessions, ...globalStore.archivedSessions]
    .find((session) => session.sessionId === sessionId)
  if (globalSession) return resolveGlobalSessionDirectory(globalSession)
  return null
}

export const setCurrentSessionImpl = (
  set: SetState,
  get: GetState,
  id: string | null,
  directoryHint?: string | null,
  transition?: "submitted-draft",
): void => {
  admissionNavigationRevision += 1
  const runtimeKey = getRuntimeKey()
  const materializedDraftSessionId = id && transition === "submitted-draft" ? id : null
  if (get().materializedDraftSessionId !== materializedDraftSessionId) {
    set({ materializedDraftSessionId })
  }
  if (id) {
    get().closeNewSessionDraft()
  }

  const key = runtimeMemoryKey()
  activeSessionByRuntime.set(key, id)

  const previousSessionId = get().currentSessionId
  const directoryState = useDirectoryStore.getState()

  const sessionDir = resolveSessionDirectory(
    id,
    (sid) => useSessionWorktreeStore.getState().worktreeMetadata.get(sid),
  )
  const fallbackDir = directoryState.currentDirectory ?? null
  const knownDir = (directoryHint ? normalizePath(directoryHint) : null) ?? sessionDir
  const resolvedDir = knownDir ?? fallbackDir
  const isGuessedDir = knownDir === null
  const projectsState = useProjectsStore.getState()
  const sessionProject = resolvedDir
    ? resolveProjectForSessionDirectory(
      projectsState.projects,
      useSessionWorktreeStore.getState().availableWorktreesByProject,
      resolvedDir,
    )
    : null

  if (id) {
    void fetchMessagesForSession(id, resolvedDir)
  }

  set({
    currentSessionId: id,
    currentSessionDirectory: id ? resolvedDir ?? null : null,
  })
  guessedSelectionSessionId = isGuessedDir && id ? id : null
  const rememberedDir = isGuessedDir ? null : resolvedDir ?? null
  writeRuntimeSessionMemory(key, { sessionId: id, directory: rememberedDir })
  if (id) {
    persistLastActiveSession(key, { sessionId: id, directory: rememberedDir })
  }

  if (resolvedDir && directoryState.currentDirectory !== resolvedDir) {
    directoryState.setDirectory(resolvedDir, { showOverlay: false })
  }
  if (sessionProject && projectsState.activeProjectId !== sessionProject.id) {
    projectsState.setActiveProjectIdOnly(sessionProject.id)
  }
  if (id && !isGuessedDir && sessionProject) {
    useSessionDisplayStore.getState().setSingleProjectId(sessionProject.id)
  }

  if (previousSessionId && previousSessionId !== id) {
    const prevId = previousSessionId
    const newId = id
    queueMicrotask(() => {
      const current = get().currentSessionId
      if (getRuntimeKey() !== runtimeKey || current !== newId) return
      const memState = getViewportSessionMemory(prevId)
      if (!memState?.isStreaming) {
        const prevMessages = getSyncMessages(prevId)
        if (prevMessages.length > 0) {
          useViewportStore.getState().updateViewportAnchor(prevId, prevMessages.length - 1)
        }
      }
    })
  }

  if (id) {
    if (previousSessionId !== id) releaseKeptUnreadMarks()
    markSessionViewed(id)
    setActiveSession(resolvedDir ?? "", id)
  } else {
    setActiveSession("", "")
  }
}

export const prepareForRuntimeSwitchImpl = (
  set: SetState,
  get: GetState,
  apiBaseUrl?: string | null,
): void => {
  const key = runtimeMemoryKey(apiBaseUrl)
  const directoryState = useDirectoryStore.getState()
  const directory = isTransientRuntimeKey(key) || isDirectoryUnknown(directoryState)
    ? null
    : directoryState.currentDirectory || null
  const currentSessionId = get().currentSessionId
  const directorySnapshot = directory ? getDirectoryState(directory) : null
  rememberRuntimeLiveStatus({
    runtimeKey: key,
    directory,
    sessionId: currentSessionId,
    status: currentSessionId ? directorySnapshot?.session_status?.[currentSessionId] : null,
  })
  activeSessionByRuntime.set(key, get().currentSessionId)
  writeRuntimeSessionMemory(key, {
    sessionId: currentSessionId,
    directory,
    draft: cloneDraft(get().newSessionDraft),
  })
  prepareWorktreeTopologyForRuntimeSwitch(apiBaseUrl)
}

export const restoreForRuntimeSwitchImpl = (
  set: SetState,
  get: GetState,
  apiBaseUrl?: string | null,
  previousRuntimeKey?: string | null,
): void => {
  const key = runtimeMemoryKey(apiBaseUrl)
  const memory = runtimeSessionMemory.get(key)
  const restoredSessionId = memory?.sessionId ?? activeSessionByRuntime.get(key) ?? null
  const restoredDraft = memory?.draft ? cloneDraft(memory.draft) : { ...DEFAULT_DRAFT }
  const restoredDirectory = memory?.directory ?? null
  restoreWorktreeTopologyForRuntimeSwitch(apiBaseUrl)
  if (restoredDirectory) {
    useDirectoryStore.getState().setDirectory(restoredDirectory, { showOverlay: false })
  } else if (previousRuntimeKey && previousRuntimeKey !== key && !isTransientRuntimeKey(previousRuntimeKey)) {
    useDirectoryStore.getState().resetForRuntimeSwitch()
  }
  set({
    currentSessionId: restoredSessionId,
    currentSessionDirectory: restoredSessionId ? restoredDirectory : null,
    newSessionDraft: restoredSessionId ? { ...DEFAULT_DRAFT } : restoredDraft,
    abortPromptSessionId: null,
    abortPromptExpiresAt: null,
    error: null,
    sessionAbortFlags: new Map(),
  })
  if (restoredSessionId) {
    setActiveSession(restoredDirectory ?? useDirectoryStore.getState().currentDirectory ?? "", restoredSessionId)
  } else {
    setActiveSession("", "")
  }
}

export const adoptAuthoritativeSessionDirectoryImpl = (
  set: SetState,
  get: GetState,
  sessionId?: string,
): void => {
  const target = sessionId ?? get().currentSessionId
  if (!target || target !== guessedSelectionSessionId) return
  if (target !== get().currentSessionId) return

  const authoritative = getAuthoritativeSessionDirectory(target)
  if (!authoritative) return

  guessedSelectionSessionId = null
  if (authoritative !== get().currentSessionDirectory) {
    set({ currentSessionDirectory: authoritative })
  }
  setActiveSession(authoritative, target)
  writeRuntimeSessionMemory(runtimeMemoryKey(), { sessionId: target, directory: authoritative })
}

export const rekeySessionImpl = (
  set: SetState,
  get: GetState,
  previousSessionId: string,
  sessionId: string,
  directory?: string | null,
): void => {
  if (!previousSessionId || !sessionId || previousSessionId === sessionId) return
  const ownedDirectory = normalizePath(directory ?? get().getDirectoryForSession(previousSessionId))
  const globalStore = useGlobalSessionsStore.getState()
  const previousRow = globalStore.entityById.get(previousSessionId)
  // The service rekeys a root to a self-rooted session whose branch carries
  // the pre-branch conversation, so the projection keeps the same owner and
  // only the identity changes.
  if (previousRow && ownedDirectory) {
    const membership = getMultiRunMembership(previousRow)
    const metadata = membership
      ? withMultiRunMembership(previousRow, { ...membership, sessionID: sessionId })
      : previousRow.metadata
    globalStore.applySessionMutations([
      { type: "remove", sessionId: previousSessionId },
      { type: "upsert", session: { ...previousRow, sessionId, rootSessionId: sessionId, parentSessionId: undefined, metadata } },
    ])
    registerSessionDirectory(sessionId, ownedDirectory)
  } else if (previousRow) {
    globalStore.removeSessions([previousSessionId])
  }
  // Retire the pre-branch identity in one pass: its cached loads, child-store
  // projection and live recovery stream all address an id both authorities
  // now answer 404 for, so leaving the stream attached makes it retry forever.
  if (ownedDirectory) {
    retireRekeyedSession(previousSessionId, sessionId, [ownedDirectory])
    getImperativeSessionMessageLoader()?.touchSessionCache({ directory: ownedDirectory, sessionId })
  }
  const previousDirectory = get().currentSessionDirectory
  if (get().currentSessionId === previousSessionId) {
    guessedSelectionSessionId = null
    set({ currentSessionId: sessionId, currentSessionDirectory: ownedDirectory ?? previousDirectory })
    const activeDirectory = ownedDirectory ?? previousDirectory
    setActiveSession(activeDirectory ?? "", sessionId)
    const key = runtimeMemoryKey()
    writeRuntimeSessionMemory(key, { sessionId, directory: ownedDirectory })
    persistLastActiveSession(key, { sessionId, directory: ownedDirectory })
    if (ownedDirectory && useDirectoryStore.getState().currentDirectory !== ownedDirectory) {
      useDirectoryStore.getState().setDirectory(ownedDirectory, { showOverlay: false })
    }
  }
  if (get().webUICreatedSessions.has(previousSessionId)) {
    const next = new Set(get().webUICreatedSessions)
    next.delete(previousSessionId)
    next.add(sessionId)
    set({ webUICreatedSessions: next })
  }
}

export const setSessionDirectoryImpl = (
  set: SetState,
  get: GetState,
  sessionId: string,
  directory: string | null,
): void => {
  const normalized = normalizePath(directory)
  if (sessionId === guessedSelectionSessionId) {
    guessedSelectionSessionId = null
  }
  if (sessionId === get().currentSessionId) {
    set({ currentSessionDirectory: normalized })
    setActiveSession(normalized ?? "", sessionId)
    writeRuntimeSessionMemory(runtimeMemoryKey(), { sessionId, directory: normalized })
  }
}

export const getSessionsByDirectoryImpl = (directory: string): Session[] => {
  const nd = normalizePath(directory)
  if (!nd) return []
  const sessions = getAllSyncSessions()
  return sessions.filter((s) => resolveDirectoryKey(s) === nd)
}

export const getLastUserChoiceImpl = (get: GetState, sessionId: string): { agent?: string; providerId?: string; modelId?: string; variant?: string } | null => {
  const directory = get().getDirectoryForSession(sessionId) ?? undefined
  const messages = getSyncMessages(sessionId, directory)
  const assistant = [...messages].reverse().find((message) => (
    message.role === "assistant" && (message.providerId !== undefined || message.modelId !== undefined)
  ))
  if (!assistant) return null
  return {
    providerId: assistant.providerId,
    modelId: assistant.modelId,
  }
}

export const getCurrentAgentImpl = (sessionId: string): string | undefined => {
  return useSelectionStore.getState().sessionAgentSelections.get(sessionId) ?? undefined
}

// Inversion registration: the session-action kernel resolves directories and
// drives navigation without importing this feature module. Registered at
// module init; mirrors the registerSyncActionDeps pattern.
registerSessionDirectoryResolver((sessionId) => readDirectoryForSession(sessionId))

registerSessionNavigationHooks({
  setCurrentSession: (id, directoryHint, transition) => {
    useSessionUIStore.getState().setCurrentSession(id, directoryHint, transition)
  },
  clearSelectionIfCurrent: (sessionId) => {
    const ui = useSessionUIStore.getState()
    if (ui.currentSessionId === sessionId) ui.setCurrentSession(null)
  },
  markCreated: (sessionId) => {
    useSessionUIStore.getState().markSessionAsOhPiChamberCreated(sessionId)
  },
  setSessionDirectory: (sessionId, directory) => {
    useSessionUIStore.getState().setSessionDirectory(sessionId, directory)
  },
  clearWorktreeMetadata: (sessionId) => {
    useSessionWorktreeStore.getState().setWorktreeMetadata(sessionId, null)
  },
  currentSessionId: () => useSessionUIStore.getState().currentSessionId,
})

