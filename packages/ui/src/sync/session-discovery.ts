import type { Session, SessionRuntimeStatus, Workspace } from "@ohpichamber/agent-contract"
import type { StoreApi } from "zustand"
import type { CanonicalClient } from "@/api/canonicalClient"
import { isSessionDiscoveryFailed } from "@/stores/globalSessions"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import type { ChildStoreManager } from "./child-store"
import { compareCounters, installSessionList } from "./event-reducer"
import type { SessionMessageLoader, SessionMessageTarget } from "./session-message-loader"
import { mergePublishedCopies, mergePublishedRecord, publishSessionRecords, type PublishedSessionStores } from "./session-publisher"
import { applyGlobalSessionStatusSnapshot } from "./global-session-status"
import { settleSeededBlockingRequestsForSettledSessions } from "./global-blocking-requests"
import type { State } from "./types"

export type SessionDiscoveryDeps = {
  childStores: ChildStoreManager
  client: CanonicalClient
  isCurrent: () => boolean
  messageLoader: SessionMessageLoader
  reconcileResume?: (target: SessionMessageTarget, behind: boolean) => void
}

const rowCopies = (state: State, sessionId: string): Session[] => {
  const copies = state.session.filter((row) => row.sessionId === sessionId)
  const snapshot = state.snapshot[sessionId]
  if (snapshot) {
    const frame: Session = {
      ...snapshot.session,
      metadata: null,
      metadataRevision: "0",
      archiveRevision: "0",
    }
    copies.push(frame)
  }
  return copies
}

const mergeDirectoryRecord = (stores: PublishedSessionStores, store: StoreApi<State>, incoming: Session): Session => {
  const merged = mergePublishedCopies([incoming, ...rowCopies(store.getState(), incoming.sessionId)]) ?? incoming
  return mergePublishedRecord(stores, merged)
}

const LIVE_DISCOVERY_STATUSES = new Set<SessionRuntimeStatus>(["running", "awaiting_approval", "awaiting_input"])

const isRootLive = (session: Session): boolean => (
  session.rootSessionId === session.sessionId && LIVE_DISCOVERY_STATUSES.has(session.runtimeStatus)
)

type MaterializationPlan = { targets: SessionMessageTarget[]; refreshes: SessionMessageTarget[]; recoveries: SessionMessageTarget[] }

const collectMaterializations = (directory: string, sessions: readonly Session[], previousById: ReadonlyMap<string, Session>, store: StoreApi<State>): MaterializationPlan => {
  const state = store.getState()
  const targets: SessionMessageTarget[] = []
  const refreshes: SessionMessageTarget[] = []
  const recoveries: SessionMessageTarget[] = []
  const recoveryIds = new Set<string>()
  for (const item of sessions) {
    const cached = state.snapshot[item.sessionId]?.session
    if (cached && item.rootSessionId === item.sessionId
      && (item.epoch !== cached.epoch || compareCounters(item.headSequence, cached.headSequence) > 0)
      && (item.runtimeStatus !== cached.runtimeStatus || item.activeRunId !== cached.activeRunId)) recoveryIds.add(item.sessionId)
  }
  const newChildParents = new Set<string>()
  for (const item of sessions) {
    if (item.parentSessionId && !previousById.has(item.sessionId)) newChildParents.add(item.parentSessionId)
  }
  for (const item of sessions) {
    if (!isRootLive(item) || state.snapshot[item.sessionId]) continue
    targets.push({ directory, sessionId: item.sessionId })
  }
  for (const sessionId of newChildParents) {
    if (recoveryIds.has(sessionId) || !state.snapshot[sessionId]) continue
    refreshes.push({ directory, sessionId })
  }
  for (const sessionId of recoveryIds) {
    if (!state.snapshot[sessionId]) continue
    recoveries.push({ directory, sessionId })
  }
  return { targets, refreshes, recoveries }
}

type StatusProjection = { statuses: Record<string, SessionRuntimeStatus>; activeRunIds: Record<string, string | null>; sessionIds: string[] }

const projectStatuses = (store: StoreApi<State>, workspaceId: string): StatusProjection => {
  const committed = store.getState()
  const statuses: Record<string, SessionRuntimeStatus> = {}
  const activeRunIds: Record<string, string | null> = {}
  const sessionIds: string[] = []
  for (const item of committed.session) {
    const snapshot = committed.snapshot[item.sessionId]
    const liveSession = snapshot?.session.workspaceId === workspaceId && snapshot.session.epoch === committed.sessionEpoch[item.sessionId] ? snapshot.session : undefined
    statuses[item.sessionId] = committed.sessionStatusInvalidated?.[item.sessionId] ? "unavailable" : liveSession?.runtimeStatus ?? item.runtimeStatus
    activeRunIds[item.sessionId] = statuses[item.sessionId] === "unavailable" ? null : liveSession ? liveSession.activeRunId : item.activeRunId
    sessionIds.push(item.sessionId)
  }
  return { statuses, activeRunIds, sessionIds }
}

const settleSessions = (store: StoreApi<State>, statuses: Record<string, SessionRuntimeStatus>): string[] => (
  store.getState().session
    .filter((item) => statuses[item.sessionId] !== "awaiting_approval" && statuses[item.sessionId] !== "awaiting_input" && statuses[item.sessionId] !== "unavailable")
    .map((item) => item.sessionId)
)

type ListedSessions = { items: Session[]; errors: Record<string, string> }

async function settleListedSessions(deps: SessionDiscoveryDeps, directory: string, store: StoreApi<State>, workspace: Workspace, revision: number, listed: ListedSessions): Promise<void> {
  const prior = store.getState()
  const publishedStores: PublishedSessionStores = { childStores: deps.childStores, globalSessions: useGlobalSessionsStore }
  const previousById = new Map(prior.session.map((session) => [session.sessionId, session]))
  const byId = new Map<string, Session>()
  for (const item of listed.items) {
    if (item.workspaceId !== workspace.workspaceId || (prior.sessionDeletedRevision?.[item.sessionId] ?? 0) > revision) continue
    const previous = previousById.get(item.sessionId)
    byId.set(item.sessionId, (prior.sessionEventRevision?.[item.sessionId] ?? 0) > revision && previous ? previous : mergeDirectoryRecord(publishedStores, store, item))
  }
  for (const previous of prior.session) if ((prior.sessionEventRevision?.[previous.sessionId] ?? 0) > revision || previous.sessionId in listed.errors || workspace.workspaceId in listed.errors || workspace.projectId in listed.errors) byId.set(previous.sessionId, previous)
  const rows = [...byId.values()].filter((item) => item.archivedAt === undefined)
  const listedState = installSessionList(prior, rows)
  const session = listedState.session
  const unchanged = session.length === prior.session.length && session.every((item, index) => item === prior.session[index])
  store.setState({ ...listedState, session: unchanged ? prior.session : session, sessionTotal: session.length, limit: Math.max(prior.limit, session.length), sessionListSource: Object.keys(listed.errors).length ? "live" : "authoritative", discoveryErrors: listed.errors })
  publishSessionRecords(publishedStores, [...byId.values()], { directory })
  if (Object.keys(listed.errors).length === 0) useGlobalSessionsStore.getState().clearWorkspaceDiscoveryErrors(workspace.workspaceId)
  const materialization = collectMaterializations(directory, session, previousById, store)
  await Promise.allSettled([
    ...materialization.targets.map((target) => deps.messageLoader.ensure(target, { reason: "reactive" })),
    ...materialization.refreshes.map((target) => deps.messageLoader.refresh(target)),
    ...materialization.recoveries.map((target) => deps.messageLoader.refresh(target, undefined, { recovered: true })),
  ])
}

export function createSessionDiscovery(deps: SessionDiscoveryDeps): (directory: string) => Promise<void> {
  const inflight = new Map<string, Promise<void>>()
  return (directory: string): Promise<void> => {
    const existing = inflight.get(directory)
    if (existing) return existing
    const store = deps.childStores.getChild(directory)
    const workspace = store?.getState().workspace
    if (!store || !workspace) return Promise.reject(new Error("Workspace must resolve before session discovery"))
    const revision = store.getState().sessionRevision ?? 0
    const isStale = () => !deps.isCurrent() || deps.childStores.getChild(directory) !== store || store.getState().workspace?.workspaceId !== workspace.workspaceId
    const request = deps.client.listSessions(workspace.workspaceId).then(async (listed) => {
      if (isStale()) return
      const prior = store.getState()
      await settleListedSessions(deps, directory, store, workspace, revision, listed)
      if (isStale()) return
      if (deps.reconcileResume) {
        for (const item of listed.items) {
          if (item.workspaceId !== workspace.workspaceId || !isRootLive(item) || item.archivedAt !== undefined) continue
          const sessionId = item.sessionId
          if (isSessionDiscoveryFailed(item, listed.errors) || (prior.sessionEventRevision?.[sessionId] ?? 0) > revision
            || (prior.sessionDeletedRevision?.[sessionId] ?? 0) > revision) continue
          const cached = store.getState().snapshot[sessionId]?.session
          const behind = cached?.workspaceId === workspace.workspaceId && item.epoch === cached.epoch
            && cached.runtimeStatus === item.runtimeStatus && cached.activeRunId === item.activeRunId
            && compareCounters(item.headSequence, cached.headSequence) > 0
          deps.reconcileResume({ directory, sessionId }, behind)
        }
      }
      const projection = projectStatuses(store, workspace.workspaceId)
      const committed = store.getState()
      const previousStatuses = committed.session_status
      const unchangedStatuses = Object.keys(previousStatuses).length === Object.keys(projection.statuses).length && Object.entries(projection.statuses).every(([id, status]) => previousStatuses[id] === status)
      store.setState({ session_status: unchangedStatuses ? previousStatuses : projection.statuses, sessionStatusReady: true })
      applyGlobalSessionStatusSnapshot(directory, projection.statuses, projection.sessionIds, projection.activeRunIds)
      settleSeededBlockingRequestsForSettledSessions(directory, settleSessions(store, projection.statuses))
    }).finally(() => { if (inflight.get(directory) === request) inflight.delete(directory) })
    inflight.set(directory, request)
    return request
  }
}
