import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { Run, Session, SessionDeleteAck, SessionSnapshot } from "@ohpichamber/agent-contract"
import { z } from "zod"
import { CanonicalApiError, canonicalClient } from "@/api/canonicalClient"
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import * as chatDirectories from "@/lib/chatDirectories"
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from "@/stores/globalSessions"
import { useConfigStore } from "@/stores/useConfigStore"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { isSessionPinned, readPinnedSessionIds, setPendingPin, useSessionPinnedStore } from "@/stores/useSessionPinnedStore"
import { getPinnedSessionKey } from "@/lib/sessionPins"
import { ChildStoreManager } from "./child-store"
import { replaceGlobalSessionStatusById } from "./global-session-status"
import { resetSessionActionFailures, takeSessionActionFailure } from "./session-action-failures"
import { SessionMessageLoader, setImperativeSessionMessageLoader } from "./session-message-loader"
import { deferred, nativeApproval, nativeClient, nativeHistory, nativeMessage, nativeQuestion, nativeSnapshot } from "./session-message-loader-test-fixtures"
import { useSessionUIStore } from "./session-ui-store"
import { createSyncActionDeps, installSyncActionDepsForTests, type SyncActionDeps } from "./sync-runtime-registry"
import { clearSessionDeletionTombstonesForTests } from "./session-deletion-tombstones"
import "./session-selection"
import { NothingToForkError, deleteSession, deleteSessions, forkAfterMessage, forkFromLastCompletedTurn, forkFromMessage, moveSessionToDirectory, reconcileExternallyDeletedSession, revertToMessage, handleSlashUndo, handleSlashRedo } from "./session-lifecycle"
import { archiveSession, archiveSessions, unarchiveSession, unarchiveSessions } from "./session-archive"
import { getSessionLiveActivity } from "./session-action-deps"
import { resetSendReconciliationForTests, setSendReconciliationTestClock } from "./send-reconciliation"

const originalRuntime = getRuntimeKey()
const originalBase = getRuntimeApiBaseUrl()
const originalUI = useSessionUIStore.getState()
const originalConfig = useConfigStore.getState()
const originalGlobal = useGlobalSessionsStore.getState()
const directory = "/native/actions"
let manager: ChildStoreManager
let loader: SessionMessageLoader | null
let currentDirectory: string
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

function changeRuntime() {
  switchRuntimeEndpoint({ apiBaseUrl: "https://actions-next.test", runtimeKey: "actions-next" })
}

function problem(code: "APPROVAL_NOT_FOUND" | "QUESTION_EXPIRED" | "SESSION_NOT_FOUND") {
  return new CanonicalApiError({ type: `urn:ohpichamber:problem:${code}`, title: "Unavailable", status: 404, detail: "No longer available", code, retryable: false })
}

function archiveResponse(ids: string[], failedIds: string[] = []) {
  return Response.json({ archived: ids.map(id => ({ id, archivedAt: 123 })), failedIds })
}

function restoreResponse(ids: string[], failedIds: string[] = []) {
  return Response.json({ restored: ids.map(id => ({ id, archivedAt: null })), failedIds })
}

/** The unarchive route reads `{ ids }` off the request body. */
const unarchiveRequestSchema = z.object({ ids: z.array(z.string()) })

beforeEach(() => {
  switchRuntimeEndpoint({ apiBaseUrl: "https://actions.test", runtimeKey: "actions" })
  setSendReconciliationTestClock((() => {
    let virtualNow = 0
    return {
      pollDelays: [1, 2, 4],
      steadyDelay: 5,
      retentionMs: 60_000,
      sleep: async (ms) => { virtualNow += ms },
      now: () => virtualNow,
    }
  })())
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
  spyOn(canonicalClient, "getSessionMetadata").mockImplementation(async sessionId => ({ sessionId, revision: "0", metadata: null }))
  spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network request"))
  manager = new ChildStoreManager()
  currentDirectory = directory
  loader = null
  testDeps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores: manager, messageLoader: null, getDirectory: () => currentDirectory })
  testDeps.defaultDirectory = directory
  releaseActionDeps = installSyncActionDepsForTests(testDeps)
  setImperativeSessionMessageLoader(null)
})

afterEach(() => {
  testDeps.optimisticAdd = null
  testDeps.optimisticRemove = null
  testDeps.optimisticConfirm = null
  testDeps.enqueueSessionMaterialization = null
  testDeps.ensureSessionStream = null
  testDeps.detachSessionStream = null
  releaseActionDeps?.()
  releaseActionDeps = null
  resetSendReconciliationForTests()
  setImperativeSessionMessageLoader(null)
  loader?.dispose()
  manager.disposeAll()
  mock.restore()
  replaceGlobalSessionStatusById(new Map())
  resetSessionActionFailures()
  resetWorkspaceDirectories()
  switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime })
  useSessionUIStore.setState(originalUI)
  useConfigStore.setState(originalConfig)
  useGlobalSessionsStore.setState(originalGlobal)
  useSessionPinnedStore.setState({ pendingPins: new Map() })
})


describe("native branch consumer lifecycle", () => {
  test("tail undo and repeated undo work when selected snapshots omit reverted messages, and redo restores the leaf", async () => {
    const first = nativeMessage("session-a", "first", 1)
    const last = nativeMessage("session-a", "last", 2)
    let snapshot = nativeSnapshot("session-a", [first, last])
    const store = seed()
    store.setState({ snapshot: { "session-a": snapshot }, message: { "session-a": snapshot.messages } })
    spyOn(canonicalClient, "getSnapshot").mockImplementation(async () => snapshot)
    const select = spyOn(canonicalClient, "selectSessionBranch").mockImplementation(async (_id, request) => {
      const messages = request.action === "restore" ? [first, last] : request.messageId === "last" ? [first] : []
      snapshot = nativeSnapshot("session-a", messages)
      snapshot.branch = { ...snapshot.branch, branchVersion: String(BigInt(request.branchVersion) + 1n) }
      if (request.action === "revert") snapshot.branch.revert = { messageId: request.messageId }
      return { sessionId: "session-a", branch: snapshot.branch, draft: null }
    })
    await handleSlashUndo("session-a")
    expect(store.getState().message["session-a"]).toEqual([first])
    await handleSlashUndo("session-a")
    expect(store.getState().message["session-a"]).toEqual([])
    await handleSlashRedo("session-a")
    expect(select.mock.calls.map(([, request]) => request.action)).toEqual(["revert", "revert", "restore"])
    expect(select.mock.calls[2]?.[1]).toMatchObject({ branchId: "branch-a", branchVersion: "3" })
    expect(store.getState().message["session-a"]).toEqual([first, last])
  })

  test("a confirmed selection followed by failed snapshot recovery preserves prior authoritative data", async () => {
    const store = seed()
    const prior = nativeSnapshot()
    store.setState({ snapshot: { "session-a": prior }, message: { "session-a": prior.messages }, permission: { "session-a": [nativeApproval()] } })
    spyOn(canonicalClient, "getSnapshot").mockResolvedValueOnce(prior).mockRejectedValueOnce(new Error("snapshot offline"))
    spyOn(canonicalClient, "selectSessionBranch").mockResolvedValue({ sessionId: "session-a", branch: { ...prior.branch, branchVersion: "2", revert: { messageId: "message-a" } }, draft: null })
    await expect(revertToMessage("session-a", "message-a")).rejects.toThrow("snapshot offline")
    expect(store.getState().snapshot["session-a"]).toBe(prior)
    expect(store.getState().message["session-a"]).toBe(prior.messages)
    expect(store.getState().permission["session-a"]).toEqual([nativeApproval()])
  })

  test("branch acceptance publishes the selected snapshot through loader recovery and establishes history coverage", async () => {
    const store = seed()
    const prior = nativeSnapshot()
    const selected = nativeSnapshot("session-a", [])
    selected.branch = { ...selected.branch, branchVersion: "2", revert: { messageId: "message-a" } }
    const snapshots: SessionSnapshot[] = []
    loader = new SessionMessageLoader(manager, { runtimeKey: getRuntimeKey(), client: nativeClient(), onSnapshot: (_target, snapshot) => { snapshots.push(snapshot) } })
    setImperativeSessionMessageLoader(loader)
    spyOn(canonicalClient, "getSnapshot").mockResolvedValueOnce(prior).mockResolvedValueOnce(selected)
    spyOn(canonicalClient, "selectSessionBranch").mockResolvedValue({ sessionId: "session-a", branch: selected.branch, draft: null })
    await revertToMessage("session-a", "message-a")
    expect(snapshots).toEqual([selected])
    expect(loader.getSnapshot({ directory, sessionId: "session-a" })).toMatchObject({ status: "ready", resolved: true, complete: true })
    expect(store.getState().snapshot["session-a"]?.branch).toEqual(selected.branch)
  })
  test("relocation accepts destination snapshot through loader publication and native history coverage", async () => {
    const source = seed()
    source.setState({ snapshot: { "session-a": nativeSnapshot() }, message: { "session-a": [nativeMessage()] } })
    const destination = "/native/destination"
    const workspace = { workspaceId: "workspace-destination", projectId: "project-a", name: "Destination" }
    const moved = session("session-a", { workspaceId: workspace.workspaceId, epoch: "epoch-destination" })
    const snapshot = nativeSnapshot()
    snapshot.session = moved
    snapshot.cursor = "epoch-destination:4"
    snapshot.window.hasEarlier = true
    const history = spyOn(canonicalClient, "getHistory").mockImplementation(async (_sessionId, options) => options?.cursor === "older-page"
      ? nativeHistory([], null, snapshot)
      : nativeHistory(snapshot.messages, "older-page", snapshot))
    const published: Array<{ directory: string; snapshot: SessionSnapshot }> = []
    loader = new SessionMessageLoader(manager, {
      runtimeKey: getRuntimeKey(), client: canonicalClient,
      onSnapshot: (target, accepted) => { published.push({ directory: target.directory, snapshot: accepted }) }
    })
    setImperativeSessionMessageLoader(loader)
    spyOn(canonicalClient, "resolveWorkspace").mockResolvedValue(workspace)
    spyOn(canonicalClient, "relocateSession").mockResolvedValue({ sessions: [moved] })
    spyOn(canonicalClient, "getSnapshot").mockResolvedValue(snapshot)
    spyOn(canonicalClient, "getQueue").mockResolvedValue({ sessionId: "session-a", revision: "0", items: [] })
    await moveSessionToDirectory(session(), directory, destination)
    expect(source.getState().message["session-a"]).toBeUndefined()
    expect(manager.getChild(destination)?.getState().snapshot["session-a"]?.session.workspaceId).toBe(workspace.workspaceId)
    expect(published).toEqual([{ directory: destination, snapshot }])
    expect(history).toHaveBeenCalledTimes(2)
    expect(loader.getSnapshot({ directory: destination, sessionId: "session-a" })).toMatchObject({ status: "ready", resolved: true, cursor: undefined, complete: true })
  })

  test("a retired runtime cannot publish a completed native move", async () => {
    const source = seed();
    const relocation = deferred<{ sessions: Session[] }>();
    const started = deferred<void>();
    spyOn(canonicalClient, "resolveWorkspace").mockResolvedValue({ workspaceId: "workspace-destination", projectId: "project-a", name: "Destination" });
    spyOn(canonicalClient, "relocateSession").mockImplementation(() => { started.resolve(); return relocation.promise });
    const pending = moveSessionToDirectory(session(), directory, "/destination");
    await started.promise;
    changeRuntime();
    relocation.resolve({ sessions: [session("session-a", { workspaceId: "workspace-destination" })] });
    await expect(pending).rejects.toThrow('runtime changed');
    expect(source.getState().session).toEqual([session()]);
    expect(manager.getChild("/destination")?.getState().session ?? []).toEqual([]);
  });
});
describe("native session deletion", () => {
  test("retains live and persisted state on failure and reports the failure", async () => {
    const store = seed()
    setPendingPin(getPinnedSessionKey(getRuntimeKey(), directory, "session-a")!, true)
    spyOn(canonicalClient, "deleteSession").mockRejectedValue(new Error("delete failed"))
    expect(await deleteSession("session-a")).toBe(false)
    expect(store.getState().session).toEqual([session()])
    expect(isSessionPinned(readPinnedSessionIds(), directory, "session-a")).toBe(true)
    expect(takeSessionActionFailure(["session-a"])?.message).toBe("delete failed")
  })

  test("commits the acknowledged cascade and cleans only its persisted state", async () => {
    const root = session()
    const child = session("child", { parentSessionId: root.sessionId, rootSessionId: root.sessionId })
    const retained = session("retained")
    const store = seed([root, child, retained])
    for (const item of [root, child, retained]) setPendingPin(getPinnedSessionKey(getRuntimeKey(), directory, item.sessionId)!, true)
    useSessionUIStore.setState({ currentSessionId: root.sessionId, currentSessionDirectory: directory })
    const remove = spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: root.sessionId, deletedSessionIds: [root.sessionId, child.sessionId] })
    expect(await deleteSession(root.sessionId)).toBe(true)
    expect(remove).toHaveBeenCalledWith(root.sessionId)
    expect(store.getState().session).toEqual([retained])
    expect(store.getState().sessionDeletedRevision?.[root.sessionId] ?? 0).toBeGreaterThan(0)
    expect(store.getState().sessionDeletedRevision?.[child.sessionId] ?? 0).toBeGreaterThan(0)
    expect(useGlobalSessionsStore.getState().entityById.has(child.sessionId)).toBe(false)
    expect(isSessionPinned(readPinnedSessionIds(), directory, root.sessionId)).toBe(false)
    expect(isSessionPinned(readPinnedSessionIds(), directory, child.sessionId)).toBe(false)
    expect(isSessionPinned(readPinnedSessionIds(), directory, retained.sessionId)).toBe(true)
    expect(useSessionUIStore.getState().currentSessionId).toBeNull()
  })

  test("rejects a deletion acknowledgment for another session", async () => {
    const store = seed()
    spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: "another", deletedSessionIds: ["another"] })
    expect(await deleteSession("session-a")).toBe(false)
    expect(store.getState().session).toEqual([session()])
  })

  test("a stable canonical not-found confirms deletion", async () => {
    const store = seed()
    spyOn(canonicalClient, "deleteSession").mockRejectedValue(problem("SESSION_NOT_FOUND"))
    expect(await deleteSession("session-a")).toBe(true)
    expect(store.getState().session).toEqual([])
  })

  for (const notFound of [false, true]) {
    test(`ignores an obsolete ${notFound ? "not-found" : "successful"} deletion response`, async () => {
      const store = seed()
      const response = deferred<SessionDeleteAck>()
      const started = deferred<void>()
      spyOn(canonicalClient, "deleteSession").mockImplementation(() => { started.resolve(); return response.promise })
      const pending = deleteSession("session-a")
      await started.promise
      changeRuntime()
      if (notFound) response.reject(problem("SESSION_NOT_FOUND"))
      else response.resolve({ sessionId: "session-a", deletedSessionIds: ["session-a"] })
      expect(await pending).toBe(false)
      expect(store.getState().session).toEqual([session()])
    })
  }

  test("preserves committed batch deletions and stops issuing requests after a runtime switch", async () => {
    const store = seed([session(), session("session-b"), session("session-c")])
    const started: string[] = []
    const gate = deferred<void>()
    const allStarted = deferred<void>()
    spyOn(canonicalClient, "deleteSession").mockImplementation(async sessionId => {
      started.push(sessionId)
      if (started.length === 3) allStarted.resolve()
      await gate.promise
      return { sessionId, deletedSessionIds: [sessionId] }
    })
    const pending = deleteSessions(["session-a", "session-b", "session-c"])
    // All lanes dispatch before the switch; nothing may issue after it.
    await allStarted.promise
    changeRuntime()
    gate.resolve()
    expect(await pending).toEqual({ deletedIds: [], failedIds: ["session-a", "session-b", "session-c"] })
    expect(started.sort()).toEqual(["session-a", "session-b", "session-c"])
    expect(store.getState().session.map(item => item.sessionId)).toEqual(["session-a", "session-b", "session-c"])
  })

  test("a lane stops dispatching further deletions once the runtime switches", async () => {
    seed([session(), session("session-b"), session("session-c"), session("session-d"), session("session-e")])
    const started: string[] = []
    const gate = deferred<void>()
    const lanesFull = deferred<void>()
    spyOn(canonicalClient, "deleteSession").mockImplementation(async sessionId => {
      started.push(sessionId)
      if (started.length === 4) lanesFull.resolve()
      await gate.promise
      return { sessionId, deletedSessionIds: [sessionId] }
    })
    const pending = deleteSessions(["session-a", "session-b", "session-c", "session-d", "session-e"])
    // Four lanes take the first four; the fifth waits for a free lane.
    await lanesFull.promise
    changeRuntime()
    gate.resolve()
    const outcome = await pending
    expect(started).toHaveLength(4)
    expect(outcome.failedIds).toContain("session-e")
  })

  test("one failed deletion does not block the rest of a bulk batch", async () => {
    const store = seed([session(), session("session-b"), session("session-c")])
    spyOn(canonicalClient, "deleteSession").mockImplementation(async sessionId => {
      if (sessionId === "session-b") throw new Error("host unavailable")
      return { sessionId, deletedSessionIds: [sessionId] }
    })
    expect(await deleteSessions(["session-a", "session-b", "session-c"])).toEqual({ deletedIds: ["session-a", "session-c"], failedIds: ["session-b"] })
    expect(store.getState().session.map((item) => item.sessionId)).toEqual(["session-b"])
    expect(useGlobalSessionsStore.getState().entityById.has("session-a")).toBe(false)
    expect(useGlobalSessionsStore.getState().entityById.has("session-c")).toBe(false)
    expect(useGlobalSessionsStore.getState().entityById.has("session-b")).toBe(true)
  })

  test("deletion skips the metadata read when a held record already answers the review question", async () => {
    seed([session("session-a", { metadata: { ohpichamber: { pinned: { at: 1 } } }, metadataRevision: "2" })])
    const metadataRead = spyOn(canonicalClient, "getSessionMetadata")
    spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: "session-a", deletedSessionIds: ["session-a"] })
    expect(await deleteSession("session-a")).toBe(true)
    expect(metadataRead).not.toHaveBeenCalled()
  })

  test("deletion unlinks the parent review reference from a held review record without a metadata read", async () => {
    seed([
      session("original", { metadata: { ohpichamber: { reviewSessionID: "review" } }, metadataRevision: "2" }),
      session("review", { metadata: { ohpichamber: { kind: "review", originalSessionID: "original" } }, metadataRevision: "2" }),
    ])
    const metadataRead = spyOn(canonicalClient, "getSessionMetadata")
    spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: "review", deletedSessionIds: ["review"] })
    expect(await deleteSession("review")).toBe(true)
    // The deleted session's own cleanup read is skipped; the parent's CAS
    // patch loop still reads the parent's metadata, which is not this path.
    expect(metadataRead.mock.calls.map((call) => call[0])).not.toContain("review")
    expect(useGlobalSessionsStore.getState().entityById.has("review")).toBe(false)
  })

  test("deletion still reads metadata for a session no store holds", async () => {
    useGlobalSessionsStore.getState().applySnapshot([], [])
    const metadataRead = spyOn(canonicalClient, "getSessionMetadata").mockResolvedValue({ sessionId: "ghost", revision: "0", metadata: null })
    spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: "ghost", deletedSessionIds: ["ghost"] })
    expect(await deleteSession("ghost")).toBe(true)
    expect(metadataRead).toHaveBeenCalledWith("ghost")
  })

  test("keeps shared chat storage while a sibling root references its mapped workspace", async () => {
    seed([session(), session("sibling")])
    spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: "session-a", deletedSessionIds: ["session-a"] })
    expect(await deleteSession("session-a")).toBe(true)
    expect(chatDirectories.deleteChatDirectory).not.toHaveBeenCalled()
  })

  test("removes the last root's chat storage after its cascade is confirmed", async () => {
    seed([session(), session("child", { parentSessionId: "session-a", rootSessionId: "session-a" })])
    spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: "session-a", deletedSessionIds: ["session-a", "child"] })
    expect(await deleteSession("session-a")).toBe(true)
    expect(chatDirectories.deleteChatDirectory).toHaveBeenCalledWith(directory)
  })

  test("an incomplete global cache cannot authorize removing chat storage", async () => {
    seed()
    useGlobalSessionsStore.setState({ hasLoaded: false })
    spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: "session-a", deletedSessionIds: ["session-a"] })
    expect(await deleteSession("session-a")).toBe(true)
    expect(chatDirectories.deleteChatDirectory).not.toHaveBeenCalled()
  })

  test("external deletion rejects obsolete owners and reconciles a current identity", () => {
    const store = seed()
    reconcileExternallyDeletedSession({ runtimeKey: "obsolete", directory, sessionId: "session-a" })
    expect(store.getState().session).toHaveLength(1)
    reconcileExternallyDeletedSession({ runtimeKey: getRuntimeKey(), directory, sessionId: "session-a" })
    expect(store.getState().session).toEqual([])
    expect(useGlobalSessionsStore.getState().entityById.has("session-a")).toBe(false)
  })
})
describe("Host archive transitions over native records", () => {
  test("a failed single archive retains the session and status", async () => {
    const store = seed()
    store.setState({ session_status: { "session-a": "running" } })
    spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }))
    expect(await archiveSession("session-a")).toBe(false)
    expect(store.getState().session).toHaveLength(1)
    expect(store.getState().session_status["session-a"]).toBe("running")
    expect(takeSessionActionFailure(["session-a"])).not.toBeNull()
  })

  test("confirmed archive invalidates status and moves the full canonical record", async () => {
    const store = seed()
    store.setState({
      sessionStatusReady: true, session_status: { "session-a": "running" },
      snapshot: { "session-a": nativeSnapshot() }, message: { "session-a": [nativeMessage()] },
      permission: { "session-a": [nativeApproval()] }, form: { "session-a": [nativeQuestion()] }
    })
    spyOn(globalThis, "fetch").mockResolvedValue(archiveResponse(["session-a"]))
    expect(await archiveSession("session-a")).toBe(true)
    expect(store.getState().session).toEqual([])
    expect(store.getState().session_status["session-a"]).toBeUndefined()
    expect(store.getState().sessionStatusInvalidated?.['session-a']).toBe(true)
    expect(getSessionLiveActivity("session-a")).toBe("unknown")
    expect(store.getState().snapshot["session-a"]).toBeUndefined()
    expect(store.getState().message["session-a"]).toBeUndefined()
    expect(store.getState().permission["session-a"]).toBeUndefined()
    expect(store.getState().form["session-a"]).toBeUndefined()
    expect(useGlobalSessionsStore.getState().archivedSessions.find(item => item.sessionId === "session-a")).toEqual({ ...session(), archivedAt: 123 })
  })

  test("batches held sessions into one request and one directory publication", async () => {
    const store = seed([session(), session("session-b")])
    store.setState({
      sessionStatusReady: true, snapshot: { "session-a": nativeSnapshot(), "session-b": nativeSnapshot("session-b") },
      message: { "session-a": [nativeMessage()], "session-b": [nativeMessage("session-b")] }
    })
    const fetch = spyOn(globalThis, "fetch").mockImplementation(async input => String(input).includes("/auth/url-token")
      ? Response.json({ token: "actions-token", expiresAt: 999 })
      : archiveResponse(["session-a", "session-b"]))
    let publications = 0
    const unsubscribe = store.subscribe(() => { publications += 1 })
    try {
      expect(await archiveSessions(["session-a", "session-b"])).toEqual({ archivedIds: ["session-a", "session-b"], failedIds: [] })
      expect(fetch.mock.calls.filter(([input]) => String(input).includes("/sessions/archive"))).toHaveLength(1)
      expect(publications).toBe(1)
      expect(store.getState().session).toEqual([])
      expect(store.getState().snapshot).toEqual({})
      expect(store.getState().message).toEqual({})
      expect(getSessionLiveActivity("session-a")).toBe("unknown")
      expect(getSessionLiveActivity("session-b")).toBe("unknown")
      expect(useGlobalSessionsStore.getState().archivedSessions.map(item => item.sessionId).sort()).toEqual(["session-a", "session-b"])
    } finally { unsubscribe() }
  })

  test("partial archive failures preserve their native live records", async () => {
    const store = seed([session(), session("session-b")])
    spyOn(globalThis, "fetch").mockResolvedValue(archiveResponse(["session-a"], ["session-b"]))
    expect(await archiveSessions(["session-a", "session-b"])).toEqual({ archivedIds: ["session-a"], failedIds: ["session-b"] })
    expect(store.getState().session).toEqual([session("session-b")])
  })

  test("malformed archive responses never grant successful empty authority", async () => {
    const store = seed()
    spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ archived: [{ title: "missing identity" }], failedIds: [] }))
    expect(await archiveSessions(["session-a"])).toEqual({ archivedIds: [], failedIds: ["session-a"] })
    expect(store.getState().session).toEqual([session()])
  })

  test("an archive response from the previous runtime cannot remove live sessions", async () => {
    const store = seed([session(), session("session-b")])
    const response = deferred<Response>()
    const started = deferred<void>()
    spyOn(globalThis, "fetch").mockImplementation(() => { started.resolve(); return response.promise })
    const pending = archiveSessions(["session-a", "session-b"])
    await started.promise
    changeRuntime()
    response.resolve(archiveResponse(["session-a", "session-b"]))
    expect(await pending).toEqual({ archivedIds: [], failedIds: ["session-a", "session-b"] })
    expect(store.getState().session).toHaveLength(2)
  })
  test("a partial bulk restore commits exactly the sessions the server restored", async () => {
    seed([
      session("root-a", { archivedAt: 3 }),
      session("child-a", { parentSessionId: "root-a", rootSessionId: "root-a", archivedAt: 3 }),
      session("root-b", { archivedAt: 3 }),
    ])
    spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).includes("/auth/url-token")) return Response.json({ token: "actions-token", expiresAt: 999 })
      const request = unarchiveRequestSchema.parse(JSON.parse(String(init?.body)))
      // The batch restores child-a and root-b but fails root-a: the server's
      // per-id outcome is authoritative even when a parent fails.
      return restoreResponse(request.ids.filter((id) => id !== "root-a"), ["root-a"])
    })
    spyOn(canonicalClient, "getSnapshot").mockImplementation(async id => nativeSnapshot(id, []))
    expect(await unarchiveSessions(["root-a", "child-a", "root-b"])).toEqual({ restoredIds: ["child-a", "root-b"], failedIds: ["root-a"] })
    const global = useGlobalSessionsStore.getState()
    expect(global.activeSessions.map((item) => item.sessionId).sort()).toEqual(["child-a", "root-b"])
    expect(global.archivedSessions.map((item) => item.sessionId)).toEqual(["root-a"])
  })

  test("one unarchive batch request serves a multi-root selection", async () => {
    seed([session("root-a", { archivedAt: 3 }), session("root-b", { archivedAt: 3 }), session("root-c", { archivedAt: 3 })])
    const requests: string[][] = []
    spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).includes("/auth/url-token")) return Response.json({ token: "actions-token", expiresAt: 999 })
      const request = unarchiveRequestSchema.parse(JSON.parse(String(init?.body)))
      requests.push(request.ids)
      return restoreResponse(request.ids)
    })
    spyOn(canonicalClient, "getSnapshot").mockImplementation(async id => nativeSnapshot(id, []))
    expect(await unarchiveSessions(["root-a", "root-b", "root-c"])).toEqual({ restoredIds: ["root-a", "root-b", "root-c"], failedIds: [] })
    expect(requests).toEqual([["root-a", "root-b", "root-c"]])
  })


  test("restores a parent and archived descendants but refuses a child by itself", async () => {
    seed([session("root", { archivedAt: 3 }), session("child", { parentSessionId: "root", rootSessionId: "root", archivedAt: 3 })])
    const fetch = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).includes("/auth/url-token")) return Response.json({ token: "actions-token", expiresAt: 999 })
      const request = unarchiveRequestSchema.parse(JSON.parse(String(init?.body)))
      return restoreResponse(request.ids)
    })
    spyOn(canonicalClient, "getSnapshot").mockImplementation(async id => nativeSnapshot(id, []))
    expect(await unarchiveSession("child")).toBe(false)
    expect(fetch.mock.calls.filter(([input]) => String(input).includes("/sessions/unarchive"))).toHaveLength(0)
    expect(await unarchiveSessions(["child", "root"])).toEqual({ restoredIds: ["root", "child"], failedIds: [] })
    expect(useGlobalSessionsStore.getState().activeSessions.map(item => item.sessionId).sort()).toEqual(["child", "root"])
    expect(useGlobalSessionsStore.getState().activeSessions.every(item => item.archivedAt === undefined)).toBe(true)
    expect(useGlobalSessionsStore.getState().archivedSessions).toEqual([])
  })

  test("failed status recovery leaves a committed restore unknown, not failed or idle", async () => {
    const store = seed([session("session-a", { archivedAt: 3 })])
    store.setState({ session: [], sessionStatusReady: true, sessionStatusInvalidated: { "session-a": true } })
    spyOn(globalThis, "fetch").mockResolvedValue(restoreResponse(["session-a"]))
    spyOn(canonicalClient, "getSnapshot").mockRejectedValue(new Error("status unavailable"))
    expect(await unarchiveSession("session-a")).toBe(true)
    expect(useGlobalSessionsStore.getState().activeSessions.some(item => item.sessionId === "session-a")).toBe(true)
    expect(getSessionLiveActivity("session-a")).toBe("unknown")
    expect(takeSessionActionFailure(["session-a"])).toBeNull()
  })

  test("restore recovers native running status rather than trusting an old idle baseline", async () => {
    const store = seed([session("session-a", { archivedAt: 3 })])
    store.setState({ session: [], sessionStatusReady: true, sessionStatusInvalidated: { "session-a": true } })
    const snapshot = nativeSnapshot("session-a", [])
    const run: Run = { runId: "run-live", sessionId: "session-a", status: "running", origin: "host", createdAt: 4 }
    snapshot.session = { ...snapshot.session, runtimeStatus: "running", activeRunId: run.runId }
    snapshot.activeRun = run
    spyOn(globalThis, "fetch").mockResolvedValue(restoreResponse(["session-a"]))
    spyOn(canonicalClient, "getSnapshot").mockResolvedValue(snapshot)
    expect(await unarchiveSession("session-a")).toBe(true)
    expect(store.getState().session_status["session-a"]).toBe("running")
    expect(getSessionLiveActivity("session-a")).toBe("active")
  })

  test("a newer status mutation wins over an in-flight restore snapshot", async () => {
    const store = seed([session("session-a", { archivedAt: 3 })])
    store.setState({ session: [], sessionStatusInvalidated: { "session-a": true } })
    const response = deferred<SessionSnapshot>()
    const started = deferred<void>()
    spyOn(globalThis, "fetch").mockResolvedValue(restoreResponse(["session-a"]))
    spyOn(canonicalClient, "getSnapshot").mockImplementation(() => { started.resolve(); return response.promise })
    const pending = unarchiveSession("session-a")
    await started.promise
    store.setState({ session_status: { "session-a": "awaiting_approval" } })
    response.resolve(nativeSnapshot("session-a", []))
    expect(await pending).toBe(true)
    expect(store.getState().session_status["session-a"]).toBe("awaiting_approval")
  })

  test("a missing restore stamp retains the archived record", async () => {
    seed([session("session-a", { archivedAt: 3 })])
    spyOn(globalThis, "fetch").mockResolvedValue(restoreResponse([], ["session-a"]))
    expect(await unarchiveSession("session-a")).toBe(false)
    expect(useGlobalSessionsStore.getState().archivedSessions.some(item => item.sessionId === "session-a")).toBe(true)
  })

  test("an obsolete restore response cannot restore the native record", async () => {
    const store = seed([session("session-a", { archivedAt: 3 })])
    store.setState({ sessionStatusInvalidated: { "session-a": true } })
    const response = deferred<Response>()
    const started = deferred<void>()
    spyOn(globalThis, "fetch").mockImplementation(() => { started.resolve(); return response.promise })
    const pending = unarchiveSession("session-a")
    await started.promise
    changeRuntime()
    response.resolve(restoreResponse(["session-a"]))
    expect(await pending).toBe(false)
    expect(store.getState().session).toEqual([])
    expect(store.getState().sessionStatusInvalidated?.['session-a']).toBe(true)
  })

  test("a runtime switch during status recovery keeps the already-confirmed restore", async () => {
    seed([session("session-a", { archivedAt: 3 })])
    spyOn(globalThis, "fetch").mockResolvedValue(restoreResponse(["session-a"]))
    spyOn(canonicalClient, "getSnapshot").mockImplementation(async id => { changeRuntime(); return nativeSnapshot(id, []) })
    expect(await unarchiveSessions(["session-a", "session-b"])).toEqual({ restoredIds: ["session-a"], failedIds: ["session-b"] })
  })
})
describe("native selected-branch forks", () => {
  function prepareFork() {
    const source = session()
    const fork = session("fork", { metadata: null, metadataRevision: "0" })
    const store = seed([source])
    spyOn(canonicalClient, "getSnapshot").mockResolvedValue(nativeSnapshot())
    spyOn(canonicalClient, "patchSessionMetadata").mockResolvedValue({ sessionId: fork.sessionId, revision: "1", metadata: {} })
    const create = spyOn(canonicalClient, "forkSession").mockResolvedValue({ session: fork })
    return { store, source, fork, create }
  }

  test("forks the selected native message and opens it in the mapped workspace", async () => {
    const { store, fork } = prepareFork()
    await forkFromMessage("session-a", "message-a")
    expect(store.getState().session.some(item => item.sessionId === fork.sessionId)).toBe(true)
    expect(useSessionUIStore.getState().currentSessionId).toBe(fork.sessionId)
    expect(useSessionUIStore.getState().currentSessionDirectory).toBe(directory)
  })

  test("a failed fork leaves the source and selection unchanged", async () => {
    const { store, source, create } = prepareFork()
    create.mockRejectedValue(new Error("fork failed"))
    await expect(forkAfterMessage("session-a", "message-a")).rejects.toThrow("fork failed")
    expect(store.getState().session).toEqual([source])
    expect(useSessionUIStore.getState().currentSessionId).toBeNull()
  })

  test("a fork returned after a runtime switch is not inserted or selected", async () => {
    const { store, source, fork, create } = prepareFork()
    create.mockImplementation(async () => { changeRuntime(); return { session: fork } })
    expect(await forkAfterMessage("session-a", "message-a")).toBeNull()
    expect(store.getState().session).toEqual([source])
    expect(useSessionUIStore.getState().currentSessionId).toBeNull()
  })

  test("rejects a fork returned in an unrelated workspace", async () => {
    const { store, source, fork, create } = prepareFork()
    create.mockResolvedValue({ session: { ...fork, workspaceId: "other-workspace" } })
    await expect(forkAfterMessage("session-a", "message-a")).rejects.toThrow("source workspace")
    expect(store.getState().session).toEqual([source])
  })

  test("last-completed-turn fork uses native Turn status, not the presence of assistant text", async () => {
    const { create, fork } = prepareFork()
    const completedUser = nativeMessage("session-a", "finished-user", 1)
    const completed = { ...nativeMessage("session-a", "finished", 2, "assistant"), turnId: completedUser.turnId }
    const runningUser = nativeMessage("session-a", "running-user", 3)
    const running = { ...nativeMessage("session-a", "streaming", 4, "assistant"), turnId: runningUser.turnId }
    const snapshot = nativeSnapshot("session-a", [completedUser, completed, runningUser, running])
    snapshot.turns = [
      { turnId: completedUser.turnId, sessionId: "session-a", runId: "run-a", status: "completed", userMessageId: completedUser.messageId, assistantMessageIds: [completed.messageId], startedAt: 1, finishedAt: 2 },
      { turnId: runningUser.turnId, sessionId: "session-a", runId: "run-b", status: "running", userMessageId: runningUser.messageId, assistantMessageIds: [running.messageId], startedAt: 3 },
    ]
    snapshot.session = { ...snapshot.session, runtimeStatus: "running", activeRunId: "run-b" }
    snapshot.activeRun = { sessionId: "session-a", runId: "run-b", status: "running", origin: "host", createdAt: 3 }
    spyOn(canonicalClient, "getSnapshot").mockResolvedValue(snapshot)
    const result = await forkFromLastCompletedTurn("session-a")
    expect(result?.sessionId).toBe(fork.sessionId)
    expect(create).toHaveBeenCalled()
  })

  test("searches earlier native history when the current window has no completed turn", async () => {
    const { create, fork } = prepareFork()
    const current = nativeMessage("session-a", "current-user", 3)
    const snapshot = nativeSnapshot("session-a", [current])
    snapshot.session = { ...snapshot.session, runtimeStatus: "running", activeRunId: "run-b" }
    snapshot.activeRun = { sessionId: "session-a", runId: "run-b", status: "running", origin: "host", createdAt: 3 }
    snapshot.turns = [{ turnId: current.turnId, sessionId: "session-a", runId: "run-b", status: "running", userMessageId: current.messageId, assistantMessageIds: [], startedAt: 3 }]
    snapshot.window.hasEarlier = true
    const user = nativeMessage("session-a", "older-user", 1)
    const completed = { ...nativeMessage("session-a", "older-answer", 2, "assistant"), turnId: user.turnId }
    const page = nativeHistory([user, completed], null, snapshot)
    page.turns = [{ turnId: user.turnId, sessionId: "session-a", runId: "run-a", status: "completed", userMessageId: user.messageId, assistantMessageIds: [completed.messageId], startedAt: 1, finishedAt: 2 }]
    spyOn(canonicalClient, "getSnapshot").mockResolvedValue(snapshot)
    const history = spyOn(canonicalClient, "getHistory").mockResolvedValue(page)
    const result = await forkFromLastCompletedTurn("session-a")
    expect(history).toHaveBeenCalledTimes(1)
    expect(result?.sessionId).toBe(fork.sessionId)
    expect(create).toHaveBeenCalled()
  })

  test("no completed native turn refuses the fork without issuing a command", async () => {
    const { create } = prepareFork()
    spyOn(canonicalClient, "getSnapshot").mockResolvedValue(nativeSnapshot("session-a", []))
    await expect(forkFromLastCompletedTurn("session-a")).rejects.toBeInstanceOf(NothingToForkError)
    expect(create).not.toHaveBeenCalled()
  })
})
