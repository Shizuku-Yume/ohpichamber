import { canonicalClient, CanonicalApiError } from "@/api/canonicalClient"
import { SessionMetadataSchema, SessionMetadataPatchSchema } from "@ohpichamber/agent-contract"
import type { Session as CanonicalSession, JsonValue, JsonObject as Metadata } from "@ohpichamber/agent-contract"
import { getRuntimeKey, getRuntimeSwitchRevision } from "@/lib/runtime-switch"
import { findPublishedSession } from "./session-publisher"
import { registerSessionDirectory } from "./sync-refs"
import { cancelSessionTitleGeneration } from "./session-title-generation"
import { resolveGlobalSessionDirectory } from "@/stores/useGlobalSessionsStore"
import { withoutReviewSessionLink, type SessionMetadataRecord } from "@/lib/sessionReviewMetadata"
import { withContextObligatoryMessage, type ContextObligatoryMessage } from "@/lib/contextObligatoryMessages"
import type { LinkedIssue } from "@/lib/linkedIssues"
import { type SessionWork } from "@/lib/sessionWorkMetadata"
import { closesWorkOnPin, withSessionPinChange, withUserWorkState } from "@/lib/pinnedInWork"
import { requestSessionLinksUpdate } from "./session-archive-batch"
import {
 actionDeps,
 actionStores,
 getSessionDirectory,
 isStaleRuntime,
 publishCanonicalMetadata,
 publishCanonicalSession,
 readCanonicalSession,
} from "./session-action-deps"

const isMetadataRecord = (value: JsonValue | undefined): value is Metadata =>
 value !== null && value !== undefined && typeof value === "object" && !Array.isArray(value)

// external: https://www.rfc-editor.org/rfc/rfc7386 Metadata merge patches delete keys with null and preserve untouched nested siblings.
function buildMetadataMergePatch(current: Metadata, next: Metadata): Metadata {
 const patch: Metadata = {}
 for (const key of Object.keys(current)) {
  if (!(key in next)) patch[key] = null
 }
 for (const [key, value] of Object.entries(next)) {
  const previous = current[key]
  if (isMetadataRecord(value) && isMetadataRecord(previous)) {
   const nested = buildMetadataMergePatch(previous, value)
   if (Object.keys(nested).length > 0) patch[key] = nested
   continue
  }
  if (JSON.stringify(previous) !== JSON.stringify(value)) patch[key] = value
 }
 return patch
}

export async function patchSessionMetadata(
 sessionId: string,
 directory: string | null | undefined,
 updater: (metadata: SessionMetadataRecord) => SessionMetadataRecord,
 expectedRuntimeKey?: string,
 expectedRuntimeRevision = getRuntimeSwitchRevision(),
): Promise<CanonicalSession> {
 const runtimeKey = expectedRuntimeKey ?? getRuntimeKey()
 if (isStaleRuntime(runtimeKey) || expectedRuntimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
 const deps = actionDeps()
 const current = findPublishedSession(actionStores(deps), sessionId) ?? await readCanonicalSession(sessionId, runtimeKey, expectedRuntimeRevision)
 if (isStaleRuntime(runtimeKey) || expectedRuntimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
 for (let attempt = 0; ; attempt++) {
  const metadata = await canonicalClient.getSessionMetadata(sessionId)
  if (isStaleRuntime(runtimeKey) || expectedRuntimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
  if (metadata.sessionId !== sessionId) throw new Error("Metadata response identified another session")
  const currentMetadata = metadata.metadata ?? {}
  const nextMetadata = SessionMetadataSchema.parse(updater(currentMetadata))
  const patch = SessionMetadataPatchSchema.parse({
   expectedRevision: metadata.revision,
   changes: buildMetadataMergePatch(currentMetadata, nextMetadata),
  })
  let result
  try {
   result = await canonicalClient.patchSessionMetadata(sessionId, patch)
  } catch (error) {
   if (error instanceof CanonicalApiError && error.problem.code === "METADATA_CONFLICT" && attempt < 2) {
    if (isStaleRuntime(runtimeKey) || expectedRuntimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed", { cause: error })
    continue
   }
   throw error
  }
  if (isStaleRuntime(runtimeKey) || expectedRuntimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
  if (result.sessionId !== sessionId) throw new Error("Metadata response identified another session")
  if (directory) registerSessionDirectory(sessionId, resolveGlobalSessionDirectory(current) ?? directory)
  return publishCanonicalMetadata(deps, current, result)
 }
}

export async function setLinkedIssue(
 sessionId: string,
 directory: string | null | undefined,
 issue: LinkedIssue,
 linked: boolean,
): Promise<CanonicalSession> {
 return updateLinkedIssues(sessionId, directory, [issue], linked)
}

export async function addLinkedIssues(
 sessionId: string,
 directory: string | null | undefined,
 issues: readonly LinkedIssue[],
): Promise<CanonicalSession> {
 return updateLinkedIssues(sessionId, directory, issues, true)
}

async function updateLinkedIssues(
 sessionId: string,
 directory: string | null | undefined,
 issues: readonly LinkedIssue[],
 linked: boolean,
): Promise<CanonicalSession> {
 const runtimeKey = getRuntimeKey()
 const deps = actionDeps()
 const targetDirectory = directory ?? getSessionDirectory(deps, sessionId)
 // A session no store holds still needs a record for the mirroring, and the
 // read can fail: taken before the write, a failed read rejects with nothing
 // landed. The read is display-only — none of the link list comes from the
 // client — so its ordering is free, and it must not turn into a report of
 // a link that did land.
 const heldBeforeRequest = findPublishedSession(actionStores(deps), sessionId) !== null
 const fallbackRecord = heldBeforeRequest
  ? null
  : await readCanonicalSession(sessionId, runtimeKey)
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 const result = await requestSessionLinksUpdate(sessionId, issues, linked, targetDirectory)
 if (result.outcome !== "updated") throw new Error(`session link update failed: ${result.reason}`)
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 // The server answered with the merged metadata; the session record is
 // display-only here. A session a store holds is mirrored from its snapshot
 // as the response lands; a store-miss uses the record read before the
 // request. A stale read can no longer corrupt the link list, since none of
 // it comes from the client. The route carries metadata, not a new revision:
 // the metadata broadcast owns that counter.
 const record = fallbackRecord
  ?? findPublishedSession(actionStores(deps), sessionId)
  ?? await readCanonicalSession(sessionId, runtimeKey)
 const updated = publishCanonicalMetadata(deps, record, {
  sessionId,
  revision: record.metadataRevision,
  metadata: result.metadata,
 })
 if (targetDirectory) registerSessionDirectory(sessionId, targetDirectory)
 return updated
}

export async function setSessionWorkState(
 sessionId: string,
 directory: string | null | undefined,
 state: SessionWork["state"],
): Promise<CanonicalSession | null> {
 const runtimeKeyAtClick = getRuntimeKey()
 try {
  return await patchSessionMetadata(sessionId, directory, (metadata) =>
   withUserWorkState(metadata, state, Date.now()), runtimeKeyAtClick)
 } catch (error) {
  if (isStaleRuntime(runtimeKeyAtClick)) return null
  throw error
 }
}

export async function setSessionPinned(
 sessionId: string,
 directory: string | null | undefined,
 pinned: boolean,
 list: string | null = null,
): Promise<CanonicalSession | null> {
 const runtimeKeyAtClick = getRuntimeKey()
 try {
  const closesWork = pinned && await closesWorkOnPin(findPublishedSession(actionStores(actionDeps()), sessionId))
  if (isStaleRuntime(runtimeKeyAtClick)) return null
  return await patchSessionMetadata(sessionId, directory, (metadata) =>
   withSessionPinChange(metadata, { pinned, list, closesWork, now: Date.now() }), runtimeKeyAtClick)
 } catch (error) {
  if (isStaleRuntime(runtimeKeyAtClick)) return null
  throw error
 }
}

export async function setContextObligatoryMessage(
 sessionId: string,
 directory: string | null | undefined,
 message: ContextObligatoryMessage,
 pinned: boolean,
): Promise<CanonicalSession> {
 return patchSessionMetadata(sessionId, directory, (metadata) =>
  withContextObligatoryMessage(metadata, message, pinned))
}

export async function cleanupReviewMetadataBeforeDelete(
 sessionId: string,
 directory?: string | null,
 expectedRuntimeKey?: string,
): Promise<void> {
 if (isStaleRuntime(expectedRuntimeKey)) return
 // The Host metadata projection rides on every session record the stores
 // hold, so a record whose metadata is already here answers the review-kind
 // question without a round trip: `null` at revision 0 confirms none exists,
 // and a written object either carries the review marker or not. Only a
 // session no store holds needs the read.
 const deps = actionDeps()
 const known = findPublishedSession(actionStores(deps), sessionId)
 let metadata: CanonicalSession["metadata"]
 if (known) {
  metadata = known.metadata ?? null
 } else {
  try {
   metadata = (await canonicalClient.getSessionMetadata(sessionId)).metadata
  } catch {
   return
  }
  if (isStaleRuntime(expectedRuntimeKey)) return
 }

 const unlinkParent = async (originalSessionID: string, unlink: (metadata: SessionMetadataRecord) => SessionMetadataRecord) => {
  try {
   await patchSessionMetadata(originalSessionID, directory ?? getSessionDirectory(deps, originalSessionID), unlink, expectedRuntimeKey)
  } catch (error) {
   const message = error instanceof Error ? error.message : String(error)
   if (/not found/i.test(message)) return
   console.warn("[session-metadata-actions] linked-session metadata cleanup failed before delete", error)
  }
 }

 if (metadata?.ohpichamber?.kind === "review") {
  const originalSessionID = metadata.ohpichamber.originalSessionID
  if (originalSessionID) await unlinkParent(originalSessionID, (current) => withoutReviewSessionLink(current, sessionId))
  return
 }

}

export async function updateSessionTitle(
 sessionId: string,
 title: string,
 options?: { directory?: string | null; expectedRuntimeKey?: string; signal?: AbortSignal },
): Promise<void> {
 const runtimeKey = options?.expectedRuntimeKey ?? getRuntimeKey()
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 options?.signal?.throwIfAborted()
 if (!options?.signal) cancelSessionTitleGeneration(sessionId)
 const deps = actionDeps()
 const current = findPublishedSession(actionStores(deps), sessionId) ?? await readCanonicalSession(sessionId, runtimeKey)
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 options?.signal?.throwIfAborted()
 const result = await canonicalClient.renameSession(sessionId, current.workspaceId, title)
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 options?.signal?.throwIfAborted()
 if (result.sessionId !== sessionId || !result.title) throw new Error("Title response identified another session")
 publishCanonicalSession(deps, result, options?.directory ?? undefined)
}
