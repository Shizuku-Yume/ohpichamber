import { expect, test } from "bun:test"
import type { SessionSnapshot } from "@ohpichamber/agent-contract"
import { SessionMessageLoader } from "./session-message-loader"
import { ChildStoreManager } from "./child-store"
import { deferred, nativeClient, nativeMessage, nativeSnapshot } from "./session-message-loader-test-fixtures"

test("accepts fresh loads after Strict Mode cleanup without publishing disposed work", async () => {
  const childStores = new ChildStoreManager()
  const firstResponse = deferred<SessionSnapshot>()
  let requests = 0
  const client = nativeClient({ getSnapshot: async sessionId => {
    requests += 1
    return requests === 1 ? firstResponse.promise : nativeSnapshot(sessionId, [nativeMessage(sessionId, "current")])
  } })
  const loader = new SessionMessageLoader(childStores, { client, runtimeKey: "runtime" })
  const target = { directory: "/project", sessionId: "session-1" }
  try {
    const firstLoad = loader.ensure(target)
    loader.dispose()
    loader.activate()
    await loader.ensure(target)
    firstResponse.resolve(nativeSnapshot(target.sessionId, [nativeMessage(target.sessionId, "obsolete")]))
    await firstLoad
    expect(requests).toBe(2)
    expect(loader.getSnapshot(target).status).toBe("ready")
    expect(childStores.getState(target.directory)?.message[target.sessionId]?.map(message => message.messageId)).toEqual(["current"])
  } finally {
    loader.dispose()
    childStores.disposeAll()
  }
})

test("dropOptimisticNotInSnapshot sweeps echoes the authoritative transcript does not carry", async () => {
  const childStores = new ChildStoreManager()
  const before = nativeSnapshot("session-1", [])
  const client = nativeClient({ getSnapshot: async () => before })
  const loader = new SessionMessageLoader(childStores, { client, runtimeKey: "runtime" })
  const target = { directory: "/project", sessionId: "session-1" }
  try {
    const store = childStores.ensureChild(target.directory, { bootstrap: false })
    store.setState({ snapshot: { "session-1": before }, message: { "session-1": [] } })
    const echo = {
      messageId: "echo-correlation-1", sessionId: "session-1", turnId: "turn-echo", role: "user" as const,
      createdAt: 5, parts: [{ type: "text" as const, partId: "part-echo", content: "fix the typo" }],
    }
    loader.optimisticAdd({ ...target, message: echo })
    expect(childStores.getState(target.directory)?.message[target.sessionId]?.map(message => message.messageId)).toEqual(["echo-correlation-1"])
    loader.dropOptimisticNotInSnapshot(target)
    expect(childStores.getState(target.directory)?.message[target.sessionId] ?? []).toEqual([])
    // A second sweep is a no-op: exactly-once removal.
    loader.dropOptimisticNotInSnapshot(target)
    expect(childStores.getState(target.directory)?.message[target.sessionId] ?? []).toEqual([])
  } finally {
    loader.dispose()
    childStores.disposeAll()
  }
})

test("dropOptimisticNotInSnapshot keeps rows the server promoted into the transcript", async () => {
  const childStores = new ChildStoreManager()
  const canonical = nativeMessage("session-1", "prompt-1", 1)
  const before = nativeSnapshot("session-1", [canonical])
  const client = nativeClient({ getSnapshot: async () => before })
  const loader = new SessionMessageLoader(childStores, { client, runtimeKey: "runtime" })
  const target = { directory: "/project", sessionId: "session-1" }
  try {
    const store = childStores.ensureChild(target.directory, { bootstrap: false })
    store.setState({ snapshot: { "session-1": before }, message: { "session-1": [canonical] } })
    loader.dropOptimisticNotInSnapshot(target)
    expect(childStores.getState(target.directory)?.message[target.sessionId]?.map(message => message.messageId)).toEqual(["prompt-1"])
  } finally {
    loader.dispose()
    childStores.disposeAll()
  }
})
