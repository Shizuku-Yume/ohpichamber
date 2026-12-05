import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { canonicalClient } from "@/api/canonicalClient"
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from "@/stores/globalSessions"
import { useConfigStore } from "@/stores/useConfigStore"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { ChildStoreManager } from "./child-store"
import { deferred, nativeSnapshot } from "./session-message-loader-test-fixtures"
import { sendMessage } from "./session-send-actions"
import { createSyncActionDeps, installSyncActionDepsForTests, isActiveSyncDeps } from "./sync-runtime-registry"
import { getAllSyncSessions, getSyncSessions, registerSessionDirectory, getSyncSessionDirectory } from "./sync-refs"

const originalRuntime = getRuntimeKey()
const originalBase = getRuntimeApiBaseUrl()
const originalGlobal = useGlobalSessionsStore.getState()
const originalConfig = useConfigStore.getState()
const directory = "/native/isolation"

function sessionRecord(sessionId: string) {
  return { ...nativeSnapshot(sessionId, []).session, title: "Held", metadata: {}, metadataRevision: "1", archiveRevision: "0" }
}

function installRuntimeDeps(runtimeKey: string) {
  const childStores = new ChildStoreManager()
  const store = childStores.ensureChild(directory, { bootstrap: false })
  const record = sessionRecord("session-a")
  registerWorkspaceDirectory(record.workspaceId, directory)
  store.setState({ session: [record] })
  const optimisticAdds: string[] = []
  const deps = createSyncActionDeps({
    runtimeKey,
    childStores,
    messageLoader: null,
    getDirectory: () => directory,
  })
  deps.defaultDirectory = directory
  deps.optimisticAdd = (input) => {
    optimisticAdds.push(input.message.messageId)
    const state = store.getState()
    store.setState({ message: { ...state.message, [input.sessionId]: [...(state.message[input.sessionId] ?? []), input.message] } })
  }
  deps.optimisticRemove = () => { }
  deps.optimisticConfirm = () => { }
  const release = installSyncActionDepsForTests(deps)
  return { childStores, store, deps, release, optimisticAdds }
}

describe("per-runtime sync action dependencies", () => {
  beforeEach(() => {
    switchRuntimeEndpoint({ apiBaseUrl: "https://runtime-a.test", runtimeKey: "runtime-a" })
    resetWorkspaceDirectories()
    useGlobalSessionsStore.getState().applySnapshot([], [])
    useGlobalSessionsStore.setState({ hasLoaded: true })
    useConfigStore.setState({ isConnected: true, hasEverConnected: true })
    spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network request"))
  })

  afterEach(() => {
    mock.restore()
    resetWorkspaceDirectories()
    switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime })
    useGlobalSessionsStore.setState(originalGlobal)
    useConfigStore.setState(originalConfig)
  })

  test("an action started under runtime A cannot touch runtime B's stores", async () => {
    const a = installRuntimeDeps("runtime-a")
    const firstSteer = deferred<{ sessionId: string; messageId: string; runId: string; acceptedAt: number; queuedAt: number }>()
    let steerCalls = 0
    spyOn(canonicalClient, "steer").mockImplementation((sessionId: string, _request: never, commandId: string) => {
      steerCalls += 1
      if (steerCalls === 1) return firstSteer.promise
      return Promise.resolve({ sessionId, messageId: commandId, runId: "run-a", acceptedAt: 1, queuedAt: 1 })
    })

    const request = { input: { text: "hello", context: [], attachments: [] }, options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null } }
    const first = sendMessage({ sessionId: "session-a", directory, optimistic: true, request, mode: "steer" })
    first.catch(() => { })
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()

    const second = sendMessage({ sessionId: "session-a", directory, optimistic: true, request, mode: "steer" })
    second.catch(() => { })
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()
    expect(a.optimisticAdds).toHaveLength(1)

    switchRuntimeEndpoint({ apiBaseUrl: "https://runtime-b.test", runtimeKey: "runtime-b" })
    const b = installRuntimeDeps("runtime-b")

    firstSteer.resolve({ sessionId: "session-a", messageId: "command-1", runId: "run-a", acceptedAt: 1, queuedAt: 1 })
    await expect(first).rejects.toThrow("runtime changed")
    await expect(second).rejects.toThrow("runtime changed")

    const messagesInB = b.store.getState().message["session-a"] ?? []
    expect(messagesInB).toHaveLength(0)
    expect(b.optimisticAdds).toHaveLength(0)
    expect(b.store.getState().snapshot["session-a"]?.session.runtimeStatus).not.toBe("running")
    a.release()
    b.release()
    a.childStores.disposeAll()
    b.childStores.disposeAll()
  })

  test("a same-key replacement bag does not reactivate a captured predecessor", () => {
    const first = installRuntimeDeps("runtime-a")
    expect(isActiveSyncDeps(first.deps)).toBe(true)
    first.release()
    const replacement = installRuntimeDeps("runtime-a")
    expect(isActiveSyncDeps(first.deps)).toBe(false)
    expect(isActiveSyncDeps(replacement.deps)).toBe(true)
    replacement.release()
    first.childStores.disposeAll()
    replacement.childStores.disposeAll()
  })

  test("directory hints stay with the runtime bag that registered them", () => {
    const a = installRuntimeDeps("runtime-a")
    registerSessionDirectory("hint-only", directory)
    expect(getSyncSessionDirectory("hint-only")).toBe(directory)

    a.release()
    switchRuntimeEndpoint({ apiBaseUrl: "https://runtime-b.test", runtimeKey: "runtime-b" })
    const b = installRuntimeDeps("runtime-b")
    expect(getSyncSessionDirectory("hint-only")).toBeNull()
    b.release()
    a.childStores.disposeAll()
    b.childStores.disposeAll()
  })

  test("sync reads follow the active runtime's bag rather than a stale install", () => {
    const a = installRuntimeDeps("runtime-a")
    expect(getAllSyncSessions().some((session) => session.sessionId === "session-a")).toBe(true)
    expect(getSyncSessions().some((session) => session.sessionId === "session-a")).toBe(true)

    a.release()
    expect(getAllSyncSessions()).toHaveLength(0)

    switchRuntimeEndpoint({ apiBaseUrl: "https://runtime-b.test", runtimeKey: "runtime-b" })
    const b = installRuntimeDeps("runtime-b")
    expect(getSyncSessions().some((session) => session.sessionId === "session-a")).toBe(true)
    b.release()
    a.childStores.disposeAll()
    b.childStores.disposeAll()
  })
})
