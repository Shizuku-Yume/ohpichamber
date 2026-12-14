import { create, type StoreApi } from "zustand"
import { INITIAL_STATE, type State } from "./types"
import { readDirCache, persistVcs, persistProjectMeta, persistIcon, persistSessions } from "./persist-cache"
import { countSyncPerformance } from "./performance-diagnostics"
import { updateChangedStreamingSessions } from "./streaming"
import type { DirectoryStore } from "./child-store"

type BlockingRequestSubscriber = () => void
type BlockingRequestSubscribers = WeakMap<StoreApi<DirectoryStore>, Map<string, Set<BlockingRequestSubscriber>>>
const permissionSubscribersByStore: BlockingRequestSubscribers = new WeakMap()
const formSubscribersByStore: BlockingRequestSubscribers = new WeakMap()

type SessionMessageChange = {
  messagesChanged: boolean
  reset: boolean
  partMessageIds: readonly string[]
}

type SessionMessageSubscriber = (change: SessionMessageChange) => void
const messageSubscribersByStore = new WeakMap<StoreApi<DirectoryStore>, Map<string, Set<SessionMessageSubscriber>>>()
const pendingPartChangesByStore = new WeakMap<StoreApi<DirectoryStore>, Map<string, Set<string>>>()

export function subscribeDirectorySessionMessages(
  store: StoreApi<DirectoryStore>,
  sessionID: string,
  listener: SessionMessageSubscriber,
): () => void {
  let bySession = messageSubscribersByStore.get(store)
  if (!bySession) {
    bySession = new Map()
    messageSubscribersByStore.set(store, bySession)
  }
  let listeners = bySession.get(sessionID)
  if (!listeners) {
    listeners = new Set()
    bySession.set(sessionID, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners?.delete(listener)
    if (listeners?.size === 0) bySession?.delete(sessionID)
    if (bySession?.size === 0) messageSubscribersByStore.delete(store)
  }
}

export function markDirectorySessionPartChanged(
  store: StoreApi<DirectoryStore>,
  sessionID: string,
  messageID: string,
): void {
  if (!sessionID || !messageID) return
  let bySession = pendingPartChangesByStore.get(store)
  if (!bySession) {
    bySession = new Map()
    pendingPartChangesByStore.set(store, bySession)
  }
  let messageIDs = bySession.get(sessionID)
  if (!messageIDs) {
    messageIDs = new Set()
    bySession.set(sessionID, messageIDs)
  }
  messageIDs.add(messageID)
}

export function subscribeDirectoryPermission(
  store: StoreApi<DirectoryStore>,
  sessionID: string,
  listener: BlockingRequestSubscriber,
): () => void {
  return subscribeBlockingRequest(permissionSubscribersByStore, store, sessionID, listener)
}

export function subscribeDirectoryPermissions(
  store: StoreApi<DirectoryStore>,
  sessionIDs: readonly string[],
  listener: BlockingRequestSubscriber,
): () => void {
  return subscribeBlockingRequests(permissionSubscribersByStore, store, sessionIDs, listener)
}

export function subscribeDirectoryForm(
  store: StoreApi<DirectoryStore>,
  sessionID: string,
  listener: BlockingRequestSubscriber,
): () => void {
  return subscribeBlockingRequest(formSubscribersByStore, store, sessionID, listener)
}

export function subscribeDirectoryForms(
  store: StoreApi<DirectoryStore>,
  sessionIDs: readonly string[],
  listener: BlockingRequestSubscriber,
): () => void {
  return subscribeBlockingRequests(formSubscribersByStore, store, sessionIDs, listener)
}

function subscribeBlockingRequests(
  subscribersByStore: BlockingRequestSubscribers,
  store: StoreApi<DirectoryStore>,
  sessionIDs: readonly string[],
  listener: BlockingRequestSubscriber,
): () => void {
  const unsubscribers = [...new Set(sessionIDs.filter(Boolean))].map((sessionID) => (
    subscribeBlockingRequest(subscribersByStore, store, sessionID, listener)
  ))
  return () => {
    for (const unsubscribe of unsubscribers) unsubscribe()
  }
}

function subscribeBlockingRequest(
  subscribersByStore: BlockingRequestSubscribers,
  store: StoreApi<DirectoryStore>,
  sessionID: string,
  listener: BlockingRequestSubscriber,
): () => void {
  let bySession = subscribersByStore.get(store)
  if (!bySession) {
    bySession = new Map()
    subscribersByStore.set(store, bySession)
  }
  let listeners = bySession.get(sessionID)
  if (!listeners) {
    listeners = new Set()
    bySession.set(sessionID, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners?.delete(listener)
    if (listeners?.size === 0) bySession?.delete(sessionID)
    if (bySession?.size === 0) subscribersByStore.delete(store)
  }
}

const notifyChangedBlockingRequests = <T,>(
  subscribersByStore: BlockingRequestSubscribers,
  counter: "permissionChangeCallbacks" | "formChangeCallbacks",
  store: StoreApi<DirectoryStore>,
  current: Record<string, T>,
  previous: Record<string, T>,
): void => {
  if (current === previous) return
  const subscribers = subscribersByStore.get(store)
  if (!subscribers || subscribers.size === 0) return
  const changedListeners = new Set<BlockingRequestSubscriber>()
  for (const [sessionId, listeners] of subscribers) {
    if (current[sessionId] === previous[sessionId]) continue
    for (const listener of listeners) changedListeners.add(listener)
  }
  for (const listener of changedListeners) {
    countSyncPerformance(counter)
    listener()
  }
}

const notifyChangedSessionMessages = (
  store: StoreApi<DirectoryStore>,
  current: State,
  previous: State,
): void => {
  const subscribers = messageSubscribersByStore.get(store)
  const pendingParts = pendingPartChangesByStore.get(store)
  pendingPartChangesByStore.delete(store)
  if (!subscribers || subscribers.size === 0) return

  const notifications = new Map<string, SessionMessageChange>()
  if (current.message !== previous.message) {
    for (const [sessionId, listeners] of subscribers) {
      const messages = current.message[sessionId]
      const previousMessages = previous.message[sessionId]
      if (messages === previousMessages) continue
      const pendingMessageIds = pendingParts?.get(sessionId)
      const isPartOnlyChange = Boolean(
        pendingMessageIds
        && messages
        && previousMessages
        && messages.length === previousMessages.length
        && messages.every((message, index) => (
          message.messageId === previousMessages[index]?.messageId
          && (pendingMessageIds.has(message.messageId) || message === previousMessages[index])
        )),
      )
      notifications.set(sessionId, {
        messagesChanged: !isPartOnlyChange,
        reset: false,
        partMessageIds: isPartOnlyChange ? [...pendingMessageIds!] : [],
      })
      if (listeners.size === 0) notifications.delete(sessionId)
    }
  }

  if (pendingParts && pendingParts.size > 0) {
    for (const [sessionId, messageIds] of pendingParts) {
      if (!subscribers.has(sessionId)) continue
      const existing = notifications.get(sessionId)
      if (existing?.partMessageIds.length) continue
      notifications.set(sessionId, {
        messagesChanged: existing?.messagesChanged ?? false,
        reset: existing?.reset ?? false,
        partMessageIds: [...messageIds],
      })
    }
  } else if (current.message !== previous.message && notifications.size === 0) {
    for (const sessionId of subscribers.keys()) {
      if (current.message[sessionId] === previous.message[sessionId]) continue
      notifications.set(sessionId, { messagesChanged: true, reset: false, partMessageIds: [] })
    }
  }

  for (const [sessionId, change] of notifications) {
    const listeners = subscribers.get(sessionId)
    if (!listeners) continue
    for (const listener of listeners) {
      countSyncPerformance("sessionMessageChangeCallbacks")
      listener(change)
    }
  }
}

export function createDirectoryStore(directory: string): StoreApi<DirectoryStore> {
  // Restore cached metadata from localStorage
  const cached = readDirCache(directory)

  // Stale-while-revalidate: seed the session list from cache so the sidebar
  // paints chats instantly. Bootstrap replaces it with the authoritative list
  // while preserving session mutations that happened after the request began.
  const cachedSessions = cached.sessions ?? INITIAL_STATE.session

  const store = create<DirectoryStore>()((set) => ({
    ...INITIAL_STATE,
    path: { ...INITIAL_STATE.path, directory },
    vcs: cached.vcs ?? INITIAL_STATE.vcs,
    projectMeta: cached.projectMeta ?? INITIAL_STATE.projectMeta,
    icon: cached.icon ?? INITIAL_STATE.icon,
    session: cachedSessions,
    sessionTotal: cachedSessions.length,
    sessionListSource: cachedSessions.length > 0 ? "persisted" : "empty",
    limit: Math.max(cachedSessions.length, INITIAL_STATE.limit),
    patch: (partial) => set(partial),
    replace: (next) => set(next),
  }))

  store.subscribe((state, prev) => {
    if (state.vcs !== prev.vcs) persistVcs(directory, state.vcs)
    if (state.projectMeta !== prev.projectMeta) persistProjectMeta(directory, state.projectMeta)
    if (state.icon !== prev.icon) persistIcon(directory, state.icon)
    if (state.session !== prev.session) persistSessions(directory, state.session)
    notifyChangedBlockingRequests(permissionSubscribersByStore, "permissionChangeCallbacks", store, state.permission, prev.permission)
    notifyChangedBlockingRequests(formSubscribersByStore, "formChangeCallbacks", store, state.form, prev.form)
    notifyChangedSessionMessages(store, state, prev)
    updateChangedStreamingSessions(state, prev)
  })

  return store
}
