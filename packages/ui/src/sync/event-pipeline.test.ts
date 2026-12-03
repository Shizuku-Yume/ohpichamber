import { describe, expect, spyOn, test } from "bun:test"
import type { CanonicalEvent, SessionSnapshot } from "@ohpichamber/agent-contract"
import type { CanonicalClient } from "@/api/canonicalClient"
import { createEventPipeline, createLiveChildTranscriptSync } from "./event-pipeline"
import type { SessionMessageTarget } from "./session-message-loader"

const target: SessionMessageTarget = { directory: "/repo", sessionId: "session-1" }
const snapshot: SessionSnapshot = {
  session: { sessionId: "session-1", projectId: "project-1", workspaceId: "workspace-1", displayPath: ".", rootSessionId: "session-1", createdAt: 1, updatedAt: 1, epoch: "epoch-1", headSequence: "4", runtimeStatus: "idle", activeRunId: null, mode: { kind: "main" } },
  cursor: "epoch-1:4", activeRun: null,
  branch: { branchId: "branch-1", branchVersion: "0", leafMessageId: null },
  window: { firstTurnId: null, lastTurnId: null, firstMessageId: null, lastMessageId: null, hasEarlier: false },
  turns: [], messages: [], approvals: [], questions: [], requestRecovery: { pendingSet: "replace", priorEpochs: "expired" },
}
const nativeEvent: CanonicalEvent = { sessionId: "session-1", epoch: "epoch-1", sequence: "5", timestamp: 5, type: "session.status", runtimeStatus: "idle", activeRunId: null }

const canonicalNotFound = { problem: { status: 404, code: "SESSION_NOT_FOUND" } }
function fakeClient() {
  let cleanupCount = 0
  let subscriptions = 0
  let cursor = ""
  let callback: ((event: CanonicalEvent) => void) | undefined
  let invalidated: (() => void) | undefined
  let failed: ((error: unknown) => void) | undefined
  const callbacks: ((event: CanonicalEvent) => void)[] = []
  const client = {
    subscribeSessionEvents(sessionId: string, eventCursor: string, onEvent: (event: CanonicalEvent) => void, onInvalidated: () => void, onError: (error: unknown) => void) {
      subscriptions += 1
      expect(sessionId).toBe(target.sessionId)
      cursor = eventCursor; callback = onEvent; invalidated = onInvalidated; failed = onError; callbacks.push(onEvent)
      return () => { cleanupCount += 1; callback = undefined }
    },
  } as unknown as CanonicalClient
  return { client, callbacks, fail: (error: unknown) => failed?.(error), emit: (event: CanonicalEvent) => callback?.(event), invalidate: () => invalidated?.(), counts: () => ({ cleanupCount, cursor, subscriptions }) }
}

function clock() {
  let next = 0
  const timers = new Map<number, { run: () => void; delay: number }>()
  const timeout = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, delay = 0) => {
    const id = ++next; timers.set(id, { run, delay }); return id
  }) as typeof setTimeout)
  const clear = spyOn(globalThis, "clearTimeout").mockImplementation(((id: number) => { timers.delete(id) }) as typeof clearTimeout)
  return {
    delays: () => [...timers.values()].map((timer) => timer.delay),
    run() { const first = timers.entries().next().value as [number, { run: () => void; delay: number }] | undefined; if (!first) throw new Error("No scheduled recovery"); timers.delete(first[0]); first[1].run() },
    restore() { timeout.mockRestore(); clear.mockRestore() },
  }
}

describe("native canonical event pipeline", () => {
  test("attaches from the snapshot cursor and forwards native events", () => {
    const fake = fakeClient()
    const batches: CanonicalEvent[][] = []
    const pipeline = createEventPipeline({ client: fake.client, isCurrent: () => true, onEvents: (_target, events) => { batches.push([...events]); return true }, recover: async () => { } })
    pipeline.attach(target, snapshot)
    fake.emit(nativeEvent)
    expect(fake.counts().cursor).toBe("epoch-1:4")
    expect(batches.flat()).toEqual([nativeEvent])
    pipeline.cleanup()
    expect(fake.counts().cleanupCount).toBe(1)
  })

  test("a cold snapshot without a worker does not request an event stream", () => {
    const fake = fakeClient()
    const pipeline = createEventPipeline({ client: fake.client, isCurrent: () => true, onEvents: () => true, recover: async () => { } })
    const cold = { ...snapshot, session: { ...snapshot.session, runtimeStatus: "unavailable" as const, activeRunId: null } }
    pipeline.attach(target, cold)
    expect(fake.counts().subscriptions).toBe(0)
    pipeline.cleanup()
    expect(fake.counts().cleanupCount).toBe(0)
  })

  test("destination attachment retires the source stream and rejects its late callbacks", () => {
    const fake = fakeClient()
    const received: SessionMessageTarget[] = []
    const pipeline = createEventPipeline({ client: fake.client, isCurrent: () => true, onEvents: (owner) => { received.push(owner); return true }, recover: async () => { } })
    const destination = { ...target, directory: "/destination" }
    try {
      pipeline.attach(target, snapshot)
      const oldCallback = fake.callbacks[0]
      pipeline.attach(destination, snapshot)
      expect(fake.counts().cleanupCount).toBe(1)
      oldCallback?.(nativeEvent)
      expect(received).toEqual([])
      fake.emit(nativeEvent)
      expect(received).toEqual([destination])
    } finally { pipeline.cleanup() }
    expect(fake.counts().cleanupCount).toBe(2)
  })

  test("invalidates and disposes the session stream without a second subscription", () => {
    const fake = fakeClient()
    const recovered: SessionMessageTarget[] = []
    const pipeline = createEventPipeline({ client: fake.client, isCurrent: () => true, onEvents: () => true, recover: async (value) => { recovered.push(value) } })
    pipeline.attach(target, snapshot)
    fake.invalidate()
    pipeline.cleanup()
    expect(recovered).toEqual([])
    expect(fake.counts().cleanupCount).toBe(1)
  })

  test("detach cancels callbacks so stale native events cannot publish", () => {
    const fake = fakeClient()
    const received: CanonicalEvent[] = []
    const pipeline = createEventPipeline({ client: fake.client, isCurrent: () => true, onEvents: (_target, events) => { received.push(...events); return true }, recover: async () => { } })
    pipeline.attach(target, snapshot)
    pipeline.detach(target)
    fake.emit(nativeEvent)
    expect(received).toEqual([])
    expect(fake.counts().cleanupCount).toBe(1)
  })

  test("reconnect interrupts backoff and keeps recovery single-flight", async () => {
    const time = clock()
    const fake = fakeClient()
    let finish!: () => void
    let recoveries = 0
    let disconnected = 0
    const pipeline = createEventPipeline({
      client: fake.client, isCurrent: () => true, onEvents: () => true,
      recover: () => { recoveries += 1; return new Promise<void>((resolve) => { finish = resolve }) }, onDisconnect: () => { disconnected += 1 }
    })
    try {
      pipeline.attach(target, snapshot)
      fake.fail(new TypeError("network"))
      expect(time.delays()).toEqual([250])
      pipeline.reconnect()
      expect(time.delays()).toEqual([0])
      time.run()
      pipeline.reconnect()
      expect(recoveries).toBe(1)
      expect(time.delays()).toEqual([])
      expect(disconnected).toBe(1)
      pipeline.attach(target, snapshot)
      finish(); await Promise.resolve()
      expect(time.delays()).toEqual([])
      fake.callbacks[0]!(nativeEvent)
      expect(fake.callbacks.length).toBe(2)
    } finally { pipeline.cleanup(); time.restore() }
  })

  test("permanent errors use the long cap and manual recovery cancels that wait", () => {
    const time = clock()
    const fake = fakeClient()
    const pipeline = createEventPipeline({ client: fake.client, isCurrent: () => true, onEvents: () => true, recover: async () => { } })
    try {
      pipeline.attach(target, snapshot)
      fake.fail(canonicalNotFound)
      expect(time.delays()).toEqual([60_000])
      pipeline.reconnect()
      expect(time.delays()).toEqual([0])
    } finally { pipeline.cleanup(); time.restore() }
  })

  test("gap recovery discards queued events and old-runtime recovery cannot retry", async () => {
    const time = clock()
    const fake = fakeClient()
    let current = true
    let reject!: (error: Error) => void
    let batches = 0
    const pipeline = createEventPipeline({ client: fake.client, isCurrent: () => current, onEvents: () => { batches += 1; return false }, recover: () => new Promise<void>((_resolve, failure) => { reject = failure }) })
    try {
      pipeline.attach(target, snapshot)
      fake.emit(nativeEvent)
      expect(time.delays()).toEqual([250])
      fake.callbacks[0]!(nativeEvent)
      expect(batches).toBe(1)
      time.run()
      current = false
      reject(new Error("obsolete runtime")); await Promise.resolve()
      expect(time.delays()).toEqual([])
    } finally { pipeline.cleanup(); time.restore() }
  })

  test("detach aborts retry and directory eviction preserves unrelated streams", () => {
    const time = clock()
    const fake = fakeClient()
    const pipeline = createEventPipeline({ client: fake.client, isCurrent: () => true, onEvents: () => true, recover: async () => { } })
    try {
      pipeline.attach(target, snapshot)
      pipeline.attach({ ...target, directory: "/other" }, snapshot)
      pipeline.clearDirectory(target.directory)
      expect(fake.counts().cleanupCount).toBe(1)
      fake.invalidate()
      expect(time.delays()).toEqual([250])
      pipeline.detach({ ...target, directory: "/other" })
      expect(time.delays()).toEqual([])
    } finally { pipeline.cleanup(); time.restore() }
  })

  test("feeding a delta every 5 ms flushes every 33 ± 5 ms", () => {
    let currentTime = 1000
    const dateSpy = spyOn(Date, "now").mockImplementation(() => currentTime)
    type ScheduledTimer = { run: () => void; time: number }
    const timerBox = { current: null as ScheduledTimer | null }
    const timeoutSpy = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, delay = 0) => {
      timerBox.current = { run, time: currentTime + delay }
      return 1
    }) as typeof setTimeout)
    const clearSpy = spyOn(globalThis, "clearTimeout").mockImplementation((() => {
      timerBox.current = null
    }) as typeof clearTimeout)

    const fake = fakeClient()
    const flushTimes: number[] = []
    const pipeline = createEventPipeline({
      client: fake.client,
      isCurrent: () => true,
      onEvents: () => {
        flushTimes.push(currentTime)
        return true
      },
      recover: async () => { },
    })

    try {
      pipeline.attach(target, snapshot)
      let seq = 5
      // Feed events every 5 ms for 150 ms
      for (let step = 0; step < 30; step++) {
        currentTime += 5
        if (timerBox.current && currentTime >= timerBox.current.time) {
          const { run } = timerBox.current
          timerBox.current = null
          run()
        }
        fake.emit({ ...nativeEvent, sequence: String(seq++) })
      }
      if (timerBox.current) {
        currentTime = timerBox.current.time
        const { run } = timerBox.current
        timerBox.current = null
        run()
      }
      expect(flushTimes.length).toBeGreaterThanOrEqual(4)
      const intervals: number[] = []
      for (let i = 1; i < flushTimes.length; i++) {
        intervals.push(flushTimes[i] - flushTimes[i - 1])
      }
      for (const interval of intervals) {
        expect(interval).toBeGreaterThanOrEqual(28)
        expect(interval).toBeLessThanOrEqual(38)
      }
    } finally {
      pipeline.cleanup()
      dateSpy.mockRestore()
      timeoutSpy.mockRestore()
      clearSpy.mockRestore()
    }
  })
})

describe("live child transcript sync", () => {
  const flushMicrotasks = async () => {
    for (let round = 0; round < 5; round += 1) await Promise.resolve()
  }

  test("progress refreshes immediately first, then coalesces streaming-frequency updates", async () => {
    let currentTime = 10_000
    const dateSpy = spyOn(Date, "now").mockImplementation(() => currentTime)
    const timers = new Map<number, { run: () => void; delay: number; at: number }>()
    let nextTimer = 0
    const timeoutSpy = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, delay = 0) => {
      const id = ++nextTimer
      timers.set(id, { run, delay, at: currentTime + delay })
      return id
    }) as typeof setTimeout)
    const clearSpy = spyOn(globalThis, "clearTimeout").mockImplementation(((id: number) => { timers.delete(id) }) as typeof clearTimeout)
    const refreshed: number[] = []
    const sync = createLiveChildTranscriptSync(() => {
      refreshed.push(currentTime)
      return Promise.resolve()
    })
    try {
      sync.noteProgress("parent", "child")
      expect(refreshed).toEqual([10_000])
      // Streaming-frequency progress inside the interval coalesces: each event
      // arrives after the previous instant read settled, so the throttle
      // schedules exactly one timer instead of one refresh per event.
      for (let step = 0; step < 20; step += 1) {
        currentTime += 50
        sync.noteProgress("parent", "child")
        await flushMicrotasks()
      }
      expect(refreshed).toEqual([10_000])
      expect(timers.size).toBe(1)
      const scheduled = [...timers.values()][0]!
      expect(scheduled.at).toBe(12_000)
      // Fire the timer at its scheduled time: exactly one catch-up refresh.
      currentTime = scheduled.at
      timers.clear()
      scheduled.run()
      expect(refreshed).toEqual([10_000, 12_000])
      await flushMicrotasks()
      expect(refreshed).toEqual([10_000, 12_000])
      sync.clear()
    } finally {
      sync.clear()
      dateSpy.mockRestore()
      timeoutSpy.mockRestore()
      clearSpy.mockRestore()
    }
  })

  test("an update arriving during an in-flight refresh runs once after it settles", async () => {
    let currentTime = 10_000
    const dateSpy = spyOn(Date, "now").mockImplementation(() => currentTime)
    const timers = new Map<number, { run: () => void; delay: number; at: number }>()
    let nextTimer = 0
    const timeoutSpy = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, delay = 0) => {
      const id = ++nextTimer
      timers.set(id, { run, delay, at: currentTime + delay })
      return id
    }) as typeof setTimeout)
    const clearSpy = spyOn(globalThis, "clearTimeout").mockImplementation(((id: number) => { timers.delete(id) }) as typeof clearTimeout)
    const gate = Promise.withResolvers<void>()
    const calls: number[] = []
    let first = true
    const sync = createLiveChildTranscriptSync(() => {
      calls.push(currentTime)
      if (!first) return Promise.resolve()
      first = false
      return gate.promise
    })
    try {
      sync.noteProgress("parent", "child")
      // The in-flight read spans the whole throttle window while progress keeps
      // arriving; none of it starts a second read.
      for (let step = 0; step < 30; step += 1) {
        currentTime += 100
        sync.noteProgress("parent", "child")
      }
      expect(calls).toEqual([10_000])
      expect(timers.size).toBe(0)
      gate.resolve()
      await flushMicrotasks()
      // The read covered 3 s of progress, past the throttle interval since its
      // own start: the trailing refresh fires immediately, exactly once.
      expect(calls).toEqual([10_000, 13_000])
      await flushMicrotasks()
      expect(calls).toEqual([10_000, 13_000])
    } finally {
      sync.clear()
      dateSpy.mockRestore()
      timeoutSpy.mockRestore()
      clearSpy.mockRestore()
    }
  })


  test("lanes are independent per child and the parent's own id is never refreshed", async () => {
    const calls: string[] = []
    const sync = createLiveChildTranscriptSync((childSessionId) => {
      calls.push(childSessionId)
      return Promise.resolve()
    })
    try {
      sync.noteProgress("parent", "child-a")
      sync.noteProgress("parent", "child-b")
      sync.noteProgress("parent", "parent")
      sync.noteProgress("parent", "")
      expect(calls).toEqual(["child-a", "child-b"])
    } finally {
      sync.clear()
    }
  })

  test("a failed refresh neither throws nor blocks the next progress refresh", async () => {
    let currentTime = 10_000
    const dateSpy = spyOn(Date, "now").mockImplementation(() => currentTime)
    let failures = 0
    const calls: number[] = []
    const sync = createLiveChildTranscriptSync(() => {
      calls.push(failures)
      failures += 1
      return failures === 1 ? Promise.reject(new Error("history unavailable")) : Promise.resolve()
    })
    try {
      sync.noteProgress("parent", "child")
      await flushMicrotasks()
      expect(calls).toEqual([0])
      // Once the throttle window has passed, fresh progress re-reads even
      // though the previous read failed.
      currentTime += 2_100
      sync.noteProgress("parent", "child")
      await flushMicrotasks()
      expect(calls).toEqual([0, 1])
    } finally {
      sync.clear()
      dateSpy.mockRestore()
    }
  })
})
