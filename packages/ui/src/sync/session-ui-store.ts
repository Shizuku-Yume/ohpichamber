import { create } from "zustand"
import type { StoreApi, UseBoundStore } from "zustand"
import type { Session } from "@ohpichamber/agent-contract"
import type { AttachedFile } from "@/stores/types/sessionTypes"
import type { PermissionMode } from "@/stores/utils/permissionAutoAccept"
import { useConfigStore } from "@/stores/useConfigStore"
import { normalizePath } from "@/lib/pathNormalization"
import { useSelectionStore } from "./selection-store"
import {
  type NewSessionDraftState,
  type DraftSessionMode,
  type DraftGoalObjective,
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

export type { AttachedFile }
export type { NewSessionDraftState, DraftSessionMode, DraftGoalObjective }

export type SessionUIState = {
  currentSessionId: string | null
  currentSessionDirectory: string | null
  materializedDraftSessionId: string | null
  newSessionDraft: NewSessionDraftState
  abortPromptSessionId: string | null
  abortPromptExpiresAt: number | null
  error: string | null
  webUICreatedSessions: Set<string>
  sessionAbortFlags: Map<string, { timestamp: number; acknowledged: boolean }>
  abortControllers: Map<string, AbortController>
  isLoading: boolean
  lastLoadedDirectory: string | null
  // Plan mode - per-session plan file availability (set when plan_enter tool creates a plan)
  sessionPlanAvailable: Map<string, boolean>
  markSessionPlanAvailable: (sessionId: string) => void
  isSessionPlanAvailable: (sessionId: string) => boolean

  setCurrentSession: (
    id: string | null,
    directoryHint?: string | null,
    transition?: "submitted-draft",
  ) => void
  clearMaterializedDraftSession: (sessionId: string) => void
  prepareForRuntimeSwitch: (apiBaseUrl?: string | null) => void
  restoreForRuntimeSwitch: (apiBaseUrl?: string | null, previousRuntimeKey?: string | null) => void
  openNewSessionDraft: (options?: Partial<NewSessionDraftState> & { automatic?: boolean }) => void
  prepareChatDraftDirectory: (draftSnapshot?: NewSessionDraftState, runtimeKey?: string, runtimeRevision?: number) => Promise<string | null>
  closeNewSessionDraft: () => void
  setNewSessionDraftTarget: (target: { projectId?: string | null; selectedProjectId?: string | null; directoryOverride?: string | null }, options?: { force?: boolean }) => void
  setDraftPreserveDirectoryOverride: (value: boolean) => void
  setDraftPermissionMode: (mode: PermissionMode) => void
  setDraftMode: (mode: "main" | DraftSessionMode, goalObjective?: DraftGoalObjective | null) => void
  setDraftProjectContextPin: (kind: "note" | "plan", id: string, pinned: boolean) => void
  acknowledgeSessionAbort: (sessionId: string) => void
  clearAbortPrompt: () => void
  armAbortPrompt: (durationMs?: number, sessionId?: string) => number | null
  clearError: () => void
  markSessionAsOhPiChamberCreated: (sessionId: string) => void
  isOhPiChamberCreatedSession: (sessionId: string) => boolean
  overrideNewSessionDraftTarget: (options: Partial<NewSessionDraftState>) => void
  resolvePendingDraftWorktreeTarget: (requestId: string, directory: string | null, options?: { projectId?: string | null; bootstrapPendingDirectory?: string | null; preserveDirectoryOverride?: boolean }) => void
  setDraftBootstrapPendingDirectory: (directory: string | null) => void
  setPendingDraftWorktreeRequest: (requestId: string | null) => void

  /**
   * Seeds the in-memory selection a fresh session sends its first message
   * with, from the catalog of the agents it was created against. The
   * authoritative record stays with the session; this only fills the composer
   * state that `sendMessage` reads for a session nothing has opened yet.
   */
  initializeNewOhPiChamberSession: (sessionId: string, agents: readonly unknown[]) => void

  getSessionsByDirectory: (directory: string) => Session[]
  getDirectoryForSession: (sessionId: string) => string | null
  getLastUserChoice: (sessionId: string) => { agent?: string; providerId?: string; modelId?: string; variant?: string } | null
  getCurrentAgent: (sessionId: string) => string | undefined
  setSessionDirectory: (sessionId: string, directory: string | null) => void
  /**
   * Follow a session the Agent Service rekeyed to a new id (a completed `/btw`
   * branch mints a new native session). The pre-branch id is retired by the
   * service and the Host, so every identity keyed by it — the selected
   * session, the projected row, cached history and the active stream — is
   * replaced in one publish before any later read can address the old id.
   */
  rekeySession: (previousSessionId: string, sessionId: string, directory?: string | null) => void
  /**
   * Replace a guessed selection directory with the authoritative one once sync
   * has indexed the session. Safe to call at any time: it only ever promotes a
   * guess, never overrides a confirmed selection.
   */
  adoptAuthoritativeSessionDirectory: (sessionId?: string) => void
}

const DEFAULT_DRAFT_STATE: NewSessionDraftState = {
  draftId: 0,
  open: false,
  directoryOverride: null,
  parentID: null,
  target: "chat",
}

export const useSessionUIStore: UseBoundStore<StoreApi<SessionUIState>> = create<SessionUIState>()((set, get) => ({
  currentSessionId: null,
  currentSessionDirectory: null,
  materializedDraftSessionId: null,
  newSessionDraft: { ...DEFAULT_DRAFT_STATE },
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
