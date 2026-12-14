import type { StoreApi } from "zustand"
import type { DirState, State } from "./types"
import { MAX_DIR_STORES, DIR_IDLE_TTL_MS, EVICTION_GRACE_MS } from "./types"
import { pickDirectoriesToEvict, canDisposeDirectory, hasPendingBlockingRequests } from "./eviction"
import { normalizePath } from "@/lib/pathNormalization"
import { DirectoryBootstrapQueue } from "./child-store-bootstrap"
import { createDirectoryStore } from "./child-store-directory"

export {
  markDirectorySessionPartChanged,
  subscribeDirectoryForm,
  subscribeDirectoryForms,
  subscribeDirectoryPermission,
  subscribeDirectoryPermissions,
  subscribeDirectorySessionMessages,
} from "./child-store-directory"

export type DirectoryStore = State & {
  patch: (partial: Partial<State>) => void
  replace: (next: State) => void
}

export type DirectoryBootstrapPriority = "selected" | "active-project" | "expanded" | "visible" | "background"

export type DirectoryBootstrapReason =
  | "current-directory"
  | "selected-session"
  | "known-project"
  | "known-worktree"
  | "project-expanded"
  | "worktree-expanded"
  | "server-connected"
  | "location-shutdown"
  | "action-demand"

export type DirectoryBootstrapDemand = {
  directory: string
  priority: DirectoryBootstrapPriority
  reason: DirectoryBootstrapReason
  force?: boolean
}

export type DirectoryBootstrapState = "queued" | "running" | "complete" | "failed"
export type DirectoryBootstrapFailureReason = "os-permission" | "generic"

export type DirectoryBootstrapContext = DirectoryBootstrapDemand & {
  generation: number
  isCurrent: () => boolean
  trackInitialization: (initialization: Promise<void>) => void
}

function holdsLiveState(state: State | undefined): boolean {
  if (!state) return false
  if (hasPendingBlockingRequests(state)) return true
  for (const status of Object.values(state.session_status ?? {})) {
    if (status !== "idle" && status !== "unavailable") return true
  }
  return false
}

/** Whether the store lists one of these sessions or holds a status for it. */
function ownsAnySession(state: State, sessionIds: ReadonlySet<string>): boolean {
  if (state.session.some((session) => sessionIds.has(session.sessionId))) return true
  return Object.keys(state.session_status ?? {}).some((sessionId) => sessionIds.has(sessionId))
}

export class ChildStoreManager extends DirectoryBootstrapQueue {
  private readonly lifecycle = new Map<string, DirState>()
  private readonly pins = new Map<string, number>()
  private evictionScheduled = false
  private readonly disposers = new Map<string, () => void>()
  private readonly registrySubscribers = new Set<() => void>()

  private onDispose?: (directory: string) => void
  private isBooting?: (directory: string) => boolean
  private isLoadingSessions?: (directory: string) => boolean

  private notifyRegistrySubscribers() {
    for (const subscriber of this.registrySubscribers) {
      subscriber()
    }
  }

  configure(callbacks: {
    onBootstrap?: (context: DirectoryBootstrapContext) => Promise<void> | void
    onDispose?: (directory: string) => void
    isBooting?: (directory: string) => boolean
    isLoadingSessions?: (directory: string) => boolean
    isCurrentScope?: () => boolean
    bootstrapConcurrency?: number
  }): () => void {
    const generation = ++this.bootstrapGeneration
    this.disposed = false
    this.onBootstrap = callbacks.onBootstrap
    this.onDispose = callbacks.onDispose
    this.isBooting = callbacks.isBooting
    this.isLoadingSessions = callbacks.isLoadingSessions
    this.isCurrentScope = callbacks.isCurrentScope
    this.bootstrapConcurrency = Math.max(1, Math.floor(callbacks.bootstrapConcurrency ?? 2))
    const interrupted = [...this.initializations].filter(([, initialization]) => initialization.state === "running")
    for (const [directory] of interrupted) this.initializations.delete(directory)
    for (const [directory] of interrupted) {
      this.requestBootstrap({
        ...(this.aggregateBootstrapDemand(directory) ?? { directory, priority: "background", reason: "action-demand" }),
        force: true,
      })
    }
    this.pumpBootstrapQueue()

    return () => {
      if (this.bootstrapGeneration !== generation) return
      this.bootstrapGeneration += 1
      this.onBootstrap = undefined
      this.onDispose = undefined
      this.isBooting = undefined
      this.isLoadingSessions = undefined
      this.isCurrentScope = undefined
    }
  }

  mark(directory: string) {
    if (!directory) return
    this.lifecycle.set(directory, { lastAccessAt: Date.now() })
    this.scheduleEviction()
  }

  private scheduleEviction() {
    if (this.evictionScheduled || this.disposed) return
    this.evictionScheduled = true
    queueMicrotask(() => {
      this.evictionScheduled = false
      if (this.disposed) return
      this.runEviction()
    })
  }

  pin(directory: string) {
    const normalizedDirectory = normalizePath(directory)
    if (!normalizedDirectory) return
    this.pins.set(normalizedDirectory, (this.pins.get(normalizedDirectory) ?? 0) + 1)
    this.mark(normalizedDirectory)
  }

  unpin(directory: string) {
    const normalizedDirectory = normalizePath(directory)
    if (!normalizedDirectory) return
    const next = (this.pins.get(normalizedDirectory) ?? 0) - 1
    if (next > 0) {
      this.pins.set(normalizedDirectory, next)
      return
    }
    this.pins.delete(normalizedDirectory)
    this.runEviction()
  }

  pinned(directory: string) {
    const normalizedDirectory = normalizePath(directory)
    return normalizedDirectory ? (this.pins.get(normalizedDirectory) ?? 0) > 0 : false
  }

  ensureChild(
    directory: string,
    options?: {
      bootstrap?: boolean
      priority?: DirectoryBootstrapPriority
      reason?: DirectoryBootstrapReason
    },
  ): StoreApi<DirectoryStore> {
    const normalizedDirectory = normalizePath(directory)
    if (!normalizedDirectory) throw new Error("No directory provided to ensureChild")

    let store = this.children.get(normalizedDirectory)
    if (!store) {
      store = createDirectoryStore(normalizedDirectory)
      this.children.set(normalizedDirectory, store)
      this.notifyRegistrySubscribers()
    }

    this.mark(normalizedDirectory)

    const shouldBootstrap = options?.bootstrap ?? true
    if (shouldBootstrap && store.getState().status === "loading") {
      this.requestBootstrap({
        directory: normalizedDirectory,
        priority: options?.priority ?? "selected",
        reason: options?.reason ?? "action-demand",
      })
    }

    return store
  }

  getChild(directory: string): StoreApi<DirectoryStore> | undefined {
    const normalizedDirectory = normalizePath(directory)
    return normalizedDirectory ? this.children.get(normalizedDirectory) : undefined
  }

  refreshAfterStreamRestart(currentDirectory?: string | null): ReadonlySet<string> {
    const queued = new Set<string>()
    if (this.disposed) return queued
    for (const [directory, store] of this.children) {
      if (store.getState().status === "loading") continue
      this.staleDirectories.add(directory)
    }
    const current = currentDirectory ? normalizePath(currentDirectory) : null
    if (current && this.staleDirectories.has(current)) {
      this.requestBootstrap({ directory: current, priority: "selected", reason: "server-connected", force: true })
      queued.add(current)
    }
    for (const directory of [...this.staleDirectories]) {
      if (queued.has(directory) || !this.staleDirectories.has(directory)) continue
      const demand = this.aggregateBootstrapDemand(directory)
      if (demand && demand.priority !== "background") {
        this.queueBootstrap({ ...demand, force: true })
        queued.add(directory)
        continue
      }
      if (!holdsLiveState(this.children.get(directory)?.getState())) continue
      this.queueBootstrap({ directory, priority: "background", reason: "server-connected", force: true })
      queued.add(directory)
    }
    return queued
  }

  refreshStaleDirectoriesWithActiveSessions(activeSessionIDs: ReadonlySet<string>): ReadonlySet<string> {
    const queued = new Set<string>()
    if (this.disposed || activeSessionIDs.size === 0) return queued
    for (const directory of [...this.staleDirectories]) {
      if (this.bootstrapQueue.has(directory) || !this.staleDirectories.has(directory)) continue
      const state = this.children.get(directory)?.getState()
      if (!state || !ownsAnySession(state, activeSessionIDs)) continue
      this.queueBootstrap({ directory, priority: "background", reason: "server-connected", force: true })
      queued.add(directory)
    }
    return queued
  }

  disposeDirectory(directory: string): boolean {
    if (
      !canDisposeDirectory({
        directory,
        hasStore: this.children.has(directory),
        pinned: this.pinned(directory) || this.hasForegroundBootstrapDemand(directory),
        booting: this.bootstrapStates.get(directory) === "queued"
          || this.bootstrapStates.get(directory) === "running"
          || (this.isBooting?.(directory) ?? false),
        loadingSessions: this.isLoadingSessions?.(directory) ?? false,
        hasPendingBlockingRequests: this.hasPendingBlockingRequestsForDirectory(directory),
      })
    ) {
      return false
    }

    this.lifecycle.delete(directory)
    this.forgetDirectoryBootstrap(directory)
    this.children.delete(directory)
    this.notifyRegistrySubscribers()
    const dispose = this.disposers.get(directory)
    if (dispose) {
      dispose()
      this.disposers.delete(directory)
    }
    this.onDispose?.(directory)
    return true
  }

  runEviction(skip?: string) {
    const stores = [...this.children.keys()]
    if (stores.length === 0) return
    const protectedDirectories = new Set(stores.filter((directory) => (
      this.pinned(directory) || this.hasForegroundBootstrapDemand(directory)
    )))
    const list = pickDirectoriesToEvict({
      stores,
      state: this.lifecycle,
      pins: protectedDirectories,
      max: MAX_DIR_STORES,
      ttl: DIR_IDLE_TTL_MS,
      graceMs: EVICTION_GRACE_MS,
      now: Date.now(),
      hasPendingBlockingRequests: (dir) => this.hasPendingBlockingRequestsForDirectory(dir),
    }).filter((d) => d !== skip)
    for (const directory of list) {
      this.disposeDirectory(directory)
    }
  }

  hasPendingBlockingRequestsForDirectory(directory: string): boolean {
    return hasPendingBlockingRequests(this.children.get(directory)?.getState())
  }

  update(directory: string, fn: (state: State) => Partial<State>) {
    const store = this.children.get(directory)
    if (!store) return
    const current = store.getState()
    const patch = fn(current)
    store.setState(patch)
  }

  getState(directory: string): State | undefined {
    return this.children.get(directory)?.getState()
  }

  disposeAll() {
    this.disposed = true
    this.bootstrapGeneration += 1
    for (const directory of [...this.children.keys()]) {
      this.children.delete(directory)
    }
    this.notifyRegistrySubscribers()
    this.lifecycle.clear()
    this.pins.clear()
    this.disposers.clear()
    this.clearBootstraps()
  }

  subscribeRegistry(listener: () => void): () => void {
    this.registrySubscribers.add(listener)
    return () => {
      this.registrySubscribers.delete(listener)
    }
  }

  private subscribeRegistryForReaders(syncStoreSubscriptions: () => void, listener: () => void): () => void {
    let queued = false
    let active = true
    const unsubscribe = this.subscribeRegistry(() => {
      syncStoreSubscriptions()
      if (queued) return
      queued = true
      queueMicrotask(() => {
        queued = false
        if (active) listener()
      })
    })
    return () => {
      active = false
      unsubscribe()
    }
  }

  subscribeAll(listener: () => void): () => void {
    const storeUnsubscribers = new Map<string, () => void>()

    const syncStoreSubscriptions = () => {
      const activeDirectories = new Set(this.children.keys())

      for (const [directory, unsubscribe] of storeUnsubscribers.entries()) {
        if (activeDirectories.has(directory)) {
          continue
        }
        unsubscribe()
        storeUnsubscribers.delete(directory)
      }

      for (const [directory, store] of this.children.entries()) {
        if (storeUnsubscribers.has(directory)) {
          continue
        }
        storeUnsubscribers.set(directory, store.subscribe(listener))
      }
    }

    syncStoreSubscriptions()
    const unsubscribeRegistry = this.subscribeRegistryForReaders(syncStoreSubscriptions, listener)

    return () => {
      unsubscribeRegistry()
      for (const unsubscribe of storeUnsubscribers.values()) {
        unsubscribe()
      }
      storeUnsubscribers.clear()
    }
  }

  subscribeAllSelected<T>(selector: (state: DirectoryStore) => T, listener: () => void): () => void {
    const storeUnsubscribers = new Map<string, () => void>()

    const syncStoreSubscriptions = () => {
      const activeDirectories = new Set(this.children.keys())

      for (const [directory, unsubscribe] of storeUnsubscribers.entries()) {
        if (activeDirectories.has(directory)) continue
        unsubscribe()
        storeUnsubscribers.delete(directory)
      }

      for (const [directory, store] of this.children.entries()) {
        if (storeUnsubscribers.has(directory)) continue
        storeUnsubscribers.set(directory, store.subscribe((state, previous) => {
          if (!Object.is(selector(state), selector(previous))) {
            listener()
          }
        }))
      }
    }

    syncStoreSubscriptions()
    const unsubscribeRegistry = this.subscribeRegistryForReaders(syncStoreSubscriptions, listener)

    return () => {
      unsubscribeRegistry()
      for (const unsubscribe of storeUnsubscribers.values()) {
        unsubscribe()
      }
      storeUnsubscribers.clear()
    }
  }
}
