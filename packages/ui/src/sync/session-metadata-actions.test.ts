import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { Session } from "@ohpichamber/agent-contract"
import { SessionMetadataSchema } from "@ohpichamber/agent-contract"
import { CanonicalApiError, canonicalClient } from "@/api/canonicalClient"
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import * as chatDirectories from "@/lib/chatDirectories"
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from "@/stores/globalSessions"
import { useConfigStore } from "@/stores/useConfigStore"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { useSessionPinnedStore } from "@/stores/useSessionPinnedStore"
import { ChildStoreManager } from "./child-store"
import { replaceGlobalSessionStatusById } from "./global-session-status"
import { resetSessionActionFailures } from "./session-action-failures"
import { SessionMessageLoader, setImperativeSessionMessageLoader } from "./session-message-loader"
import { deferred, nativeSnapshot } from "./session-message-loader-test-fixtures"
import { useSessionUIStore } from "./session-ui-store"
import { createSyncActionDeps, installSyncActionDepsForTests, type SyncActionDeps } from "./sync-runtime-registry"
import { clearSessionDeletionTombstonesForTests } from "./session-deletion-tombstones"
import { patchSessionMetadata, setSessionWorkState, updateSessionTitle, setLinkedIssue, addLinkedIssues } from "./session-metadata-actions"
import { resetSendReconciliationForTests, setSendReconciliationTestClock } from "./send-reconciliation"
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
