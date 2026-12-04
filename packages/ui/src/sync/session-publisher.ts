import type { RuntimeSession, Session } from "@ohpichamber/agent-contract"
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
 }
}

export type PublishedSessionStores = {
 childStores: Pick<ChildStoreManager, "children"> | null | undefined
 globalSessions: GlobalSessionsPublisher
}

type SessionRowCarriers = {
 rows: Session[]
 snapshots: Session[]
 pending: Session[]
}

const rowCarriers = (state: State, sessionId: string): SessionRowCarriers => {
 const rows = state.session.filter((row) => row.sessionId === sessionId)
 const snapshotRow = state.snapshot[sessionId]?.session
 const pending = state.pendingMetadata?.[sessionId]
 const base = rows[0] ?? (snapshotRow as unknown as Session | undefined)
 return {
  rows,
  snapshots: snapshotRow ? [snapshotRow as unknown as Session] : [],
  // Buffered metadata is a host record without a session row yet; it joins
  // the merge on the row's runtime frame so its revision decides metadata.
  // The metadata family must be complete even when the frame is a runtime-only
  // snapshot copy, or the buffer would sit out the metadata competition.
  pending: pending && base ? [{ ...base, metadata: pending.metadata, metadataRevision: pending.revision, archiveRevision: base.archiveRevision ?? "0" }] : [],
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

const OPTIONAL_RUNTIME_KEYS = ["title", "continuationPending", "loop"] as const

const RUNTIME_KEYS = ["epoch", "headSequence", "runtimeStatus", "activeRunId", "updatedAt", "mode"] as const

const isFullSession = (copy: Session): boolean => copy.metadataRevision !== undefined && copy.archiveRevision !== undefined

const pickRuntimeWinner = (copies: readonly Session[]): Session => {
 let winner = copies[0]!
 for (let index = 1; index < copies.length; index += 1) {
  if (compareRuntimeCopies(winner, copies[index]!) > 0) winner = copies[index]!
 }
 return winner
}

/**
 * Union merge for copies of one session held in different stores.
 * `mergeHostSession` alone is asymmetric — it assumes the first argument is
 * the incoming authority — so runtime fields pick the freshest copy by epoch,
 * head sequence, live status and update order first, and only then the
 * revision-guarded host merge applies for metadata and archive state. Ties
 * keep the earlier copy: callers order copies by significance (the published
 * write first, then the global store, then directory rows), so an
 * indistinguishable pair resolves for the write. Presence-carrying optional
 * fields survive in either copy: a store that never received a title cannot
 * erase the one another store holds. Runtime-only copies (snapshot frames)
 * carry no metadata family at all: they compete for the runtime frame and
 * sit out the revision merges, which full copies decide among themselves.
 */
const mergeCopySet = (copies: readonly Session[]): Session => {
 const distinct = copies.filter((copy) => copy.sessionId === copies[0]!.sessionId)
 if (distinct.length !== copies.length) {
  return copies.reduce((merged, copy) => mergeHostSession(merged, copy))
 }
 const fullCopies = copies.filter(isFullSession)
 const runtimeWinner = pickRuntimeWinner(copies)
 const frame: Session = { ...runtimeWinner }
 for (const key of RUNTIME_KEYS) {
  ; (frame as Record<string, unknown>)[key] = runtimeWinner[key]
 }
 // Optional runtime fields belong to the freshest runtime copy first;
 // a copy that never carried the field cannot erase it, so absent values
 // fall back to whatever any other copy holds.
 for (const key of OPTIONAL_RUNTIME_KEYS) {
  const value = runtimeWinner[key] ?? copies.find((copy) => copy !== runtimeWinner && copy[key] !== undefined)?.[key]
  if (value === undefined) delete frame[key]
  else (frame as Record<string, unknown>)[key] = value
 }
 if (fullCopies.length === 0) return frame
 // Seed the frame with the freshest metadata/archive family across full
 // copies. Revisions are monotone, so the maximum is the merge result; the
 // runtime winner being a snapshot copy cannot leave the family undefined.
 let metadataSeed = fullCopies[0]!
 let archiveSeed = fullCopies[0]!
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

/**
 * Merge precedence for one session record spread over its holders. The
 * runtime fields (epoch, head, status, run control, title) come from the
 * freshest same-epoch head; metadata and archive state follow their own
 * monotonic revisions.
 */
export function mergePublishedCopies(copies: readonly Session[]): Session | null {
 if (copies.length === 0) return null
 return mergeCopySet(copies)
}

/**
 * The freshest copy of a session any holder carries, or null when no store
 * knows the session. Cross-source fields never compare across clocks; the
 * merge keys every family on its own counter.
 */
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

export function sessionRowsMutationPatch(state: State, sessionIds: Iterable<string>, deleted: boolean) {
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
  return { ...next, ...sessionRowsMutationPatch(state, [record.sessionId], false) }
 })
}

// A publish syncs display fields into the snapshot's runtime copy but never
// run control: epoch, head, status, run id and mode are live-channel truth
// that reaches the snapshot exclusively through the event pipeline and
// snapshot fetches. A record write carries no fresher run control than the
// channels, and list discovery is a snapshot in time — writing it back would
// resurrect runs the live channels already finished.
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
  const unchanged = (Object.keys(runtime) as (keyof RuntimeSession)[]).every((key) => runtime[key] === snapshot.session[key])
  if (unchanged) return state
  return { snapshot: { ...state.snapshot, [record.sessionId]: { ...snapshot, session: runtime } } }
 })
}

/**
 * The merge half of a publish, exposed for batch readers that install the
 * merged rows themselves: the incoming copy wins nothing by default — every
 * holder's freshest fields decide under the same precedence a write uses.
 */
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
  // A directory the caller names explicitly admits the row even when nothing
  // in the store overlaps the session yet; the resolved workspace directory
  // alone only narrows an existing overlap, because rows must not materialize
  // in stores whose list never named the session.
  const hinted = directory != null && candidate === directory
  const overlappedOwned = ownedDirectory !== null && candidate === ownedDirectory && overlapped
  if (!hinted && !overlappedOwned && !overlapped) continue
  // Discovery excludes archived rows: an archive transition updates a row
  // the list already carries, but an archived record never inserts into a
  // store whose list does not hold the session yet.
  const held = store.getState().session.some((row) => row.sessionId === record.sessionId)
  if (record.archivedAt !== undefined && !held) {
   syncSnapshotRow(store, record)
   continue
  }
  installRow(store, record)
  syncSnapshotRow(store, record)
 }
}

/**
 * The one write path for a session record. The incoming copy is merged under
 * revision precedence against whatever the holders already carry — a child
 * row advanced by live events outranks a stale global copy and the patch the
 * server confirmed — and the merged record is installed in the global store,
 * in every child store whose rows, snapshot or buffered metadata overlap the
 * session, and in the snapshot's runtime copy. Stores that never held the
 * session stay untouched unless the publish names its directory.
 */
export function publishSessionRecord(
 stores: PublishedSessionStores,
 incoming: Session,
 options?: { directory?: string | null },
): Session {
 const merged = mergePublishedRecord(stores, incoming)
 stores.globalSessions.getState().upsertSession(merged)
 fanOut(stores, merged, options?.directory)
 return merged
}

/** Batch form of `publishSessionRecord`; the global upsert lands in one write. */
export function publishSessionRecords(
 stores: PublishedSessionStores,
 incoming: readonly Session[],
 options?: { directory?: string | null },
): Session[] {
 if (incoming.length === 0) return []
 const merged = incoming.map((record) => mergePublishedRecord(stores, record))
 stores.globalSessions.getState().upsertSessions(merged)
 for (const record of merged) fanOut(stores, record, options?.directory)
 return merged
}

/**
 * Revises every copy of a session in place with a pure updater. The freshest
 * merged copy is computed once and the updater runs against it, so a mutation
 * built from one holder cannot clobber fresher fields another holder carries.
 */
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
