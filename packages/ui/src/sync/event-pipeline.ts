import { isServerOffline } from "@/lib/server-offline"
import type { CanonicalEvent, SessionRuntimeStatus, SessionSnapshot } from "@ohpichamber/agent-contract"
import type { CanonicalClient } from "@/api/canonicalClient"
import type { SessionMessageTarget } from "./session-message-loader"

const FLUSH_FRAME_MS = 33
// A running child reports progress at streaming frequency; its opened
// transcript re-reads at most this often while events keep arriving.
const LIVE_CHILD_TRANSCRIPT_MIN_INTERVAL_MS = 2_000
const RETRY_BACKOFF_BASE_MS = 250
const RETRY_BACKOFF_CAP_VISIBLE_MS = 5_000
const RETRY_BACKOFF_CAP_BACKGROUND_MS = 60_000

type SessionStream = {
  target: SessionMessageTarget
  cleanup: (() => void) | null
  timer: number | NodeJS.Timeout | undefined
  flushTimer: number | NodeJS.Timeout | undefined
  pending: CanonicalEvent[]
  generation: number
  failures: number
  lastFlushAt: number
  recovering: boolean
  disconnected: boolean
}

export type EventPipelineInput = {
  client: CanonicalClient
  isCurrent: () => boolean
  onEvents: (target: SessionMessageTarget, events: readonly CanonicalEvent[]) => boolean
  recover: (target: SessionMessageTarget) => Promise<"cold" | void>
  onDisconnect?: (target: SessionMessageTarget, error?: unknown) => void
}

export type EventPipelineAttachTarget = {
  cursor: string
  session: { sessionId: string; runtimeStatus: SessionRuntimeStatus }
}

export type EventPipeline = {
  attach: (target: SessionMessageTarget, snapshot: SessionSnapshot | EventPipelineAttachTarget) => void
  invalidate: (target: SessionMessageTarget) => void
  detach: (target: SessionMessageTarget) => void
  has: (target: SessionMessageTarget) => boolean
  clearDirectory: (directory: string) => void
  reconnect: () => void
  reconcileResume: (target: SessionMessageTarget, behind: boolean) => void
  cleanup: () => void
}
/**
 * A child session has no event stream of its own; its opened transcript stays
 * fresh by re-reading the history route while its parent reports it running.
 * Progress events arrive at streaming frequency, so refreshes coalesce into
 * one in-flight load and re-arm at most once per interval per child.
 */
export type LiveChildTranscriptSync = {
  noteProgress: (parentSessionId: string, childSessionId: string) => void
  clear: () => void
}

/**
 * Creates the coalescer. `refresh` starts the loader's child history read and
 * returns its promise; the coalescer stays single-flight per child, so a
 * stream of progress events produces at most one refresh per interval.
 */
export function createLiveChildTranscriptSync(refresh: (childSessionId: string) => Promise<void>): LiveChildTranscriptSync {
  type Lane = { timer: number | NodeJS.Timeout | undefined; inflight: boolean; queued: boolean; lastStartedAt: number }
  const lanes = new Map<string, Lane>()
  const laneFor = (childSessionId: string): Lane => {
    const existing = lanes.get(childSessionId)
    if (existing) return existing
    const lane: Lane = { timer: undefined, inflight: false, queued: false, lastStartedAt: 0 }
    lanes.set(childSessionId, lane)
    return lane
  }
  const start = (childSessionId: string, lane: Lane) => {
    lane.queued = false
    lane.inflight = true
    lane.lastStartedAt = Date.now()
    // This runs inside the parent's event batch: a throwing refresh must never
    // break the reducer, and the lane must never stick in-flight.
    let pending: Promise<void>
    try {
      pending = refresh(childSessionId)
    } catch {
      lane.inflight = false
      return
    }
    void pending.catch(() => undefined).then(() => {
      lane.inflight = false
      if (lane.queued && lanes.get(childSessionId) === lane) noteProgress(childSessionId, lane)
    })
  }
  const noteProgress = (childSessionId: string, lane: Lane) => {
    lane.queued = true
    if (lane.inflight || lane.timer !== undefined) return
    const remaining = LIVE_CHILD_TRANSCRIPT_MIN_INTERVAL_MS - (Date.now() - lane.lastStartedAt)
    if (remaining <= 0) start(childSessionId, lane)
    else lane.timer = setTimeout(() => {
      lane.timer = undefined
      if (!lane.queued || lane.inflight || lanes.get(childSessionId) !== lane) return
      start(childSessionId, lane)
    }, remaining)
  }
  return {
    noteProgress(parentSessionId, childSessionId) {
      if (!childSessionId || childSessionId === parentSessionId) return
      noteProgress(childSessionId, laneFor(childSessionId))
    },
    clear() {
      for (const lane of lanes.values()) clearTimeout(lane.timer)
      lanes.clear()
    },
  }
}


/** One session stream and one recovery owner; no event translation or SDK transport. */
export function createEventPipeline(input: EventPipelineInput): EventPipeline {
  const streams = new Map<string, SessionStream>()
  const awaitingDiscovery = new WeakSet<SessionStream>()
  let disposed = false
  const key = (target: SessionMessageTarget) => `${target.directory}\n${target.sessionId}`
  const current = (stream: SessionStream) => !disposed && input.isCurrent() && streams.get(key(stream.target)) === stream

  const disconnect = (stream: SessionStream) => {
    awaitingDiscovery.delete(stream)
    stream.generation += 1
    stream.cleanup?.()
    stream.cleanup = null
    stream.recovering = false
    clearTimeout(stream.flushTimer)
    stream.flushTimer = undefined
    stream.pending = []
  }

  const scheduleRecovery = (stream: SessionStream, error?: unknown, immediate = false) => {
    if (!current(stream) || stream.recovering) return
    disconnect(stream)
    if (!stream.disconnected) {
      stream.disconnected = true
      input.onDisconnect?.(stream.target, error)
    }
    if (stream.timer !== undefined) return
    const offline = isServerOffline()
    const background = typeof document !== "undefined" && document.visibilityState !== "visible"
    const problemValue = typeof error === "object" && error !== null && "problem" in error ? error.problem : undefined
    const problem = typeof problemValue === "object" && problemValue !== null && "status" in problemValue && "code" in problemValue ? problemValue : undefined
    const statusValue = problem?.status
    const status = typeof statusValue === "number" ? statusValue : undefined
    const code = problem?.code
    const permanent = status !== undefined && status >= 400 && status < 500
      && status !== 408 && status !== 429 && code !== "RESYNC_REQUIRED"
    const cap = background || offline ? RETRY_BACKOFF_CAP_BACKGROUND_MS : RETRY_BACKOFF_CAP_VISIBLE_MS
    const delay = immediate ? 0 : offline || permanent ? RETRY_BACKOFF_CAP_BACKGROUND_MS
      : Math.min(cap, RETRY_BACKOFF_BASE_MS * 2 ** Math.min(stream.failures++, 8))
    stream.timer = setTimeout(() => {
      stream.timer = undefined
      if (!current(stream)) return
      stream.recovering = true
      const generation = stream.generation
      void input.recover(stream.target).then((outcome) => {
        if (stream.generation !== generation || !current(stream)) return
        if (outcome === "cold") return remove(stream)
        stream.recovering = false
        if (!stream.cleanup) scheduleRecovery(stream)
      }, (cause: unknown) => {
        if (stream.generation !== generation || !current(stream)) return
        stream.recovering = false
        scheduleRecovery(stream, cause)
      })
    }, delay)
  }

  const flush = (stream: SessionStream) => {
    stream.flushTimer = undefined
    if (!current(stream) || !stream.pending.length) return
    const events = stream.pending
    stream.pending = []
    stream.lastFlushAt = Date.now()
    if (!input.onEvents(stream.target, events)) scheduleRecovery(stream)
    else stream.failures = 0
  }

  const attach = (target: SessionMessageTarget, snapshot: SessionSnapshot | EventPipelineAttachTarget) => {
    if (disposed || !input.isCurrent() || target.sessionId !== snapshot.session.sessionId) return
    // A cold snapshot has no worker-owned stream; subscribing would 404 and
    // start no worker. The next snapshot after a mutation re-attaches.
    if (snapshot.session.runtimeStatus === 'unavailable') return
    for (const existing of streams.values()) {
      if (existing.target.sessionId === target.sessionId && existing.target.directory !== target.directory) remove(existing)
    }
    let stream = streams.get(key(target))
    if (!stream) {
      stream = { target, cleanup: null, timer: undefined, flushTimer: undefined, pending: [], generation: 0, failures: 0, lastFlushAt: 0, recovering: false, disconnected: false }
      streams.set(key(target), stream)
    }
    disconnect(stream)
    clearTimeout(stream.timer)
    stream.timer = undefined
    const owner = stream
    owner.recovering = false
    owner.disconnected = false
    const generation = owner.generation
    const valid = () => current(owner) && owner.generation === generation
    // Snapshot cursor is returned by the Host; pagination cursors never enter SSE.
    try {
      const cleanup = input.client.subscribeSessionEvents(target.sessionId, snapshot.cursor, (event) => {
        if (!valid()) return
        if (event.sessionId !== target.sessionId) { scheduleRecovery(owner); return }
        owner.pending.push(event)
        const remaining = FLUSH_FRAME_MS - (Date.now() - owner.lastFlushAt)
        if (remaining <= 0) flush(owner)
        else if (owner.flushTimer === undefined) owner.flushTimer = setTimeout(() => flush(owner), remaining)
      }, () => {
        if (valid()) scheduleRecovery(owner)
      }, (error) => {
        if (valid()) scheduleRecovery(owner, error)
      })
      if (valid()) owner.cleanup = cleanup
      else cleanup()
    } catch (error) {
      if (valid()) scheduleRecovery(owner, error)
    }
  }

  const remove = (stream: SessionStream) => {
    disconnect(stream)
    clearTimeout(stream.timer)
    stream.timer = undefined
    streams.delete(key(stream.target))
  }

  return {
    attach,
    invalidate(target) { const stream = streams.get(key(target)); if (stream) scheduleRecovery(stream) },
    detach(target) { const stream = streams.get(key(target)); if (stream) remove(stream) },
    has(target) { return streams.has(key(target)) },
    clearDirectory(directory) { for (const stream of streams.values()) if (stream.target.directory === directory) remove(stream) },
    reconnect() {
      for (const stream of streams.values()) {
        if (stream.timer === undefined && !stream.disconnected) {
          if (stream.cleanup) awaitingDiscovery.add(stream)
          continue
        }
        clearTimeout(stream.timer)
        stream.timer = undefined
        scheduleRecovery(stream, undefined, true)
      }
    },
    reconcileResume(target, behind) {
      const stream = streams.get(key(target))
      if (stream && awaitingDiscovery.delete(stream) && behind) scheduleRecovery(stream, undefined, true)
    },
    cleanup() { disposed = true; for (const stream of streams.values()) remove(stream) },
  }
}
