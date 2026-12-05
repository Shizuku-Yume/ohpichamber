import { useGlobalSessionsStore, resolveGlobalSessionDirectory } from "@/stores/useGlobalSessionsStore"
import { removeGlobalSessionStatuses } from "./global-session-status"
import { requestSessionArchiveBatch, requestSessionUnarchiveBatch, type SessionArchiveStamp } from "./session-archive-batch"
import { markSessionUnreadSeen } from "./session-unread"
import { getRuntimeKey } from "@/lib/runtime-switch"
import { isRestorableOnItsOwn } from "./session-restore-rule"
import { promoteRestoredSessionOrdering } from "./session-ordering"
import { recordSessionActionFailure } from "./session-action-failures"
import { canonicalClient } from "@/api/canonicalClient"
import type { Session as CanonicalSession } from "@ohpichamber/agent-contract"
import { installSessionSnapshot } from "./event-reducer"
import { publishSessionRecord, publishSessionRecords } from "./session-publisher"
import { registerSessionDirectory } from "./sync-refs"
import {
 actionDeps,
 actionStores,
 getSessionDirectory,
 invalidateSessionLoadBatch,
 isStaleRuntime,
 removeSessionsFromLiveStores,
 sessionNavigationHooks,
 toError,
 withArchivedAt,
} from "./session-action-deps"
import { cleanupReviewMetadataBeforeDelete } from "./session-metadata-actions"


export async function archiveSession(sessionId: string, expectedRuntimeKey = getRuntimeKey()): Promise<boolean> {
 if (isStaleRuntime(expectedRuntimeKey)) return false
 const deps = actionDeps()
 const sessionDirectory = getSessionDirectory(deps, sessionId)
 const archivedAt = Date.now()
 try {
  await cleanupReviewMetadataBeforeDelete(sessionId, sessionDirectory, expectedRuntimeKey)
  if (isStaleRuntime(expectedRuntimeKey)) return false
  if (!sessionDirectory) throw new Error("archive failed: session directory is unknown")
  const result = await requestSessionArchiveBatch(sessionDirectory, [sessionId], archivedAt)
  if (isStaleRuntime(expectedRuntimeKey)) return false
  if (result.outcome !== "archived") {
   throw new Error(`archive failed: ${result.reason}`)
  }
  const stamp = result.archived.find((entry) => entry.id === sessionId)
  if (!stamp) {
   throw new Error("archive failed: server did not return the archived session")
  }
  const archived = withArchivedAt(deps, sessionId, stamp.archivedAt)
  const snapshots = removeSessionsFromLiveStores(deps, [sessionId], sessionDirectory, true)
  removeGlobalSessionStatuses([sessionId])
  invalidateSessionLoadBatch(deps, [sessionId], [...snapshots.map((snapshot) => snapshot.directory), sessionDirectory], false)
  if (archived) publishSessionRecord(actionStores(deps), archived)
  sessionNavigationHooks()?.clearSelectionIfCurrent(sessionId)
  return true
 } catch (error) {
  if (isStaleRuntime(expectedRuntimeKey)) return false
  console.error("[session-archive] archiveSession failed", error)
  recordSessionActionFailure(sessionId, toError(error))
  return false
 }
}

export type ArchiveSessionsOptions = {
 expectedRuntimeKey?: string
}

export async function archiveSessions(
 ids: string[],
 options?: ArchiveSessionsOptions,
): Promise<{ archivedIds: string[]; failedIds: string[] }> {
 const archivedIds: string[] = []
 const failedIds: string[] = []
 const expectedRuntimeKey = options?.expectedRuntimeKey ?? getRuntimeKey()
 if (ids.length === 0) return { archivedIds, failedIds }

 const plan = planArchiveBatches(ids)

 for (const [directory, batchIds] of plan.batchesByDirectory) {
  if (isStaleRuntime(expectedRuntimeKey)) {
   failedIds.push(...batchIds)
   continue
  }

  const archivedAt = Date.now()
  const result = await requestSessionArchiveBatch(directory, batchIds, archivedAt)
  if (isStaleRuntime(expectedRuntimeKey)) {
   failedIds.push(...batchIds)
   continue
  }

  if (result.outcome === "archived") {
   commitArchivedSessions(result.archived, directory)
   archivedIds.push(...result.archived.map((entry) => entry.id))
   failedIds.push(...result.failedIds)
   continue
  }

  console.warn("[session-archive] archive batch unavailable, archiving one by one", result.reason)
  plan.individualIds.push(...batchIds)
 }

 for (const [index, id] of plan.individualIds.entries()) {
  if (isStaleRuntime(expectedRuntimeKey)) {
   failedIds.push(...plan.individualIds.slice(index))
   break
  }
  if (await archiveSession(id, expectedRuntimeKey)) archivedIds.push(id)
  else failedIds.push(id)
 }

 return { archivedIds, failedIds }
}

function hasLinkedSessionCleanup(session: CanonicalSession): boolean {
 const links = session.metadata?.ohpichamber
 return links?.kind === "review"
}

function planArchiveBatches(ids: string[]) {
 const global = useGlobalSessionsStore.getState()
 const knownSessions = new Map<string, CanonicalSession>()
 for (const session of [...global.activeSessions, ...global.archivedSessions]) {
  knownSessions.set(session.sessionId, session)
 }
 const planDeps = actionDeps()
 for (const store of planDeps?.childStores.children.values() ?? []) {
  for (const session of store.getState().session) knownSessions.set(session.sessionId, session)
 }

 const batchesByDirectory = new Map<string, string[]>()
 const individualIds: string[] = []

 for (const id of ids) {
  const session = knownSessions.get(id)
  const directory = session
   ? resolveGlobalSessionDirectory(session) ?? getSessionDirectory(planDeps, id)
   : undefined
  if (!session || !directory || hasLinkedSessionCleanup(session)) {
   individualIds.push(id)
   continue
  }
  const batch = batchesByDirectory.get(directory)
  if (batch) batch.push(id)
  else batchesByDirectory.set(directory, [id])
 }

 return { batchesByDirectory, individualIds }
}

function commitArchivedSessions(stamps: SessionArchiveStamp[], directory: string): void {
 if (stamps.length === 0) return

 const deps = actionDeps()
 const ids = stamps.map((stamp) => stamp.id)
 const archived = stamps.flatMap((stamp) => withArchivedAt(deps, stamp.id, stamp.archivedAt) ?? [])
 const snapshots = removeSessionsFromLiveStores(deps, ids, directory, true)
 removeGlobalSessionStatuses(ids)
 const directories = [...snapshots.map((snapshot) => snapshot.directory), directory]
 invalidateSessionLoadBatch(deps, ids, directories, false)

 publishSessionRecords(actionStores(deps), archived)

 const hooks = sessionNavigationHooks()
 const selected = hooks?.currentSessionId()
 if (selected && ids.includes(selected)) hooks?.setCurrentSession(null)
}

export async function unarchiveSession(sessionId: string, expectedRuntimeKey = getRuntimeKey()): Promise<boolean> {
 const { restoredIds } = await unarchiveSessions([sessionId], { expectedRuntimeKey })
 return restoredIds.includes(sessionId)
}

function archivedSubsessionIds(rootId: string): string[] {
 const childrenByParentId = new Map<string, string[]>()
 for (const session of useGlobalSessionsStore.getState().archivedSessions) {
  if (!session.parentSessionId) continue
  const siblings = childrenByParentId.get(session.parentSessionId) ?? []
  siblings.push(session.sessionId)
  childrenByParentId.set(session.parentSessionId, siblings)
 }
 const ids: string[] = []
 const seen = new Set([rootId])
 const queue = [rootId]
 for (let index = 0; index < queue.length; index += 1) {
  for (const childId of childrenByParentId.get(queue[index]) ?? []) {
   if (seen.has(childId)) continue
   seen.add(childId)
   ids.push(childId)
   queue.push(childId)
  }
 }
 return ids
}


const RESTORE_COMMIT_CONCURRENCY = 4

async function commitRestoredSessions(ids: readonly string[], directories: ReadonlyMap<string, string | undefined>, expectedRuntimeKey: string): Promise<void> {
 const deps = actionDeps()
 const restoredRecords: CanonicalSession[] = []
 for (const id of ids) {
  const restored = withArchivedAt(deps, id, null)
  if (restored) restoredRecords.push(restored)
 }
 if (restoredRecords.length > 0) publishSessionRecords(actionStores(deps), restoredRecords)
 for (const id of ids) {
  const directory = directories.get(id)
  markSessionUnreadSeen(id)
  if (directory) registerSessionDirectory(id, directory)
  promoteRestoredSessionOrdering(id)
 }
 let index = 0
 const lanes = Array.from({ length: Math.min(RESTORE_COMMIT_CONCURRENCY, ids.length) }, async () => {
  while (index < ids.length) {
   if (isStaleRuntime(expectedRuntimeKey)) return
   const id = ids[index]
   index += 1
   await rereadRestoredSessionStatus(id, directories.get(id), expectedRuntimeKey)
  }
 })
 await Promise.all(lanes)
 for (const id of ids) relocateRestoredSession(id, expectedRuntimeKey)
}

async function rereadRestoredSessionStatus(sessionId: string, sessionDirectory: string | undefined, expectedRuntimeKey: string): Promise<void> {
 const store = sessionDirectory ? actionDeps()?.childStores.getChild(sessionDirectory) : undefined
 if (!store) return
 const before = store.getState()
 const snapshot = await canonicalClient.getSnapshot(sessionId).catch(() => null)
 if (isStaleRuntime(expectedRuntimeKey) || snapshot === null) return
 store.setState((current) => {
  if (current.sessionStatusInvalidated !== before.sessionStatusInvalidated
   || current.session_status[sessionId] !== before.session_status[sessionId]) return current
  const invalidated = { ...(current.sessionStatusInvalidated ?? {}) }
  delete invalidated[sessionId]
  return { ...installSessionSnapshot(current, snapshot), sessionStatusInvalidated: invalidated }
 })
}


function relocateRestoredSession(sessionId: string, expectedRuntimeKey: string): void {
 if (isStaleRuntime(expectedRuntimeKey)) return
 void import("@/lib/worktrees/relocateRestoredSession")
  .then((module) => {
   if (!isStaleRuntime(expectedRuntimeKey)) return module.relocateRestoredSessionWithNotice(sessionId)
  })
  .catch((error) => console.warn("[session-archive] restored session relocation failed", error))
}


export type UnarchiveSessionsOptions = {
 expectedRuntimeKey?: string
 undo?: boolean
}

export async function unarchiveSessions(
 ids: string[],
 options?: UnarchiveSessionsOptions,
): Promise<{ restoredIds: string[]; failedIds: string[] }> {
 const restoredIds: string[] = []
 const failedIds: string[] = []
 const expectedRuntimeKey = options?.expectedRuntimeKey ?? getRuntimeKey()
 const entityById = useGlobalSessionsStore.getState().entityById

 const flatIds: string[] = []
 const planned = new Set<string>()
 const planRoot = (rootId: string) => {
  if (planned.has(rootId)) return
  planned.add(rootId)
  flatIds.push(rootId)
  for (const childId of archivedSubsessionIds(rootId)) {
   if (planned.has(childId)) continue
   planned.add(childId)
   flatIds.push(childId)
  }
 }
 const ordered = options?.undo
  ? ids
  : [...ids.filter((id) => !entityById.get(id)?.parentSessionId), ...ids.filter((id) => entityById.get(id)?.parentSessionId)]
 for (const id of ordered) {
  if (planned.has(id)) continue
  const entity = entityById.get(id)
  if (!options?.undo && entity && !isRestorableOnItsOwn(entity, entityById)) {
   planned.add(id)
   recordSessionActionFailure(id, new Error("a subsession is restored with its parent"))
   failedIds.push(id)
   continue
  }
  planRoot(id)
 }

 if (flatIds.length === 0) return { restoredIds, failedIds }
 if (isStaleRuntime(expectedRuntimeKey)) {
  failedIds.push(...flatIds)
  return { restoredIds, failedIds }
 }

 const unarchiveDeps = actionDeps()
 const directories = new Map(flatIds.map((id) => [id, getSessionDirectory(unarchiveDeps, id)] as const))
 const restored: string[] = []
 const serverFailed = new Set<string>()
 let batchFailure: Error | null = null
 let batchCovered = 0
 for (let offset = 0; offset < flatIds.length; offset += 500) {
  const chunk = flatIds.slice(offset, offset + 500)
  let outcome
  try {
   outcome = await requestSessionUnarchiveBatch(chunk, directories.get(chunk[0]))
  } catch (error) {
   batchFailure = toError(error)
   break
  }
  if (isStaleRuntime(expectedRuntimeKey)) {
   failedIds.push(...flatIds.slice(offset))
   return { restoredIds, failedIds }
  }
  if (outcome.outcome !== "restored") {
   batchFailure = new Error(`unarchive failed: ${outcome.reason}`)
   break
  }
  batchCovered = offset + chunk.length
  restored.push(...outcome.restored)
  for (const id of outcome.failedIds) serverFailed.add(id)
 }
 if (isStaleRuntime(expectedRuntimeKey) && batchCovered === 0) {
  failedIds.push(...flatIds)
  return { restoredIds, failedIds }
 }

 const commitIds: string[] = []
 for (const [index, id] of flatIds.entries()) {
  const unreachable = index >= batchCovered
  if (unreachable || serverFailed.has(id) || !restored.includes(id)) {
   failedIds.push(id)
   if (unreachable) {
    if (batchFailure) recordSessionActionFailure(id, batchFailure)
   } else {
    recordSessionActionFailure(id, new Error("unarchive failed: server did not return the restored session"))
   }
  } else {
   restoredIds.push(id)
   commitIds.push(id)
  }
 }
 if (batchFailure) console.error("[session-archive] unarchiveSession failed", batchFailure)
 if (commitIds.length > 0) await commitRestoredSessions(commitIds, directories, expectedRuntimeKey)

 return { restoredIds, failedIds }
}
