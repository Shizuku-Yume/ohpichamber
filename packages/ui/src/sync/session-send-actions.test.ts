import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { PromptRequest, Run, Session, SessionSnapshot, Message, Turn } from "@ohpichamber/agent-contract"
import { CanonicalEventSchema } from "@ohpichamber/agent-contract"
import { CanonicalApiError, canonicalClient } from "@/api/canonicalClient"
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import * as chatDirectories from "@/lib/chatDirectories"
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from "@/stores/globalSessions"
import { useConfigStore } from "@/stores/useConfigStore"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { useSessionPinnedStore } from "@/stores/useSessionPinnedStore"
import { ChildStoreManager } from "./child-store"
import { applyDirectoryEvent, installSessionSnapshot } from "./event-reducer"
import { replaceGlobalSessionStatusById } from "./global-session-status"
import { resetSessionActionFailures } from "./session-action-failures"
import { SessionMessageLoader, setImperativeSessionMessageLoader } from "./session-message-loader"
import { deferred, nativeClient, nativeMessage, nativeSnapshot } from "./session-message-loader-test-fixtures"
import { useSessionUIStore } from "./session-ui-store"
import { createSyncActionDeps, installSyncActionDepsForTests, type SyncActionDeps } from "./sync-runtime-registry"
import { deleteSession, refetchSessionMessages } from "./session-lifecycle"
import { abortCurrentOperation, sendMessage, optimisticSend, AmbiguousSendAdoptedError } from "./session-send-actions"
import { resetSendReconciliationForTests, sendReconciliationOutcome, setSendReconciliationTestClock } from "./send-reconciliation"
import { setPromptResendTestClock } from "./prompt-resend"
import { isAmbiguousSendFailure } from "./send-failure-classification"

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
    // Keep the text on screen while only the canonical header has arrived.
    expect(store.getState().message["session-a"]?.[0]?.parts).toEqual(echo.parts)
    expect(store.getState().snapshot["session-a"].messages[0]?.parts).toEqual([])
    const partId = globalThis.crypto.randomUUID()
    streamEvent(8, { type: "part.started", messageId: echo.messageId, part: { type: "text", partId, content: "Promoted prompt echo" } })
    streamEvent(9, { type: "part.completed", part: { type: "text", partId, content: "Promoted prompt echo" } })

    const messages = store.getState().message["session-a"] ?? []
    expect(messages).toHaveLength(1)
    expect(messages[0]?.messageId).toBe(echo.messageId)
    expect(messages[0]?.parts).toEqual([{ type: "text", partId, content: "Promoted prompt echo" }])
    expect(messages[0]).toBe(store.getState().snapshot["session-a"].messages[0])
    expect(store.getState().partOwner["session-a"]).toEqual({ [partId]: echo.messageId })
    loader!.optimisticRemove({ directory, sessionId: "session-a", messageId: echo.messageId })
    expect(store.getState().message["session-a"]).toEqual(messages)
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
