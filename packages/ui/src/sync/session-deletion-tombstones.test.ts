import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { HistoryPage, Session, SessionMetadataState } from "@ohpichamber/agent-contract"
import { canonicalClient } from "@/api/canonicalClient"
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import { useSubagentsStore } from "@/stores/useSubagentsStore"
import * as chatDirectories from "@/lib/chatDirectories"
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from "@/stores/globalSessions"
import { useConfigStore } from "@/stores/useConfigStore"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { useSessionPinnedStore } from "@/stores/useSessionPinnedStore"
import { ChildStoreManager } from "./child-store"
import { replaceGlobalSessionStatusById } from "./global-session-status"
import { resetSessionActionFailures } from "./session-action-failures"
import { SessionMessageLoader, setImperativeSessionMessageLoader } from "./session-message-loader"
import { deferred, nativeClient, nativeHistory, nativeMessage, nativeSnapshot } from "./session-message-loader-test-fixtures"
import { useSessionUIStore } from "./session-ui-store"
import { createSyncActionDeps, installSyncActionDepsForTests, type SyncActionDeps } from "./sync-runtime-registry"
import { deleteSession } from "./session-lifecycle"
import { patchSessionMetadata } from "./session-metadata-actions"
import { publishSessionRecord, type PublishedSessionStores } from "./session-publisher"
import { clearSessionDeletionTombstonesForTests } from "./session-deletion-tombstones"
import { installSessionList } from "./event-reducer"
import { handleEvents } from "./sync-context"
import "./session-selection"

const originalRuntime = getRuntimeKey()
const originalBase = getRuntimeApiBaseUrl()
const originalUI = useSessionUIStore.getState()
const originalConfig = useConfigStore.getState()
const originalGlobal = useGlobalSessionsStore.getState()
const directory = "/native/tombstones"
let manager: ChildStoreManager
let testDeps: SyncActionDeps
let releaseActionDeps: (() => void) | null

function session(sessionId = "session-a", changes: Partial<Session> = {}): Session {
  return { ...nativeSnapshot(sessionId, []).session, title: "Before", metadata: {}, metadataRevision: "1", archiveRevision: "0", ...changes }
}

function seed(sessions = [session()], ownedDirectory = directory) {
  for (const item of sessions) registerWorkspaceDirectory(item.workspaceId, ownedDirectory)
  const store = manager.ensureChild(ownedDirectory, { bootstrap: false })
  store.setState({ session: sessions.filter(item => item.archivedAt === undefined) })
  useGlobalSessionsStore.getState().upsertSessions(sessions)
  return store
}

const publishedStores = (): PublishedSessionStores => ({ childStores: manager, globalSessions: useGlobalSessionsStore })

beforeEach(() => {
  switchRuntimeEndpoint({ apiBaseUrl: "https://tombstones.test", runtimeKey: "tombstones" })
  clearSessionDeletionTombstonesForTests()
  resetWorkspaceDirectories()
  replaceGlobalSessionStatusById(new Map())
  resetSessionActionFailures()
  useGlobalSessionsStore.getState().applySnapshot([], [])
  useGlobalSessionsStore.setState({ hasLoaded: true })
  useSessionPinnedStore.setState({ pendingPins: new Map() })
  useConfigStore.setState({ isConnected: true, hasEverConnected: true })
  useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null })
  spyOn(useSessionUIStore.getState(), "setCurrentSession").mockImplementation((sessionId, hint) => {
    useSessionUIStore.setState({ currentSessionId: sessionId, currentSessionDirectory: hint ?? null })
  })
  spyOn(chatDirectories, "deleteChatDirectory").mockResolvedValue(undefined)
  spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network request"))
  manager = new ChildStoreManager()
  testDeps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores: manager, messageLoader: null, getDirectory: () => directory })
  testDeps.defaultDirectory = directory
  releaseActionDeps = installSyncActionDepsForTests(testDeps)
  setImperativeSessionMessageLoader(null)
})

afterEach(() => {
  releaseActionDeps?.()
  releaseActionDeps = null
  setImperativeSessionMessageLoader(null)
  manager.disposeAll()
  mock.restore()
  replaceGlobalSessionStatusById(new Map())
  resetSessionActionFailures()
  resetWorkspaceDirectories()
  clearSessionDeletionTombstonesForTests()
  useGlobalSessionsStore.setState(originalGlobal)
  useConfigStore.setState(originalConfig)
  useSessionUIStore.setState(originalUI)
  switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime })
})

describe("deletion tombstones", () => {
  test("an in-flight patchSessionMetadata resolving after deletion does not resurrect the session", async () => {
    const store = seed()
    // Patch in flight: the metadata read resolves, but the write is still pending
    // when the delete finalizes. Its completion must not re-create the record.
    const write = deferred<SessionMetadataState>()
    const writeStarted = deferred<void>()
    spyOn(canonicalClient, "getSessionMetadata").mockImplementation(async sessionId => ({ sessionId, revision: "1", metadata: {} }))
    spyOn(canonicalClient, "patchSessionMetadata").mockImplementation(() => { writeStarted.resolve(); return write.promise })
    const patch = patchSessionMetadata("session-a", directory, (metadata) => metadata)
    await writeStarted.promise

    spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: "session-a", deletedSessionIds: ["session-a"] })
    expect(await deleteSession("session-a")).toBe(true)
    expect(useGlobalSessionsStore.getState().entityById.has("session-a")).toBe(false)
    expect(store.getState().session.some(row => row.sessionId === "session-a")).toBe(false)

    write.resolve({ sessionId: "session-a", revision: "2", metadata: {} })
    await patch

    expect(useGlobalSessionsStore.getState().entityById.has("session-a")).toBe(false)
    expect(store.getState().session.some(row => row.sessionId === "session-a")).toBe(false)
  })

  test("a late upsert for a deleted id is dropped until discovery re-lists it", async () => {
    const store = seed()
    spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: "session-a", deletedSessionIds: ["session-a"] })
    expect(await deleteSession("session-a")).toBe(true)
    expect(useGlobalSessionsStore.getState().entityById.has("session-a")).toBe(false)

    publishSessionRecord(publishedStores(), session("session-a", { metadataRevision: "9" }), { directory })
    expect(useGlobalSessionsStore.getState().entityById.has("session-a")).toBe(false)
    expect(store.getState().session.some(row => row.sessionId === "session-a")).toBe(false)

    // Discovery re-listing the id clears the tombstone: the row installs and a
    // subsequent publish reaches the stores again.
    const relisted = session("session-a", { metadataRevision: "10" })
    store.setState(state => installSessionList(state, [relisted]))
    publishSessionRecord(publishedStores(), relisted, { directory })
    expect(useGlobalSessionsStore.getState().entityById.has("session-a")).toBe(true)
    expect(store.getState().session.some(row => row.sessionId === "session-a")).toBe(true)
  })

  test("a session.updated event arriving after local deletion cannot resurrect the session", async () => {
    const store = seed()
    spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: "session-a", deletedSessionIds: ["session-a"] })
    expect(await deleteSession("session-a")).toBe(true)
    expect(useGlobalSessionsStore.getState().entityById.has("session-a")).toBe(false)
    expect(store.getState().session.some(row => row.sessionId === "session-a")).toBe(false)

    // The event was emitted before the delete but applied after it. Its
    // projection passes the reducer's integrity gate: matching id and epoch,
    // head sequence not ahead of the event cursor.
    const staleProjection = session("session-a", { headSequence: "2", updatedAt: 3 })
    delete staleProjection.title
    const applied = handleEvents(
      { directory, sessionId: "session-a" },
      [{
        type: "session.updated",
        sessionId: "session-a",
        epoch: "epoch-a",
        sequence: "2",
        timestamp: 4,
        session: staleProjection,
        title: "Resurrected",
      }],
      manager,
    )
    expect(applied).toBe(true)

    expect(useGlobalSessionsStore.getState().entityById.has("session-a")).toBe(false)
    expect(store.getState().session.some(row => row.sessionId === "session-a")).toBe(false)
  })

  test("an in-flight child history completion after local deletion cannot resurrect the child row", async () => {
    const childId = "session-child"
    const transcriptDirectory = "/native/tombstones-other"
    const transcriptStore = manager.ensureChild(transcriptDirectory, { bootstrap: false })
    const parent = session("session-parent", { parentSessionId: undefined, rootSessionId: "session-parent" })
    transcriptStore.setState({ session: [parent] })
    const originalSubagents = useSubagentsStore.getState()
    useSubagentsStore.getState().applySubagentUpdate("session-parent", {
      subagentId: "subagent-a", parentSessionId: "session-parent", childSessionId: childId,
      role: "coder", status: "running",
    })

    const page = deferred<HistoryPage>()
    const client = nativeClient({ getHistory: () => page.promise })
    const loader = new SessionMessageLoader(manager, { runtimeKey: getRuntimeKey(), client })
    setImperativeSessionMessageLoader(loader)
    try {
      const target = { directory: transcriptDirectory, sessionId: childId }
      const loading = loader.ensure(target)
      await Promise.resolve()

      spyOn(canonicalClient, "getSessionMetadata").mockImplementation(async sessionId => ({ sessionId, revision: "1", metadata: {} }))
      spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: childId, deletedSessionIds: [childId] })
      expect(await deleteSession(childId)).toBe(true)
      expect(transcriptStore.getState().session.some(row => row.sessionId === childId)).toBe(false)

      page.resolve(nativeHistory([nativeMessage(childId)], null, nativeSnapshot(childId)))
      await loading

      expect(transcriptStore.getState().session.some(row => row.sessionId === childId)).toBe(false)
      expect(transcriptStore.getState().message[childId]).toBeUndefined()
    } finally {
      loader.dispose()
      useSubagentsStore.setState(originalSubagents)
    }
  })

  test("a deletion tombstone is scoped per runtime", async () => {
    seed()
    spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: "session-a", deletedSessionIds: ["session-a"] })
    expect(await deleteSession("session-a")).toBe(true)
    publishSessionRecord(publishedStores(), session("session-a", { metadataRevision: "9" }), { directory })
    expect(useGlobalSessionsStore.getState().entityById.has("session-a")).toBe(false)

    // Another runtime never heard the deletion; the same publish is free to land there.
    switchRuntimeEndpoint({ apiBaseUrl: "https://tombstones-other.test", runtimeKey: "tombstones-other" })
    publishSessionRecord(publishedStores(), session("session-a", { metadataRevision: "9" }), { directory })
    expect(useGlobalSessionsStore.getState().entityById.has("session-a")).toBe(true)
  })
})

describe("optional runtime field fallback precedence", () => {
  test("fallback picks the freshest copy by frame precedence, not array order", () => {
    const store = manager.ensureChild(directory, { bootstrap: false })
    // The runtime winner carries no title. Two fallback copies both carry one:
    // a stale low-head copy first in insertion order, and a fresher high-head
    // copy second. The union must take the fresher copy's title.
    const staleCopy = session("session-a", { headSequence: "2", title: "stale title" })
    const freshCopy = session("session-a", { headSequence: "8", title: "fresh title" })
    const winner = session("session-a", { headSequence: "8", runtimeStatus: "running", activeRunId: "run-1" })
    delete winner.title

    // The merge reads the global copy before any child copy. Putting the stale
    // copy in the global store and the fresh copy in the child store means an
    // array-order fallback picks the stale title; only copy precedence picks
    // the fresh one.
    store.setState({ session: [freshCopy] })
    useGlobalSessionsStore.getState().upsertSession(staleCopy)

    publishSessionRecord(publishedStores(), winner, { directory })

    const merged = useGlobalSessionsStore.getState().entityById.get("session-a")
    expect(merged?.title).toBe("fresh title")
  })
})
