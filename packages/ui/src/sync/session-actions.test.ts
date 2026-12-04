import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { ApprovalRequest, PromptRequest, Run, Session, SessionDeleteAck, SessionSnapshot, Message, Turn } from "@ohpichamber/agent-contract"
import { CanonicalEventSchema, SessionMetadataSchema } from "@ohpichamber/agent-contract"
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
import { applyDirectoryEvent, installSessionSnapshot } from "./event-reducer"
import { replaceGlobalSessionStatusById } from "./global-session-status"
import { resetSessionActionFailures, takeSessionActionFailure } from "./session-action-failures"
import { SessionMessageLoader, setImperativeSessionMessageLoader } from "./session-message-loader"
import { deferred, nativeApproval, nativeClient, nativeHistory, nativeMessage, nativeQuestion, nativeSnapshot } from "./session-message-loader-test-fixtures"
import { useSessionUIStore } from "./session-ui-store"
import { createSyncActionDeps, installSyncActionDepsForTests, type SyncActionDeps } from "./sync-runtime-registry"
import {
  NothingToForkError, abortCurrentOperation, archiveSession, archiveSessions, cancelForm,
  deleteSession, deleteSessions, dismissOpenFormsForSession, dismissOpenPermissionsForSession,
  dismissPermission, forkAfterMessage, forkFromLastCompletedTurn, forkFromMessage,
  getSessionLastAssistantModel, getSessionLiveActivity, patchSessionMetadata,
  moveSessionToDirectory, reconcileExternallyDeletedSession, refetchSessionMessages, replyToForm, revertToMessage,
  respondToPermission, sendMessage, setSessionWorkState, optimisticSend,
  unarchiveSession, unarchiveSessions, updateSessionTitle, setLinkedIssue, addLinkedIssues, AmbiguousSendAdoptedError,
} from "./session-actions"
import { resetSendReconciliationForTests, sendReconciliationOutcome, setSendReconciliationTestClock } from "./send-reconciliation"
import { setPromptResendTestClock } from "./prompt-resend"
import { isAmbiguousSendFailure } from "./send-failure-classification"
import type { LinkedIssue } from "@/lib/linkedIssues"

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
    await useSessionUIStore.getState().handleSlashUndo("session-a")
    expect(store.getState().message["session-a"]).toEqual([first])
    await useSessionUIStore.getState().handleSlashUndo("session-a")
    expect(store.getState().message["session-a"]).toEqual([])
    await useSessionUIStore.getState().handleSlashRedo("session-a")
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

describe("native delivery and execution controls", () => {
  const request: PromptRequest = {
    input: { text: "Hello", attachments: [{ attachmentId: "attachment-a", name: "notes.txt", mediaType: "text/plain", size: 4, uri: "attachment://attachment-a" }], context: [{ kind: "synthetic", text: "Context" }] },
    options: { providerId: "provider-a", modelId: "model-a", agentId: "agent-a", variant: null, reasoningEffort: null },
  }
  const run: Run = { runId: "run-a", sessionId: "session-a", status: "running", origin: "host", createdAt: 1 }

  test.each(["unavailable", "idle", "missing"] as const)("accepted send requests snapshot recovery only for a cold or missing snapshot (%s)", async status => {
    const store = seed()
    if (status !== "missing") {
      const snapshot = nativeSnapshot()
      snapshot.session.runtimeStatus = status
      store.setState({ snapshot: { "session-a": snapshot } })
    }
    const ensure = mock(() => { })
    testDeps.enqueueSessionMaterialization = null
    testDeps.ensureSessionStream = ensure
    const pending = deferred<{ run: Run }>()
    const create = spyOn(canonicalClient, "createRun").mockImplementation(() => pending.promise)
    const sending = sendMessage({ sessionId: "session-a", directory, request })
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()
    expect(ensure).toHaveBeenCalledTimes(1)
    pending.resolve({ run })
    await sending
    expect(create).toHaveBeenCalledTimes(1)
    expect(ensure).toHaveBeenCalledTimes(status === "idle" ? 1 : 2)
    if (status !== "idle") expect(ensure).toHaveBeenLastCalledWith("session-a", directory, { refreshSnapshot: true })
  })

  test.each(["failure", "runtime-switch"])("an unaccepted or stale cold send does not request recovery (%s)", async outcome => {
    seed()
    const ensure = mock(() => { })
    testDeps.enqueueSessionMaterialization = null
    testDeps.ensureSessionStream = ensure
    spyOn(canonicalClient, "createRun").mockImplementation(async () => { if (outcome === "failure") throw new Error("Refused"); changeRuntime(); return { run } })
    await expect(sendMessage({ sessionId: "session-a", directory, request })).rejects.toThrow()
    expect(ensure).toHaveBeenCalledTimes(1)
  })

  test("submits a native prompt and command identity without inventing transcript records", async () => {
    const store = seed()
    const create = spyOn(canonicalClient, "createRun").mockResolvedValue({ run })
    await sendMessage({ sessionId: "session-a", request, commandId: "command-a" })
    expect(create).toHaveBeenCalledWith("session-a", request, "command-a")
    expect(store.getState().message["session-a"]).toBeUndefined()
  })

  test("publishes the accepted run as control state before any status event", async () => {
    const store = seed()
    spyOn(canonicalClient, "createRun").mockResolvedValue({ run })
    await sendMessage({ sessionId: "session-a", request })
    expect(store.getState().session_status["session-a"]).toBe("running")
    expect(store.getState().session.find((item) => item.sessionId === "session-a")).toMatchObject({ runtimeStatus: "running", activeRunId: run.runId })
    // Control state only: acceptance is not proof of a message.
    expect(store.getState().message["session-a"]).toBeUndefined()
  })

  test("an idle snapshot unchanged since the request accepts the new run ack", async () => {
    const store = seed()
    const idle = nativeSnapshot("session-a", [])
    store.setState({ snapshot: { "session-a": idle } })
    spyOn(canonicalClient, "createRun").mockResolvedValue({ run })
    await sendMessage({ sessionId: "session-a", request })
    expect(store.getState().session_status["session-a"]).toBe("running")
    expect(store.getState().snapshot["session-a"]?.session).toMatchObject({ runtimeStatus: "running", activeRunId: run.runId })
  })

  test("a createRun ack resolved after a released run cannot resurrect stop", async () => {
    const store = seed()
    store.setState({ snapshot: { "session-a": nativeSnapshot("session-a", []) } })
    const ack = deferred<{ run: Run }>()
    const requested = deferred<void>()
    spyOn(canonicalClient, "createRun").mockImplementation(() => { requested.resolve(); return ack.promise })
    const pending = sendMessage({ sessionId: "session-a", request })
    await requested.promise

    // The run is observed terminal while the HTTP acknowledgement is in flight.
    const started = applyDirectoryEvent(store.getState(), CanonicalEventSchema.parse({
      sessionId: "session-a", epoch: "epoch-a", sequence: "5", timestamp: 5, type: "run.started", runId: run.runId, createdAt: 1,
    }))
    store.setState(started.state)
    const completed = applyDirectoryEvent(store.getState(), CanonicalEventSchema.parse({
      sessionId: "session-a", epoch: "epoch-a", sequence: "6", timestamp: 6, type: "run.completed", runId: run.runId, finishedAt: 6,
    }))
    store.setState(completed.state)
    expect(store.getState().session_status["session-a"]).toBe("idle")

    ack.resolve({ run })
    await pending
    expect(store.getState().session_status["session-a"]).toBe("idle")
    expect(store.getState().snapshot["session-a"]?.session.activeRunId).toBeNull()
    expect(store.getState().snapshot["session-a"]?.activeRun).toBeNull()
    expect(store.getState().session.find((item) => item.sessionId === "session-a")).toMatchObject({ runtimeStatus: "idle", activeRunId: null })
  })

  test("routes steer and follow-up through their native acknowledgments", async () => {
    const steer = spyOn(canonicalClient, "steer").mockResolvedValue({ sessionId: "session-a", runId: run.runId, acceptedAt: 2, messageId: "steer-a", queuedAt: 2 })
    const follow = spyOn(canonicalClient, "followUp").mockResolvedValue({ sessionId: "session-a", followUpId: "follow-a", acceptedAt: 2 })
    await sendMessage({ sessionId: "session-a", request, mode: "steer", commandId: "steer-a" })
    await sendMessage({ sessionId: "session-a", request, mode: "follow-up", commandId: "follow-a" })
    expect(steer).toHaveBeenCalledWith("session-a", request, "steer-a")
    expect(follow).toHaveBeenCalledWith("session-a", request, "follow-a")
  })

  test("propagates an ambiguous delivery failure once without retrying or changing history", async () => {
    const store = seed()
    const message = nativeMessage()
    store.setState({ message: { "session-a": [message] } })
    const error = new TypeError("Failed to fetch")
    const create = spyOn(canonicalClient, "createRun").mockRejectedValue(error)
    try {
      await sendMessage({ sessionId: 'session-a', request })
      throw new Error('Expected sendMessage to reject')
    } catch (caught) {
      expect(caught).toBe(error)
    }
    expect(create).toHaveBeenCalledTimes(1)
    expect(store.getState().message["session-a"]).toEqual([message])
  })

  test("rejects an obsolete send before dispatch", async () => {
    const create = spyOn(canonicalClient, "createRun")
    await expect(sendMessage({ sessionId: "session-a", request, runtimeKey: "obsolete" })).rejects.toThrow("runtime changed")
    expect(create).not.toHaveBeenCalled()
  })

  test("rejects a run response addressed to another session", async () => {
    spyOn(canonicalClient, "createRun").mockResolvedValue({ run: { ...run, sessionId: "another" } })
    await expect(sendMessage({ sessionId: "session-a", request })).rejects.toThrow("another session")
  })

  test("aborts the authoritative active run and does nothing for an idle snapshot", async () => {
    const snapshot = nativeSnapshot("session-a", [])
    snapshot.session = { ...snapshot.session, runtimeStatus: "running", activeRunId: run.runId }
    snapshot.activeRun = run
    const read = spyOn(canonicalClient, "getSnapshot").mockResolvedValue(snapshot)
    const abort = spyOn(canonicalClient, "abortSession").mockResolvedValue({ run: { ...run, status: "cancelled", finishedAt: 2 } })
    await abortCurrentOperation("session-a")
    expect(abort).toHaveBeenCalledWith("session-a", run.runId)
    read.mockResolvedValue(nativeSnapshot("session-a", []))
    await abortCurrentOperation("session-a")
    expect(abort).toHaveBeenCalledTimes(1)
  })

  test.each([false, true])("Stop reconciles cached busy state when the authoritative run is already idle (refresh fails=%s)", async fails => {
    const store = seed()
    const live = nativeSnapshot("session-a", [])
    live.session = { ...live.session, runtimeStatus: "running", activeRunId: run.runId }
    live.activeRun = run
    store.setState((state) => ({
      ...state,
      snapshot: { "session-a": live },
      session_status: { "session-a": "running" },
      session: [{ ...state.session[0]!, ...live.session }],
    }))
    const read = spyOn(canonicalClient, "getSnapshot").mockResolvedValue(nativeSnapshot("session-a", []))
    if (fails) read.mockResolvedValueOnce(nativeSnapshot("session-a", [])).mockRejectedValueOnce(new Error("Snapshot refused"))
    const abort = spyOn(canonicalClient, "abortSession")
    if (fails) await expect(abortCurrentOperation("session-a")).rejects.toThrow("Snapshot refused")
    else await abortCurrentOperation("session-a")
    expect(abort).not.toHaveBeenCalled()
    expect(store.getState().session_status["session-a"]).toBe(fails ? "running" : "idle")
    expect(store.getState().snapshot["session-a"]?.session.activeRunId).toBe(fails ? run.runId : null)
  })

  test("cancels authoritative compaction without requiring an active run", async () => {
    const store = seed()
    const live = nativeSnapshot("session-a", [])
    live.compacting = { method: "handed-off", startedAt: 1 }
    spyOn(canonicalClient, "getSnapshot").mockResolvedValue(live)
    const compactionAbort = spyOn(canonicalClient, "abortCompaction").mockResolvedValue({ type: "compact.abort", aborted: true })
    await abortCurrentOperation("session-a")
    expect(compactionAbort).toHaveBeenCalledWith("session-a")
    expect(store.getState().snapshot["session-a"]?.activeRun).toBeUndefined()
  })

  test("publishes the run abort acknowledgement as terminal control state", async () => {
    const store = seed()
    const live = nativeSnapshot("session-a", [])
    live.session = { ...live.session, runtimeStatus: "running", activeRunId: run.runId }
    live.activeRun = run
    live.compacting = { method: "soft-compacted", startedAt: 1 }
    store.setState({
      snapshot: { "session-a": live },
      session_status: { "session-a": "running" },
      session: [{ ...store.getState().session[0]!, runtimeStatus: "running", activeRunId: run.runId }],
    })
    spyOn(canonicalClient, "getSnapshot").mockResolvedValue(live)
    spyOn(canonicalClient, "abortSession").mockResolvedValue({ run: { ...run, status: "cancelled", finishedAt: 2 } })
    await abortCurrentOperation("session-a")
    expect(store.getState().session_status["session-a"]).toBe("idle")
    expect(store.getState().snapshot["session-a"]?.session.activeRunId).toBeNull()
    expect(store.getState().snapshot["session-a"]?.activeRun).toBeNull()
    expect(store.getState().session[0]).toMatchObject({ runtimeStatus: "idle", activeRunId: null })
  })

  test("failed history recovery preserves cached messages; successful empty authority replaces them", async () => {
    const store = seed()
    const cached = nativeMessage()
    store.setState({ message: { "session-a": [cached] } })
    const read = spyOn(canonicalClient, "getSnapshot").mockRejectedValue(new Error("offline"))
    await expect(refetchSessionMessages("session-a")).rejects.toThrow("offline")
    expect(store.getState().message["session-a"]).toEqual([cached])
    read.mockResolvedValue(nativeSnapshot("session-a", []))
    await refetchSessionMessages("session-a")
    expect(store.getState().message["session-a"]).toEqual([])
  })

  test("action refresh uses the real loader and preserves visible history on native read failure", async () => {
    const store = seed()
    const cached = nativeMessage()
    store.setState({ message: { "session-a": [cached] } })
    let fail = true
    const client = nativeClient({
      getSnapshot: async id => {
        if (fail) throw new Error("loader offline")
        return nativeSnapshot(id, [])
      }
    })
    loader = new SessionMessageLoader(manager, { client, runtimeKey: getRuntimeKey() })
    setImperativeSessionMessageLoader(loader)
    await expect(refetchSessionMessages("session-a")).rejects.toThrow("loader offline")
    expect(store.getState().message["session-a"]).toEqual([cached])
    fail = false
    await refetchSessionMessages("session-a")
    expect(store.getState().message["session-a"]).toEqual([])
  })

  test("confirmed deletion invalidates the real loader's resolved transcript coverage", async () => {
    seed()
    const target = { directory, sessionId: "session-a" }
    loader = new SessionMessageLoader(manager, { client: nativeClient(), runtimeKey: getRuntimeKey() })
    setImperativeSessionMessageLoader(loader)
    await loader.ensure(target)
    const generation = loader.getSnapshot(target).generation
    expect(loader.getSnapshot(target).resolved).toBe(true)
    spyOn(canonicalClient, "deleteSession").mockResolvedValue({ sessionId: "session-a", deletedSessionIds: ["session-a"] })
    expect(await deleteSession("session-a")).toBe(true)
    expect(loader.getSnapshot(target).generation).toBe(generation + 1)
    expect(loader.getSnapshot(target).resolved).toBe(false)
  })

  test("reads assistant provider and model from inline native message records", () => {
    const store = seed()
    store.setState({ message: { "session-a": [{ ...nativeMessage("session-a", "assistant", 2, "assistant"), providerId: "provider-a", modelId: "model-a" }, nativeMessage("session-a", "user", 3)] } })
    expect(getSessionLastAssistantModel("session-a")).toEqual({ providerID: "provider-a", modelID: "model-a" })
  })
})

describe("native approval and question CAS", () => {
  const approval: ApprovalRequest = { ...nativeApproval(), policyTarget: { toolName: "bash", pattern: "pwd" } }
  const question = nativeQuestion()
  const identity = { version: approval.version, epoch: approval.epoch, workerGeneration: approval.workerGeneration }

  function requests() {
    const store = seed()
    store.setState({ permission: { "session-a": [approval] }, form: { "session-a": [question] } })
    return store
  }

  test("approval once, always and reject carry the pending CAS identity and clear confirmed cards", async () => {
    const store = requests()
    const reply = spyOn(canonicalClient, "respondApproval").mockImplementation(async (_sessionId, _approvalId, response) => ({
      ...approval, status: response.decision === "reject" ? "rejected" : "approved", version: "2", resolvedAt: 2,
      resolution: response.decision === "always-allow"
        ? { decision: "always-allow", policy: { policyId: "policy-a", revision: "1", persistence: "committed", scope: "session" } }
        : { decision: response.decision === "reject" ? "reject" : "approve" },
    }))
    for (const [response, decision] of [["once", "approve"], ["always", "always-allow"], ["reject", "reject"]] as const) {
      store.setState({ permission: { "session-a": [approval] } })
      await respondToPermission("session-a", approval.approvalId, response)
      const expected = response === "always"
        ? { ...identity, decision, policyScope: "session" }
        : { ...identity, decision }
      expect(reply).toHaveBeenLastCalledWith("session-a", approval.approvalId, expected)
      expect(store.getState().permission["session-a"]).toBeUndefined()
    }
  })

  test("question answers and cancellation carry the native CAS identity", async () => {
    const store = requests()
    const answer = { choice: "yes", count: 2 }
    const reply = spyOn(canonicalClient, "respondQuestion").mockResolvedValue({ ...question, status: "answered", version: "2", response: answer, answeredAt: 2, resolvedAt: 2 })
    await replyToForm("session-a", question.questionId, answer)
    expect(reply).toHaveBeenLastCalledWith("session-a", question.questionId, { ...identity, action: "answer", response: answer })
    expect(store.getState().form["session-a"]).toBeUndefined()
    store.setState({ form: { "session-a": [question] } })
    reply.mockResolvedValue({ ...question, status: "cancelled", version: "2", resolvedAt: 2 })
    await cancelForm("session-a", question.questionId)
    expect(reply).toHaveBeenLastCalledWith("session-a", question.questionId, { ...identity, action: "cancel" })
    expect(store.getState().form["session-a"]).toBeUndefined()
  })

  test("missing local cards are read from the native pending-set snapshot", async () => {
    seed()
    const snapshot = nativeSnapshot()
    snapshot.approvals = [approval]
    snapshot.questions = [question]
    const read = spyOn(canonicalClient, "getSnapshot").mockResolvedValue(snapshot)
    const approve = spyOn(canonicalClient, "respondApproval").mockResolvedValue({ ...approval, status: "approved", version: "2", resolvedAt: 2, resolution: { decision: "approve" } })
    const answer = spyOn(canonicalClient, "respondQuestion").mockResolvedValue({ ...question, status: "answered", version: "2", response: { choice: "yes" }, answeredAt: 2, resolvedAt: 2 })
    await respondToPermission("session-a", approval.approvalId, "once")
    await replyToForm("session-a", question.questionId, { choice: "yes" })
    expect(read).toHaveBeenCalledTimes(2)
    expect(approve).toHaveBeenCalledWith("session-a", approval.approvalId, { ...identity, decision: "approve" })
    expect(answer).toHaveBeenCalledWith("session-a", question.questionId, { ...identity, action: "answer", response: { choice: "yes" } })
  })

  test("transient reply failure preserves both pending cards", async () => {
    const store = requests()
    spyOn(canonicalClient, "respondApproval").mockRejectedValue(new Error("offline"))
    spyOn(canonicalClient, "respondQuestion").mockRejectedValue(new Error("offline"))
    await expect(dismissPermission("session-a", approval.approvalId)).rejects.toThrow("offline")
    await expect(cancelForm("session-a", question.questionId)).rejects.toThrow("offline")
    expect(store.getState().permission["session-a"]).toEqual([approval])
    expect(store.getState().form["session-a"]).toEqual([question])
  })

  test("canonical terminal-request errors clear stale cards and request tail recovery", async () => {
    const store = requests()
    const message = nativeMessage()
    store.setState({ message: { "session-a": [message] } })
    const materialize = mock(() => { })
    testDeps.enqueueSessionMaterialization = materialize
    testDeps.ensureSessionStream = null
    spyOn(canonicalClient, "respondApproval").mockRejectedValue(problem("APPROVAL_NOT_FOUND"))
    spyOn(canonicalClient, "respondQuestion").mockRejectedValue(problem("QUESTION_EXPIRED"))
    await expect(dismissPermission("session-a", approval.approvalId)).rejects.toBeInstanceOf(CanonicalApiError)
    await expect(cancelForm("session-a", question.questionId)).rejects.toBeInstanceOf(CanonicalApiError)
    expect(store.getState().permission["session-a"]).toBeUndefined()
    expect(store.getState().form["session-a"]).toBeUndefined()
    expect(materialize).toHaveBeenCalledTimes(2)
    expect(materialize).toHaveBeenCalledWith(directory, "session-a", message.messageId)
  })

  test("subtree dismissal removes duplicate pending cards immediately and sends once per identity", async () => {
    const child = session("child", { parentSessionId: "session-a", rootSessionId: "session-a" })
    const store = seed([session(), child, session("unrelated")])
    const childApproval = { ...nativeApproval("child"), approvalId: "approval-child" }
    const childQuestion = { ...nativeQuestion("child"), questionId: "question-child" }
    const unrelatedApproval = nativeApproval("unrelated")
    const unrelatedQuestion = nativeQuestion("unrelated")
    store.setState({ permission: { "session-a": [approval], child: [childApproval], unrelated: [unrelatedApproval] }, form: { "session-a": [question], child: [childQuestion], unrelated: [unrelatedQuestion] } })
    const duplicate = manager.ensureChild("/another-index", { bootstrap: false })
    duplicate.setState({ session: [session(), child], permission: { "session-a": [approval], child: [childApproval] }, form: { "session-a": [question], child: [childQuestion] } })
    const gate = deferred<void>()
    const approve = spyOn(canonicalClient, "respondApproval").mockImplementation(async (sessionId, approvalId) => {
      await gate.promise
      return { ...nativeApproval(sessionId), approvalId, status: "rejected", version: "2", resolvedAt: 2, resolution: { decision: "reject" } }
    })
    const answer = spyOn(canonicalClient, "respondQuestion").mockImplementation(async (sessionId, questionId) => {
      await gate.promise
      return { ...nativeQuestion(sessionId), questionId, status: "cancelled", version: "2", resolvedAt: 2 }
    })
    const approving = dismissOpenPermissionsForSession("session-a")
    const answering = dismissOpenFormsForSession("session-a")
    expect(store.getState().permission["session-a"]).toBeUndefined()
    expect(store.getState().form.child).toBeUndefined()
    expect(duplicate.getState().permission.child).toBeUndefined()
    expect(approve).toHaveBeenCalledTimes(2)
    expect(answer).toHaveBeenCalledTimes(2)
    gate.resolve()
    expect(await approving).toBe(true)
    expect(await answering).toBe(true)
    expect(store.getState().permission.unrelated).toEqual([unrelatedApproval])
    expect(store.getState().form.unrelated).toEqual([unrelatedQuestion])
  })

  for (const kind of ["approval", "question"] as const) {
    test(`${kind} dismissal restores an unresolved card only when snapshot recovery also fails`, async () => {
      const store = requests()
      spyOn(canonicalClient, "getSnapshot").mockRejectedValue(new Error("snapshot offline"))
      spyOn(canonicalClient, "respondApproval").mockRejectedValue(new Error("reply offline"))
      spyOn(canonicalClient, "respondQuestion").mockRejectedValue(new Error("reply offline"))
      const pending = kind === "approval" ? dismissOpenPermissionsForSession("session-a") : dismissOpenFormsForSession("session-a")
      expect(kind === "approval" ? store.getState().permission["session-a"] : store.getState().form["session-a"]).toBeUndefined()
      expect(await pending).toBe(true)
      expect(kind === "approval" ? store.getState().permission["session-a"] : store.getState().form["session-a"]).toEqual([kind === "approval" ? approval : question])
    })

    test(`${kind} dismissal accepts an authoritative empty pending set instead of restoring stale cards`, async () => {
      const store = requests()
      spyOn(canonicalClient, "getSnapshot").mockResolvedValue(nativeSnapshot("session-a", []))
      spyOn(canonicalClient, "respondApproval").mockRejectedValue(new Error("reply offline"))
      spyOn(canonicalClient, "respondQuestion").mockRejectedValue(new Error("reply offline"))
      expect(await (kind === "approval" ? dismissOpenPermissionsForSession("session-a") : dismissOpenFormsForSession("session-a"))).toBe(true)
      expect(kind === "approval" ? store.getState().permission["session-a"] : store.getState().form["session-a"]).toEqual([])
    })

    test(`${kind} dismissal never restores a card after the session epoch changes`, async () => {
      const store = requests()
      const failed = async () => { store.setState({ session: [session("session-a", { epoch: "new-epoch" })] }); throw new Error("offline") }
      spyOn(canonicalClient, "respondApproval").mockImplementation(failed)
      spyOn(canonicalClient, "respondQuestion").mockImplementation(failed)
      spyOn(canonicalClient, "getSnapshot").mockRejectedValue(new Error("snapshot offline"))
      expect(await (kind === "approval" ? dismissOpenPermissionsForSession("session-a") : dismissOpenFormsForSession("session-a"))).toBe(true)
      expect(kind === "approval" ? store.getState().permission["session-a"] : store.getState().form["session-a"]).toBeUndefined()
    })

    test(`${kind} dismissal never restores a card after a confirmed session deletion`, async () => {
      const store = requests()
      const failed = async () => { store.setState({ sessionDeletedRevision: { "session-a": 2 } }); throw new Error("offline") }
      spyOn(canonicalClient, "respondApproval").mockImplementation(failed)
      spyOn(canonicalClient, "respondQuestion").mockImplementation(failed)
      spyOn(canonicalClient, "getSnapshot").mockRejectedValue(new Error("snapshot offline"))
      expect(await (kind === "approval" ? dismissOpenPermissionsForSession("session-a") : dismissOpenFormsForSession("session-a"))).toBe(true)
      expect(kind === "approval" ? store.getState().permission["session-a"] : store.getState().form["session-a"]).toBeUndefined()
    })
  }

  test("a pending reply resolved after runtime replacement leaves current cards unchanged", async () => {
    const store = requests()
    const response = deferred<ApprovalRequest>()
    const started = deferred<void>()
    spyOn(canonicalClient, "respondApproval").mockImplementation(() => { started.resolve(); return response.promise })
    const pending = respondToPermission("session-a", approval.approvalId, "once")
    await started.promise
    changeRuntime()
    response.resolve({ ...approval, status: "approved", version: "2", resolvedAt: 2, resolution: { decision: "approve" } })
    await expect(pending).rejects.toThrow("runtime changed")
    expect(store.getState().permission["session-a"]).toEqual([approval])
  })

  test("no pending subtree work returns false without remote replies", async () => {
    seed()
    const approve = spyOn(canonicalClient, "respondApproval")
    const answer = spyOn(canonicalClient, "respondQuestion")
    expect(await dismissOpenPermissionsForSession("session-a")).toBe(false)
    expect(await dismissOpenFormsForSession("session-a")).toBe(false)
    expect(approve).not.toHaveBeenCalled()
    expect(answer).not.toHaveBeenCalled()
  })
})

describe("native metadata publication", () => {
  test("title updates go through OMP and publish the returned title", async () => {
    const store = seed()
    const rename = spyOn(canonicalClient, "renameSession").mockResolvedValue({ ...session(), title: "Renamed" })
    await updateSessionTitle("session-a", "Renamed")
    expect(rename).toHaveBeenCalledWith("session-a", "workspace-a", "Renamed")
    expect(store.getState().session[0].title).toBe("Renamed")
    expect(useGlobalSessionsStore.getState().entityById.get("session-a")?.title).toBe("Renamed")
  })

  test("native metadata patches preserve siblings and encode removals as merge-patch null", async () => {
    const original = session("session-a", { title: "Before", metadata: { notes: "remove", ohpichamber: { work: { state: "open" }, linked_issues: [] } } })
    const store = seed([original])
    spyOn(canonicalClient, "getSessionMetadata").mockResolvedValue({ sessionId: "session-a", revision: "1", metadata: original.metadata })
    const write = spyOn(canonicalClient, "patchSessionMetadata").mockResolvedValue({ sessionId: "session-a", revision: "2", metadata: { ohpichamber: { work: { state: "done" }, linked_issues: [] } } })
    await patchSessionMetadata("session-a", directory, metadata => {
      const next = SessionMetadataSchema.parse(metadata)
      delete next.notes
      return { ...next, ohpichamber: { ...next.ohpichamber, work: { state: "done" } } }
    })
    expect(write).toHaveBeenCalledWith("session-a", { expectedRevision: "1", changes: { notes: null, ohpichamber: { work: { state: "done" } } } })
    expect(store.getState().session[0].title).toBe("Before")
  })

  test("work state writes use the native metadata contract", async () => {
    seed()
    const write = spyOn(canonicalClient, "patchSessionMetadata").mockResolvedValue({ sessionId: "session-a", revision: "2", metadata: { ohpichamber: { work: { state: "open" } } } })
    await setSessionWorkState("session-a", directory, "open")
    expect(write).toHaveBeenCalledWith("session-a", { expectedRevision: "0", changes: { ohpichamber: { work: { state: "open", openedAt: expect.any(Number), openedBy: "user" } } } })
  })

  test("metadata conflicts re-read the Host and preserve a concurrent edit", async () => {
    seed()
    spyOn(canonicalClient, "getSessionMetadata")
      .mockResolvedValueOnce({ sessionId: "session-a", revision: "1", metadata: { notes: "before" } })
      .mockResolvedValueOnce({ sessionId: "session-a", revision: "2", metadata: { notes: "before", folder: "concurrent" } })
    const conflict = new CanonicalApiError({ type: "urn:ohpichamber:problem:METADATA_CONFLICT", title: "Conflict", status: 409, detail: "Metadata changed", code: "METADATA_CONFLICT", retryable: true })
    const write = spyOn(canonicalClient, "patchSessionMetadata")
      .mockRejectedValueOnce(conflict)
      .mockResolvedValueOnce({ sessionId: "session-a", revision: "3", metadata: { notes: "after", folder: "concurrent" } })
    const result = await patchSessionMetadata("session-a", directory, metadata => ({ ...metadata, notes: "after" }))
    expect(write.mock.calls.map(([, patch]) => patch)).toEqual([
      { expectedRevision: "1", changes: { notes: "after" } },
      { expectedRevision: "2", changes: { notes: "after" } },
    ])
    expect(result.metadata).toEqual({ notes: "after", folder: "concurrent" })
  })

  test("metadata retries stop after repeated conflicts and never retry a failed read", async () => {
    seed()
    const read = spyOn(canonicalClient, "getSessionMetadata").mockResolvedValue({ sessionId: "session-a", revision: "0", metadata: null })
    const conflict = new CanonicalApiError({ type: "urn:ohpichamber:problem:METADATA_CONFLICT", title: "Conflict", status: 409, detail: "Metadata changed", code: "METADATA_CONFLICT", retryable: true })
    const write = spyOn(canonicalClient, "patchSessionMetadata").mockRejectedValue(conflict)
    await expect(patchSessionMetadata("session-a", directory, () => ({ notes: "after" }))).rejects.toEqual(conflict)
    expect(write).toHaveBeenCalledTimes(3)
    write.mockClear()
    read.mockRejectedValue(new Error("Host unavailable"))
    await expect(patchSessionMetadata("session-a", directory, () => ({}))).rejects.toThrow("Host unavailable")
    expect(write).not.toHaveBeenCalled()
  })

  test("metadata conflict retries cannot cross a runtime switch", async () => {
    seed()
    const read = spyOn(canonicalClient, "getSessionMetadata").mockResolvedValue({ sessionId: "session-a", revision: "0", metadata: null })
    const write = spyOn(canonicalClient, "patchSessionMetadata").mockImplementation(async () => {
      changeRuntime()
      throw new CanonicalApiError({ type: "urn:ohpichamber:problem:METADATA_CONFLICT", title: "Conflict", status: 409, detail: "Metadata changed", code: "METADATA_CONFLICT", retryable: true })
    })
    await expect(patchSessionMetadata("session-a", directory, () => ({}))).rejects.toThrow("runtime changed")
    expect(read).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledTimes(1)
  })

  test("a stale metadata read never writes to the replacement runtime", async () => {
    seed()
    spyOn(canonicalClient, "getSessionMetadata").mockImplementation(async sessionId => { changeRuntime(); return { sessionId, revision: "0", metadata: null } })
    const write = spyOn(canonicalClient, "patchSessionMetadata")
    expect(await setSessionWorkState("session-a", directory, "open")).toBeNull()
    expect(write).not.toHaveBeenCalled()
  })

  test("metadata patch does not write after an A-B-A switch during its Host read", async () => {
    const store = seed()
    const pending = deferred<{ sessionId: string; revision: string; metadata: null }>()
    spyOn(canonicalClient, "getSessionMetadata").mockImplementation(() => pending.promise)
    const write = spyOn(canonicalClient, "patchSessionMetadata")
    const operation = patchSessionMetadata("session-a", directory, metadata => ({ ...metadata, title: "stale" }))
    changeRuntime()
    switchRuntimeEndpoint({ apiBaseUrl: "https://actions.test", runtimeKey: "actions" })
    pending.resolve({ sessionId: "session-a", revision: "1", metadata: null })
    await expect(operation).rejects.toThrow("runtime changed")
    expect(write).not.toHaveBeenCalled()
    expect(store.getState().session[0].title).toBe("Before")
  })

  test("an obsolete title response cannot overwrite live state", async () => {
    const store = seed()
    spyOn(canonicalClient, "renameSession").mockImplementation(async () => {
      changeRuntime()
      return { ...session(), title: "Old runtime" }
    })
    await expect(updateSessionTitle("session-a", "Old runtime")).rejects.toThrow("runtime changed")
    expect(store.getState().session[0].title).toBe("Before")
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

describe("review-flow optimistic send", () => {
  type StreamedEventPayload =
    | { type: "run.started"; runId: string; createdAt: number }
    | { type: "turn.started"; turnId: string; runId: string; userMessageId: string }
    | { type: "message.created"; messageId: string; turnId: string; role: "user" | "assistant" | "system" }
    | { type: "part.started"; messageId: string; part: { type: "text"; partId: string; content: string } }
    | { type: "part.completed"; part: { type: "text"; partId: string; content: string } }

  function canonicalUserMessage(sessionId: string, messageId: string, content: string, createdAt = 10): Message {
    return {
      messageId, sessionId, turnId: `turn-${messageId}`, role: "user", createdAt,
      parts: [{ type: "text", partId: `part-${messageId}`, content }],
    }
  }

  function reviewRun(runId = "run-review"): Run {
    return { runId, sessionId: "session-a", status: "running", origin: "host", createdAt: 2 }
  }

  function runTurn(run: Run, userMessage: Message): Turn {
    return {
      turnId: userMessage.turnId, sessionId: userMessage.sessionId, runId: run.runId, status: "running",
      userMessageId: userMessage.messageId, assistantMessageIds: [], startedAt: userMessage.createdAt,
    }
  }

  function snapshotWithRun(run: Run, userMessage: Message): SessionSnapshot {
    const snapshot = nativeSnapshot("session-a", [userMessage])
    snapshot.turns = [runTurn(run, userMessage)]
    snapshot.session = { ...snapshot.session, runtimeStatus: "running", activeRunId: run.runId }
    snapshot.activeRun = run
    return snapshot
  }

  function useOptimisticLoader(getSnapshot: () => Promise<SessionSnapshot>): void {
    const optimisticLoader = new SessionMessageLoader(manager, { runtimeKey: "actions", client: nativeClient({ getSnapshot }) })
    loader = optimisticLoader
    setImperativeSessionMessageLoader(optimisticLoader)
    testDeps.optimisticAdd = (input) => optimisticLoader.optimisticAdd({ ...input, directory: input.directory || directory })
    testDeps.optimisticRemove = (input) => optimisticLoader.optimisticRemove({ ...input, directory: input.directory || directory })
    testDeps.optimisticConfirm = (input) => optimisticLoader.optimisticConfirm({ ...input, directory: input.directory || directory })
  }

  test("inserts its pending user message before transport settles and removes only that record on a definite failure", async () => {
    const existing = canonicalUserMessage("session-a", "existing", "Earlier prompt", 1)
    const store = seed()
    store.setState({ message: { "session-a": [existing] } })
    useOptimisticLoader(async () => nativeSnapshot("session-a", [existing]))

    let pendingId = ""
    let duringSend: Message[] = []
    await expect(optimisticSend({
      sessionId: "session-a",
      directory,
      content: "Review feedback",
      onMessageID: (messageId) => { pendingId = messageId },
      send: async () => {
        duringSend = store.getState().message["session-a"] ?? []
        throw new Error("rejected")
      },
    })).rejects.toThrow("rejected")

    const pending = duringSend.filter((message) => message.messageId === pendingId)
    expect(pending).toHaveLength(1)
    expect(pending[0]?.role).toBe("user")
    expect(pending[0]?.parts).toEqual([{ type: "text", partId: expect.any(String), content: "Review feedback" }])
    expect(store.getState().message["session-a"]).toEqual([existing])
  })

  test("reconciles an accepted send with the canonical history read without duplicating it", async () => {
    const run = reviewRun()
    const canonical = canonicalUserMessage("session-a", "canonical-user", "Review feedback", 20)
    const store = seed()
    let snapshot = nativeSnapshot("session-a", [])
    useOptimisticLoader(async () => snapshot)

    await optimisticSend({
      sessionId: "session-a",
      directory,
      content: "Review feedback",
      send: async () => {
        snapshot = snapshotWithRun(run, canonical)
        return run
      },
    })

    expect(store.getState().message["session-a"]).toEqual([canonical])
  })

  test("keeps an accepted pending record until the canonical turn arrives, then removes it without duplication", async () => {
    const run = reviewRun()
    const store = seed()
    let snapshot = nativeSnapshot("session-a", [])
    useOptimisticLoader(async () => snapshot)

    await optimisticSend({
      sessionId: "session-a",
      directory,
      content: "Review feedback",
      send: async () => run,
    })

    const pending = store.getState().message["session-a"] ?? []
    expect(pending).toHaveLength(1)
    expect(pending[0]?.role).toBe("user")

    const canonical = canonicalUserMessage("session-a", "canonical-user", "Review feedback", 20)
    snapshot = snapshotWithRun(run, canonical)
    store.setState((state) => ({
      message: { ...state.message, "session-a": [...(state.message["session-a"] ?? []), canonical] },
      snapshot: { ...state.snapshot, "session-a": snapshot },
    }))
    expect(store.getState().message["session-a"]).toEqual([canonical])
  })

  test("does not mistake an earlier identical user message for this send's canonical record", async () => {
    const run = reviewRun()
    const existing = canonicalUserMessage("session-a", "existing", "Review feedback", 1)
    const canonical = canonicalUserMessage("session-a", "canonical-user", "Review feedback", 20)
    const store = seed()
    store.setState({ message: { "session-a": [existing] } })
    let snapshot = nativeSnapshot("session-a", [existing])
    useOptimisticLoader(async () => snapshot)

    await optimisticSend({
      sessionId: "session-a",
      directory,
      content: "Review feedback",
      send: async () => run,
    })

    const accepted = store.getState().message["session-a"] ?? []
    expect(accepted).toHaveLength(2)
    expect(accepted[0]).toEqual(existing)

    snapshot = snapshotWithRun(run, canonical)
    store.setState((state) => ({
      message: { ...state.message, "session-a": [...(state.message["session-a"] ?? []), canonical] },
      snapshot: { ...state.snapshot, "session-a": snapshot },
    }))
    expect(store.getState().message["session-a"]).toEqual([existing, canonical])
  })
  test("normal send path renders user message before createRun resolves and reconciles once accepted", async () => {
    const store = seed()
    let duringSend: Message[] = []
    const createRunDeferred = Promise.withResolvers<{ run: Run }>()
    spyOn(canonicalClient, "createRun").mockImplementation(async () => {
      duringSend = store.getState().message["session-a"] ?? []
      return createRunDeferred.promise
    })

    const run: Run = { runId: "run-normal", sessionId: "session-a", status: "running", origin: "host", createdAt: 1 }
    const promptRequest: PromptRequest = {
      input: { text: "Optimistic user prompt", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }

    useOptimisticLoader(async () => nativeSnapshot("session-a", []))

    const streamAttached: string[] = []
    testDeps.enqueueSessionMaterialization = null
    testDeps.ensureSessionStream = (sessionId) => {
      streamAttached.push(sessionId)
    }

    const sendPromise = sendMessage({
      sessionId: "session-a",
      directory,
      request: promptRequest,
      optimistic: true,
    })
    await Promise.resolve()

    expect(streamAttached).toEqual(["session-a"])
    expect(duringSend).toHaveLength(1)
    expect(duringSend[0]?.role).toBe("user")
    expect(duringSend[0]?.parts).toEqual([{ type: "text", partId: expect.any(String), content: "Optimistic user prompt" }])

    createRunDeferred.resolve({ run })
    const acceptedRun = await sendPromise
    expect(acceptedRun).toEqual(run)

    expect(store.getState().message["session-a"]).toHaveLength(1)

    const canonical = canonicalUserMessage("session-a", "canonical-normal-user", "Optimistic user prompt", 10)
    const snapshot = snapshotWithRun(run, canonical)
    store.setState((state) => ({
      message: { ...state.message, "session-a": [...(state.message["session-a"] ?? []), canonical] },
      snapshot: { ...state.snapshot, "session-a": snapshot },
    }))

    expect(store.getState().message["session-a"]).toEqual([canonical])
  })

  test("failed normal send removes optimistic message and records send failure", async () => {
    const store = seed()
    let duringSend: Message[] = []
    spyOn(canonicalClient, "createRun").mockImplementation(async () => {
      duringSend = store.getState().message["session-a"] ?? []
      throw new Error("createRun network failure")
    })

    const promptRequest: PromptRequest = {
      input: { text: "Will fail", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }

    useOptimisticLoader(async () => nativeSnapshot("session-a", []))

    await expect(sendMessage({
      sessionId: "session-a",
      directory,
      request: promptRequest,
      optimistic: true,
    })).rejects.toThrow("createRun network failure")

    expect(duringSend).toHaveLength(1)
    expect(store.getState().message["session-a"]).toEqual([])
  })

  test("ambiguous loss keeps the echo pending and an accepted receipt reconciles it without a duplicate", async () => {
    const store = seed()
    const error = new TypeError("Failed to fetch")
    spyOn(canonicalClient, "createRun").mockRejectedValue(error)
    const promptRequest: PromptRequest = {
      input: { text: "Interrupted prompt", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }
    useOptimisticLoader(async () => nativeSnapshot("session-a", []))

    const receiptQuery = spyOn(canonicalClient, "getPromptReceipt").mockImplementation(async (queriedSession, queriedCorrelation) => ({
      status: "accepted",
      receipt: {
        outcome: "accepted", correlationId: queriedCorrelation, sessionId: queriedSession, operation: "send",
        runId: "run-interrupted", acceptedAt: 10, expiresAt: 10 + 24 * 60 * 60 * 1000,
      },
    }))

    await expect(sendMessage({
      sessionId: "session-a",
      directory,
      request: promptRequest,
      optimistic: true,
    })).rejects.toBeInstanceOf(AmbiguousSendAdoptedError)

    // The echo is still pending — nothing removed it, nothing restored.
    const pending = store.getState().message["session-a"] ?? []
    expect(pending).toHaveLength(1)
    expect(pending[0]?.role).toBe("user")

    // The reconciliation loop polled the receipt with the send's correlation id
    // and reconciled through the accepted run, exactly like an acknowledged send.
    const echoId = pending[0]!.messageId
    const outcome = sendReconciliationOutcome("session-a", echoId)
    expect(outcome).not.toBeNull()
    const resolution = await outcome!
    expect(resolution.outcome).toBe("accepted")
    expect(receiptQuery).toHaveBeenCalled()
    const [, queriedCorrelation] = receiptQuery.mock.calls[0] ?? []
    expect(queriedCorrelation).toBe(pending[0]?.messageId)
    expect(pending[0]?.messageId).toMatch(/^[0-9a-f-]{36}$/)

    // The canonical turn arrives through the stream/snapshot path: the echo
    // drops and the user message appears exactly once.
    const interruptedRun: Run = { runId: "run-interrupted", sessionId: "session-a", status: "running", origin: "host", createdAt: 1 }
    const canonical = canonicalUserMessage("session-a", "canonical-interrupted-user", "Interrupted prompt", 10)
    const snapshot = snapshotWithRun(interruptedRun, canonical)
    store.setState((state) => ({
      message: { ...state.message, "session-a": [...(state.message["session-a"] ?? []), canonical] },
      snapshot: { ...state.snapshot, "session-a": snapshot },
    }))
    expect(store.getState().message["session-a"]).toEqual([canonical])
  })

  test("a rejected receipt removes the pending echo through the receipt path", async () => {
    const store = seed()
    spyOn(canonicalClient, "createRun").mockRejectedValue(new TypeError("Failed to fetch"))
    const promptRequest: PromptRequest = {
      input: { text: "Refused prompt", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }
    useOptimisticLoader(async () => nativeSnapshot("session-a", []))
    const receiptQuery = spyOn(canonicalClient, "getPromptReceipt").mockImplementation(async (queriedSession, queriedCorrelation) => ({
      status: "rejected",
      receipt: {
        outcome: "rejected", correlationId: queriedCorrelation, sessionId: queriedSession, operation: "send",
        code: "RUN_ACTIVE", detail: "A run is already active in this session",
        rejectedAt: 10, expiresAt: 10 + 24 * 60 * 60 * 1000,
      },
    }))

    await expect(sendMessage({
      sessionId: "session-a",
      directory,
      request: promptRequest,
      optimistic: true,
    })).rejects.toBeInstanceOf(AmbiguousSendAdoptedError)

    // The first receipt poll precedes any backoff, so the loop may already
    // have settled: the echo id comes from the query itself, not the echo.
    const resolution = await sendReconciliationOutcome("session-a", receiptQuery.mock.calls[0]?.[1] ?? "")!
    expect(resolution.outcome).toBe("rejected")
    expect(store.getState().message["session-a"] ?? []).toEqual([])
  })

  test("an unknown receipt leaves the echo pending and nothing is restored or removed", async () => {
    const store = seed()
    spyOn(canonicalClient, "createRun").mockRejectedValue(new TypeError("Failed to fetch"))
    const promptRequest: PromptRequest = {
      input: { text: "Maybe accepted prompt", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }
    useOptimisticLoader(async () => nativeSnapshot("session-a", []))
    spyOn(canonicalClient, "getPromptReceipt").mockImplementation(async (queriedSession, queriedCorrelation) => ({
      status: "unknown", correlationId: queriedCorrelation, sessionId: queriedSession,
    }))

    await expect(sendMessage({
      sessionId: "session-a",
      directory,
      request: promptRequest,
      optimistic: true,
    })).rejects.toBeInstanceOf(AmbiguousSendAdoptedError)

    // Several poll cycles pass: the echo is still there and nothing restored.
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve()
    expect(store.getState().message["session-a"]).toHaveLength(1)
  })

  test("a definite refusal removes the echo and never queries the receipt", async () => {
    const store = seed()
    spyOn(canonicalClient, "createRun").mockRejectedValue(new CanonicalApiError({
      type: "urn:ohpichamber:problem:RUN_ACTIVE", title: "Run active", status: 409,
      detail: "A run is already active in this session", code: "RUN_ACTIVE", retryable: false,
    }))
    const promptRequest: PromptRequest = {
      input: { text: "Definite refusal", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }
    useOptimisticLoader(async () => nativeSnapshot("session-a", []))
    const receiptQuery = spyOn(canonicalClient, "getPromptReceipt")

    await expect(sendMessage({
      sessionId: "session-a",
      directory,
      request: promptRequest,
      optimistic: true,
    })).rejects.toBeInstanceOf(CanonicalApiError)

    expect(store.getState().message["session-a"]).toEqual([])
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()
    expect(receiptQuery).not.toHaveBeenCalled()
  })

  test("mints a UUIDv4 correlation id passed as the idempotency key for every send mode", async () => {
    seed()
    const mintRun: Run = { runId: "run-minted", sessionId: "session-a", status: "running", origin: "host", createdAt: 1 }
    const create = spyOn(canonicalClient, "createRun").mockResolvedValue({ run: mintRun })
    const steer = spyOn(canonicalClient, "steer").mockImplementation(async (_sessionId, _request, correlationId) => ({ sessionId: "session-a", runId: mintRun.runId, acceptedAt: 2, messageId: correlationId ?? "steer-msg-minted", queuedAt: 2 }))
    const follow = spyOn(canonicalClient, "followUp").mockResolvedValue({ sessionId: "session-a", followUpId: "follow-a", acceptedAt: 2 })
    const promptRequest: PromptRequest = {
      input: { text: "Keyed prompt", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

    await sendMessage({ sessionId: "session-a", directory, request: promptRequest })
    await sendMessage({ sessionId: "session-a", request: promptRequest, mode: "steer" })
    await sendMessage({ sessionId: "session-a", request: promptRequest, mode: "follow-up" })

    const createKey = create.mock.calls[0]?.[2]
    const steerKey = steer.mock.calls[0]?.[2]
    const followKey = follow.mock.calls[0]?.[2]
    expect(createKey).toMatch(uuid)
    expect(steerKey).toMatch(uuid)
    expect(followKey).toMatch(uuid)
    // Each logical send owns a fresh key.
    expect(new Set([createKey, steerKey, followKey]).size).toBe(3)
  })

  test("a verified 409 COMMAND_IN_FLIGHT refusal is adopted: echo stays, receipt polled, nothing removed", async () => {
    const store = seed()
    spyOn(canonicalClient, "createRun").mockRejectedValue(new CanonicalApiError({
      type: "urn:ohpichamber:problem:COMMAND_IN_FLIGHT", title: "Command in flight", status: 409,
      detail: "Command acceptance is uncertain; it will not be dispatched again", code: "COMMAND_IN_FLIGHT", retryable: false,
    }))
    const promptRequest: PromptRequest = {
      input: { text: "Uncertain prompt", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }
    useOptimisticLoader(async () => nativeSnapshot("session-a", []))
    const receiptQuery = spyOn(canonicalClient, "getPromptReceipt").mockImplementation(async (queriedSession, queriedCorrelation) => ({
      status: "unknown", correlationId: queriedCorrelation, sessionId: queriedSession,
    }))

    await expect(sendMessage({
      sessionId: "session-a",
      directory,
      request: promptRequest,
      optimistic: true,
    })).rejects.toBeInstanceOf(AmbiguousSendAdoptedError)

    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()
    expect(receiptQuery).toHaveBeenCalled()
    expect(store.getState().message["session-a"]).toHaveLength(1)
  })

  test("an ambiguous steer failure is adopted without echo or draft restore and polls its receipt", async () => {
    seed()
    const steer = spyOn(canonicalClient, "steer").mockRejectedValue(new TypeError("Failed to fetch"))
    const promptRequest: PromptRequest = {
      input: { text: "Steer input", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }
    const receiptQuery = spyOn(canonicalClient, "getPromptReceipt").mockImplementation(async (queriedSession, queriedCorrelation) => ({
      status: "accepted",
      receipt: {
        outcome: "accepted", correlationId: queriedCorrelation, sessionId: queriedSession, operation: "steer",
        runId: "run-active", acceptedAt: 10, expiresAt: 10 + 24 * 60 * 60 * 1000,
      },
    }))

    let caught: unknown
    await sendMessage({ sessionId: "session-a", directory, request: promptRequest, mode: "steer" }).catch((error) => { caught = error })
    if (!(caught instanceof AmbiguousSendAdoptedError)) throw new Error("expected an adopted ambiguous send")
    expect(caught.sessionId).toBe("session-a")
    const correlationId = caught.correlationId!
    expect(steer.mock.calls[0]?.[2]).toBe(correlationId)
    const resolution = await sendReconciliationOutcome("session-a", correlationId)!
    expect(resolution.outcome).toBe("accepted")
    expect(receiptQuery).toHaveBeenCalled()
  })

  test("a rejected steer receipt surfaces through the reconciliation outcome without touching the transcript", async () => {
    const store = seed()
    const existing = canonicalUserMessage("session-a", "existing", "Earlier prompt", 1)
    store.setState({ message: { "session-a": [existing] } })
    spyOn(canonicalClient, "followUp").mockRejectedValue(new TypeError("Failed to fetch"))
    const promptRequest: PromptRequest = {
      input: { text: "Follow-up input", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }
    spyOn(canonicalClient, "getPromptReceipt").mockImplementation(async (queriedSession, queriedCorrelation) => ({
      status: "rejected",
      receipt: {
        outcome: "rejected", correlationId: queriedCorrelation, sessionId: queriedSession, operation: "followUp",
        code: "RUN_NOT_FOUND", detail: "The session has no active run",
        rejectedAt: 10, expiresAt: 10 + 24 * 60 * 60 * 1000,
      },
    }))

    let caught: unknown
    await sendMessage({ sessionId: "session-a", directory, request: promptRequest, mode: "follow-up" }).catch((error) => { caught = error })
    if (!(caught instanceof AmbiguousSendAdoptedError)) throw new Error("expected an adopted ambiguous send")
    const correlationId = caught.correlationId!
    const resolution = await sendReconciliationOutcome("session-a", correlationId)!
    expect(resolution.outcome).toBe("rejected")
    expect(resolution.receipt?.outcome).toBe("rejected")
    expect(store.getState().message["session-a"]).toEqual([existing])
  })

  test("a definite steer refusal propagates without any receipt query", async () => {
    seed()
    spyOn(canonicalClient, "steer").mockRejectedValue(new CanonicalApiError({
      type: "urn:ohpichamber:problem:RUN_NOT_FOUND", title: "No active run", status: 404,
      detail: "The session has no active run", code: "RUN_NOT_FOUND", retryable: false,
    }))
    const promptRequest: PromptRequest = {
      input: { text: "Steer input", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }
    const receiptQuery = spyOn(canonicalClient, "getPromptReceipt")

    await expect(sendMessage({ sessionId: "session-a", directory, request: promptRequest, mode: "steer" })).rejects.toBeInstanceOf(CanonicalApiError)
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()
    expect(receiptQuery).not.toHaveBeenCalled()
  })

  test("reconciles a first send whose host-origin turn names a random user message id once the canonical message streams in", async () => {
    seed()
    const run: Run = { runId: "run-host-origin", sessionId: "session-a", status: "running", origin: "host", createdAt: 1 }
    spyOn(canonicalClient, "createRun").mockResolvedValue({ run })
    const promptRequest: PromptRequest = {
      input: { text: "Host-origin first prompt", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }
    const initialSnapshot = nativeSnapshot("session-a", [])
    useOptimisticLoader(async () => initialSnapshot)

    const store = manager.ensureChild(directory, { bootstrap: false })
    store.setState((state) => installSessionSnapshot(state, initialSnapshot))

    await sendMessage({ sessionId: "session-a", directory, request: promptRequest, optimistic: true })
    const pendingEcho = store.getState().message["session-a"] ?? []
    expect(pendingEcho).toHaveLength(1)
    const echo = pendingEcho[0]!
    expect(echo.role).toBe("user")

    const turnId = globalThis.crypto.randomUUID()
    const turnAllocatedUserMessageId = globalThis.crypto.randomUUID()
    const canonicalMessageId = globalThis.crypto.randomUUID()
    expect(turnAllocatedUserMessageId).not.toBe(canonicalMessageId)
    expect(turnAllocatedUserMessageId).not.toBe(echo.messageId)
    expect(canonicalMessageId).not.toBe(echo.messageId)
    const partId = globalThis.crypto.randomUUID()
    const streamEvent = (sequence: number, event: StreamedEventPayload) => {
      const applied = applyDirectoryEvent(store.getState(), CanonicalEventSchema.parse({
        sessionId: "session-a", epoch: "epoch-a", sequence: String(sequence), timestamp: 10 + sequence, ...event,
      }))
      expect(applied.kind).toBe("applied")
      store.setState(applied.state)
    }

    streamEvent(5, { type: "run.started", runId: run.runId, createdAt: 15 })
    expect(store.getState().message["session-a"]).toEqual([echo])

    streamEvent(6, { type: "turn.started", turnId, runId: run.runId, userMessageId: turnAllocatedUserMessageId })
    streamEvent(7, { type: "message.created", messageId: canonicalMessageId, turnId, role: "user" })
    expect(store.getState().message["session-a"]).toEqual([echo, expect.objectContaining({ messageId: canonicalMessageId })])

    streamEvent(8, { type: "part.started", messageId: canonicalMessageId, part: { type: "text", partId, content: "Host-origin first prompt" } })
    streamEvent(9, { type: "part.completed", part: { type: "text", partId, content: "Host-origin first prompt" } })

    const messages = store.getState().message["session-a"] ?? []
    expect(messages).toHaveLength(1)
    expect(messages[0]?.messageId).toBe(canonicalMessageId)
    expect(messages[0]?.parts).toEqual([{ type: "text", partId, content: "Host-origin first prompt" }])
  })

  test("keeps the echo of a host-origin send until the canonical user message carries the sent text", async () => {
    seed()
    const run: Run = { runId: "run-host-origin-empty", sessionId: "session-a", status: "running", origin: "host", createdAt: 1 }
    spyOn(canonicalClient, "createRun").mockResolvedValue({ run })
    const promptRequest: PromptRequest = {
      input: { text: "Prompt still materializing", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }
    const initialSnapshot = nativeSnapshot("session-a", [])
    useOptimisticLoader(async () => initialSnapshot)

    const store = manager.ensureChild(directory, { bootstrap: false })
    store.setState((state) => installSessionSnapshot(state, initialSnapshot))

    await sendMessage({ sessionId: "session-a", directory, request: promptRequest, optimistic: true })
    const echo = (store.getState().message["session-a"] ?? [])[0]!
    expect(echo.role).toBe("user")

    const turnId = globalThis.crypto.randomUUID()
    const canonicalMessageId = globalThis.crypto.randomUUID()
    const streamEvent = (sequence: number, event: StreamedEventPayload) => {
      const applied = applyDirectoryEvent(store.getState(), CanonicalEventSchema.parse({
        sessionId: "session-a", epoch: "epoch-a", sequence: String(sequence), timestamp: 10 + sequence, ...event,
      }))
      store.setState(applied.state)
    }

    streamEvent(5, { type: "run.started", runId: run.runId, createdAt: 15 })
    streamEvent(6, { type: "turn.started", turnId, runId: run.runId, userMessageId: globalThis.crypto.randomUUID() })
    streamEvent(7, { type: "message.created", messageId: canonicalMessageId, turnId, role: "user" })

    const messages = store.getState().message["session-a"] ?? []
    expect(messages.map((message) => message.messageId)).toEqual([echo.messageId, canonicalMessageId])
  })

  test("never removes an echo its run's turn promotes by the send's own correlation id", async () => {
    seed()
    const run: Run = { runId: "run-steer-promoted", sessionId: "session-a", status: "running", origin: "host", createdAt: 1 }
    spyOn(canonicalClient, "createRun").mockResolvedValue({ run })
    const promptRequest: PromptRequest = {
      input: { text: "Promoted prompt echo", attachments: [], context: [] },
      options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
    }
    const initialSnapshot = nativeSnapshot("session-a", [])
    useOptimisticLoader(async () => initialSnapshot)

    const store = manager.ensureChild(directory, { bootstrap: false })
    store.setState((state) => installSessionSnapshot(state, initialSnapshot))

    await sendMessage({ sessionId: "session-a", directory, request: promptRequest, optimistic: true })
    const echo = (store.getState().message["session-a"] ?? [])[0]!
    expect(echo.role).toBe("user")

    const turnId = globalThis.crypto.randomUUID()
    const streamEvent = (sequence: number, event: StreamedEventPayload) => {
      const applied = applyDirectoryEvent(store.getState(), CanonicalEventSchema.parse({
        sessionId: "session-a", epoch: "epoch-a", sequence: String(sequence), timestamp: 10 + sequence, ...event,
      }))
      expect(applied.kind).toBe("applied")
      store.setState(applied.state)
    }

    streamEvent(5, { type: "run.started", runId: run.runId, createdAt: 15 })
    streamEvent(6, { type: "turn.started", turnId, runId: run.runId, userMessageId: echo.messageId })
    streamEvent(7, { type: "message.created", messageId: echo.messageId, turnId, role: "user" })
    const partId = globalThis.crypto.randomUUID()
    streamEvent(8, { type: "part.started", messageId: echo.messageId, part: { type: "text", partId, content: "Promoted prompt echo" } })
    streamEvent(9, { type: "part.completed", part: { type: "text", partId, content: "Promoted prompt echo" } })

    const messages = store.getState().message["session-a"] ?? []
    expect(messages).toHaveLength(1)
    expect(messages[0]?.messageId).toBe(echo.messageId)
    expect(messages[0]?.parts).toEqual([
      { type: "text", partId: echo.parts[0]!.partId, content: "Promoted prompt echo" },
      { type: "text", partId, content: "Promoted prompt echo" },
    ])
  })
})

describe("linking items through the server", () => {
  const issue: LinkedIssue = {
    id: "owner/repo#12",
    number: 12,
    title: "Rail badge count",
    url: "https://github.com/owner/repo/issues/12",
    kind: "issue",
    author: "someone",
    linkedAt: 1,
  }
  const guestEntry: LinkedIssue = {
    id: "guest:linear:ENG-1",
    providerId: "linear",
    identifier: "ENG-1",
    title: "Spec",
    url: "https://linear.app/ohpichamber/issue/ENG-1",
    kind: "guest",
    thread: "issue",
    linkedAt: 2,
  }

  test("sends the operation to the links route and mirrors the answer into the stores", async () => {
    const store = seed()
    // The metadata is what the server answered, not a list the client computed
    // from its own read.
    const metadata = { ohpichamber: { linked_issues: [issue, guestEntry] } }
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ metadata }))

    const updated = await setLinkedIssue("session-a", directory, guestEntry, true)

    const calls = fetch.mock.calls.filter(([input]) => String(input).includes("/sessions/session-a/links"))
    expect(calls).toHaveLength(1)
    expect(JSON.parse(String(calls[0][1]?.body))).toEqual({ entries: [guestEntry], linked: true })
    expect(updated.metadata).toEqual(metadata)
    expect(useGlobalSessionsStore.getState().entityById.get("session-a")?.metadata).toEqual(metadata)
    expect(store.getState().session[0]?.metadata).toEqual(metadata)
  })

  test("adds every item of a batch in one request", async () => {
    seed()
    const metadata = { ohpichamber: { linked_issues: [issue, guestEntry] } }
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ metadata }))

    await addLinkedIssues("session-a", directory, [issue, guestEntry])

    const calls = fetch.mock.calls.filter(([input]) => String(input).includes("/sessions/session-a/links"))
    expect(calls).toHaveLength(1)
    expect(JSON.parse(String(calls[0][1]?.body))).toEqual({ entries: [issue, guestEntry], linked: true })
  })

  test("serializes Linear in its documented stored form alongside neutral tracker links", async () => {
    seed()
    const linear: LinkedIssue = { id: "linear:ENG-3", kind: "tracker", provider: "linear", identifier: "ENG-3", title: "Spec", url: "https://linear.app/x/issue/ENG-3", linkedAt: 3 }
    const tracker: LinkedIssue = { id: "jira:OPS-4", kind: "tracker", provider: "jira", identifier: "OPS-4", title: "Outage", url: "https://jira.example/browse/OPS-4", linkedAt: 4 }
    const storedLinear = { ...linear, kind: "linear" }
    const metadata = { ohpichamber: { linked_issues: [issue, storedLinear, tracker] } }
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ metadata }))

    const updated = await addLinkedIssues("session-a", directory, [issue, linear, tracker])

    const calls = fetch.mock.calls.filter(([input]) => String(input).includes("/sessions/session-a/links"))
    expect(JSON.parse(String(calls[0][1]?.body))).toEqual({ entries: [issue, storedLinear, tracker], linked: true })
    expect(updated.metadata).toEqual(metadata)
  })

  test("rejects when the server cannot serve the route, like the callers' catch expects", async () => {
    seed()
    spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }))

    await expect(setLinkedIssue("session-a", directory, issue, true))
      .rejects.toThrow("session link update failed")
  })

  test("treats a malformed answer as unavailable instead of as a success", async () => {
    seed()
    spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ nope: true }))

    await expect(setLinkedIssue("session-a", directory, issue, true))
      .rejects.toThrow("session link update failed")
  })
})

describe("prompt resend recovery from brief network drops", () => {
  const request: PromptRequest = {
    input: { text: "Hello", attachments: [], context: [] },
    options: { providerId: "provider-a", modelId: "model-a", agentId: "agent-a", variant: null, reasoningEffort: null },
  }
  const run: Run = { runId: "run-a", sessionId: "session-a", status: "running", origin: "host", createdAt: 1 }
  const unreachable = () => new CanonicalApiError({
    type: "urn:ohpichamber:problem:AGENT_UNREACHABLE",
    title: "Agent Service unavailable", status: 503,
    detail: "The Agent Service is not ready, so the command never reached the agent runtime.",
    code: "AGENT_UNREACHABLE", retryable: true,
  })
  const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve() }

  let virtualNow = 0
  let sleepQueue: Array<{ ms: number; release: () => void }> = []
  const flushResend = async () => { for (let turn = 0; turn < 80; turn += 1) await Promise.resolve() }
  const advanceSleeps = async (rounds = 20) => {
    for (let round = 0; round < rounds; round += 1) {
      await flushResend()
      const pending = sleepQueue.splice(0)
      if (pending.length === 0) return
      for (const sleep of pending) sleep.release()
    }
    await flushResend()
  }
  beforeEach(() => {
    virtualNow = 0
    sleepQueue = []
    setPromptResendTestClock({
      sleep: (ms) => new Promise((resolve) => {
        sleepQueue.push({ ms, release: () => { virtualNow += ms; resolve() } })
      }),
      now: () => virtualNow,
    })
  })
  afterEach(() => {
    for (const sleep of sleepQueue.splice(0)) sleep.release()
    setPromptResendTestClock(null)
  })

  test("resends a prompt the Host proves it never received, with the same command identity", async () => {
    seed()
    const ids: Array<string | undefined> = []
    spyOn(canonicalClient, "createRun")
      .mockRejectedValueOnce(unreachable())
      .mockImplementation(async (_sessionId, _request, commandId) => { ids.push(commandId); return { run } })
    const sendPromise = sendMessage({ sessionId: "session-a", directory, request, commandId: "command-a" })
    await advanceSleeps()
    const result = await sendPromise
    expect(result?.runId).toBe("run-a")
    expect(ids).toEqual(["command-a"])
  })

  test("a lost response is never resent: one attempt, then ambiguous adoption", async () => {
    seed()
    const create = spyOn(canonicalClient, "createRun").mockRejectedValue(new TypeError("Failed to fetch"))
    const [outcome] = await Promise.allSettled([sendMessage({ sessionId: "session-a", directory, request })])
    expect(outcome.status).toBe("rejected")
    expect(create).toHaveBeenCalledTimes(1)
  })

  test("a resend whose response is lost ends the resends with that unknown outcome", async () => {
    seed()
    // Adoption needs the optimistic echo the composer path carries; a bare
    // transport failure on a non-optimistic send propagates without retry or
    // reconciliation either way.
    const optimisticLoader = new SessionMessageLoader(manager, { runtimeKey: "actions", client: nativeClient() })
    loader = optimisticLoader
    setImperativeSessionMessageLoader(optimisticLoader)
    testDeps.optimisticAdd = (input) => optimisticLoader.optimisticAdd({ ...input, directory: input.directory || directory })
    testDeps.optimisticRemove = (input) => optimisticLoader.optimisticRemove({ ...input, directory: input.directory || directory })
    testDeps.optimisticConfirm = (input) => optimisticLoader.optimisticConfirm({ ...input, directory: input.directory || directory })
    const create = spyOn(canonicalClient, "createRun")
      .mockRejectedValueOnce(unreachable())
      .mockRejectedValue(new TypeError("Failed to fetch"))
    const sending = Promise.allSettled([sendMessage({ sessionId: "session-a", directory, request, optimistic: true })])
    await advanceSleeps()
    const [outcome] = await sending
    expect(outcome.status).toBe("rejected")
    expect(create).toHaveBeenCalledTimes(2)
    if (outcome.status === "rejected") {
      expect(outcome.reason).toBeInstanceOf(AmbiguousSendAdoptedError)
    }
  })

  test("a definite refusal on a resend ends the resends with that refusal", async () => {
    seed()
    const refusal = new CanonicalApiError({
      type: "urn:ohpichamber:problem:SESSION_NOT_FOUND", title: "Unavailable", status: 404,
      detail: "No longer available", code: "SESSION_NOT_FOUND", retryable: false,
    })
    const create = spyOn(canonicalClient, "createRun")
      .mockRejectedValueOnce(unreachable())
      .mockRejectedValue(refusal)
    const sending = Promise.allSettled([sendMessage({ sessionId: "session-a", directory, request })])
    await advanceSleeps()
    const [outcome] = await sending
    expect(outcome.status === "rejected" && outcome.reason).toBe(refusal)
    expect(create).toHaveBeenCalledTimes(2)
  })

  test("after the resend budget the send fails as not delivered instead of reconciling", async () => {
    seed()
    const create = spyOn(canonicalClient, "createRun").mockRejectedValue(unreachable())
    const sending = Promise.allSettled([sendMessage({ sessionId: "session-a", directory, request })])
    await advanceSleeps()
    const [outcome] = await sending
    expect(outcome.status).toBe("rejected")
    // The original plus at most four resends, then a definite undelivered failure.
    expect(create.mock.calls.length).toBeLessThanOrEqual(5)
    expect(create.mock.calls.length).toBeGreaterThan(1)
    if (outcome.status === "rejected") {
      expect(outcome.reason).not.toBeInstanceOf(AmbiguousSendAdoptedError)
      expect(isAmbiguousSendFailure(outcome.reason)).toBe(false)
    }
  }, 20000)

  test("steer resends with the same command identity and admits once the service recovers", async () => {
    seed()
    const ids: Array<string | undefined> = []
    spyOn(canonicalClient, "steer")
      .mockRejectedValueOnce(unreachable())
      .mockImplementation(async (_sessionId, _request, commandId) => { ids.push(commandId); return { sessionId: "session-a", runId: "run-a", acceptedAt: 2, messageId: commandId ?? "steer-a", queuedAt: 2 } })
    const sending = sendMessage({ sessionId: "session-a", directory, request, mode: "steer", commandId: "steer-a" })
    await advanceSleeps()
    await sending
    expect(ids).toEqual(["steer-a"])
  })

  test("Stop while a resend waits keeps the prompt from going out", async () => {
    seed()
    const create = spyOn(canonicalClient, "createRun").mockRejectedValue(unreachable())
    const sending = Promise.allSettled([sendMessage({ sessionId: "session-a", directory, request })])
    await flushResend()
    expect(create.mock.calls.length).toBe(1)
    // The user stops the session while the first resend is on its backoff timer.
    const idle = nativeSnapshot("session-a", [])
    spyOn(canonicalClient, "getSnapshot").mockResolvedValue(idle)
    await abortCurrentOperation("session-a")
    await advanceSleeps()
    const [outcome] = await sending
    expect(outcome.status).toBe("rejected")
    expect(create.mock.calls.length).toBe(1)
  })

  test("a runtime switch during the resend window stops the resends with the switch error", async () => {
    seed()
    const create = spyOn(canonicalClient, "createRun").mockRejectedValue(unreachable())
    const sending = Promise.allSettled([sendMessage({ sessionId: "session-a", directory, request })])
    await flushResend()
    expect(create.mock.calls.length).toBe(1)
    changeRuntime()
    await advanceSleeps()
    const [outcome] = await sending
    expect(outcome.status).toBe("rejected")
    if (outcome.status === "rejected") expect(String(outcome.reason)).toContain("runtime changed")
    expect(create.mock.calls.length).toBe(1)
  })

  test("a later send to the same session waits for the earlier resend, a send to another does not", async () => {
    seed([session("session-a"), session("session-b")])
    const first = deferred<{ run: Run }>()
    let firstCalls = 0
    const create = spyOn(canonicalClient, "createRun").mockImplementation(async (sessionId) => {
      if (sessionId === "session-a") {
        firstCalls += 1
        if (firstCalls === 1) throw unreachable()
        return first.promise
      }
      return { run: { ...run, runId: "run-b", sessionId } }
    })
    const sendingFirst = sendMessage({ sessionId: "session-a", directory, request })
    await flushResend()
    expect(firstCalls).toBe(1)
    // The same-session send queues behind the first; the other-session send does not.
    const sendingSecond = sendMessage({ sessionId: "session-a", directory, request })
    const sendingOther = sendMessage({ sessionId: "session-b", directory, request })
    await settle()
    expect((await sendingOther)?.runId).toBe("run-b")
    await advanceSleeps()
    expect(firstCalls).toBe(2)
    first.resolve({ run })
    await sendingFirst
    await sendingSecond
    const sessions = create.mock.calls.map(call => call[0])
    expect(sessions.filter(id => id === "session-a").length).toBeGreaterThanOrEqual(3)
  }, 15000)
})
