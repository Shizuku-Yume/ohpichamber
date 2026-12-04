import { beforeEach, describe, expect, jest, test } from "bun:test"
import { directoryEnvironment } from './test-support/directoryEnvironment'
import { switchRuntimeEndpoint } from '@/lib/runtime-switch'
import type { QueueItem, QueueState } from "@ohpichamber/agent-contract"
import { registerWorkspaceDirectory } from './globalSessions'
import { nativeHostSession, nativeSnapshot } from '@/sync/session-message-loader-test-fixtures'

const environment = directoryEnvironment({ home: '/home/test' })
type FetchCall = { path: string; method: string }
let calls: FetchCall[] = []
let respond: (call: FetchCall) => Response | Promise<Response> = () => new Response("{}", { status: 200 })

environment.respond(async (url, init) => {
  if (url.pathname === '/api/fs/home') return Response.json({ home: '/home/test', chatsRoot: '/chats' })
  if (!url.pathname.startsWith('/api/message-queue')) throw new Error(`Unexpected request: ${url}`)
  const call: FetchCall = { path: `${url.pathname}${url.search}`, method: init?.method ?? "GET" }
  calls.push(call)
  return respond(call)
})
const activateRuntime = (key: string) => {
  switchRuntimeEndpoint({ apiBaseUrl: 'https://local.test', runtimeKey: key })
}
const { useGlobalSessionsStore } = await import('./useGlobalSessionsStore')
const locateSession = (directory: string) => {
  const workspaceId = `workspace-${directory}`
  registerWorkspaceDirectory(workspaceId, directory)
  useGlobalSessionsStore.getState().upsertSession({ ...nativeHostSession(nativeSnapshot('session-1')), workspaceId, archivedAt: undefined })
}
const { createMessageQueueTarget, getMessageQueueKey, useMessageQueueStore } = await import("./messageQueueStore")

const json = (value: { items: QueueState[]; revision: string; errors: unknown[] }, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })

const target = createMessageQueueTarget("session-1", "/repo", "runtime-a")!
const key = getMessageQueueKey(target)

const serverItem = (id: string, content: string): QueueItem => ({
  queueItemId: id,
  createdAt: 1,
  content,
  text: content,
  attachments: [],
  context: [],
  options: { providerId: "p", modelId: "m", agentId: null, variant: null, reasoningEffort: null },
  originalAvailable: true,
  status: "queued",
})

const queueState = (items: QueueItem[], revision = "1", sessionId = "session-1"): QueueState => ({
  sessionId,
  revision,
  items,
})

const snapshot = (items: QueueState[] = [], revision = "0") => ({ items, revision, errors: [] })
const unavailable = () => new Response(null, { status: 503 })

const flush = async () => {
  for (let step = 0; step < 30; step += 1) await Promise.resolve()
}
const advance = async (ms: number) => {
  jest.advanceTimersByTime(ms)
  await flush()
}
const snapshotReads = () => calls.filter((call) => call.method === "GET" && call.path === "/api/message-queue").length

beforeEach(() => {
  useMessageQueueStore.getState().resetForRuntimeSwitch("runtime-a")
  activateRuntime("runtime-a")
  locateSession('/repo')
  calls = []
  respond = () => json(snapshot([queueState([])]))
  useMessageQueueStore.setState({ queuedMessages: {}, quarantinedLegacyMessages: {}, sendingIds: {} })
})

describe("message queue hydration status and backoff", () => {
  test("a failing snapshot read exhausts bounded retries and ends in an error state, not silent idle", async () => {
    respond = () => unavailable()
    const outcome = useMessageQueueStore.getState().hydrate().then(() => "resolved", () => "rejected")
    await flush()
    expect(useMessageQueueStore.getState().status).toBe("loading")
    for (let round = 0; round < 8; round += 1) await advance(3000)
    expect(await outcome).toBe("rejected")
    expect(useMessageQueueStore.getState().status).toBe("error")
    expect(snapshotReads()).toBe(4)
    expect(useMessageQueueStore.getState().queuedMessages).toEqual({})
  })

  test("a mid-chain success flips status to ready and applies the snapshot", async () => {
    respond = () => snapshotReads() <= 2 ? unavailable() : json(snapshot([queueState([serverItem("q1", "arrived")], "3")]))
    const outcome = useMessageQueueStore.getState().hydrate().then(() => "resolved", () => "rejected")
    await flush()
    await advance(600)
    await advance(1200)
    expect(await outcome).toBe("resolved")
    expect(snapshotReads()).toBe(3)
    expect(useMessageQueueStore.getState().status).toBe("ready")
    expect(useMessageQueueStore.getState().queuedMessages[key]?.map((m) => m.id)).toEqual(["q1"])
  })

  test("exhaustion performs no further reads until a later resync starts a fresh episode", async () => {
    respond = () => unavailable()
    const outcome = useMessageQueueStore.getState().hydrate().then(() => "resolved", () => "rejected")
    await flush()
    for (let round = 0; round < 8; round += 1) await advance(3000)
    expect(await outcome).toBe("rejected")
    expect(useMessageQueueStore.getState().status).toBe("error")
    expect(snapshotReads()).toBe(4)

    for (let round = 0; round < 4; round += 1) await advance(5000)
    expect(snapshotReads()).toBe(4)

    respond = () => json(snapshot([queueState([serverItem("q1", "recovered")], "5")]))
    await useMessageQueueStore.getState().resync()
    expect(useMessageQueueStore.getState().status).toBe("ready")
    expect(useMessageQueueStore.getState().queuedMessages[key]?.map((m) => m.id)).toEqual(["q1"])
  })

  test("failure after a successful hydration preserves existing queued messages in the error state", async () => {
    respond = () => json(snapshot([queueState([serverItem("q1", "kept")], "3")]))
    await useMessageQueueStore.getState().hydrate()
    expect(useMessageQueueStore.getState().queuedMessages[key]).toHaveLength(1)
    expect(useMessageQueueStore.getState().status).toBe("ready")

    respond = () => unavailable()
    const outcome = useMessageQueueStore.getState().resync().then(() => "resolved", () => "rejected")
    await flush()
    for (let round = 0; round < 8; round += 1) await advance(3000)
    expect(await outcome).toBe("rejected")
    expect(useMessageQueueStore.getState().status).toBe("error")
    expect(useMessageQueueStore.getState().queuedMessages[key]?.map((m) => m.id)).toEqual(["q1"])
  })

  test("a runtime switch resets status to idle even after an error episode", async () => {
    respond = () => unavailable()
    const outcome = useMessageQueueStore.getState().hydrate().then(() => "resolved", () => "rejected")
    await flush()
    for (let round = 0; round < 8; round += 1) await advance(3000)
    expect(await outcome).toBe("rejected")
    expect(useMessageQueueStore.getState().status).toBe("error")

    useMessageQueueStore.getState().resetForRuntimeSwitch("runtime-a")
    expect(useMessageQueueStore.getState().status).toBe("idle")
  })

  test("status is never part of the persisted state shape", async () => {
    respond = () => json(snapshot([], "1"))
    await useMessageQueueStore.getState().hydrate()
    expect(useMessageQueueStore.getState().status).toBe("ready")
    const persisted = useMessageQueueStore.persist.getOptions().partialize?.(useMessageQueueStore.getState())
    expect(persisted).toBeDefined()
    expect(persisted && Object.prototype.hasOwnProperty.call(persisted, "status")).toBe(false)
  })

  test("a resync demanded during a backoff wait short-circuits into an immediate retry", async () => {
    respond = () => snapshotReads() === 1 ? unavailable() : json(snapshot([], "1"))
    const outcome = useMessageQueueStore.getState().hydrate().then(() => "resolved", () => "rejected")
    await flush()
    expect(snapshotReads()).toBe(1)
    const recovery = useMessageQueueStore.getState().resync()
    await flush()
    expect(snapshotReads()).toBe(2)
    await Promise.all([outcome, recovery])
    expect(useMessageQueueStore.getState().status).toBe("ready")
  })
})
