import type { Session } from "@ohpichamber/agent-contract"
import type { PermissionMode } from "@/stores/utils/permissionAutoAccept"
import type { NewSessionDraftState, DraftSessionMode, DraftGoalObjective } from "./draft-session-state"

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
