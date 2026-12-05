import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import type { Message, PromptRequest, Run, SessionSnapshot } from "@ohpichamber/agent-contract"
import { CanonicalEventSchema } from "@ohpichamber/agent-contract"
import { canonicalClient } from "@/api/canonicalClient"
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from "@/stores/globalSessions"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { useSessionUIStore } from "./session-ui-store"
import { ChildStoreManager } from "./child-store"
import { applyDirectoryEvent } from "./event-reducer"
import { useConfigStore } from "@/stores/useConfigStore"
import { nativeClient, nativeSnapshot } from "./session-message-loader-test-fixtures"
import { SessionMessageLoader, setImperativeSessionMessageLoader } from "./session-message-loader"
import { createSyncActionDeps, installSyncActionDepsForTests, type SyncActionDeps } from "./sync-runtime-registry"
import { restoreQueuedSteers, resetRestoredSteerWatchesForTests } from "./session-steer-waits"
import { sendMessage } from "./session-send-actions"
import { resetSendReconciliationForTests, setSendReconciliationTestClock } from "./send-reconciliation"
import { clearSteerWait, registerSteerWait, setSteerWaitClockForTests, steerWaitsForSession, useSteerWaitStore } from "./steer-wait-store"

const originalRuntime = getRuntimeKey()
const originalBase = getRuntimeApiBaseUrl()
const directory = "/native/steer-wait"
let manager: ChildStoreManager
let loader: SessionMessageLoader | null

let testDeps: SyncActionDeps
let releaseActionDeps: (() => void) | null
const promptRequest: PromptRequest = {
    input: { text: "Steer this way", attachments: [], context: [] },
    options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null },
}

const run: Run = { runId: "run-steer", sessionId: "session-a", status: "running", origin: "host", createdAt: 1 }

function seed() {
    const snapshot = nativeSnapshot("session-a", [])
    registerWorkspaceDirectory(snapshot.session.workspaceId, directory)
    const store = manager.ensureChild(directory, { bootstrap: false })
    const runningSession = {
        ...snapshot.session,
        metadata: {}, metadataRevision: "1", archiveRevision: "0",
        runtimeStatus: "running" as const, activeRunId: run.runId,
    }
    const runningSnapshot = { ...snapshot, session: runningSession, activeRun: run }
    store.setState({ session: [runningSession], snapshot: { "session-a": runningSnapshot } })
    useGlobalSessionsStore.getState().upsertSession(runningSession)
    return store
}

function useOptimisticLoader(): void {
    const optimisticLoader = new SessionMessageLoader(manager, {
        runtimeKey: getRuntimeKey(),
        client: nativeClient({ getSnapshot: async () => nativeSnapshot("session-a", []) }),
    })
    loader = optimisticLoader
    setImperativeSessionMessageLoader(optimisticLoader)
    testDeps.optimisticAdd = (input) => optimisticLoader.optimisticAdd({ ...input, directory: input.directory || directory })
    testDeps.optimisticRemove = (input) => optimisticLoader.optimisticRemove({ ...input, directory: input.directory || directory })
    testDeps.optimisticConfirm = (input) => optimisticLoader.optimisticConfirm({ ...input, directory: input.directory || directory })
}

function steerTurn(messageId: string) {
    return {
        turnId: `turn-${messageId}`, sessionId: "session-a", runId: run.runId, status: "running" as const,
        userMessageId: messageId, assistantMessageIds: [], startedAt: 10,
    }
}

beforeEach(() => {
    switchRuntimeEndpoint({ apiBaseUrl: "https://steer-wait.test", runtimeKey: "steer-wait" })
    setSendReconciliationTestClock((() => {
        let virtualNow = 0
        return { pollDelays: [1, 2, 4], steadyDelay: 5, retentionMs: 60_000, sleep: async (ms) => { virtualNow += ms }, now: () => virtualNow }
    })())
    resetWorkspaceDirectories()
    useGlobalSessionsStore.getState().applySnapshot([], [])
    useGlobalSessionsStore.setState({ hasLoaded: true })
    useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null })
    useConfigStore.setState({ isConnected: true, hasEverConnected: true })
    useSteerWaitStore.setState({ records: new Map() })
    spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network request"))
    manager = new ChildStoreManager()
    loader = null
    testDeps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores: manager, messageLoader: null, getDirectory: () => directory })
    testDeps.defaultDirectory = directory
    releaseActionDeps = installSyncActionDepsForTests(testDeps)
    setImperativeSessionMessageLoader(null)
    setSteerWaitClockForTests(() => Date.now())
    resetRestoredSteerWatchesForTests()
})

afterEach(() => {
    resetRestoredSteerWatchesForTests()
    setSteerWaitClockForTests(null)
    testDeps.optimisticAdd = null
    testDeps.optimisticRemove = null
    testDeps.optimisticConfirm = null
    resetSendReconciliationForTests()
    setImperativeSessionMessageLoader(null)
    useSteerWaitStore.setState({ records: new Map() })
    loader?.dispose()
    releaseActionDeps?.()
    releaseActionDeps = null
    manager.disposeAll()
    mock.restore()
    resetWorkspaceDirectories()
    switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime })
})

test("a steer send appears in chat at once as its own pending user message, marked as waiting", async () => {
    const store = seed()
    useOptimisticLoader()
    spyOn(canonicalClient, "steer").mockResolvedValue({ sessionId: "session-a", runId: run.runId, acceptedAt: 2, messageId: "steer-1", queuedAt: Date.now() })

    await sendMessage({ sessionId: "session-a", directory, request: promptRequest, mode: "steer", commandId: "steer-1" })

    const messages = store.getState().message["session-a"] ?? []
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ messageId: "steer-1", role: "user" })
    expect(messages[0]?.parts).toEqual([{ type: "text", partId: "steer-1:0", content: "Steer this way" }])
    expect(steerWaitsForSession("session-a")).toHaveLength(1)
    expect(steerWaitsForSession("session-a")[0]).toMatchObject({ messageId: "steer-1", runId: run.runId, text: "Steer this way" })
})

test("a definite steer refusal removes the pending echo and leaves no waiting record", async () => {
    const store = seed()
    useOptimisticLoader()
    spyOn(canonicalClient, "steer").mockRejectedValue(new Error("RUN_NOT_FOUND"))

    await expect(sendMessage({ sessionId: "session-a", directory, request: promptRequest, mode: "steer", commandId: "steer-2" })).rejects.toThrow("RUN_NOT_FOUND")

    expect(store.getState().message["session-a"] ?? []).toHaveLength(0)
    expect(steerWaitsForSession("session-a")).toHaveLength(0)
})

test("the waiting mark clears when the canonical turn picks the message up", async () => {
    const store = seed()
    useOptimisticLoader()
    spyOn(canonicalClient, "steer").mockResolvedValue({ sessionId: "session-a", runId: run.runId, acceptedAt: 2, messageId: "steer-3", queuedAt: Date.now() })
    await sendMessage({ sessionId: "session-a", directory, request: promptRequest, mode: "steer", commandId: "steer-3" })
    expect(steerWaitsForSession("session-a")).toHaveLength(1)

    const snapshot = store.getState().snapshot["session-a"]
    if (!snapshot) throw new Error("snapshot missing")
    const delivered: SessionSnapshot = { ...snapshot, turns: [...snapshot.turns, steerTurn("steer-3")] }
    store.setState({ snapshot: { ...store.getState().snapshot, "session-a": delivered } })

    expect(steerWaitsForSession("session-a")).toHaveLength(0)
})

test("the waiting bubble is removed when its run ends without picking the steer up", async () => {
    const store = seed()
    useOptimisticLoader()
    spyOn(canonicalClient, "steer").mockResolvedValue({ sessionId: "session-a", runId: run.runId, acceptedAt: 2, messageId: "steer-4", queuedAt: Date.now() })
    await sendMessage({ sessionId: "session-a", directory, request: promptRequest, mode: "steer", commandId: "steer-4" })
    expect(store.getState().message["session-a"] ?? []).toHaveLength(1)

    const completed = applyDirectoryEvent(store.getState(), CanonicalEventSchema.parse({
        sessionId: "session-a", epoch: "epoch-a", sequence: "5", timestamp: 9, type: "run.completed", runId: run.runId, finishedAt: 9,
    }))
    store.setState(completed.state)

    expect(steerWaitsForSession("session-a")).toHaveLength(0)
    expect(store.getState().message["session-a"] ?? []).toHaveLength(0)
})

test("evicting the session history drops the echo and its waiting record", async () => {
    const store = seed()
    useOptimisticLoader()
    spyOn(canonicalClient, "steer").mockResolvedValue({ sessionId: "session-a", runId: run.runId, acceptedAt: 2, messageId: "steer-evict", queuedAt: Date.now() })
    await sendMessage({ sessionId: "session-a", directory, request: promptRequest, mode: "steer", commandId: "steer-evict" })
    expect(store.getState().message["session-a"] ?? []).toHaveLength(1)
    expect(steerWaitsForSession("session-a")).toHaveLength(1)

    if (!loader) throw new Error("loader missing")
    loader.evictSessionHistoryForTests({ directory, sessionId: "session-a" })

    expect(store.getState().message["session-a"]).toBeUndefined()
    expect(steerWaitsForSession("session-a")).toHaveLength(0)
})

test("an ordinary send never carries the waiting-steer mark", async () => {
    seed()
    useOptimisticLoader()
    spyOn(canonicalClient, "createRun").mockResolvedValue({ run })

    await sendMessage({ sessionId: "session-a", directory, request: promptRequest, optimistic: true })

    expect(steerWaitsForSession("session-a")).toHaveLength(0)
})

test("a reload restores the waiting bubble from its persisted record while the run still owns it", async () => {
    const store = seed()
    useOptimisticLoader()
    // The page reloaded: only the persisted record survived, no echo, no watcher.
    const restoredAt = Date.now() - 5000
    registerSteerWait({
        sessionId: "session-a", messageId: "steer-5", runId: run.runId, directory, queuedAt: restoredAt,
        text: "Restore me", attachments: [],
    })

    restoreQueuedSteers("session-a", directory)

    const messages = store.getState().message["session-a"] ?? []
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ messageId: "steer-5", role: "user", createdAt: restoredAt })
    expect(messages[0]?.parts).toEqual([{ type: "text", partId: "steer-5:0", content: "Restore me" }])

    // The re-armed watcher still clears the record when the turn picks it up.
    const snapshot = store.getState().snapshot["session-a"]
    if (!snapshot) throw new Error("snapshot missing")
    store.setState({ snapshot: { ...store.getState().snapshot, "session-a": { ...snapshot, turns: [...snapshot.turns, steerTurn("steer-5")] } } })
    expect(steerWaitsForSession("session-a")).toHaveLength(0)
})

test("a reload after the run ended drops the record instead of restoring a ghost bubble", async () => {
    const store = seed()
    useOptimisticLoader()
    const snapshot = store.getState().snapshot["session-a"]
    if (!snapshot) throw new Error("snapshot missing")
    store.setState({
        snapshot: {
            ...store.getState().snapshot,
            "session-a": { ...snapshot, session: { ...snapshot.session, runtimeStatus: "idle", activeRunId: null }, activeRun: null },
        },
    })
    registerSteerWait({
        sessionId: "session-a", messageId: "steer-6", runId: run.runId, directory, queuedAt: Date.now(),
        text: "Dropped", attachments: [],
    })

    restoreQueuedSteers("session-a", directory)

    expect(steerWaitsForSession("session-a")).toHaveLength(0)
    expect(store.getState().message["session-a"] ?? []).toHaveLength(0)
})

test("a reload after delivery clears the record without duplicating the canonical message", async () => {
    const store = seed()
    useOptimisticLoader()
    const canonical: Message = {
        messageId: "steer-7", sessionId: "session-a", turnId: "turn-steer-7", role: "user", createdAt: 4,
        parts: [{ type: "text", partId: "steer-7:0", content: "Delivered" }],
    }
    const snapshot = store.getState().snapshot["session-a"]
    if (!snapshot) throw new Error("snapshot missing")
    store.setState({
        snapshot: { ...store.getState().snapshot, "session-a": { ...snapshot, turns: [...snapshot.turns, steerTurn("steer-7")] } },
        message: { "session-a": [canonical] },
    })
    registerSteerWait({
        sessionId: "session-a", messageId: "steer-7", runId: run.runId, directory, queuedAt: Date.now(),
        text: "Delivered", attachments: [],
    })

    restoreQueuedSteers("session-a", directory)

    expect(steerWaitsForSession("session-a")).toHaveLength(0)
    expect(store.getState().message["session-a"]).toEqual([canonical])
})

test("clearSteerWait forgets only the addressed record", () => {
    registerSteerWait({ sessionId: "session-a", messageId: "steer-8", runId: run.runId, directory, queuedAt: Date.now(), text: "One", attachments: [] })
    registerSteerWait({ sessionId: "session-a", messageId: "steer-9", runId: run.runId, directory, queuedAt: Date.now(), text: "Two", attachments: [] })
    clearSteerWait("session-a", "steer-8")
    expect(steerWaitsForSession("session-a").map((record) => record.messageId)).toEqual(["steer-9"])
})

test("an acknowledgement naming another message hard-fails and removes the echo", async () => {
    const store = seed()
    useOptimisticLoader()
    spyOn(canonicalClient, "steer").mockResolvedValue({ sessionId: "session-a", runId: run.runId, acceptedAt: 2, messageId: "someone-else", queuedAt: Date.now() })

    await expect(sendMessage({ sessionId: "session-a", directory, request: promptRequest, mode: "steer", commandId: "steer-mismatch" })).rejects.toThrow("Delivery acknowledgement identified another message")

    expect(store.getState().message["session-a"] ?? []).toHaveLength(0)
    expect(steerWaitsForSession("session-a")).toHaveLength(0)
})

test("the waiting record carries the acknowledgement admission time", async () => {
    seed()
    useOptimisticLoader()
    const admissionStamp = Date.now() - 1000
    spyOn(canonicalClient, "steer").mockResolvedValue({ sessionId: "session-a", runId: run.runId, acceptedAt: 2, messageId: "steer-stamp", queuedAt: admissionStamp })

    await sendMessage({ sessionId: "session-a", directory, request: promptRequest, mode: "steer", commandId: "steer-stamp" })

    expect(steerWaitsForSession("session-a")[0]).toMatchObject({ queuedAt: admissionStamp })
})

test("restoring the same waiting steer twice arms a single delivery watch", async () => {
    const store = seed()
    useOptimisticLoader()
    registerSteerWait({
        sessionId: "session-a", messageId: "steer-dupe", runId: run.runId, directory, queuedAt: Date.now(),
        text: "Arm me once", attachments: [],
    })

    let subscriptions = 0
    const originalSubscribe = store.subscribe.bind(store)
    spyOn(store, "subscribe").mockImplementation((listener) => {
        subscriptions += 1
        return originalSubscribe(listener)
    })

    restoreQueuedSteers("session-a", directory)
    const afterFirst = subscriptions
    restoreQueuedSteers("session-a", directory)

    expect(afterFirst).toBeGreaterThan(0)
    expect(subscriptions).toBe(afterFirst)
})

test("a steer record older than its bounded lifetime is purged instead of restored", async () => {
    seed()
    useOptimisticLoader()
    registerSteerWait({
        sessionId: "session-a", messageId: "steer-old", runId: run.runId, directory,
        queuedAt: Date.now() - 31 * 60 * 1000,
        text: "Abandoned", attachments: [],
    })

    restoreQueuedSteers("session-a", directory)

    expect(steerWaitsForSession("session-a")).toHaveLength(0)
})
