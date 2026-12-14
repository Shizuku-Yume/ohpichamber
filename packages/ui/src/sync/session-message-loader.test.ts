import { afterEach, describe, expect, jest, test } from "bun:test"
import { CanonicalApiError } from "@/api/canonicalClient"
import type { HistoryPage, SessionSnapshot } from "@ohpichamber/agent-contract"
import { ChildStoreManager } from "./child-store"
import { applyDirectoryEvent } from "./event-reducer"
import { SessionMessageLoader, type LoaderConfiguration } from "./session-message-loader"
import { deferred, nativeApproval, nativeClient, nativeHistory, nativeHostSession, nativeMessage, nativeQuestion, nativeSnapshot } from "./session-message-loader-test-fixtures"
import { clearRuntimeSessionPrefetch, getSessionPrefetch, setSessionPrefetch } from "./session-prefetch-cache"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { useSubagentsStore } from "@/stores/useSubagentsStore"
import { resetSessionRekeyRegistry, retireSessionIdentity } from "./session-rekey-registry"

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); jest.useRealTimers() })
const target = { directory: "/loader-repo", sessionId: "session-a" }

function setup(configuration: Partial<LoaderConfiguration> = {}) {
  const childStores = new ChildStoreManager()
  const client = configuration.client ?? nativeClient()
  const loader = new SessionMessageLoader(childStores, { runtimeKey: "runtime-a", ...configuration, client })
  const store = childStores.ensureChild(target.directory, { bootstrap: false })
  cleanups.push(() => { loader.dispose(); childStores.disposeAll() })
  return { childStores, client, loader, store }
}

function historyWindow(): SessionSnapshot {
  const snapshot = nativeSnapshot(target.sessionId, Array.from({ length: 10 }, (_, index) => nativeMessage(target.sessionId, `new-${index}`, index + 20)))
  snapshot.window.hasEarlier = true
  return snapshot
}

describe("canonical session snapshot loading", () => {
  const unavailable = (retryable = true) => new CanonicalApiError({ type: "urn:test:unavailable", title: "Unavailable", status: 500, detail: "Agent service is not accepting requests", code: "INTERNAL_ERROR", retryable })
  const advanceStartup = async () => {
    for (let second = 0; second < 45; second += 1) {
      for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
      jest.advanceTimersByTime(1000)
    }
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
  }

  test.each([false, true])("retryable startup snapshot failure recovers and publishes its cursor (empty=%s)", async empty => {
    jest.useFakeTimers()
    let calls = 0
    const ready = nativeSnapshot(target.sessionId, empty ? [] : undefined)
    const snapshots: SessionSnapshot[] = []
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => { if (++calls < 3) throw unavailable(); return ready } }), onSnapshot: (_target, snapshot) => snapshots.push(snapshot) })
    const pending = loader.ensure(target)
    await advanceStartup()
    await pending
    expect(calls).toBe(3)
    expect(snapshots).toEqual([ready])
    expect(store.getState().message[target.sessionId]).toEqual(ready.messages)
    expect(loader.getSnapshot(target)).toMatchObject({ status: "ready", error: null })
  })

  test.each([false, true])("snapshot failure preserves prior state and exposes the bounded failure (retryable=%s)", async retryable => {
    jest.useFakeTimers()
    let calls = 0
    const error = unavailable(retryable)
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => { calls += 1; throw error } }) })
    const old = nativeSnapshot()
    store.setState({ snapshot: { [target.sessionId]: old }, message: { [target.sessionId]: old.messages } })
    const before = store.getState()
    const pending = loader.refresh(target)
    await advanceStartup()
    await pending
    expect(calls).toBe(retryable ? 8 : 1)
    expect(store.getState()).toBe(before)
    expect(loader.getSnapshot(target)).toMatchObject({ status: "error", error })
  })

  test("retired snapshot recovery makes no further requests or publications", async () => {
    jest.useFakeTimers()
    let current = true
    let calls = 0
    let publications = 0
    const { loader, store } = setup({ isCurrent: () => current, client: nativeClient({ getSnapshot: async () => { calls += 1; throw unavailable() } }), onSnapshot: () => { publications += 1 } })
    const pending = loader.ensure(target)
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
    current = false
    await advanceStartup()
    await pending
    expect(calls).toBe(1)
    expect(publications).toBe(0)
    expect(store.getState().snapshot[target.sessionId]).toBeUndefined()
  })

  test.each([false, true])("accepted-send recovery waits for an available worker within budget (exhausted=%s)", async exhausted => {
    jest.useFakeTimers()
    let calls = 0
    const cold = nativeSnapshot()
    cold.session.runtimeStatus = "unavailable"
    const ready = nativeSnapshot()
    const snapshots: SessionSnapshot[] = []
    const { loader } = setup({ client: nativeClient({ getSnapshot: async () => ++calls < 3 || exhausted ? cold : ready }), onSnapshot: (_target, snapshot) => snapshots.push(snapshot) })
    const pending = loader.refresh(target, undefined, { recovered: true, requireAvailable: true })
    await advanceStartup()
    await pending
    expect(calls).toBe(exhausted ? 8 : 3)
    expect(snapshots).toEqual(exhausted ? [] : [ready])
    expect(loader.getSnapshot(target).status).toBe(exhausted ? "error" : "ready")
  })

  test("deduplicates foreground and speculative demands", async () => {
    const pending = deferred<SessionSnapshot>()
    let calls = 0
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: () => { calls += 1; return pending.promise } }) })
    const prefetch = loader.prefetch(target)
    const navigation = loader.ensure(target, { reason: "navigation" })
    expect(calls).toBe(1)
    expect(prefetch).toBe(navigation)
    pending.resolve(nativeSnapshot())
    await navigation
    expect(store.getState().message[target.sessionId]).toEqual(nativeSnapshot().messages)
    expect(loader.getSnapshot(target)).toMatchObject({ status: "ready", complete: true, resolved: true })
    await loader.ensure(target)
    expect(calls).toBe(1)
  })

  test("cold-send recovery queued behind an initial read retains the worker-availability requirement", async () => {
    jest.useFakeTimers()
    const pending = deferred<SessionSnapshot>()
    const cold = nativeSnapshot()
    cold.session.runtimeStatus = "unavailable"
    const ready = nativeSnapshot()
    let calls = 0
    const snapshots: SessionSnapshot[] = []
    const { loader } = setup({
      client: nativeClient({
        getSnapshot: async () => {
          calls += 1
          if (calls === 1) return pending.promise
          return calls === 2 ? cold : ready
        }
      }), onSnapshot: (_target, snapshot) => snapshots.push(snapshot)
    })
    const initial = loader.ensure(target)
    const recovery = loader.refresh(target, undefined, { recovered: true, requireAvailable: true })
    pending.resolve(cold)
    await advanceStartup()
    await Promise.all([initial, recovery])
    expect(calls).toBe(3)
    expect(snapshots).toEqual([cold, ready])
    expect(loader.getSnapshot(target)).toMatchObject({ status: "ready", error: null })
  })

  test("commits recovery snapshot atomically before reporting the exact SSE cursor", async () => {
    const recovered = nativeSnapshot()
    recovered.session.epoch = "epoch-recovered"
    recovered.session.headSequence = "10000000000000000"
    recovered.cursor = "epoch-recovered:10000000000000000"
    recovered.approvals = [nativeApproval(target.sessionId, recovered.session.epoch)]
    recovered.questions = [nativeQuestion(target.sessionId, recovered.session.epoch)]
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => recovered }) })
    store.setState({ message: { [target.sessionId]: [nativeMessage(target.sessionId, "old-message")] }, permission: { [target.sessionId]: [nativeApproval()] }, form: { [target.sessionId]: [nativeQuestion()] } })
    const publications: string[][] = []
    store.subscribe(state => { publications.push(state.message[target.sessionId]?.map(message => message.messageId) ?? []) })
    let callbacks = 0
    loader.configure({
      client: nativeClient({ getSnapshot: async () => recovered }), runtimeKey: "runtime-a", onSnapshot: (reportedTarget, snapshot) => {
        callbacks += 1
        expect(reportedTarget).toEqual(target)
        expect(snapshot).toBe(recovered)
        expect(snapshot.cursor).toBe("epoch-recovered:10000000000000000")
        expect(store.getState().snapshot[target.sessionId]?.session.epoch).toBe("epoch-recovered")
        expect(store.getState().sessionCursor[target.sessionId]).toBe(snapshot.cursor)
        expect(store.getState().message[target.sessionId]).toEqual(recovered.messages)
        expect(store.getState().permission[target.sessionId]).toEqual(recovered.approvals)
        expect(store.getState().form[target.sessionId]).toEqual(recovered.questions)
      }
    })
    await loader.refresh(target)
    expect(callbacks).toBe(1)
    expect(publications.every(ids => !ids.includes("old-message"))).toBe(true)
    expect(loader.getSnapshot(target).cursor).toBeUndefined()
  })

  test("keeps a recovery refresh behind an in-flight initial snapshot load", async () => {
    const initial = nativeSnapshot()
    const recovered = { ...initial, session: { ...initial.session, headSequence: "5" }, cursor: `${initial.session.epoch}:5` }
    const pending = deferred<SessionSnapshot>()
    let calls = 0
    const seen: Array<{ previous?: string; current: string }> = []
    const { loader, store } = setup({
      client: nativeClient({ getSnapshot: async () => (++calls === 1 ? pending.promise : recovered) }),
      onSnapshot: (_target, snapshot, previous) => {
        seen.push({ previous: previous?.session.headSequence, current: snapshot.session.headSequence })
      },
    })
    const initialLoad = loader.ensure(target)
    const recovery = loader.refresh(target, undefined, { recovered: true })
    expect(recovery).not.toBe(initialLoad)
    pending.resolve(initial)
    await initialLoad
    await recovery
    expect(seen).toEqual([{ previous: undefined, current: "4" }, { previous: "4", current: "5" }])
    expect(store.getState().snapshot[target.sessionId]?.session.headSequence).toBe("5")
  })

  test("a draft session id never requests a snapshot and stays idle-empty, not error", async () => {
    let calls = 0
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => { calls += 1; throw new Error("Host has no snapshot for a draft") } }) })
    const draft = { directory: "/loader-repo", sessionId: "draft_2" }
    await loader.ensure(draft, { reason: "navigation" })
    await loader.refresh(draft)
    await loader.prefetch(draft)
    expect(calls).toBe(0)
    expect(loader.getSnapshot(draft)).toMatchObject({ status: "idle", error: null, resolved: true, complete: true, loadingKind: null })
    expect(store.getState().snapshot[draft.sessionId]).toBeUndefined()
  })

  test("snapshot failure preserves authoritative state and reports one load failure without retry", async () => {
    let calls = 0
    const error = new Error("Host unavailable")
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => { calls += 1; throw error } }) })
    const old = nativeSnapshot()
    const host = nativeHostSession(old)
    store.setState({ snapshot: { [target.sessionId]: old }, message: { [target.sessionId]: old.messages }, session: [host], queue: { [target.sessionId]: { sessionId: target.sessionId, revision: "9", items: [] } } })
    const before = store.getState()
    await loader.refresh(target)
    expect(store.getState()).toBe(before)
    expect(loader.getSnapshot(target)).toMatchObject({ status: "error", error })
    expect(calls).toBe(1)
  })

  test("metadata and queue failures leave cached Host authorities intact while runtime recovers", async () => {
    const snapshot = nativeSnapshot()
    const host = nativeHostSession(snapshot)
    const queue = { sessionId: target.sessionId, revision: "9", items: [] }
    const { loader, store } = setup({ client: nativeClient({ getSessionMetadata: async () => { throw new Error("metadata failed") }, getQueue: async () => { throw new Error("queue failed") } }) })
    store.setState({ session: [host], queue: { [target.sessionId]: queue } })
    await loader.ensure(target)
    expect(store.getState().session[0]?.metadata).toBe(host.metadata)
    expect(store.getState().session[0]?.metadataRevision).toBe("5")
    expect(store.getState().session[0]?.archiveRevision).toBe("8")
    expect(store.getState().session[0]?.archivedAt).toBe(3)
    expect(store.getState().queue[target.sessionId]).toBe(queue)
    expect(loader.getSnapshot(target).status).toBe("ready")
  })

  test("a failed metadata read keeps the previous metadata and retries the Host reads with backoff", async () => {
    jest.useFakeTimers()
    const snapshot = nativeSnapshot()
    const host = nativeHostSession(snapshot)
    let metadataCalls = 0
    let queueCalls = 0
    const { loader, store } = setup({
      client: nativeClient({
        getSessionMetadata: async () => { metadataCalls += 1; throw new Error("metadata failed") },
        getQueue: async sessionId => { queueCalls += 1; return { sessionId, revision: "10", items: [] } },
      })
    })
    store.setState({ session: [host] })
    await loader.ensure(target)
    expect(metadataCalls).toBe(1)
    expect(queueCalls).toBe(1)
    expect(store.getState().session[0]?.metadata).toBe(host.metadata)
    expect(store.getState().session[0]?.metadataRevision).toBe("5")
    expect(store.getState().queue[target.sessionId]?.revision).toBe("10")
    expect(loader.getSnapshot(target).status).toBe("ready")
    const advance = async (ms: number) => {
      jest.advanceTimersByTime(ms)
      for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
    }
    await advance(1000)
    expect(metadataCalls).toBeGreaterThan(1)
    expect(store.getState().session[0]?.metadata).toBe(host.metadata)
    expect(store.getState().session[0]?.metadataRevision).toBe("5")
  })

  test("a failed queue read never installs an empty queue and the retry installs the recovered authority", async () => {
    jest.useFakeTimers()
    const host = nativeHostSession()
    const queuedItem = { queueItemId: "item-a", status: "queued" as const, content: "c", text: "t", attachments: [], context: [], options: { providerId: "provider-a", modelId: "model-a", agentId: null, variant: null, reasoningEffort: null }, createdAt: 1, originalAvailable: false }
    let queueCalls = 0
    const { loader, store } = setup({
      client: nativeClient({
        getQueue: async sessionId => {
          queueCalls += 1
          if (queueCalls === 1) throw new Error("queue failed")
          return { sessionId, revision: "11", items: [queuedItem] }
        },
      })
    })
    const held = { sessionId: target.sessionId, revision: "9", items: [queuedItem] }
    store.setState({ session: [host], queue: { [target.sessionId]: held } })
    await loader.ensure(target)
    expect(queueCalls).toBe(1)
    expect(store.getState().queue[target.sessionId]).toBe(held)
    const advance = async (ms: number) => {
      jest.advanceTimersByTime(ms)
      for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
    }
    await advance(1000)
    expect(queueCalls).toBeGreaterThan(1)
    expect(store.getState().queue[target.sessionId]?.revision).toBe("11")
  })

  test("host read retries are bounded and stop after the last backoff elapses", async () => {
    jest.useFakeTimers()
    let metadataCalls = 0
    const { loader, store } = setup({
      client: nativeClient({
        getSessionMetadata: async () => { metadataCalls += 1; throw new Error("metadata failed") },
        getQueue: async () => { throw new Error("queue failed") },
      })
    })
    store.setState({ session: [nativeHostSession()] })
    await loader.ensure(target)
    expect(metadataCalls).toBe(1)
    const advance = async (ms: number) => {
      jest.advanceTimersByTime(ms)
      for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
    }
    await advance(10 * 60 * 1000)
    const afterBudget = metadataCalls
    expect(afterBudget).toBeGreaterThan(1)
    expect(afterBudget).toBeLessThanOrEqual(6)
    await advance(10 * 60 * 1000)
    expect(metadataCalls).toBe(afterBudget)
  })
  test("a later snapshot load re-reads host state with a fresh retry budget", async () => {
    jest.useFakeTimers()
    let metadataCalls = 0
    const { loader, store } = setup({
      client: nativeClient({
        getSessionMetadata: async () => {
          metadataCalls += 1
          if (metadataCalls < 6) throw new Error("metadata failed")
          return { sessionId: target.sessionId, metadata: null, revision: "42" }
        },
        getQueue: async () => { throw new Error("queue failed") },
      })
    })
    store.setState({ session: [nativeHostSession()] })
    await loader.ensure(target)
    const advance = async (ms: number) => {
      jest.advanceTimersByTime(ms)
      for (let turn = 0; turn < 40; turn += 1) await Promise.resolve()
    }
    await advance(60 * 1000)
    expect(metadataCalls).toBe(4)
    await advance(60 * 1000)
    expect(metadataCalls).toBe(4)
    const refresh = loader.refresh(target)
    for (let turn = 0; turn < 60; turn += 1) await Promise.resolve()
    await refresh
    expect(metadataCalls).toBe(5)
    expect(store.getState().session[0]?.metadataRevision).toBe("5")
    await advance(1000)
    expect(metadataCalls).toBe(6)
    expect(store.getState().session[0]?.metadataRevision).toBe("42")
  })


  test("one failed Host read does not prevent the other independent authority from updating", async () => {
    const { loader, store } = setup({ client: nativeClient({ getSessionMetadata: async () => { throw new Error("metadata failed") }, getQueue: async sessionId => ({ sessionId, revision: "10", items: [] }) }) })
    store.setState({ session: [nativeHostSession()], queue: { [target.sessionId]: { sessionId: target.sessionId, revision: "9", items: [] } } })
    await loader.ensure(target)
    expect(store.getState().session[0]?.metadataRevision).toBe("5")
    expect(store.getState().queue[target.sessionId]?.revision).toBe("10")
  })

  test("missing Host projection uses a native session list, without synthesized metadata or archive", async () => {
    const host = nativeHostSession()
    const { loader, store } = setup({ client: nativeClient({ listSessions: async workspaceId => { expect(workspaceId).toBe("workspace-a"); return { items: [host], errors: {} } } }) })
    await loader.ensure(target)
    expect(store.getState().session[0]).toMatchObject({ metadata: host.metadata, metadataRevision: "5", archiveRevision: "8", archivedAt: 3 })
    const unprojected = { ...target, sessionId: "session-unprojected" }
    const failing = setup({ client: nativeClient({ listSessions: async () => { throw new Error("discovery failed") } }) })
    // Directory managers hydrate the same persisted Host projection. A failed
    // discovery for another session must not erase this valid sibling.
    const priorSibling = failing.store.getState().session.find(item => item.sessionId === target.sessionId)
    expect(priorSibling).toEqual(store.getState().session.find(item => item.sessionId === target.sessionId))
    await failing.loader.ensure(unprojected)
    expect(failing.store.getState().session.find(item => item.sessionId === unprojected.sessionId)).toBeUndefined()
    expect(failing.store.getState().session.find(item => item.sessionId === target.sessionId)).toBe(priorSibling)
    expect(failing.store.getState().snapshot[unprojected.sessionId]).toBeDefined()
  })

  test("metadata and archive revisions reconcile independently and never regress", async () => {
    const oldHost = nativeHostSession()
    const incoming = { ...oldHost, title: "New title", metadata: {}, metadataRevision: "6", archiveRevision: "1", archivedAt: undefined }
    const { loader, store } = setup({ client: nativeClient({ listSessions: async () => ({ items: [incoming], errors: {} }), getSessionMetadata: async sessionId => ({ sessionId, title: "Newer title", metadata: {}, revision: "7" }) }) })
    // A concurrent projection arrives while the missing-session list request is in flight.
    const list = deferred<{ items: typeof incoming[]; errors: Record<string, never> }>()
    const client = nativeClient({ listSessions: () => list.promise, getSessionMetadata: async sessionId => ({ sessionId, title: "Newer title", metadata: {}, revision: "7" }) })
    loader.configure({ client, runtimeKey: "runtime-a" })
    const load = loader.ensure(target)
    await Promise.resolve()
    await Promise.resolve()
    store.setState({ session: [oldHost] })
    list.resolve({ items: [incoming], errors: {} })
    await load
    // The native snapshot title remains canonical over Host metadata and list projections.
    expect(store.getState().session[0]?.title).toBe("Saved title")
    expect(store.getState().session[0]?.metadataRevision).toBe("7")
    expect(store.getState().session[0]?.archiveRevision).toBe("8")
    expect(store.getState().session[0]?.archivedAt).toBe(3)
  })

  test("rejects snapshot responses from an obsolete runtime", async () => {
    const pending = deferred<SessionSnapshot>()
    let callbacks = 0
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: () => pending.promise }), onSnapshot: () => { callbacks += 1 } })
    const oldLoad = loader.ensure(target)
    loader.configure({ client: nativeClient({ getSnapshot: async () => nativeSnapshot(target.sessionId, [nativeMessage(target.sessionId, "current")]) }), runtimeKey: "runtime-b", onSnapshot: () => { callbacks += 1 } })
    await loader.ensure(target)
    pending.resolve(nativeSnapshot(target.sessionId, [nativeMessage(target.sessionId, "obsolete")]))
    await oldLoad
    expect(store.getState().message[target.sessionId]?.map(message => message.messageId)).toEqual(["current"])
    expect(callbacks).toBe(1)
  })

  test("rejects a response after directory store identity changes", async () => {
    const pending = deferred<SessionSnapshot>()
    const { loader, childStores, store } = setup({ client: nativeClient({ getSnapshot: () => pending.promise }) })
    const load = loader.ensure(target)
    expect(childStores.disposeDirectory(target.directory)).toBe(true)
    const replacement = childStores.ensureChild(target.directory, { bootstrap: false })
    pending.resolve(nativeSnapshot())
    await load
    expect(replacement).not.toBe(store)
    expect(replacement.getState().message[target.sessionId]).toBeUndefined()
    expect(store.getState().message[target.sessionId]).toBeUndefined()
  })

  test("clearDirectory and session invalidation reject stale generations", async () => {
    for (const scope of ["directory", "session"] as const) {
      const pending = deferred<SessionSnapshot>()
      const { loader, store } = setup({ client: nativeClient({ getSnapshot: () => pending.promise }) })
      const load = loader.ensure(target)
      if (scope === "directory") loader.clearDirectory(target.directory)
      else loader.invalidateSession(target)
      pending.resolve(nativeSnapshot())
      await load
      expect(store.getState().message[target.sessionId]).toBeUndefined()
      expect(loader.getSnapshot(target).resolved).toBe(false)
    }
  })

  test("isCurrent rejects late snapshot and Host writes", async () => {
    const pending = deferred<SessionSnapshot>()
    let current = true
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: () => pending.promise }), isCurrent: () => current })
    const load = loader.ensure(target)
    current = false
    pending.resolve(nativeSnapshot())
    await load
    expect(store.getState().message[target.sessionId]).toBeUndefined()
  })

  test("late independent Host reads cannot publish into another runtime", async () => {
    const metadata = deferred<{ sessionId: string; revision: string; metadata: Record<string, unknown> }>()
    const { loader, store } = setup({ client: nativeClient({ getSessionMetadata: () => metadata.promise }) })
    store.setState({ session: [nativeHostSession()] })
    const load = loader.ensure(target)
    await Promise.resolve()
    await Promise.resolve()
    loader.configure({ client: nativeClient(), runtimeKey: "runtime-b" })
    metadata.resolve({ sessionId: target.sessionId, revision: "100", metadata: {} })
    await load
    expect(store.getState().session[0]?.title).toBe("Saved title")
  })
  test("does not resurrect a session deleted while its snapshot was in flight", async () => {
    const pending = deferred<SessionSnapshot>()
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: () => pending.promise }) })
    const load = loader.ensure(target)
    store.setState({ sessionRevision: 1, sessionDeletedRevision: { [target.sessionId]: 1 } })
    pending.resolve(nativeSnapshot())
    await load
    expect(store.getState().message[target.sessionId]).toBeUndefined()
    expect(loader.getSnapshot(target)).toMatchObject({ status: "idle", resolved: false })
  })
})

describe("native history coverage", () => {
  test("a history demand waits for initial materialization and then loads older records", async () => {
    const pending = deferred<SessionSnapshot>()
    const snapshot = historyWindow()
    const older = nativeMessage(target.sessionId, "older-after-initial", 0)
    let calls = 0
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: () => pending.promise, getHistory: async () => ++calls === 1 ? nativeHistory(snapshot.messages, "older", snapshot) : nativeHistory([older], null, snapshot) }) })
    const initial = loader.ensure(target)
    const history = loader.loadOlder(target)
    pending.resolve(snapshot)
    await Promise.all([initial, history])
    expect(calls).toBe(2)
    expect(store.getState().message[target.sessionId]?.[0]).toBe(older)
    expect(loader.getSnapshot(target).complete).toBe(true)
  })

  test("a queued history demand cannot cross runtime reconfiguration", async () => {
    const pending = deferred<SessionSnapshot>()
    let calls = 0
    const { loader } = setup({ client: nativeClient({ getSnapshot: () => pending.promise, getHistory: async () => { calls += 1; return nativeHistory([]) } }) })
    const initial = loader.ensure(target)
    const history = loader.loadOlder(target)
    loader.configure({ runtimeKey: "replacement-runtime", client: nativeClient() })
    pending.resolve(historyWindow())
    await Promise.all([initial, history])
    expect(calls).toBe(0)
    expect(loader.getSnapshot(target).resolved).toBe(false)
  })

  test("uses HistoryPage.nextCursor only, merging chronological messages, inline parts and turns", async () => {
    const snapshot = historyWindow()
    const older = nativeMessage(target.sessionId, "old", 1)
    const requests: Array<{ cursor?: string; leafTurnId?: string; limit?: number } | undefined> = []
    const reportedCursors: string[] = []
    const { loader, store } = setup({
      client: nativeClient({
        getSnapshot: async () => snapshot, getHistory: async (_id, options) => {
          requests.push(options)
          return options?.cursor ? nativeHistory([older], null, snapshot) : nativeHistory([...snapshot.messages].reverse(), "opaque-history-page", snapshot)
        }
      }), onSnapshot: (_target, committed) => reportedCursors.push(committed.cursor)
    })
    await loader.ensure(target)
    expect(loader.getSnapshot(target).cursor).toBe("opaque-history-page")
    // The first request is the newest turn window; older records follow its cursor.
    expect(requests[0]?.cursor).toBeUndefined()
    expect(requests[0]?.leafTurnId).toBe(snapshot.window.lastTurnId)
    await loader.loadOlder(target)
    expect(requests[1]?.cursor).toBe("opaque-history-page")
    expect(requests[1]?.leafTurnId).toBeUndefined()
    expect(reportedCursors).toEqual([snapshot.cursor])
    expect(store.getState().sessionCursor[target.sessionId]).toBe(snapshot.cursor)
    expect(store.getState().message[target.sessionId]?.[0]).toEqual(older)
    expect(store.getState().message[target.sessionId]?.[0]?.parts[0]?.partId).toBe("part-old")
    expect(store.getState().snapshot[target.sessionId]?.turns[0]?.turnId).toBe(older.turnId)
    expect(loader.getSnapshot(target).complete).toBe(true)
  })

  test("history failure preserves visible history and cursor and never reports complete", async () => {
    const snapshot = historyWindow()
    let calls = 0
    const { loader, store } = setup({
      client: nativeClient({
        getSnapshot: async () => snapshot, getHistory: async () => {
          calls += 1
          if (calls > 1) throw new Error("history failed")
          return nativeHistory(snapshot.messages, "history-older", snapshot)
        }
      })
    })
    await loader.ensure(target)
    const messages = store.getState().message[target.sessionId]
    await loader.loadOlder(target)
    expect(store.getState().message[target.sessionId]).toBe(messages)
    expect(loader.getSnapshot(target)).toMatchObject({ status: "error", cursor: "history-older", complete: false })
    await expect(loader.loadComplete(target)).rejects.toThrow("history failed")
    expect(calls).toBe(2)
  })

  test("rejects a history page from another branch identity or version", async () => {
    for (const mismatch of ["branchId", "branchVersion"] as const) {
      const snapshot = historyWindow()
      let calls = 0
      const { loader, store } = setup({
        client: nativeClient({
          getSnapshot: async () => snapshot, getHistory: async () => {
            calls += 1
            const page = nativeHistory(calls === 1 ? snapshot.messages : [nativeMessage(target.sessionId, "wrong-branch", 0)], "history-next", snapshot)
            if (calls > 1) page.branch = { ...page.branch, [mismatch]: mismatch === "branchId" ? "branch-b" : "2" }
            return page
          }
        })
      })
      await loader.ensure(target)
      const before = store.getState()
      await loader.loadOlder(target)
      expect(store.getState()).toBe(before)
      expect(loader.getSnapshot(target)).toMatchObject({ status: "error", complete: false, cursor: "history-next" })
    }
  })

  test("rejects in-flight history after the live branch changes", async () => {
    const snapshot = historyWindow()
    const pending = deferred<HistoryPage>()
    let calls = 0
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => snapshot, getHistory: () => ++calls === 1 ? Promise.resolve(nativeHistory(snapshot.messages, "older", snapshot)) : pending.promise }) })
    await loader.ensure(target)
    const load = loader.loadOlder(target)
    store.setState({ snapshot: { [target.sessionId]: { ...store.getState().snapshot[target.sessionId]!, branch: { ...snapshot.branch, branchVersion: "2" } } } })
    const before = store.getState()
    pending.resolve(nativeHistory([nativeMessage(target.sessionId, "obsolete-history", 0)], null, snapshot))
    await load
    expect(store.getState()).toBe(before)
    expect(loader.getSnapshot(target).complete).toBe(false)
  })

  test("generation invalidation refuses stale history", async () => {
    const snapshot = historyWindow()
    const pending = deferred<HistoryPage>()
    let calls = 0
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => snapshot, getHistory: () => ++calls === 1 ? Promise.resolve(nativeHistory(snapshot.messages, "older", snapshot)) : pending.promise }) })
    await loader.ensure(target)
    const load = loader.loadOlder(target)
    loader.invalidateSession(target)
    pending.resolve(nativeHistory([nativeMessage(target.sessionId, "obsolete-history", 0)], null, snapshot))
    await load
    expect(store.getState().message[target.sessionId]?.some(message => message.messageId === "obsolete-history")).toBe(false)
    expect(loader.getSnapshot(target).resolved).toBe(false)
  })

  test("history does not overwrite newer live parts for overlapping native message IDs", async () => {
    const snapshot = historyWindow()
    const changed = { ...snapshot.messages[0]!, parts: [{ type: "text" as const, partId: snapshot.messages[0]!.parts[0]!.partId, content: "live update" }] }
    let calls = 0
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => snapshot, getHistory: async () => ++calls === 1 ? nativeHistory(snapshot.messages, "older", snapshot) : nativeHistory([snapshot.messages[0]!], null, snapshot) }) })
    await loader.ensure(target)
    store.setState({ message: { [target.sessionId]: [changed, ...snapshot.messages.slice(1)] } })
    await loader.loadOlder(target)
    expect(store.getState().message[target.sessionId]?.[0]).toBe(changed)
    expect(changed.parts[0]?.content).toBe("live update")
  })

  test("coalesces a parent recovery refresh behind a history read and replaces old branch atomically", async () => {
    const snapshot = historyWindow()
    const pending = deferred<HistoryPage>()
    let historyCalls = 0
    let snapshotCalls = 0
    const recovered = nativeSnapshot(target.sessionId, [nativeMessage(target.sessionId, "recovered")])
    recovered.branch = { ...recovered.branch, branchId: "branch-b", branchVersion: "2" }
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => ++snapshotCalls === 1 ? snapshot : recovered, getHistory: () => ++historyCalls === 1 ? Promise.resolve(nativeHistory(snapshot.messages, "older", snapshot)) : pending.promise }) })
    await loader.ensure(target)
    const older = loader.loadOlder(target)
    const refresh = loader.refresh(target)
    expect(loader.refresh(target)).toBe(refresh)
    expect(snapshotCalls).toBe(1)
    pending.resolve(nativeHistory([nativeMessage(target.sessionId, "old-history", 0)], null, snapshot))
    await Promise.all([older, refresh])
    expect(snapshotCalls).toBe(2)
    expect(store.getState().message[target.sessionId]?.map(message => message.messageId)).toEqual(["recovered"])
    expect(store.getState().snapshot[target.sessionId]?.branch).toEqual(recovered.branch)
  })

  test("loadComplete walks history to real terminal coverage", async () => {
    const snapshot = historyWindow()
    const cursors: Array<string | undefined> = []
    const { loader } = setup({
      client: nativeClient({
        getSnapshot: async () => snapshot, getHistory: async (_id, options) => {
          cursors.push(options?.cursor)
          return options?.cursor ? nativeHistory([nativeMessage(target.sessionId, "oldest", 0)], null, snapshot) : nativeHistory(snapshot.messages, "older", snapshot)
        }
      })
    })
    await loader.loadComplete(target)
    expect(cursors).toEqual([undefined, "older"])
    expect(loader.getSnapshot(target).complete).toBe(true)
  })
})

describe("native optimistic continuity", () => {
  const envelope = (sequence: number) => ({ sessionId: target.sessionId, epoch: "epoch-a", sequence: String(sequence), timestamp: sequence })

  test("a queue event cannot promote a pending prompt into the authoritative window", async () => {
    const { loader, store } = setup()
    await loader.ensure(target)
    const before = store.getState().snapshot[target.sessionId]
    const pending = nativeMessage(target.sessionId, "waiting", 3)
    loader.optimisticAdd({ ...target, message: pending })
    const visible = store.getState().message[target.sessionId]
    const queue = { sessionId: target.sessionId, revision: "8", items: [] }
    store.setState(applyDirectoryEvent(store.getState(), { ...envelope(5), type: "queue.updated", queue }).state)
    expect(store.getState().queue[target.sessionId]).toBe(queue)
    expect(store.getState().message[target.sessionId]).toBe(visible)
    expect(store.getState().snapshot[target.sessionId]?.messages).toBe(before.messages)
    loader.dropOptimisticNotInSnapshot(target)
    expect(store.getState().message[target.sessionId]).toEqual(before.messages)
    expect(store.getState().partOwner[target.sessionId]?.["part-waiting"]).toBeUndefined()
  })

  test("a live echo replaces a provisional steer and cannot reappear below a later window", async () => {
    let read = nativeSnapshot()
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => read }) })
    await loader.ensure(target)
    const pending = nativeMessage(target.sessionId, "steer", 999)
    loader.optimisticAdd({ ...target, message: pending })
    const turnId = "native-turn"
    store.setState(applyDirectoryEvent(store.getState(), { ...envelope(5), type: "turn.started", runId: "run", turnId, userMessageId: pending.messageId }).state)
    store.setState(applyDirectoryEvent(store.getState(), { ...envelope(6), type: "message.created", turnId, messageId: pending.messageId, role: "user" }).state)
    const part = { type: "text" as const, partId: "steer:0", content: "delivered" }
    store.setState(applyDirectoryEvent(store.getState(), { ...envelope(7), type: "part.started", messageId: pending.messageId, part }).state)
    const delivered = store.getState().message[target.sessionId]?.at(-1)
    expect(delivered).toEqual({ ...pending, turnId, createdAt: 6, parts: [part] })
    expect(store.getState().snapshot[target.sessionId]?.messages.at(-1)).toBe(delivered)
    expect(store.getState().partOwner[target.sessionId]?.["part-steer"]).toBeUndefined()
    expect(store.getState().partOwner[target.sessionId]?.[part.partId]).toBe(pending.messageId)

    read = nativeSnapshot(target.sessionId, [nativeMessage(target.sessionId, "later", 20)])
    read.session.headSequence = "8"
    await loader.refresh(target)
    expect(loader.getSnapshot(target).status).toBe("ready")
    expect(store.getState().message[target.sessionId]).toEqual(read.messages)
    expect(store.getState().partOwner[target.sessionId]?.[part.partId]).toBeUndefined()
  })

  test("an older page keeps a waiting prompt above its own reply and below the earlier turn", async () => {
    const pending = nativeMessage(target.sessionId, "sent", 999)
    const reply = nativeMessage(target.sessionId, "answer", 30, "assistant")
    const snapshot = historyWindow()
    snapshot.messages.push(reply)
    snapshot.turns.push({ turnId: reply.turnId, sessionId: target.sessionId, runId: "run", status: "running", userMessageId: pending.messageId, assistantMessageIds: [reply.messageId], startedAt: 30 })
    snapshot.window.lastTurnId = reply.turnId
    snapshot.window.lastMessageId = reply.messageId
    snapshot.branch.leafMessageId = reply.messageId
    const older = nativeMessage(target.sessionId, "old", 1)
    const { loader, store } = setup({ client: nativeClient({
      getSnapshot: async () => snapshot,
      getHistory: async (_id, options) => options?.cursor ? nativeHistory([older], null, snapshot) : { ...nativeHistory(snapshot.messages, "older", snapshot), turns: snapshot.turns },
    }) })
    loader.optimisticAdd({ ...target, message: pending })
    await loader.ensure(target)
    const tail = [...snapshot.messages.slice(0, -1), pending, reply]
    expect(store.getState().message[target.sessionId]).toEqual(tail)
    expect(loader.getSnapshot(target).cursor).toBe("older")
    await loader.loadOlder(target)
    expect(store.getState().message[target.sessionId]).toEqual([older, ...tail])
    expect(store.getState().snapshot[target.sessionId]?.messages).toEqual([older, ...snapshot.messages])
  })

  test("a late delivery stays above the linked answer on refresh without moving the branch cursor", async () => {
    const prompt = nativeMessage(target.sessionId, "prompt", 9)
    const reply = { ...nativeMessage(target.sessionId, "answer", 8, "assistant"), turnId: prompt.turnId }
    const read = nativeSnapshot(target.sessionId, [reply, prompt])
    read.turns = [{ turnId: prompt.turnId, sessionId: target.sessionId, runId: "run", userMessageId: prompt.messageId, assistantMessageIds: [reply.messageId], status: "running", startedAt: 7 }]
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => read }) })
    await loader.ensure(target)
    expect(store.getState().message[target.sessionId]).toEqual([prompt, reply])
    expect(store.getState().snapshot[target.sessionId]?.messages).toEqual([reply, prompt])
    expect(store.getState().snapshot[target.sessionId]?.branch).toEqual(read.branch)
    expect(store.getState().snapshot[target.sessionId]?.window).toEqual(read.window)
  })

  test("a failed queue read during replacement neither revives a cancelled steer nor loses the next send", async () => {
    const replacement = deferred<SessionSnapshot>()
    const started = deferred<void>()
    const first = nativeSnapshot()
    let reads = 0
    let queueReads = 0
    const { loader, store } = setup({ client: nativeClient({
      getSnapshot: async () => {
        if (++reads === 1) return first
        started.resolve()
        return replacement.promise
      },
      getQueue: async sessionId => {
        if (++queueReads > 1) throw new Error("queue unavailable")
        return { sessionId, revision: "8", items: [] }
      },
    }) })
    await loader.ensure(target)
    const held = store.getState().queue[target.sessionId]
    const cancelled = nativeMessage(target.sessionId, "cancelled", 3)
    loader.optimisticAdd({ ...target, message: cancelled })
    const refresh = loader.refresh(target)
    await started.promise
    loader.optimisticRemove({ ...target, messageId: cancelled.messageId })
    const next = nativeMessage(target.sessionId, "next", 4)
    loader.optimisticAdd({ ...target, message: next })
    const later = nativeSnapshot(target.sessionId, [nativeMessage(target.sessionId, "earlier-turn", 10)])
    later.session.headSequence = "6"
    replacement.resolve(later)
    await refresh
    expect(queueReads).toBe(2)
    expect(loader.getSnapshot(target).status).toBe("ready")
    expect(store.getState().queue[target.sessionId]).toBe(held)
    expect(store.getState().message[target.sessionId]).toEqual([...later.messages, next])
    expect(store.getState().snapshot[target.sessionId]?.messages).toEqual(later.messages)
    expect(store.getState().partOwner[target.sessionId]?.["part-cancelled"]).toBeUndefined()
  })

  test("history echoes promote optimistic records and later rollback cannot remove them", async () => {
    const snapshot = historyWindow()
    const authoritative = nativeMessage(target.sessionId, "history-echo", 0)
    let calls = 0
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => snapshot, getHistory: async () => ++calls === 1 ? nativeHistory(snapshot.messages, "older", snapshot) : nativeHistory([authoritative], null, snapshot) }) })
    await loader.ensure(target)
    loader.optimisticAdd({ ...target, message: nativeMessage(target.sessionId, authoritative.messageId, 999) })
    await loader.loadOlder(target)
    loader.optimisticRemove({ ...target, messageId: authoritative.messageId })
    expect(store.getState().message[target.sessionId]?.[0]).toBe(authoritative)
    expect(store.getState().snapshot[target.sessionId]?.messages[0]).toBe(authoritative)
    expect(store.getState().partOwner[target.sessionId]?.[authoritative.parts[0]!.partId]).toBe(authoritative.messageId)
  })

  test("echoed optimistic messages receive authoritative timestamps and inline parts", async () => {
    const pending = deferred<SessionSnapshot>()
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: () => pending.promise }) })
    const load = loader.ensure(target)
    const optimistic = nativeMessage(target.sessionId, "echo", 999)
    loader.optimisticAdd({ ...target, message: optimistic })
    const authoritative = nativeMessage(target.sessionId, "echo", 10)
    pending.resolve(nativeSnapshot(target.sessionId, [authoritative]))
    await load
    expect(store.getState().message[target.sessionId]).toEqual([authoritative])
    expect(store.getState().partOwner[target.sessionId]?.["part-echo"]).toBe("echo")
  })

  test("unconfirmed optimistic messages survive recovery and rollback clears their part ownership", async () => {
    const { loader, store } = setup()
    const optimistic = nativeMessage(target.sessionId, "optimistic", 10)
    loader.optimisticAdd({ ...target, message: optimistic })
    await loader.ensure(target)
    expect(store.getState().message[target.sessionId]).toContain(optimistic)
    loader.optimisticRemove({ ...target, messageId: optimistic.messageId })
    expect(store.getState().message[target.sessionId]).not.toContain(optimistic)
    expect(store.getState().partOwner[target.sessionId]?.["part-optimistic"]).toBeUndefined()
  })
  test("rollback does not remove an authoritative echoed message", async () => {
    const authoritative = nativeMessage(target.sessionId, "promoted", 10)
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => nativeSnapshot(target.sessionId, [authoritative]) }) })
    loader.optimisticAdd({ ...target, message: nativeMessage(target.sessionId, "promoted", 999) })
    await loader.ensure(target)
    loader.optimisticRemove({ ...target, messageId: authoritative.messageId })
    expect(store.getState().message[target.sessionId]).toEqual([authoritative])
  })


  test("creating a session does not fake an authoritative runtime snapshot", async () => {
    let calls = 0
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => { calls += 1; return nativeSnapshot(target.sessionId, []) } }) })
    loader.initializeCreatedSession(target)
    expect(store.getState().message[target.sessionId]).toEqual([])
    expect(store.getState().snapshot[target.sessionId]).toBeUndefined()
    expect(loader.getSnapshot(target).resolved).toBe(false)
    await loader.ensure(target)
    expect(calls).toBe(1)
    expect(loader.getSnapshot(target).complete).toBe(true)
  })
})

describe("native selection recovery cache boundary", () => {
  afterEach(() => clearRuntimeSessionPrefetch("runtime-a"))

  test("a prefetch cursor and snapshot cannot cover a missing visible transcript", async () => {
    const read = nativeSnapshot()
    let reads = 0
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => { reads++; return read } }) })
    setSessionPrefetch({ ...target, runtimeKey: "runtime-a", limit: 100, complete: true })
    store.setState({ snapshot: { [target.sessionId]: read } })
    expect(loader.getSnapshot(target).resolved).toBe(false)
    await loader.ensure(target)
    expect(reads).toBe(1)
    expect(store.getState().message[target.sessionId]).toEqual(read.messages)
    expect(loader.coversHistory(target)).toBe(true)

    store.setState({ message: {} })
    expect(loader.coversHistory(target)).toBe(false)
    await loader.ensure(target)
    expect(reads).toBe(2)
    expect(store.getState().message[target.sessionId]).toEqual(read.messages)
  })

  test("an already materialized empty transcript still counts as prefetched", async () => {
    let reads = 0
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async () => { reads++; return nativeSnapshot() } }) })
    setSessionPrefetch({ ...target, runtimeKey: "runtime-a", limit: 0, complete: true })
    store.setState({ snapshot: { [target.sessionId]: nativeSnapshot(target.sessionId, []) }, message: { [target.sessionId]: [] } })
    await loader.ensure(target)
    expect(loader.coversHistory(target)).toBe(true)
    expect(reads).toBe(0)
  })

  test("invalidates speculative coverage without requiring a materialized loader entry", () => {
    const { loader } = setup()
    const other = { ...target, sessionId: "session-other" }
    setSessionPrefetch({ ...target, runtimeKey: "runtime-a", limit: 100, complete: true })
    setSessionPrefetch({ ...other, runtimeKey: "runtime-a", limit: 100, complete: true })
    loader.invalidateSession(target)
    expect(getSessionPrefetch(target.directory, target.sessionId, "runtime-a")).toBeUndefined()
    expect(getSessionPrefetch(other.directory, other.sessionId, "runtime-a")?.complete).toBe(true)
  })

  test("discarded optimistic shadows cannot reappear after an empty authoritative selection", async () => {
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async sessionId => nativeSnapshot(sessionId, []) }) })
    const other = { ...target, sessionId: "session-other" }
    const discarded = nativeMessage(target.sessionId, "discarded", 1)
    const unrelated = nativeMessage(other.sessionId, "unrelated", 1)
    loader.optimisticAdd({ ...target, message: discarded })
    loader.optimisticAdd({ ...other, message: unrelated })
    const unrelatedMessages = store.getState().message[other.sessionId]
    loader.invalidateSession(target)
    await loader.refresh(target)
    expect(store.getState().message[target.sessionId]).toEqual([])
    expect(store.getState().partOwner[target.sessionId]).toEqual({})
    expect(store.getState().message[other.sessionId]).toBe(unrelatedMessages)
    await loader.refresh(other)
    expect(store.getState().message[other.sessionId]).toEqual([unrelated])
  })

  test("a no-op visible selection still clears discarded shadows and speculation", async () => {
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async sessionId => nativeSnapshot(sessionId, []) }) })
    loader.optimisticAdd({ ...target, message: nativeMessage(target.sessionId, "discarded", 1) })
    store.setState({ message: { [target.sessionId]: [] } })
    setSessionPrefetch({ ...target, runtimeKey: "runtime-a", limit: 100, complete: true })
    loader.invalidateSession(target)
    expect(getSessionPrefetch(target.directory, target.sessionId, "runtime-a")).toBeUndefined()
    await loader.refresh(target)
    expect(store.getState().message[target.sessionId]).toEqual([])
  })

  test("selection invalidation preserves only explicitly retained optimistic records", async () => {
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: async sessionId => nativeSnapshot(sessionId, []) }) })
    const retained = nativeMessage(target.sessionId, "retained", 1)
    const discarded = nativeMessage(target.sessionId, "discarded", 2)
    loader.optimisticAdd({ ...target, message: retained })
    loader.optimisticAdd({ ...target, message: discarded })
    loader.invalidateSession(target, [retained])
    await loader.refresh(target)
    expect(store.getState().message[target.sessionId]).toEqual([retained])
    expect(store.getState().partOwner[target.sessionId]).toEqual({ "part-retained": "retained" })
  })

  test("a fresh branch and epoch win over a snapshot started before selection invalidation", async () => {
    const old = deferred<SessionSnapshot>()
    const selected = nativeSnapshot(target.sessionId, [nativeMessage(target.sessionId, "selected", 1)])
    selected.session.epoch = "epoch-selected"
    selected.branch = { branchId: "branch-selected", branchVersion: "2", leafMessageId: "selected" }
    selected.cursor = "opaque-selected-stream-cursor"
    let calls = 0
    const { loader, store } = setup({ client: nativeClient({ getSnapshot: () => ++calls === 1 ? old.promise : Promise.resolve(selected) }) })
    const obsolete = loader.refresh(target)
    loader.invalidateSession(target)
    await loader.refresh(target)
    const committed = store.getState()
    old.resolve(nativeSnapshot(target.sessionId, [nativeMessage(target.sessionId, "discarded", 2)]))
    await obsolete
    expect(store.getState()).toBe(committed)
    expect(store.getState().message[target.sessionId]?.map(message => message.messageId)).toEqual(["selected"])
    expect(store.getState().snapshot[target.sessionId]?.branch).toEqual(selected.branch)
    expect(store.getState().sessionEpoch[target.sessionId]).toBe("epoch-selected")
    expect(store.getState().sessionCursor[target.sessionId]).toBe(selected.cursor)
  })

  test("a selected branch retaining earlier history replaces the old cursor with its own authority", async () => {
    const previous = historyWindow()
    const kept = nativeMessage(target.sessionId, "kept", 10)
    const older = nativeMessage(target.sessionId, "older-selected", 1)
    const selected = nativeSnapshot(target.sessionId, [kept])
    selected.branch = { branchId: "selected-branch", branchVersion: "2", leafMessageId: kept.messageId }
    selected.window.hasEarlier = true
    let current = previous
    const cursors: Array<string | undefined> = []
    const { loader, store } = setup({
      client: nativeClient({
        getSnapshot: async () => current,
        getHistory: async (_id, options) => {
          cursors.push(options?.cursor)
          return options?.cursor
            ? nativeHistory([older], null, selected)
            : nativeHistory(current.messages, current === previous ? "previous-branch-cursor" : "selected-branch-cursor", current)
        },
      })
    })
    await loader.ensure(target)
    expect(loader.getSnapshot(target).cursor).toBe("previous-branch-cursor")
    loader.invalidateSession(target, [kept])
    expect(loader.getSnapshot(target)).toMatchObject({ resolved: false, cursor: undefined, complete: false })
    current = selected
    cleanups.push(loader.retainSessionHistory(target))
    await loader.refresh(target)
    expect(store.getState().message[target.sessionId]).toEqual([kept])
    expect(loader.getSnapshot(target)).toMatchObject({ resolved: true, cursor: "selected-branch-cursor", complete: false })
    await loader.loadOlder(target)
    expect(cursors).toEqual([undefined, undefined, "selected-branch-cursor"])
    expect(store.getState().message[target.sessionId]).toEqual([older, kept])
    expect(loader.getSnapshot(target).complete).toBe(true)
  })

  test("an empty selected branch resets prior history completeness and never reuses its cursor", async () => {
    const previous = historyWindow()
    let current = previous
    const history = nativeClient({
      getSnapshot: async () => current,
      getHistory: async () => nativeHistory(previous.messages, "old-branch-cursor", previous),
    })
    const { loader, store } = setup({ client: history })
    await loader.ensure(target)
    expect(loader.getSnapshot(target)).toMatchObject({ resolved: true, cursor: "old-branch-cursor", complete: false })
    loader.invalidateSession(target)
    expect(loader.getSnapshot(target)).toMatchObject({ resolved: false, cursor: undefined, complete: false })
    current = nativeSnapshot(target.sessionId, [])
    current.branch = { branchId: "empty-selected-branch", branchVersion: "2", leafMessageId: null }
    await loader.refresh(target)
    expect(store.getState().message[target.sessionId]).toEqual([])
    expect(loader.getSnapshot(target)).toMatchObject({ resolved: true, cursor: undefined, complete: true })
  })
})

describe("history-only canonical child sessions", () => {
  const childTarget = { directory: "/loader-repo", sessionId: "history-only-child" }
  function seedChild() {
    const original = useGlobalSessionsStore.getState()
    const child = { ...nativeHostSession(nativeSnapshot(childTarget.sessionId)), parentSessionId: "session-root", rootSessionId: "session-root" }
    useGlobalSessionsStore.getState().upsertSession(child)
    cleanups.push(() => useGlobalSessionsStore.setState(original))
    return child
  }

  test("opens and paginates using history and the projected Host row, without snapshot or journal attachment", async () => {
    const child = seedChild()
    const recent = nativeMessage(childTarget.sessionId, "recent", 2)
    const older = nativeMessage(childTarget.sessionId, "older", 1)
    const calls: Array<string | undefined> = []
    let forbiddenCalls = 0
    const forbidden = async () => { forbiddenCalls += 1; throw new Error("Child snapshot/metadata/queue is unavailable") }
    let snapshotCallbacks = 0
    const { loader, store } = setup({
      onSnapshot: () => { snapshotCallbacks += 1 }, client: nativeClient({
        getSnapshot: forbidden, getSessionMetadata: forbidden, getQueue: forbidden,
        getHistory: async (sessionId, options) => {
          expect(sessionId).toBe(childTarget.sessionId)
          calls.push(options?.cursor)
          return nativeHistory(options?.cursor ? [older] : [recent], options?.cursor ? null : "older-page", nativeSnapshot(childTarget.sessionId))
        },
      })
    })
    await loader.ensure(childTarget)
    expect(store.getState().session.find(row => row.sessionId === childTarget.sessionId)).toEqual(child)
    expect(store.getState().message[childTarget.sessionId]).toEqual([recent])
    expect(store.getState().snapshot[childTarget.sessionId]).toBeUndefined()
    expect(store.getState().sessionCursor[childTarget.sessionId]).toBeUndefined()
    expect(loader.getSnapshot(childTarget)).toMatchObject({ status: "ready", resolved: true, complete: false, cursor: "older-page" })
    await loader.loadOlder(childTarget)
    expect(store.getState().message[childTarget.sessionId]).toEqual([older, recent])
    expect(loader.getSnapshot(childTarget)).toMatchObject({ status: "ready", complete: true })
    expect(calls).toEqual([undefined, "older-page"])
    expect(snapshotCallbacks).toBe(0)
    expect(forbiddenCalls).toBe(0)
  })

  test("history failure preserves previous child messages", async () => {
    seedChild()
    const error = new Error("child history unavailable")
    const { loader, store } = setup({ client: nativeClient({ getHistory: async () => { throw error } }) })
    const messages = [nativeMessage(childTarget.sessionId)]
    store.setState({ message: { [childTarget.sessionId]: messages } })
    await loader.refresh(childTarget)
    expect(store.getState().message[childTarget.sessionId]).toBe(messages)
    expect(loader.getSnapshot(childTarget)).toMatchObject({ status: "error", error })
  })

  test("runtime reconfiguration rejects a delayed child history response", async () => {
    seedChild()
    const pending = deferred<HistoryPage>()
    const { loader, store } = setup({ client: nativeClient({ getHistory: () => pending.promise }) })
    const loading = loader.ensure(childTarget)
    loader.configure({ runtimeKey: "runtime-b", client: nativeClient() })
    pending.resolve(nativeHistory([nativeMessage(childTarget.sessionId)], null, nativeSnapshot(childTarget.sessionId)))
    await loading
    expect(store.getState().message[childTarget.sessionId]).toBeUndefined()
    expect(store.getState().snapshot[childTarget.sessionId]).toBeUndefined()
  })

  test("older child history rejects another branch and preserves the visible page", async () => {
    seedChild()
    const recent = nativeMessage(childTarget.sessionId, "recent", 2)
    const { loader, store } = setup({
      client: nativeClient({
        getHistory: async (_sessionId, options) => {
          const page = nativeHistory([recent], options?.cursor ? null : "older-page", nativeSnapshot(childTarget.sessionId))
          if (options?.cursor) page.branch = { ...page.branch, branchVersion: "2" }
          return page
        }
      })
    })
    await loader.ensure(childTarget)
    const previous = store.getState().message[childTarget.sessionId]
    await loader.loadOlder(childTarget)
    expect(loader.getSnapshot(childTarget).status).toBe("error")
    expect(store.getState().message[childTarget.sessionId]).toBe(previous)
  })

  test("a refresh re-reads the running child's tail, updates in-place content, and keeps paged history", async () => {
    seedChild()
    const older = nativeMessage(childTarget.sessionId, "older", 1)
    const running = nativeMessage(childTarget.sessionId, "running", 2, "assistant")
    const grown = nativeMessage(childTarget.sessionId, "grown", 3, "assistant")
    // The running message gains a completed part between reads, exactly what a
    // live stream would have patched in for a root session.
    const runningUpdated = { ...running, parts: [...running.parts, { type: "text" as const, partId: "part-running-late", content: "late" }] }
    let phase: "initial" | "grown" = "initial"
    const { loader, store } = setup({
      client: nativeClient({
        getHistory: async (_sessionId, options) => {
          if (options?.cursor) return nativeHistory([older], null, nativeSnapshot(childTarget.sessionId))
          return nativeHistory(phase === "initial" ? [running] : [runningUpdated, grown], phase === "initial" ? "forward-page" : null, nativeSnapshot(childTarget.sessionId))
        },
      })
    })
    await loader.ensure(childTarget)
    expect(store.getState().message[childTarget.sessionId]).toEqual([running])
    expect(loader.getSnapshot(childTarget)).toMatchObject({ complete: false, cursor: "forward-page" })
    // Paging forward retains the older page in the visible transcript.
    await loader.loadOlder(childTarget)
    expect(store.getState().message[childTarget.sessionId]?.map(message => message.messageId)).toEqual(["older", "running"])
    // The refresh re-reads the first page only: the paged-forward older message
    // stays visible, the running message picks up its late part, and the new
    // tail message joins in order.
    phase = "grown"
    await loader.refresh(childTarget)
    const messages = store.getState().message[childTarget.sessionId] ?? []
    expect(messages.map(message => message.messageId)).toEqual(["older", "running", "grown"])
    expect(messages.find(message => message.messageId === "running")?.parts).toEqual(runningUpdated.parts)
    // The first page now covers the transcript, so pagination settles complete.
    expect(loader.getSnapshot(childTarget)).toMatchObject({ status: "ready", complete: true })
  })

  test("an unchanged refresh preserves the message array identity", async () => {
    seedChild()
    const recent = nativeMessage(childTarget.sessionId, "recent", 2)
    const { loader, store } = setup({
      client: nativeClient({
        getHistory: async () => nativeHistory([recent], null, nativeSnapshot(childTarget.sessionId)),
      })
    })
    await loader.ensure(childTarget)
    const before = store.getState().message[childTarget.sessionId]
    await loader.refresh(childTarget)
    expect(store.getState().message[childTarget.sessionId]).toBe(before)
    expect(store.getState().message[childTarget.sessionId]?.[0]).toBe(before?.[0])
  })
})

describe("subagent children known only through the live subagent index", () => {
  const subagentChild = { directory: "/loader-repo", sessionId: "vibe-child" }
  let subagentManager: ChildStoreManager | null = null
  function setupSubagent(configuration: Partial<LoaderConfiguration>) {
    subagentManager = new ChildStoreManager()
    const client = configuration.client ?? nativeClient()
    const loader = new SessionMessageLoader(subagentManager, { runtimeKey: "runtime-a", ...configuration, client })
    cleanups.push(() => { loader.dispose(); subagentManager?.disposeAll(); subagentManager = null })
    const store = subagentManager.ensureChild(subagentChild.directory, { bootstrap: false })
    const originalGlobal = useGlobalSessionsStore.getState()
    const originalSubagents = useSubagentsStore.getState()
    cleanups.push(() => { useSubagentsStore.setState(originalSubagents); useGlobalSessionsStore.setState(originalGlobal) })
    // The child is never projected; only its parent and the live subagent row exist.
    store.setState({ session: [{ ...nativeHostSession(nativeSnapshot("session-root")), sessionId: "session-root", parentSessionId: undefined, rootSessionId: "session-root" }] })
    useSubagentsStore.getState().applySubagentUpdate("session-root", {
      subagentId: "subagent-a", parentSessionId: "session-root", childSessionId: subagentChild.sessionId,
      role: "coder", status: "running",
    })
    return { loader, store }
  }

  test("loads history without snapshot, metadata, queue or snapshot reporting", async () => {
    const recent = nativeMessage(subagentChild.sessionId, "recent", 2)
    let forbiddenCalls = 0
    let snapshotCallbacks = 0
    const forbidden = async () => { forbiddenCalls += 1; throw new Error("Child snapshot/metadata/queue is unavailable") }
    const { loader, store } = setupSubagent({
      onSnapshot: () => { snapshotCallbacks += 1 },
      client: nativeClient({
        getSnapshot: forbidden, getSessionMetadata: forbidden, getQueue: forbidden,
        getHistory: async (sessionId, options) => {
          expect(sessionId).toBe(subagentChild.sessionId)
          return nativeHistory(options?.cursor ? [] : [recent], options?.cursor ? null : "older-page", nativeSnapshot(subagentChild.sessionId))
        },
      }),
    })
    await loader.ensure(subagentChild)
    expect(forbiddenCalls).toBe(0)
    expect(snapshotCallbacks).toBe(0)
    expect(store.getState().message[subagentChild.sessionId]).toEqual([recent])
    expect(store.getState().snapshot[subagentChild.sessionId]).toBeUndefined()
    expect(store.getState().sessionCursor[subagentChild.sessionId]).toBeUndefined()
    expect(loader.getSnapshot(subagentChild)).toMatchObject({ status: "ready", resolved: true, complete: false })
    // The projection carries the parent's workspace identity so the row is a
    // usable child record rather than a guessed one.
    expect(store.getState().session.find(row => row.sessionId === subagentChild.sessionId)).toMatchObject({
      parentSessionId: "session-root", workspaceId: "workspace-a",
    })
  })

  test("a child history failure reports the real error instead of empty success", async () => {
    const error = new Error("child history unavailable")
    const { loader, store } = setupSubagent({ client: nativeClient({ getHistory: async () => { throw error } }) })
    await loader.ensure(subagentChild)
    expect(store.getState().message[subagentChild.sessionId]).toBeUndefined()
    expect(loader.getSnapshot(subagentChild)).toMatchObject({ status: "error", error })
  })

  test("a child history load keeps the child's own identity, never the parent's cursor", async () => {
    const { loader, store } = setupSubagent({})
    // A running subagent belongs to a live root: its own run is the root's run.
    const runningParent = { ...nativeHostSession(nativeSnapshot("session-root")), sessionId: "session-root", parentSessionId: undefined, rootSessionId: "session-root", epoch: "root-epoch", headSequence: "41", runtimeStatus: "running" as const, activeRunId: "run-root" }
    store.setState({ session: [runningParent] })
    // The global cache still carries its own older copy of the parent. The
    // directory store is the live authority for this directory, so the child's
    // identity must come from the live row, not the cache copy.
    useGlobalSessionsStore.getState().upsertSession({ ...runningParent, epoch: "stale-epoch", headSequence: "0", runtimeStatus: "idle", activeRunId: null })
    useSubagentsStore.getState().applySubagentUpdate("session-root", {
      subagentId: "subagent-a", parentSessionId: "session-root", childSessionId: subagentChild.sessionId,
      role: "coder", status: "running", createdAt: 7, updatedAt: 8,
    })
    await loader.ensure(subagentChild)
    const row = store.getState().session.find(candidate => candidate.sessionId === subagentChild.sessionId)
    // The parent's epoch and head describe the parent's event stream. Copying
    // them claims the child is replaying events it never received.
    expect(row?.epoch).toBe(subagentChild.sessionId)
    expect(row?.headSequence).toBe("0")
    // The subagent record's own timestamps, not the parent's row age.
    expect(row?.createdAt).toBe(7)
    expect(row?.updatedAt).toBe(8)
    // Running because the subagent says it runs, not forced idle.
    expect(row).toMatchObject({ runtimeStatus: "running", activeRunId: "run-root" })
  })

  test("a live listed child keeps its own status instead of being clobbered by history", async () => {
    const pending = deferred<HistoryPage>()
    const { loader, store } = setupSubagent({ client: nativeClient({ getHistory: () => pending.promise }) })
    // Discovery lists the child as running in its own epoch while the history
    // read is in flight — the race a child spawning right now produces.
    const liveChild = { ...nativeHostSession(nativeSnapshot(subagentChild.sessionId)), parentSessionId: "session-root", rootSessionId: "session-root", epoch: "child-epoch", headSequence: "12", runtimeStatus: "running" as const, activeRunId: "run-child" }
    const loading = loader.ensure(subagentChild)
    store.setState({ session: [...store.getState().session, liveChild] })
    pending.resolve(nativeHistory([nativeMessage(subagentChild.sessionId)], null, nativeSnapshot(subagentChild.sessionId)))
    await loading
    expect(store.getState().message[subagentChild.sessionId]).toHaveLength(1)
    // The committed page must not rewrite the session row the projection now owns.
    expect(store.getState().session.find(candidate => candidate.sessionId === subagentChild.sessionId)).toBe(liveChild)
  })
})

describe("a rekeyed session retires its pre-branch id", () => {
  test("no read leaves the browser for an id the rekey retired, even when a deferred consumer lags", async () => {
    const retired = "session-before-promote"
    const minted = "session-after-promote"
    const requested: string[] = []
    const { loader } = setup({
      client: nativeClient({ getSnapshot: async (sessionId: string) => { requested.push(sessionId); return nativeSnapshot(sessionId) } }),
    })
    try {
      // The promote ack names the minted id; the selection moves with it, but a
      // deferred consumer keeps one pre-rekey commit and asks for the old one.
      retireSessionIdentity(retired, minted, "runtime-a")
      await loader.ensure({ directory: target.directory, sessionId: retired }, { reason: "navigation" })
      await loader.refresh({ directory: target.directory, sessionId: retired })
      await loader.prefetch({ directory: target.directory, sessionId: retired })
      await loader.ensure({ directory: target.directory, sessionId: retired }, { reason: "reactive" })
      // The Host and the service answer 404 for the retired id, so one request
      // for it is the one console error per promote this guard exists to stop.
      expect(requested).toEqual([])
      // The minted id still loads normally; the guard rejects only the retired one.
      await loader.ensure({ directory: target.directory, sessionId: minted }, { reason: "navigation" })
      expect(requested).toEqual([minted])
    } finally {
      resetSessionRekeyRegistry("runtime-a")
    }
  })
})
