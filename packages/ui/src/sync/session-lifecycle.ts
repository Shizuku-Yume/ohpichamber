import { useGlobalSessionsStore, resolveGlobalSessionDirectory } from "@/stores/useGlobalSessionsStore"
import { computeSubtreeIds } from "./scoped-blocking-requests"
import { removeGlobalSessionStatuses } from "./global-session-status"
import { getImperativeSessionMessageLoader } from "./session-message-loader"
import { cleanupPersistedSessionState } from "./session-deletion-cleanup"
import { getRuntimeKey, getRuntimeSwitchRevision } from "@/lib/runtime-switch"
import { getErrorStatus } from "./send-failure-classification"
import { normalizePath } from "@/lib/pathNormalization"
import { deleteChatDirectory } from "@/lib/chatDirectories"
import { recordSessionActionFailure } from "./session-action-failures"
import { withoutSourceOwnedLinks } from "@/lib/sessionForkInheritance"
import { canonicalClient, CanonicalApiError } from "@/api/canonicalClient"
import { SessionMetadataSchema } from "@ohpichamber/agent-contract"
import type { Session as CanonicalSession, SessionCreateRequest, Workspace, SessionMetadata, SessionSnapshot } from "@ohpichamber/agent-contract"
import { installSessionSnapshot } from "./event-reducer"
import { registerWorkspaceDirectory, resolveWorkspaceDirectory } from "@/stores/globalSessions"
import {
 acceptActionSnapshot,
 actionDeps,
 dir,
 dirStore,
 dirStoreForDirectory,
 dirStoreForSession,
 getGlobalSessionSnapshot,
 getSessionDirectory,
 installAuthoritativeBranch,
 invalidateSessionLoads,
 isStaleRuntime,
 publishCanonicalSession,
 removeSessionFromLiveStores,
 removeSessionsFromLiveStores,
 sessionNavigationHooks,
 toError,
} from "./session-action-deps"
import { cleanupReviewMetadataBeforeDelete, patchSessionMetadata } from "./session-metadata-actions"
import { tombstoneDeletedSessions } from "./session-deletion-tombstones"
import { getSyncMessages } from "./sync-refs"
import { revertAndReportFiles } from "./revert-outcome"

export async function moveSessionToDirectory(session: CanonicalSession, sourceDirectory: string, destinationDirectory: string, expectedRuntimeKey = getRuntimeKey()): Promise<void> {
 if (isStaleRuntime(expectedRuntimeKey)) throw new Error("runtime changed")
 const deps = actionDeps()
 const source = normalizePath(sourceDirectory)
 const destination = normalizePath(destinationDirectory)
 if (!source || !destination) throw new Error("Session relocation directories are invalid")
 if (resolveWorkspaceDirectory(session.workspaceId) !== source) throw new Error("Session source directory is not authoritative")
 const workspace = await canonicalClient.resolveWorkspace(destination)
 if (isStaleRuntime(expectedRuntimeKey)) throw new Error("runtime changed")
 if (workspace.projectId !== session.projectId) throw new Error("Relocation destination is outside the source project")
 const result = await canonicalClient.relocateSession(session.sessionId, workspace.workspaceId)
 if (isStaleRuntime(expectedRuntimeKey)) throw new Error("runtime changed")
 if (result.sessions.some((member) => member.rootSessionId !== session.rootSessionId || member.projectId !== session.projectId)) throw new Error("Relocation response identified another session family")
 registerWorkspaceDirectory(workspace.workspaceId, destination)
 for (const moved of result.sessions) invalidateSessionLoads(deps, moved.sessionId, [source, destination])
 removeSessionsFromLiveStores(deps, result.sessions.map((member) => member.sessionId), source)
 const hooks = sessionNavigationHooks()
 for (const moved of result.sessions) {
  publishCanonicalSession(deps, moved, destination)
  hooks?.setSessionDirectory(moved.sessionId, destination)
 }
 const selectedId = hooks?.currentSessionId()
 const selected = result.sessions.find((member) => member.sessionId === selectedId) ?? result.sessions.find((member) => member.sessionId === session.sessionId)
 if (!selected) throw new Error("Relocation response omitted the requested session")
 const snapshot = await canonicalClient.getSnapshot(selected.sessionId)
 if (isStaleRuntime(expectedRuntimeKey)) throw new Error("runtime changed")
 if (snapshot.session.sessionId !== selected.sessionId || snapshot.session.workspaceId !== workspace.workspaceId || snapshot.session.rootSessionId !== session.rootSessionId) throw new Error("Relocation snapshot identified another destination owner")
 await acceptActionSnapshot(deps, destination, snapshot, expectedRuntimeKey)
}


export async function clearStagedRevert(sessionId: string): Promise<void> {
 const runtimeKey = getRuntimeKey()
 const snapshot = await canonicalClient.getSnapshot(sessionId)
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 if (snapshot.session.sessionId !== sessionId) throw new Error("Snapshot response identified another session")
 if (!snapshot.branch.revert) return
 const result = await canonicalClient.selectSessionBranch(sessionId, { action: "restore", branchId: snapshot.branch.branchId, branchVersion: snapshot.branch.branchVersion })
 await installAuthoritativeBranch(sessionId, result, runtimeKey)
}

/** Capture the existing composer selection in native session admission options. */
export type SessionCreateSelection = {
 model?: { providerId: string; modelId: string }
 agent?: string | null
 variant?: string
 reasoningEffort?: string
}

export async function createSession(
 title?: string,
 directoryOverride?: string | null,
 metadata?: SessionMetadata,
 selectionTransition?: "submitted-draft",
 selection?: SessionCreateSelection,
 navigation: "open" | "preserve" = "open",
 resolveWorkspace: (directory: string) => Promise<Workspace> = (directory) => canonicalClient.resolveWorkspace(directory),
): Promise<CanonicalSession | null> {
 const runtimeKey = getRuntimeKey()
 const runtimeRevision = getRuntimeSwitchRevision()
 const deps = actionDeps()
 try {
  const effectiveDirectory = directoryOverride ?? dir(deps)
  if (!effectiveDirectory) throw new Error("No directory for session creation")
  const workspace = await resolveWorkspace(effectiveDirectory)
  if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) return null
  const admittedMetadata = { ...metadata }
  const createRequest: SessionCreateRequest = {
   projectId: workspace.projectId,
   workspaceId: workspace.workspaceId,
   options: {
    providerId: selection?.model?.providerId ?? null,
    modelId: selection?.model?.modelId ?? null,
    agentId: selection?.agent ?? null,
    variant: selection?.variant ?? null,
    reasoningEffort: selection?.reasoningEffort ?? null,
   },
   metadata: SessionMetadataSchema.parse(admittedMetadata),
  }
  if (title !== undefined) createRequest.title = title
  const { session } = await canonicalClient.createSession(createRequest)
  if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) return null
  registerWorkspaceDirectory(workspace.workspaceId, effectiveDirectory)
  deps?.childStores.ensureChild(effectiveDirectory, { bootstrap: false })
  publishCanonicalSession(deps, session, effectiveDirectory)
  deps?.messageLoader?.initializeCreatedSession({ directory: effectiveDirectory, sessionId: session.sessionId })
  if (navigation === "open") sessionNavigationHooks()?.setCurrentSession(session.sessionId, effectiveDirectory, selectionTransition)
  sessionNavigationHooks()?.markCreated(session.sessionId)
  return session
 } catch (error) {
  if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) return null
  // A canonical refusal such as the Agent Service capacity outcome carries
  // the sentence to show. Let the draft lifecycle report it instead of
  // turning every refusal into the same silent null; ordinary transport
  // failures keep the existing null contract.
  if (error instanceof CanonicalApiError) throw error
  console.error("[session-lifecycle] createSession failed", error)
  return null
 }
}

function cleanupSessionWorktreeMetadata(sessionId: string): void {
 sessionNavigationHooks()?.clearWorktreeMetadata(sessionId)
}

function finalizeConfirmedSessionDeletion(
 sessionId: string,
 sessionDirectory?: string,
 expectedRuntimeKey = getRuntimeKey(),
): void {
 const deps = actionDeps()
 tombstoneDeletedSessions([sessionId])
 const snapshots = removeSessionFromLiveStores(deps, sessionId, sessionDirectory)
 removeGlobalSessionStatuses([sessionId])
 for (const store of deps?.childStores.children.values() ?? []) {
  const invalidated = store.getState().sessionStatusInvalidated
  if (!invalidated?.[sessionId]) continue
  const next = { ...invalidated }
  delete next[sessionId]
  store.setState({ sessionStatusInvalidated: next })
 }
 invalidateSessionLoads(deps, sessionId, [...snapshots.map((snapshot) => snapshot.directory), sessionDirectory])
 useGlobalSessionsStore.getState().removeSessions([sessionId])
 sessionNavigationHooks()?.clearSelectionIfCurrent(sessionId)
 cleanupSessionWorktreeMetadata(sessionId)
 if (sessionDirectory) {
  cleanupPersistedSessionState({
   runtimeKey: expectedRuntimeKey,
   directory: sessionDirectory,
   sessionId,
  })
 }
}

export function reconcileExternallyDeletedSession(identity: {
 runtimeKey: string
 directory: string
 sessionId: string
}): void {
 if (isStaleRuntime(identity.runtimeKey)) return
 finalizeConfirmedSessionDeletion(identity.sessionId, identity.directory, identity.runtimeKey)
}

type ChatDirectoryCleanupPlan = {
 directory: string | undefined
 rootDeleted: boolean
 cascadeIds: ReadonlySet<string>
}

function planChatDirectoryCleanup(sessionId: string, snapshot: CanonicalSession | null, directory: string | undefined): ChatDirectoryCleanupPlan {
 const global = useGlobalSessionsStore.getState()
 return {
  directory,
  rootDeleted: Boolean(snapshot && snapshot.parentSessionId == null),
  cascadeIds: computeSubtreeIds([...global.activeSessions, ...global.archivedSessions], sessionId),
 }
}

/**
 * A managed chat directory is shared by every fork, side thread, and subagent
 * of the chat that created it, and OpenCode fails every prompt in a session
 * whose directory is gone. The directory is therefore removed only once no
 * known session outside the deleted subtree still resolves to it. An unloaded
 * global cache cannot prove that, so it keeps the directory: a leaked scratch
 * directory is recoverable, a stranded session is not.
 */
function isChatDirectoryStillReferenced(directory: string, excludedIds: ReadonlySet<string>): boolean {
 const global = useGlobalSessionsStore.getState()
 if (!global.hasLoaded) return true
 const normalized = normalizePath(directory)
 return [...global.activeSessions, ...global.archivedSessions].some((session) => (
  !excludedIds.has(session.sessionId) && resolveGlobalSessionDirectory(session) === normalized
 ))
}

async function cleanupDeletedChatDirectory(plan: ChatDirectoryCleanupPlan, expectedRuntimeKey: string): Promise<void> {
 if (isStaleRuntime(expectedRuntimeKey) || !plan.directory || !plan.rootDeleted) return
 if (isChatDirectoryStillReferenced(plan.directory, plan.cascadeIds)) return
 try {
  await deleteChatDirectory(plan.directory)
 } catch (error) {
  console.warn("[session-lifecycle] deleted chat directory cleanup failed", error)
 }
}

export type DeleteSessionOptions = {
 expectedRuntimeKey?: string
}

export async function deleteSession(sessionId: string, options?: DeleteSessionOptions): Promise<boolean> {
 const expectedRuntimeKey = options?.expectedRuntimeKey ?? getRuntimeKey()
 if (isStaleRuntime(expectedRuntimeKey)) return false
 const deps = actionDeps()
 const sessionDirectory = getSessionDirectory(deps, sessionId)
 const chatDirectoryCleanup = planChatDirectoryCleanup(sessionId, getGlobalSessionSnapshot(sessionId), sessionDirectory)
 try {
  await cleanupReviewMetadataBeforeDelete(sessionId, sessionDirectory, expectedRuntimeKey)
  if (isStaleRuntime(expectedRuntimeKey)) return false
  const deleted = await canonicalClient.deleteSession(sessionId)
  if (isStaleRuntime(expectedRuntimeKey)) return false
  if (deleted.sessionId !== sessionId || !deleted.deletedSessionIds.includes(sessionId)) {
   throw new Error("session.delete failed: server did not confirm deletion")
  }
  for (const deletedId of deleted.deletedSessionIds) finalizeConfirmedSessionDeletion(deletedId, getSessionDirectory(deps, deletedId), expectedRuntimeKey)
  await cleanupDeletedChatDirectory({ ...chatDirectoryCleanup, cascadeIds: new Set(deleted.deletedSessionIds) }, expectedRuntimeKey)
  return true
 } catch (error) {
  if (isStaleRuntime(expectedRuntimeKey)) return false
  console.error("[session-lifecycle] deleteSession failed", error)
  recordSessionActionFailure(sessionId, toError(error))
  // The server cascade-deletes child sessions when the parent is removed.
  // Subsequent delete attempts for those children return 404; treat as
  // success since the session was already deleted by the cascade.
  if ((error instanceof CanonicalApiError ? error.problem.status : getErrorStatus(error)) === 404) {
   if (isStaleRuntime(expectedRuntimeKey)) return false
   finalizeConfirmedSessionDeletion(sessionId, sessionDirectory, expectedRuntimeKey)
   await cleanupDeletedChatDirectory(chatDirectoryCleanup, expectedRuntimeKey)
   return true
  }
  return false
 }
}

export type DeleteSessionsOptions = {
 expectedRuntimeKey?: string
}

export async function deleteSessions(
 ids: string[],
 options?: DeleteSessionsOptions,
): Promise<{ deletedIds: string[]; failedIds: string[] }> {
 const deletedIds: string[] = []
 const failedIds: string[] = []
 const expectedRuntimeKey = options?.expectedRuntimeKey ?? getRuntimeKey()
 if (ids.length === 0) return { deletedIds, failedIds }
 if (ids.length === 1) {
  if (await deleteSession(ids[0], { expectedRuntimeKey })) deletedIds.push(ids[0])
  else failedIds.push(ids[0])
  return { deletedIds, failedIds }
 }

 // Bounded concurrency: each delete is two serialized Host round trips (the
 // transcript drop and its scope bookkeeping), so a bulk archive cleanup
 // idled on latency it does not need. The lanes stop dispatching when the
 // runtime switches; in-flight deletes finish but discard their results, and
 // everything never dispatched joins the failures.
 const settled = new Map<string, boolean>()
 // Cleanup plans are captured before dispatch: after a delete commits, the
 // record is gone from every store, so a late re-check could not name its
 // directory at all.
 const cleanupPlanById = new Map<string, ChatDirectoryCleanupPlan>()
 const bulkDeps = actionDeps()
 for (const id of ids) {
  const directory = getSessionDirectory(bulkDeps, id)
  const snapshot = getGlobalSessionSnapshot(id)
  if (!snapshot || snapshot.parentSessionId != null || !directory) continue
  cleanupPlanById.set(id, { directory, rootDeleted: true, cascadeIds: new Set() })
 }
 let cursor = 0
 const lanes = Array.from({ length: Math.min(DELETE_CONCURRENCY, ids.length) }, async () => {
  while (cursor < ids.length) {
   if (isStaleRuntime(expectedRuntimeKey)) return
   const id = ids[cursor]
   cursor += 1
   settled.set(id, await deleteSession(id, { expectedRuntimeKey }))
  }
 })
 await Promise.all(lanes)
 for (const id of ids) {
  const outcome = settled.get(id)
  if (outcome === true) deletedIds.push(id)
  else failedIds.push(id)
 }

 // Concurrent deletion can hide the last chat-directory reference: a lane's
 // own cleanup checked the store while a sibling's delete was still in
 // flight. The plans captured before dispatch re-check against the settled
 // state — but only the deletions that actually landed count as removed, or
 // a failed sibling's session would lose the directory it still lives in.
 if (!isStaleRuntime(expectedRuntimeKey) && cleanupPlanById.size > 0) {
  const removed = new Set(deletedIds)
  const checked = new Set<string>()
  for (const id of deletedIds) {
   const plan = cleanupPlanById.get(id)
   if (!plan?.directory || checked.has(plan.directory)) continue
   checked.add(plan.directory)
   await cleanupDeletedChatDirectory({ ...plan, cascadeIds: removed }, expectedRuntimeKey)
  }
 }

 return { deletedIds, failedIds }
}

/** Lanes in one bulk delete; each round trip is independent per session. */
const DELETE_CONCURRENCY = 4


/** Insert the fork into the child store so the sidebar updates immediately, then switch to it. */
function openForkedSession(forkedSession: CanonicalSession, directory: string | null | undefined) {
 const deps = actionDeps()
 if (directory) deps?.childStores.ensureChild(directory, { bootstrap: false })
 publishCanonicalSession(deps, forkedSession, directory ?? undefined)
 sessionNavigationHooks()?.setCurrentSession(forkedSession.sessionId, directory)
}

/** The Host metadata is inherited separately from the selected native transcript branch. */
async function inheritForkMetadata(sourceSessionId: string, forkedSession: CanonicalSession, directory: string | null | undefined, expectedRuntimeKey: string): Promise<void> {
 try {
  if (isStaleRuntime(expectedRuntimeKey)) return
  const source = await canonicalClient.getSessionMetadata(sourceSessionId)
  if (isStaleRuntime(expectedRuntimeKey)) return
  const inherited = SessionMetadataSchema.parse(withoutSourceOwnedLinks(source.metadata ?? {}))
  await patchSessionMetadata(forkedSession.sessionId, directory, (current) => Object.keys(current).length ? current : inherited, expectedRuntimeKey)
 } catch (error) {
  if (!isStaleRuntime(expectedRuntimeKey)) console.warn("[session-lifecycle] fork metadata inheritance failed", error)
 }
}

export async function revertToMessage(sessionId: string, messageId: string, stillEligible?: (snapshot: SessionSnapshot) => boolean): Promise<void> {
 const runtimeKey = getRuntimeKey()
 const snapshot = await canonicalClient.getSnapshot(sessionId)
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 if (snapshot.session.sessionId !== sessionId) throw new Error("Snapshot response identified another session")
 if (stillEligible && !stillEligible(snapshot)) return
 const revertedParts = snapshot.messages.find((message) => message.messageId === messageId)?.parts
 const result = await canonicalClient.selectSessionBranch(sessionId, { action: "revert", messageId, branchId: snapshot.branch.branchId, branchVersion: snapshot.branch.branchVersion })
 await installAuthoritativeBranch(sessionId, result, runtimeKey, revertedParts)
}

export async function refetchSessionMessages(sessionId: string): Promise<void> {
 const runtimeKey = getRuntimeKey()
 const deps = actionDeps()
 const directory = getSessionDirectory(deps, sessionId)
 const store = directory ? dirStoreForDirectory(deps, directory) : dirStore(deps)
 const loader = deps?.messageLoader ?? getImperativeSessionMessageLoader()
 if (loader && directory) {
  await loader.refresh({ directory, sessionId })
  if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
  const snapshot = loader.getSnapshot({ directory, sessionId })
  if (snapshot.status === "error") throw snapshot.error ?? new Error("Session message refresh failed")
  return
 }

 const snapshot = await canonicalClient.getSnapshot(sessionId)
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 if (snapshot.session.sessionId !== sessionId) throw new Error("Snapshot response identified another session")
 store.setState((state) => installSessionSnapshot(state, snapshot))
}

/** Native selected forks include the named public message, without legacy composer replay. */
export async function forkAfterMessage(sessionId: string, messageId: string): Promise<CanonicalSession | null> {
 const expectedRuntimeKey = getRuntimeKey()
 const snapshot = await canonicalClient.getSnapshot(sessionId)
 if (isStaleRuntime(expectedRuntimeKey)) return null
 if (snapshot.session.sessionId !== sessionId) throw new Error("Snapshot response identified another session")
 const { directory } = dirStoreForSession(sessionId)
 if (directory) {
  const owned = getGlobalSessionSnapshot(sessionId)
  if (!owned || resolveGlobalSessionDirectory(owned) !== normalizePath(directory)) {
   const workspace = await canonicalClient.resolveWorkspace(directory)
   if (isStaleRuntime(expectedRuntimeKey)) return null
   if (workspace.workspaceId !== snapshot.session.workspaceId) throw new Error("Session workspace directory is not resolved")
   registerWorkspaceDirectory(workspace.workspaceId, directory)
  }
 }
 const { session: forkedSession } = await canonicalClient.forkSession(snapshot.session, { messageId, mode: "selected" })
 if (isStaleRuntime(expectedRuntimeKey)) return null
 if (forkedSession.sessionId === sessionId || forkedSession.workspaceId !== snapshot.session.workspaceId) {
  throw new Error("Fork response did not identify a new session in the source workspace")
 }
 const forkDirectory = resolveGlobalSessionDirectory(forkedSession) ?? directory
 openForkedSession(forkedSession, forkDirectory)
 await inheritForkMetadata(sessionId, forkedSession, forkDirectory, expectedRuntimeKey)
 return isStaleRuntime(expectedRuntimeKey) ? null : getGlobalSessionSnapshot(forkedSession.sessionId) ?? forkedSession
}


export class NothingToForkError extends Error {
 constructor() {
  super("No completed turn to fork from")
  this.name = "NothingToForkError"
 }
}

/**
 * The session's folder no longer exists, and metadata write is refused.
 * Archive is OhPiChamber's own record and still works, so the UI offers it.
 */
export class SessionDirectoryMissingError extends Error {
 constructor(sessionId: string) {
  super(`the folder of session ${sessionId} no longer exists`)
  this.name = "SessionDirectoryMissingError"
 }
}

/**
 * `/fork`: fork after the last finished turn and open the fork. A running turn
 * in the source session is left alone and not copied.
 */
export async function forkFromLastCompletedTurn(sessionId: string): Promise<CanonicalSession | null> {
 const expectedRuntimeKey = getRuntimeKey()
 const snapshot = await canonicalClient.getSnapshot(sessionId)
 if (isStaleRuntime(expectedRuntimeKey)) return null
 if (snapshot.session.sessionId !== sessionId) throw new Error("Snapshot response identified another session")
 let turns = snapshot.turns
 let messages = snapshot.messages
 let hasEarlier = snapshot.window.hasEarlier
 let cursor: string | undefined
 for (; ;) {
  const completed = new Set(turns.filter((turn) => turn.status === "completed").map((turn) => turn.turnId))
  const message = [...messages].reverse().find((candidate) => candidate.role === "assistant" && completed.has(candidate.turnId))
  if (message) return forkAfterMessage(sessionId, message.messageId)
  if (!hasEarlier) throw new NothingToForkError()
  const page = await canonicalClient.getHistory(sessionId, {
   limit: 100, cursor, leafTurnId: snapshot.window.lastTurnId ?? undefined,
  })
  if (isStaleRuntime(expectedRuntimeKey)) return null
  if (page.sessionId !== sessionId) throw new Error("History response identified another session")
  if (page.branch.branchId !== snapshot.branch.branchId || page.branch.branchVersion !== snapshot.branch.branchVersion) {
   throw new Error("Session branch changed while locating a completed turn")
  }
  turns = page.turns
  messages = page.messages
  cursor = page.nextCursor ?? undefined
  hasEarlier = page.nextCursor !== null
 }
}

export async function forkFromMessage(sessionId: string, messageId: string): Promise<void> {
 await forkAfterMessage(sessionId, messageId)
}

export async function fetchMessagesForSession(sessionId: string, directory?: string | null): Promise<void> {
 const resolvedDir = directory ?? dir(actionDeps())
 if (!resolvedDir) return
 await getImperativeSessionMessageLoader()?.ensure(
  { directory: resolvedDir, sessionId },
  { reason: "navigation" },
 )
}


const assertSlashRuntime = (runtimeKey: string): void => {
 if (isStaleRuntime(runtimeKey)) throw new Error("Message was not sent because the runtime changed.")
}

/** `/undo` toast flow: revert to the last user message and report the file outcome. */
export async function handleSlashUndo(sessionId: string): Promise<void> {
 const runtimeKey = getRuntimeKey()
 const messages = getSyncMessages(sessionId)
 const userMessages = messages.filter((message) => message.role === "user")
 if (userMessages.length === 0) return
 const targetMessage = userMessages.at(-1)
 if (!targetMessage) return
 const textPart = targetMessage.parts.find((part) => part.type === "text")
 const preview = textPart?.type === "text"
  ? textPart.content.slice(0, 50) + (textPart.content.length > 50 ? "..." : "")
  : "[No text]"
 const { filesUnchanged } = await revertAndReportFiles(sessionId, targetMessage.messageId)
 assertSlashRuntime(runtimeKey)
 if (filesUnchanged) return
 const { toast } = await import("sonner")
 assertSlashRuntime(runtimeKey)
 const { useI18nStore, formatMessage } = await import("@/lib/i18n/store")
 assertSlashRuntime(runtimeKey)
 const { dictionary } = useI18nStore.getState()
 toast.success(formatMessage(dictionary, "chat.revert.toast.undo", { preview }))
}

/** `/redo` toast flow: restore the staged revert branch. */
export async function handleSlashRedo(sessionId: string): Promise<void> {
 const runtimeKey = getRuntimeKey()
 await clearStagedRevert(sessionId)
 assertSlashRuntime(runtimeKey)
 const { toast } = await import("sonner")
 assertSlashRuntime(runtimeKey)
 const { useI18nStore, formatMessage } = await import("@/lib/i18n/store")
 assertSlashRuntime(runtimeKey)
 const { dictionary } = useI18nStore.getState()
 toast.success(formatMessage(dictionary, "chat.revert.toast.redo"))
}
