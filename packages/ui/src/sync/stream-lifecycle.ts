import type { SessionRuntimeStatus } from "@ohpichamber/agent-contract"
import { normalizePath } from "@/lib/pathNormalization"
import { afterDelay } from "@/lib/timing/afterDelay"
import { useBtwStore } from "@/stores/useBtwStore"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { useSubagentsStore } from "@/stores/useSubagentsStore"
import { getImperativeSessionMessageLoader, type SessionMessageTarget } from "./session-message-loader"
import type { ChildStoreManager } from "./child-store"
import type { EventPipeline } from "./event-pipeline"

const LIVE_STREAM_STATUSES = new Set<SessionRuntimeStatus>(["running", "awaiting_approval", "awaiting_input"])
const STREAM_PARK_DELAY_MS = 15_000
const EXTERNALLY_VIEWED_WINDOW_MS = 15_000

let activeTarget: SessionMessageTarget | null = null
const externallyViewedSessions = new Map<string, number>()
const streamRequests = new Map<string, number>()
let onViewedSessionChange: ((target: SessionMessageTarget) => void) | null = null

export function isViewedSession(target: SessionMessageTarget): boolean {
  return activeTarget?.directory === target.directory && activeTarget.sessionId === target.sessionId
    || (externallyViewedSessions.get(`${target.directory}\n${target.sessionId}`) ?? 0) > Date.now()
}

function hasRecentStreamRequest(target: SessionMessageTarget): boolean {
  return (streamRequests.get(`${target.directory}\n${target.sessionId}`) ?? 0) > Date.now()
}

export function noteStreamRequest(target: SessionMessageTarget): void {
  streamRequests.set(`${target.directory}\n${target.sessionId}`, Date.now() + STREAM_PARK_DELAY_MS)
}

export function setActiveSession(directory: string, sessionId: string) {
  const previous = activeTarget
  const normalized = normalizePath(directory)
  activeTarget = normalized && sessionId ? { directory: normalized, sessionId } : null
  const loader = getImperativeSessionMessageLoader()
  if (previous) loader?.scheduleCacheRetention(previous.directory)
  if (activeTarget) loader?.touchSessionCache(activeTarget)
  if (previous) onViewedSessionChange?.(previous)
  if (activeTarget) onViewedSessionChange?.(activeTarget)
}

export function setExternallyViewedSession(directory: string, sessionId: string, viewed: boolean) {
  const normalized = normalizePath(directory)
  if (!normalized || !sessionId) return
  const key = `${normalized}\n${sessionId}`
  if (viewed) externallyViewedSessions.set(key, Date.now() + EXTERNALLY_VIEWED_WINDOW_MS)
  else {
    externallyViewedSessions.delete(key)
    getImperativeSessionMessageLoader()?.scheduleCacheRetention(normalized)
  }
  onViewedSessionChange?.({ directory: normalized, sessionId })
}

export function resetStreamRegistry(): void {
  activeTarget = null
  externallyViewedSessions.clear()
  streamRequests.clear()
}

export function isKnownChildSession(directory: string, sessionId: string, childStores: ChildStoreManager): boolean {
  const store = childStores.getChild(directory)
  const projected = store?.getState().session.find((item) => item.sessionId === sessionId)
    ?? useGlobalSessionsStore.getState().entityById.get(sessionId)
  if (projected) return projected.rootSessionId !== projected.sessionId
  const subagents = useSubagentsStore.getState().byParent
  for (const parentId in subagents) {
    const child = subagents[parentId].find((item) => item.subagentId === sessionId || item.childSessionId === sessionId)
    if (child) return true
  }
  return false
}

type StreamLifecycleInput = {
  childStores: ChildStoreManager
  pipeline: EventPipeline
  isCurrent: () => boolean
  isKnownChild: (directory: string, sessionId: string) => boolean
  hasOffscreenSlot: () => boolean
}

export type StreamLifecycle = {
  wantsStream: (target: SessionMessageTarget, runtimeStatus?: SessionRuntimeStatus) => boolean
  parkStream: (target: SessionMessageTarget) => void
  reconcileOffscreen: () => void
  installViewedSessionListener: () => () => void
  dispose: () => void
}

export function createStreamLifecycle(input: StreamLifecycleInput): StreamLifecycle {
  const parkTimers = new Map<string, () => void>()
  let offscreenStream: SessionMessageTarget | null = null
  const isLiveSession = (target: SessionMessageTarget): boolean => {
    const status = input.childStores.getChild(target.directory)?.getState().session_status[target.sessionId]
    return status !== undefined && LIVE_STREAM_STATUSES.has(status)
  }
  const offscreenStreamChoice = (): SessionMessageTarget | null => {
    if (!input.hasOffscreenSlot()) return null
    let choice: SessionMessageTarget | null = null
    let best = 0
    for (const [directory, store] of input.childStores.children) {
      const { session_status: statuses, snapshot } = store.getState()
      for (const sessionId in statuses) {
        const status = statuses[sessionId]
        if (!LIVE_STREAM_STATUSES.has(status) || !snapshot[sessionId]) continue
        const target = { directory, sessionId }
        if (isViewedSession(target)) continue
        const rank = (status === "running" ? 1 : 3) + (input.pipeline.has(target) ? 1 : 0)
        if (rank > best) { best = rank; choice = target }
      }
    }
    return choice
  }
  const wantsStream = (target: SessionMessageTarget, runtimeStatus?: SessionRuntimeStatus): boolean => {
    if (isViewedSession(target)) return true
    if (hasRecentStreamRequest(target)) return true
    const btw = useBtwStore.getState().byParent[target.sessionId]
    if (btw?.ephemeralStatus === "running" || btw?.pendingSend) return true
    if (!(runtimeStatus !== undefined ? LIVE_STREAM_STATUSES.has(runtimeStatus) : isLiveSession(target))) return false
    const choice = offscreenStreamChoice()
    return choice?.directory === target.directory && choice.sessionId === target.sessionId
  }
  const cancelParkTimer = (streamKey: string): void => {
    parkTimers.get(streamKey)?.()
    parkTimers.delete(streamKey)
  }
  const parkStream = (target: SessionMessageTarget): void => {
    const streamKey = `${target.directory}\n${target.sessionId}`
    if (!input.pipeline.has(target)) return
    if (isLiveSession(target) && !wantsStream(target)) {
      cancelParkTimer(streamKey)
      input.pipeline.detach(target)
      return
    }
    if (parkTimers.has(streamKey)) return
    parkTimers.set(streamKey, afterDelay(STREAM_PARK_DELAY_MS, () => {
      parkTimers.delete(streamKey)
      if (!input.isCurrent() || !input.pipeline.has(target)) return
      if (!wantsStream(target)) input.pipeline.detach(target)
      else if (!isViewedSession(target)) parkStream(target)
    }))
  }
  const resumeStream = (target: SessionMessageTarget): void => {
    const snapshot = input.childStores.getChild(target.directory)?.getState().snapshot[target.sessionId]
    if (!snapshot || input.pipeline.has(target) || input.isKnownChild(target.directory, target.sessionId)) return
    const { epoch, headSequence, runtimeStatus } = snapshot.session
    input.pipeline.attach(target, { cursor: `${epoch}:${headSequence}`, session: { sessionId: target.sessionId, runtimeStatus } })
  }
  const reconcileOffscreen = (): void => {
    if (!input.isCurrent()) return
    const choice = offscreenStreamChoice()
    const previous = offscreenStream
    offscreenStream = choice
    if (previous && (previous.directory !== choice?.directory || previous.sessionId !== choice.sessionId) && !isViewedSession(previous)) parkStream(previous)
    if (choice) resumeStream(choice)
  }
  const viewedSessionChange = (target: SessionMessageTarget): void => {
    if (!input.isCurrent()) return
    const streamKey = `${target.directory}\n${target.sessionId}`
    if (isViewedSession(target)) {
      cancelParkTimer(streamKey)
      resumeStream(target)
      return
    }
    if (wantsStream(target)) parkStream(target)
    else if (!parkTimers.has(streamKey)) input.pipeline.detach(target)
    reconcileOffscreen()
  }
  const installViewedSessionListener = (): (() => void) => {
    onViewedSessionChange = viewedSessionChange
    return () => {
      if (onViewedSessionChange === viewedSessionChange) onViewedSessionChange = null
    }
  }
  return {
    wantsStream,
    parkStream,
    reconcileOffscreen,
    installViewedSessionListener,
    dispose() {
      for (const cancel of parkTimers.values()) cancel()
      parkTimers.clear()
    },
  }
}

export function requestStreamWithSnapshotFallback(input: {
  target: SessionMessageTarget
  childStores: ChildStoreManager
  attach: (target: SessionMessageTarget, frame: { cursor: string; session: { sessionId: string; runtimeStatus: SessionRuntimeStatus } }) => void
}): boolean {
  const store = input.childStores.getChild(input.target.directory)
  const session = store?.getState().session.find((row) => row.sessionId === input.target.sessionId)
    ?? useGlobalSessionsStore.getState().entityById.get(input.target.sessionId)
  if (!session) return false
  input.attach(input.target, { cursor: `${session.epoch}:${session.headSequence}`, session: { sessionId: input.target.sessionId, runtimeStatus: session.runtimeStatus } })
  return true
}
