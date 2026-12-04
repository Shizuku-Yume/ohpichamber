import { buildSessionMessageRecordsSnapshot } from './sync-context';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react"
import type { Message, Session } from "@ohpichamber/agent-contract"
import { canonicalClient, type CanonicalClient } from "@/api/canonicalClient"
import { subscribeOhpichamberEvents } from "@/lib/ohpichamberEvents"
import { captureRuntimeInstance, getRuntimeKey } from "@/lib/runtime-switch"
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { useConfigStore } from "@/stores/useConfigStore"
import type { ChildStoreManager } from "./child-store"
import { compareCounters, mergeHostSession } from "./event-reducer"
import { retry } from "./retry"
import { resolveSessionReadDirectory, type SessionReadDirectorySources } from "./session-read-directory"
import { upsertSessionRecord } from "./session-records"
import { publishSessionRecord } from "./session-publisher"
import { getSyncSessionDirectory, registerSessionDirectory } from "./sync-refs"
import { useChildStoreManager, useSessionMessageLoader, useSyncDirectory, useSyncRuntime } from "./sync-context"

const sessionRecordRefreshInflightByKey = new Map<string, Promise<void>>()
function useSessionCacheTouch() {
  const { messageLoader, runtimeKey } = useSyncRuntime()
  return useCallback((sessionId: string, directory: string) => {
    if (getRuntimeKey() !== runtimeKey) return
    messageLoader.touchSessionCache({ directory, sessionId })
  }, [messageLoader, runtimeKey])
}

export function useSync() {
  const directory = useSyncDirectory()
  const childStores = useChildStoreManager()
  const messageLoader = useSessionMessageLoader()
  const { runtimeKey, client } = useSyncRuntime()
  const touch = useSessionCacheTouch()

  const recoverPendingQuestions = useCallback(async (sessionId: string, directoryOverride?: string): Promise<boolean> => {
    const targetDirectory = directoryOverride || directory
    if (!sessionId || !targetDirectory || getRuntimeKey() !== runtimeKey) return false
    await messageLoader.refresh({ directory: targetDirectory, sessionId })
    if (getRuntimeKey() !== runtimeKey) return false
    const targetStore = childStores.ensureChild(targetDirectory, { bootstrap: false })
    return (targetStore.getState().form[sessionId] ?? []).some((request) => request.status === "pending")
  }, [childStores, directory, messageLoader, runtimeKey])

  const syncSession = useCallback(async (sessionId: string, force?: boolean, directoryOverride?: string) => {
    const targetDirectory = directoryOverride || directory
    if (!sessionId || !targetDirectory || getRuntimeKey() !== runtimeKey) return
    const target = { directory: targetDirectory, sessionId }
    touch(sessionId, targetDirectory)
    if (force) await messageLoader.refresh(target)
    else await messageLoader.ensure(target, { reason: "navigation" })
  }, [directory, messageLoader, runtimeKey, touch])

  const refreshRecord = useCallback(
    async (sessionID: string, directoryOverride?: string): Promise<void> => {
      const selectedDirectory = directoryOverride || directory
      if (!selectedDirectory) return
      if (messageLoader.getSnapshot({ directory: selectedDirectory, sessionId: sessionID }).status === "loading") return
      return refreshSessionRecord({ childStores, sessionID, directory: selectedDirectory, runtimeKey, client })
    },
    [childStores, client, directory, messageLoader, runtimeKey],
  )

  const loadMore = useCallback(async (sessionId: string, targetDirectory: string) => {
    if (getRuntimeKey() !== runtimeKey) return
    touch(sessionId, targetDirectory)
    await messageLoader.loadOlder({ directory: targetDirectory, sessionId })
  }, [messageLoader, runtimeKey, touch])

  const prefetchSession = useCallback(async (sessionId: string, targetDirectory: string) => {
    if (getRuntimeKey() !== runtimeKey) return
    await messageLoader.prefetch({ directory: targetDirectory, sessionId })
  }, [messageLoader, runtimeKey])

  const hasMore = useCallback((sessionId: string, directoryOverride?: string) => {
    const state = messageLoader.getSnapshot({ directory: directoryOverride || directory, sessionId })
    return !state.complete && Boolean(state.cursor)
  }, [directory, messageLoader])

  const isLoading = useCallback((sessionId: string, directoryOverride?: string) => (
    messageLoader.getSnapshot({ directory: directoryOverride || directory, sessionId }).status === "loading"
  ), [directory, messageLoader])

  const isComplete = useCallback((sessionId: string, directoryOverride?: string) => (
    messageLoader.getSnapshot({ directory: directoryOverride || directory, sessionId }).complete
  ), [directory, messageLoader])

  const optimisticAdd = useCallback((input: { sessionId: string; directory?: string | null; message: Message }) => {
    if (getRuntimeKey() !== runtimeKey) return
    messageLoader.optimisticAdd({ directory: input.directory || directory, sessionId: input.sessionId, message: input.message })
  }, [directory, messageLoader, runtimeKey])

  const optimisticRemove = useCallback((input: { sessionId: string; directory?: string | null; messageId: string }) => {
    if (getRuntimeKey() !== runtimeKey) return
    messageLoader.optimisticRemove({ directory: input.directory || directory, sessionId: input.sessionId, messageId: input.messageId })
  }, [directory, messageLoader, runtimeKey])

  const optimisticConfirm = useCallback((input: { sessionId: string; directory?: string | null; messageId: string }) => {
    if (getRuntimeKey() !== runtimeKey) return
    messageLoader.optimisticConfirm({ directory: input.directory || directory, sessionId: input.sessionId, messageId: input.messageId })
  }, [directory, messageLoader, runtimeKey])

  return useMemo(() => ({
    ensureSessionRenderable: syncSession,
    syncSession,
    refreshSessionRecord: refreshRecord,
    prefetchSession,
    loadMore,
    hasMore,
    isLoading,
    isComplete,
    recoverPendingQuestions,
    optimistic: { add: optimisticAdd, remove: optimisticRemove, confirm: optimisticConfirm },
  }), [syncSession, refreshRecord, prefetchSession, loadMore, hasMore, isLoading, isComplete, recoverPendingQuestions, optimisticAdd, optimisticRemove, optimisticConfirm])
}

const sessionReadDirectorySourcesFor = (
  childStores: ChildStoreManager,
  client: CanonicalClient,
): SessionReadDirectorySources => ({
  knownDirectory: (sessionID) => {
    const known = getSyncSessionDirectory(sessionID)
    if (known) return known
    for (const [dir, store] of childStores.children) {
      const state = store.getState()
      if (state.snapshot[sessionID] || state.session.some((session) => session.sessionId === sessionID)) return dir
    }
    const global = useGlobalSessionsStore.getState().entityById.get(sessionID)
    return global ? resolveGlobalSessionDirectory(global) : null
  },
  readUnscoped: (sessionID) => client.getSession(sessionID).then((snapshot) => snapshot.session).catch(() => null),
  adopt: (sessionID, _from, to) => {
    registerSessionDirectory(sessionID, to)
  },
})

function reconcileFetchedRecord(baseline: Session, shown: Session, fetched: Session): Session {
  const merged: Session = { ...fetched }
  if (shown.title !== baseline.title) {
    if (shown.title === undefined) delete merged.title
    else merged.title = shown.title
  }
  if (
    shown.epoch !== baseline.epoch
    || shown.headSequence !== baseline.headSequence
    || shown.runtimeStatus !== baseline.runtimeStatus
    || shown.activeRunId !== baseline.activeRunId
  ) {
    merged.epoch = shown.epoch
    merged.headSequence = shown.headSequence
    merged.runtimeStatus = shown.runtimeStatus
    merged.activeRunId = shown.activeRunId
    merged.updatedAt = shown.updatedAt
  } else if (shown.updatedAt !== baseline.updatedAt) {
    merged.updatedAt = shown.updatedAt
  }
  if (JSON.stringify(shown.mode) !== JSON.stringify(baseline.mode)) merged.mode = shown.mode
  if (JSON.stringify(shown.loop) !== JSON.stringify(baseline.loop)) {
    if (shown.loop === undefined) delete merged.loop
    else merged.loop = shown.loop
  }
  if (shown.continuationPending !== baseline.continuationPending) {
    if (shown.continuationPending === undefined) delete merged.continuationPending
    else merged.continuationPending = shown.continuationPending
  }
  if (
    shown.metadataRevision !== baseline.metadataRevision
    || JSON.stringify(shown.metadata) !== JSON.stringify(baseline.metadata)
  ) {
    merged.metadata = shown.metadata
    merged.metadataRevision = shown.metadataRevision
  }
  if (shown.archiveRevision !== baseline.archiveRevision || shown.archivedAt !== baseline.archivedAt) {
    merged.archiveRevision = shown.archiveRevision
    if (shown.archivedAt === undefined) delete merged.archivedAt
    else merged.archivedAt = shown.archivedAt
  }
  return mergeHostSession(merged, shown)
}

export async function refreshSessionRecord({
  childStores,
  sessionID,
  directory,
  runtimeKey,
  client = canonicalClient,
}: {
  childStores: ChildStoreManager
  sessionID: string
  directory: string
  runtimeKey: string
  client?: CanonicalClient
}): Promise<void> {
  const isCurrent = () => getRuntimeKey() === runtimeKey
  if (!isCurrent()) return
  const targetDirectory = await resolveSessionReadDirectory(
    sessionID,
    directory,
    captureRuntimeInstance(),
    sessionReadDirectorySourcesFor(childStores, client),
  )
  if (!targetDirectory || !isCurrent()) return
  const key = `${runtimeKey}\n${targetDirectory}\n${sessionID}`
  const existing = sessionRecordRefreshInflightByKey.get(key)
  if (existing) return existing
  const targetStore = childStores.children.get(targetDirectory)
  if (!targetStore) return

  const findShown = (sessions: readonly Session[]) => sessions.find((session) => session.sessionId === sessionID)
  const baseline = findShown(targetStore.getState().session)
  if (!baseline || baseline.rootSessionId !== baseline.sessionId) return

  const promise = (async () => {
    const [snapshot, metadataState] = await Promise.all([
      retry(() => client.getSession(sessionID)).catch(() => null),
      retry(() => client.getSessionMetadata(sessionID)).catch(() => null),
    ])
    if ((!snapshot && !metadataState) || !isCurrent() || childStores.children.get(targetDirectory) !== targetStore) return
    if (useGlobalSessionsStore.getState().entityById.get(sessionID)?.archivedAt !== undefined) return

    const current = targetStore.getState()
    const shown = findShown(current.session)
    if (!shown || shown.archivedAt !== undefined) return

    let fetched: Session = { ...shown }
    if (snapshot && snapshot.session.sessionId === sessionID) {
      const runtime = snapshot.session
      if (runtime.epoch !== shown.epoch || compareCounters(runtime.headSequence, shown.headSequence) >= 0) {
        fetched = { ...fetched, ...runtime }
        if (runtime.title === undefined) delete fetched.title
        if (runtime.continuationPending === undefined) delete fetched.continuationPending
        if (runtime.loop === undefined) delete fetched.loop
      }
    }
    if (
      metadataState
      && metadataState.sessionId === sessionID
      && compareCounters(metadataState.revision, shown.metadataRevision) >= 0
    ) {
      fetched = { ...fetched, metadata: metadataState.metadata, metadataRevision: metadataState.revision }
    }

    const reconciled = reconcileFetchedRecord(baseline, shown, fetched)
    const sessions = upsertSessionRecord(current.session, reconciled)
    if (sessions !== current.session) {
      targetStore.setState({ session: sessions })
      publishSessionRecord({ childStores, globalSessions: useGlobalSessionsStore }, reconciled)
    }
  })()

  sessionRecordRefreshInflightByKey.set(key, promise)
  const clearInflightRequest = () => {
    if (sessionRecordRefreshInflightByKey.get(key) === promise) {
      sessionRecordRefreshInflightByKey.delete(key)
    }
  }
  void promise.then(clearInflightRequest, clearInflightRequest)
  return promise
}

const sessionRecordDemand = new Map<string, number>()
const sessionRecordDemandListeners = new Set<() => void>()

const notifySessionRecordDemand = () => {
  for (const listener of sessionRecordDemandListeners) listener()
}

const subscribeSessionRecordDemand = (listener: () => void) => {
  sessionRecordDemandListeners.add(listener)
  return () => {
    sessionRecordDemandListeners.delete(listener)
  }
}

export function useSessionRecordDemand(sessionID: string | null, shown: boolean): void {
  useEffect(() => {
    if (!shown || !sessionID) return undefined
    sessionRecordDemand.set(sessionID, (sessionRecordDemand.get(sessionID) ?? 0) + 1)
    notifySessionRecordDemand()
    return () => {
      const count = (sessionRecordDemand.get(sessionID) ?? 1) - 1
      if (count > 0) sessionRecordDemand.set(sessionID, count)
      else sessionRecordDemand.delete(sessionID)
      notifySessionRecordDemand()
    }
  }, [sessionID, shown])
}

export function useSessionRecordRefresh(
  { sessionID, directory, ownsContextSources, hasRenderableSnapshot }: {
    sessionID: string | null
    directory: string | null
    ownsContextSources: boolean
    hasRenderableSnapshot: boolean
  },
  refresh: (sessionID: string, directory?: string) => Promise<void>,
): void {
  const demanded = useSyncExternalStore(
    subscribeSessionRecordDemand,
    () => (sessionID ? sessionRecordDemand.has(sessionID) : false),
  )
  const visitKeyRef = useRef<string | null>(null)
  const sawEventStreamReadyRef = useRef(false)
  const visitKey = ownsContextSources && demanded && sessionID && directory
    ? `${getRuntimeKey()}\n${directory}\n${sessionID}`
    : null

  useEffect(() => {
    if (!visitKey || !sessionID || !directory) {
      visitKeyRef.current = null
      return
    }
    if (visitKeyRef.current === visitKey) return
    visitKeyRef.current = visitKey
    if (!hasRenderableSnapshot) return
    void refresh(sessionID, directory)
  }, [visitKey, sessionID, directory, hasRenderableSnapshot, refresh])

  useEffect(() => {
    if (!visitKey || !sessionID || !directory || !hasRenderableSnapshot) return undefined
    const triggerReconnectRefresh = () => {
      if (visitKeyRef.current !== visitKey) return
      void refresh(sessionID, directory)
    }
    const unsubscribeEvents = subscribeOhpichamberEvents((event) => {
      if (event.type !== "event-stream-ready") return
      if (!sawEventStreamReadyRef.current) {
        sawEventStreamReadyRef.current = true
        return
      }
      triggerReconnectRefresh()
    })
    const unsubscribeConfig = useConfigStore.subscribe((state, previous) => {
      if (state.isConnected && !previous.isConnected) triggerReconnectRefresh()
    })
    if (globalThis.window === undefined) {
      return () => {
        unsubscribeEvents()
        unsubscribeConfig()
      }
    }
    window.addEventListener("online", triggerReconnectRefresh)
    return () => {
      unsubscribeEvents()
      unsubscribeConfig()
      window.removeEventListener("online", triggerReconnectRefresh)
    }
  }, [visitKey, sessionID, directory, hasRenderableSnapshot, refresh])
}

export function usePrefetchSessionMessages() {
  const { messageLoader, runtimeKey } = useSyncRuntime()
  return useCallback(async ({ directory, sessionId }: { directory: string; sessionId: string }) => {
    if (getRuntimeKey() !== runtimeKey) return
    await messageLoader.prefetch({ directory, sessionId })
  }, [messageLoader, runtimeKey])
}

export function useLoadedSessionMessageRecords(): (target: { directory: string; sessionID: string }) => Message[] | null {
  const { childStores, runtimeKey } = useSyncRuntime()

  return useCallback(({ directory, sessionID }: { directory: string; sessionID: string }) => {
    if (getRuntimeKey() !== runtimeKey) return null
    const store = childStores.getChild(directory)
    return store ? buildSessionMessageRecordsSnapshot(store.getState(), sessionID).list : null
  }, [childStores, runtimeKey])
}

export function useSessionMessageRecordsForExport() {
  const { childStores, messageLoader, runtimeKey } = useSyncRuntime()
  const touch = useSessionCacheTouch()
  return useCallback(async ({ directory, sessionId }: { directory: string; sessionId: string }): Promise<Message[] | null> => {
    if (getRuntimeKey() !== runtimeKey) return null
    const store = childStores.ensureChild(directory, { bootstrap: false })
    const target = { directory, sessionId }
    touch(sessionId, directory)
    const release = messageLoader.retainSessionHistory(target)
    try {
      await messageLoader.loadComplete(target)
      if (getRuntimeKey() !== runtimeKey) return null
      return store.getState().message[sessionId] ?? []
    } finally {
      release()
    }
  }, [childStores, messageLoader, runtimeKey, touch])
}
