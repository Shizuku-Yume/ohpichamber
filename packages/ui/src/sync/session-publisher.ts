import { isSessionDeletionTombstoned } from "./session-deletion-tombstones"
import { isRetiredSessionId } from "./session-rekey-registry"

import type { LoopState, RuntimeSession, Session } from "@ohpichamber/agent-contract"
import type { StoreApi } from "zustand"
import type { ChildStoreManager } from "./child-store"
import { compareCounters, installHostSession, mergeHostSession } from "./event-reducer"
import { resolveGlobalSessionDirectory } from "@/stores/useGlobalSessionsStore"
import type { State } from "./types"

type DirectoryStore = StoreApi<State>

type GlobalSessionsPublisher = {
 getState: () => {
  entityById: ReadonlyMap<string, Session>
  upsertSession: (session: Session) => void
  upsertSessions: (sessions: Session[]) => void
  removeSessions: (ids: Iterable<string>) => void
 }
}

export type PublishedSessionStores = {
 childStores: Pick<ChildStoreManager, "children"> | null | undefined
 globalSessions: GlobalSessionsPublisher
}

const snapshotFrame = (snapshotRow: RuntimeSession): Session => ({
 ...snapshotRow,
 metadata: null,
 metadataRevision: "0",
 archiveRevision: "0",
})

type SessionRowCarriers = {
 rows: Session[]
 snapshots: Session[]
 pending: Session[]
}

const rowCarriers = (state: State, sessionId: string): SessionRowCarriers => {
 const rows = state.session.filter((row) => row.sessionId === sessionId)
 const snapshotRow = state.snapshot[sessionId]?.session
 const pending = state.pendingMetadata?.[sessionId]
 const base = rows[0] ?? (snapshotRow ? snapshotFrame(snapshotRow) : undefined)
 return {
  rows,
  snapshots: snapshotRow ? [snapshotFrame(snapshotRow)] : [],
  pending: pending && base ? [{
   ...base,
   metadata: pending.metadata,
   metadataRevision: pending.revision,
   archiveRevision: base.archiveRevision,
  }] : [],
 }
}

const runtimeHeadRank = (session: Session): number => (
 session.runtimeStatus === "running" || session.runtimeStatus === "awaiting_approval" || session.runtimeStatus === "awaiting_input" ? 1 : 0
)

const compareRuntimeCopies = (left: Session, right: Session): number => {
 if (left.epoch !== right.epoch) {
  const status = runtimeHeadRank(right) - runtimeHeadRank(left)
  if (status !== 0) return status
  const heads = compareCounters(right.headSequence, left.headSequence)
  if (heads !== 0) return heads
  return right.updatedAt - left.updatedAt
 }
 return compareCounters(right.headSequence, left.headSequence)
}

const isFullSession = (copy: Session): boolean => copy.metadataRevision !== "0" || copy.archiveRevision !== "0"

const pickRuntimeWinner = (copies: readonly Session[]): Session => {
 let winner = copies[0]
 for (const copy of copies) {
  if (compareRuntimeCopies(winner, copy) > 0) winner = copy
 }
 return winner
}

type OptionalRuntimeFields = {
 title?: string
 continuationPending?: boolean
 loop?: LoopState
}

const unionOptionalRuntimeFields = (frame: Session, copies: readonly Session[], runtimeWinner: Session): void => {
 const candidates = copies.filter((copy) => copy !== runtimeWinner).sort(compareRuntimeCopies)
 const fallback = <K extends keyof OptionalRuntimeFields>(key: K): OptionalRuntimeFields[K] => (
  candidates.find((copy) => copy[key] !== undefined)?.[key]
 )
 const title = runtimeWinner.title ?? fallback("title")
 if (title === undefined) delete frame.title
 else frame.title = title
 const continuationPending = runtimeWinner.continuationPending ?? fallback("continuationPending")
 if (continuationPending === undefined) delete frame.continuationPending
 else frame.continuationPending = continuationPending
 const loop = runtimeWinner.loop ?? fallback("loop")
 if (loop === undefined) delete frame.loop
 else frame.loop = loop
}

const mergeCopySet = (copies: readonly Session[]): Session => {
 const distinct = copies.filter((copy) => copy.sessionId === copies[0].sessionId)
 if (distinct.length !== copies.length) {
  return copies.reduce((merged, copy) => mergeHostSession(merged, copy))
 }
 const fullCopies = copies.filter(isFullSession)
 const runtimeWinner = pickRuntimeWinner(copies)
 const frame: Session = {
  ...runtimeWinner,
  epoch: runtimeWinner.epoch,
  headSequence: runtimeWinner.headSequence,
  runtimeStatus: runtimeWinner.runtimeStatus,
  activeRunId: runtimeWinner.activeRunId,
  updatedAt: runtimeWinner.updatedAt,
  mode: runtimeWinner.mode,
 }
 unionOptionalRuntimeFields(frame, copies, runtimeWinner)
 if (fullCopies.length === 0) return frame
 let metadataSeed = fullCopies[0]
 let archiveSeed = fullCopies[0]
 for (const copy of fullCopies) {
  if (compareCounters(copy.metadataRevision, metadataSeed.metadataRevision) > 0) metadataSeed = copy
  if (compareCounters(copy.archiveRevision, archiveSeed.archiveRevision) > 0) archiveSeed = copy
 }
 frame.metadata = metadataSeed.metadata
 frame.metadataRevision = metadataSeed.metadataRevision
 frame.archiveRevision = archiveSeed.archiveRevision
 if (archiveSeed.archivedAt === undefined) delete frame.archivedAt
 else frame.archivedAt = archiveSeed.archivedAt
 return frame
}

export function mergePublishedCopies(copies: readonly Session[]): Session | null {
 const first = copies[0]
 if (first === undefined) return null
 return mergeCopySet(copies)
}

export function findPublishedSession(stores: PublishedSessionStores, sessionId: string): Session | null {
 const copies: Session[] = []
 const global = stores.globalSessions.getState().entityById.get(sessionId)
 if (global) copies.push(global)
 for (const store of stores.childStores?.children.values() ?? []) {
  const carriers = rowCarriers(store.getState(), sessionId)
  copies.push(...carriers.rows, ...carriers.snapshots, ...carriers.pending)
 }
 return mergePublishedCopies(copies)
}

const overlaps = (state: State, sessionId: string): boolean => (
 state.session.some((row) => row.sessionId === sessionId)
 || state.snapshot[sessionId] !== undefined
 || state.pendingMetadata?.[sessionId] !== undefined
)

function sessionRowsMutationPatch(state: State, sessionIds: Iterable<string>, deleted: boolean) {
 const revision = (state.sessionRevision ?? 0) + 1
 const sessionEventRevision = { ...(state.sessionEventRevision ?? {}) }
 const sessionDeletedRevision = { ...(state.sessionDeletedRevision ?? {}) }
 for (const sessionId of sessionIds) {
  if (deleted) {
   sessionDeletedRevision[sessionId] = revision
   delete sessionEventRevision[sessionId]
  } else {
   sessionEventRevision[sessionId] = revision
   delete sessionDeletedRevision[sessionId]
  }
 }
 return {
  sessionListSource: "live" as const,
  sessionRevision: revision,
  sessionEventRevision,
  sessionDeletedRevision,
 }
}

const installRow = (store: DirectoryStore, record: Session): void => {
 store.setState((state) => {
  const next = installHostSession(state, record)
  if (next === state) return state
  return { ...next, ...sessionRowsMutationPatch(state, [record.sessionId], false), limit: Math.max(next.limit, next.session.length) }
 })
}

const snapshotRuntimeRow = (snapshotRow: RuntimeSession, merged: Session): RuntimeSession => {
 const runtime: RuntimeSession = { ...snapshotRow }
 if (merged.title === undefined) delete runtime.title
 else runtime.title = merged.title
 if (merged.continuationPending === undefined) delete runtime.continuationPending
 else runtime.continuationPending = merged.continuationPending
 if (merged.loop === undefined) delete runtime.loop
 else runtime.loop = merged.loop
 return runtime
}

const syncSnapshotRow = (store: DirectoryStore, record: Session): void => {
 store.setState((state) => {
  const snapshot = state.snapshot[record.sessionId]
  if (!snapshot) return state
  const runtime = snapshotRuntimeRow(snapshot.session, record)
  const unchanged = runtime.title === snapshot.session.title
   && runtime.continuationPending === snapshot.session.continuationPending
   && runtime.loop === snapshot.session.loop
  if (unchanged) return state
  return { snapshot: { ...state.snapshot, [record.sessionId]: { ...snapshot, session: runtime } } }
 })
}

export function mergePublishedRecord(stores: PublishedSessionStores, incoming: Session): Session {
 const copies: Session[] = [incoming]
 const global = stores.globalSessions.getState().entityById.get(incoming.sessionId)
 if (global) copies.push(global)
 for (const store of stores.childStores?.children.values() ?? []) {
  const carriers = rowCarriers(store.getState(), incoming.sessionId)
  copies.push(...carriers.rows, ...carriers.snapshots, ...carriers.pending)
 }
 return mergePublishedCopies(copies) ?? incoming
}

const fanOut = (stores: PublishedSessionStores, record: Session, directory: string | null | undefined): void => {
 const ownedDirectory = resolveGlobalSessionDirectory(record) ?? null
 for (const [candidate, store] of stores.childStores?.children ?? []) {
  const overlapped = overlaps(store.getState(), record.sessionId)
  const hinted = directory != null && candidate === directory
  const overlappedOwned = ownedDirectory !== null && candidate === ownedDirectory && overlapped
  if (!hinted && !overlappedOwned && !overlapped) continue
  const held = store.getState().session.some((row) => row.sessionId === record.sessionId)
  if (record.archivedAt !== undefined && !held) {
   syncSnapshotRow(store, record)
   continue
  }
  installRow(store, record)
  syncSnapshotRow(store, record)
 }
}

export function publishSessionRecord(
 stores: PublishedSessionStores,
 incoming: Session,
 options?: { directory?: string | null },
): Session {
 const merged = mergePublishedRecord(stores, incoming)
 if (isSessionDeletionTombstoned(incoming.sessionId) || isRetiredSessionId(incoming.sessionId)) return merged
 stores.globalSessions.getState().upsertSession(merged)
 fanOut(stores, merged, options?.directory)
 return merged
}

export function publishSessionRecords(
 stores: PublishedSessionStores,
 incoming: readonly Session[],
 options?: { directory?: string | null },
): Session[] {
 const merged = incoming.map((record) => mergePublishedRecord(stores, record)).filter((record) => !isSessionDeletionTombstoned(record.sessionId) && !isRetiredSessionId(record.sessionId))
 if (merged.length === 0) return []
 stores.globalSessions.getState().upsertSessions(merged)
 for (const record of merged) fanOut(stores, record, options?.directory)
 return merged
}

export function removePublishedSession(stores: PublishedSessionStores, sessionId: string): void {
 stores.globalSessions.getState().removeSessions([sessionId])
 for (const store of stores.childStores?.children.values() ?? []) {
  store.setState((state) => {
   if (!overlaps(state, sessionId)) return state
   const session = state.session.filter((row) => row.sessionId !== sessionId)
   return {
    ...state,
    session,
    sessionTotal: session.length,
    ...sessionRowsMutationPatch(state, [sessionId], true),
   }
  })
 }
}

export function revisePublishedSession(
 stores: PublishedSessionStores,
 sessionId: string,
 revise: (record: Session) => Session,
): Session | null {
 const current = findPublishedSession(stores, sessionId)
 if (!current) return null
 const revised = revise(current)
 if (revised === current) return current
 return publishSessionRecord(stores, revised)
}
