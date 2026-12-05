import { create } from "zustand"
import type { StoreApi, UseBoundStore } from "zustand"
import type { AttachedFile } from "@/stores/types/sessionTypes"
import { useConfigStore } from "@/stores/useConfigStore"
import { normalizePath } from "@/lib/pathNormalization"
import { useSelectionStore } from "./selection-store"
import type { NewSessionDraftState, DraftSessionMode, DraftGoalObjective } from "./draft-session-state"
import { DEFAULT_DRAFT } from "./draft-session-state"
import type { SessionUIState } from "./session-ui-state"
import {
  openNewSessionDraftImpl,
  prepareChatDraftDirectoryImpl,
  closeNewSessionDraftImpl,
  setNewSessionDraftTargetImpl,
  overrideNewSessionDraftTargetImpl,
} from "./draft-session"
import {
  setCurrentSessionImpl,
  prepareForRuntimeSwitchImpl,
  restoreForRuntimeSwitchImpl,
  adoptAuthoritativeSessionDirectoryImpl,
  rekeySessionImpl,
  setSessionDirectoryImpl,
  getSessionsByDirectoryImpl,
  getDirectoryForSessionImpl,
  getLastUserChoiceImpl,
  getCurrentAgentImpl,
} from "./session-selection"
import { registerSessionNavigationHooks, registerSessionUIStoreAccess } from "./session-action-deps"
import { useSessionWorktreeStore } from "./session-worktree-store"

export type { AttachedFile }
export type { NewSessionDraftState, DraftSessionMode, DraftGoalObjective }


export const useSessionUIStore: UseBoundStore<StoreApi<SessionUIState>> = create<SessionUIState>()((set, get) => ({
  currentSessionId: null,
  currentSessionDirectory: null,
  materializedDraftSessionId: null,
  newSessionDraft: { ...DEFAULT_DRAFT },
  abortPromptSessionId: null,
  abortPromptExpiresAt: null,
  error: null,
  webUICreatedSessions: new Set(),
  sessionAbortFlags: new Map(),
  abortControllers: new Map(),
  isLoading: false,
  lastLoadedDirectory: null,
  sessionPlanAvailable: new Map(),

  setCurrentSession: (id, directoryHint, transition) =>
    setCurrentSessionImpl(set, get, id, directoryHint, transition),

  clearMaterializedDraftSession: (sessionId) => {
    if (get().materializedDraftSessionId !== sessionId) return
    set({ materializedDraftSessionId: null })
  },

  prepareForRuntimeSwitch: (apiBaseUrl) =>
    prepareForRuntimeSwitchImpl(set, get, apiBaseUrl),

  restoreForRuntimeSwitch: (apiBaseUrl, previousRuntimeKey) =>
    restoreForRuntimeSwitchImpl(set, get, apiBaseUrl, previousRuntimeKey),

  openNewSessionDraft: (options) =>
    openNewSessionDraftImpl(set, get, options),

  prepareChatDraftDirectory: (draftSnapshot, runtimeKey, runtimeRevision) =>
    prepareChatDraftDirectoryImpl(get, set, draftSnapshot, runtimeKey, runtimeRevision),

  closeNewSessionDraft: () =>
    closeNewSessionDraftImpl(set, get),

  setNewSessionDraftTarget: (target) =>
    setNewSessionDraftTargetImpl(set, get, target),

  setDraftPreserveDirectoryOverride: (value) =>
    set((s) => {
      if (!s.newSessionDraft?.open) return s
      return { newSessionDraft: { ...s.newSessionDraft, preserveDirectoryOverride: value } }
    }),

  setDraftPermissionMode: (mode) =>
    set((s) => {
      if (!s.newSessionDraft?.open) return s
      return { newSessionDraft: { ...s.newSessionDraft, permissionMode: mode } }
    }),

  setDraftMode: (mode, goalObjective = null) =>
    set((s) => {
      if (!s.newSessionDraft?.open) return s
      return {
        newSessionDraft: {
          ...s.newSessionDraft,
          mode: mode === "main" ? undefined : mode,
          goalObjective: mode === "goal" ? goalObjective ?? undefined : undefined,
        },
      }
    }),

  setDraftProjectContextPin: (kind, id, pinned) =>
    set((s) => {
      if (!s.newSessionDraft?.open) return s
      const pins = s.newSessionDraft.projectContextPins ?? { notes: [], plans: [] }
      const key = kind === "note" ? "notes" : "plans"
      const next = new Set(pins[key])
      if (pinned) next.add(id)
      else next.delete(id)
      return {
        newSessionDraft: {
          ...s.newSessionDraft,
          projectContextPins: { ...pins, [key]: [...next] },
        },
      }
    }),

  acknowledgeSessionAbort: (sessionId) =>
    set((s) => {
      const flags = new Map(s.sessionAbortFlags)
      const existing = flags.get(sessionId)
      if (existing) flags.set(sessionId, { ...existing, acknowledged: true })
      return { sessionAbortFlags: flags }
    }),

  clearAbortPrompt: () => set({ abortPromptSessionId: null, abortPromptExpiresAt: null }),

  armAbortPrompt: (durationMs = 5000, sessionId) => {
    const target = sessionId ?? get().currentSessionId
    if (!target) return null
    const expiresAt = Date.now() + durationMs
    set({ abortPromptSessionId: target, abortPromptExpiresAt: expiresAt })
    return expiresAt
  },

  clearError: () => set({ error: null }),

  markSessionAsOhPiChamberCreated: (sessionId) =>
    set((s) => {
      const next = new Set(s.webUICreatedSessions)
      next.add(sessionId)
      return { webUICreatedSessions: next }
    }),

  isOhPiChamberCreatedSession: (sessionId) => get().webUICreatedSessions.has(sessionId),

  overrideNewSessionDraftTarget: (options) =>
    overrideNewSessionDraftTargetImpl(set, get, options),

  initializeNewOhPiChamberSession: (sessionId, _agents) => {
    // A session the flow created but has not opened yet: its composer reads
    // the per-session selection, so start it from the config store's resolved
    // defaults rather than leaving it empty.
    const config = useConfigStore.getState()
    const selection = useSelectionStore.getState()
    if (selection.getSessionModelSelection(sessionId)) return
    if (config.currentProviderId && config.currentModelId) {
      selection.saveSessionModelSelection(sessionId, config.currentProviderId, config.currentModelId)
    }
    if (config.currentAgentName) selection.saveSessionAgentSelection(sessionId, config.currentAgentName)
  },

  resolvePendingDraftWorktreeTarget: (requestId, directory, options) =>
    set((s) => {
      if (!s.newSessionDraft?.open || s.newSessionDraft.pendingWorktreeRequestId !== requestId) return s
      return {
        newSessionDraft: {
          ...s.newSessionDraft,
          selectedProjectId: options?.projectId ?? s.newSessionDraft.selectedProjectId ?? null,
          directoryOverride: normalizePath(directory),
          pendingWorktreeRequestId: null,
          bootstrapPendingDirectory: normalizePath(options?.bootstrapPendingDirectory ?? s.newSessionDraft.bootstrapPendingDirectory ?? null),
          preserveDirectoryOverride: options?.preserveDirectoryOverride ?? true,
        },
      }
    }),

  setDraftBootstrapPendingDirectory: (directory) =>
    set((s) => {
      if (!s.newSessionDraft?.open) return s
      return { newSessionDraft: { ...s.newSessionDraft, bootstrapPendingDirectory: normalizePath(directory) } }
    }),

  setPendingDraftWorktreeRequest: (requestId) =>
    set((s) => {
      if (!s.newSessionDraft?.open) return s
      return { newSessionDraft: { ...s.newSessionDraft, pendingWorktreeRequestId: requestId } }
    }),

  getSessionsByDirectory: (directory) => getSessionsByDirectoryImpl(directory),

  getDirectoryForSession: (sessionId) => getDirectoryForSessionImpl(get, sessionId),

  getLastUserChoice: (sessionId) => getLastUserChoiceImpl(get, sessionId),

  getCurrentAgent: (sessionId) => getCurrentAgentImpl(sessionId),

  adoptAuthoritativeSessionDirectory: (sessionId) =>
    adoptAuthoritativeSessionDirectoryImpl(set, get, sessionId),

  rekeySession: (previousSessionId, sessionId, directory) =>
    rekeySessionImpl(set, get, previousSessionId, sessionId, directory),

  setSessionDirectory: (sessionId, directory) =>
    setSessionDirectoryImpl(set, get, sessionId, directory),

  // ---------------------------------------------------------------------------
  // Plan mode availability tracking
  // ---------------------------------------------------------------------------
  markSessionPlanAvailable: (sessionId) => {
    set((state) => {
      if (state.sessionPlanAvailable.get(sessionId) === true) {
        return state
      }
      const next = new Map(state.sessionPlanAvailable)
      next.set(sessionId, true)
      return { sessionPlanAvailable: next }
    })
  },

  isSessionPlanAvailable: (sessionId) => {
    return get().sessionPlanAvailable.get(sessionId) ?? false
  },
}))

// Inversion registration: draft-session and the session-action kernel read
// and drive this store without importing it, breaking the static cycle that
// the draft lifecycle, selection memory and this store otherwise form.
// Registered at module init; mirrors the registerSyncActionDeps pattern.
registerSessionUIStoreAccess({
  readDraftState: () => {
    const state = useSessionUIStore.getState()
    return {
      currentSessionId: state.currentSessionId,
      currentSessionDirectory: state.currentSessionDirectory,
      newSessionDraft: state.newSessionDraft,
    }
  },
  replaceDraft: (nextDraft) => {
    useSessionUIStore.setState({ newSessionDraft: nextDraft })
  },
})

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
