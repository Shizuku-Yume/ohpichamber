import type { PermissionMode } from "@/stores/utils/permissionAutoAccept"
import type { SyntheticContextPart } from "./input-store"

export type NewSessionDraftTarget = "chat" | "project"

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
