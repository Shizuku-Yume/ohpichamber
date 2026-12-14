import type { StoreApi } from "zustand"
import type {
  DirectoryBootstrapContext,
  DirectoryBootstrapDemand,
  DirectoryBootstrapFailureReason,
  DirectoryBootstrapPriority,
  DirectoryBootstrapState,
  DirectoryStore,
} from "./child-store"
import { normalizePath } from "@/lib/pathNormalization"
import { startSessionLoadPerformanceEvent } from "./session-load-performance"
import { isFilesystemError } from "@/lib/api/files-errors"
import { isRetryableBootstrapError } from "./retry"

type DirectoryInitialization =
  | { state: "running" | "complete"; token: symbol }
  | { state: "failed"; token: symbol; reason: DirectoryBootstrapFailureReason; retryable: boolean }

const BOOTSTRAP_PRIORITY: Record<DirectoryBootstrapPriority, number> = {
  selected: 0,
  "active-project": 1,
  expanded: 2,
  visible: 3,
  background: 4,
}

type QueuedBootstrap = DirectoryBootstrapDemand & {
  sequence: number
  enqueuedAt: number
}

type RunningBootstrap = QueuedBootstrap & {
  generation: number
  token: object
  manualDemandRevision?: number
  rerunRequested?: boolean
}

type ManualBootstrapDemand = {
  demand: DirectoryBootstrapDemand
  revision: number
}

export abstract class DirectoryBootstrapQueue {
  readonly children = new Map<string, StoreApi<DirectoryStore>>()
  private bootstrapNotificationScheduled = false
  private readonly bootstrapSubscribers = new Set<() => void>()
  private readonly bootstrapDemandsByOwner = new Map<string, Map<string, DirectoryBootstrapDemand>>()
  private readonly manualBootstrapDemands = new Map<string, ManualBootstrapDemand>()
  protected readonly bootstrapQueue = new Map<string, QueuedBootstrap>()
  private readonly runningBootstraps = new Map<string, RunningBootstrap>()
  protected readonly bootstrapStates = new Map<string, DirectoryBootstrapState>()
  private readonly bootstrapFailures = new Map<string, DirectoryBootstrapFailureReason>()
  protected readonly initializations = new Map<string, DirectoryInitialization>()
  /** Recovery signals received while an environment initialization is in flight. */
  private readonly initializationRetryRequested = new Set<string>()
  /** Stores that may have missed events and re-read on their next demand. */
  protected readonly staleDirectories = new Set<string>()

  protected onBootstrap?: (context: DirectoryBootstrapContext) => Promise<void> | void
  protected isCurrentScope?: () => boolean
  protected bootstrapConcurrency = 2
  protected bootstrapGeneration = 0
  private bootstrapSequence = 0
  private bootstrapRunSequence = 0
  private readonly directoryBootstrapRuns = new Map<string, number>()
  private manualBootstrapDemandRevision = 0
  protected disposed = false

  abstract ensureChild(directory: string, options: { bootstrap: false }): StoreApi<DirectoryStore>

  private notifyBootstrapSubscribers() {
    if (this.bootstrapNotificationScheduled) return
    this.bootstrapNotificationScheduled = true
    queueMicrotask(() => {
      this.bootstrapNotificationScheduled = false
      for (const subscriber of this.bootstrapSubscribers) subscriber()
    })
  }

  requestBootstrap(demand: DirectoryBootstrapDemand): void {
    const normalizedDirectory = normalizePath(demand.directory)
    if (!normalizedDirectory || this.disposed) return
    const normalizedDemand = { ...demand, directory: normalizedDirectory }
    const existingDemand = this.manualBootstrapDemands.get(normalizedDirectory)?.demand
    const nextDemand = existingDemand
      ? {
          ...existingDemand,
          ...normalizedDemand,
          priority: BOOTSTRAP_PRIORITY[normalizedDemand.priority] < BOOTSTRAP_PRIORITY[existingDemand.priority]
            ? normalizedDemand.priority
            : existingDemand.priority,
          force: Boolean(existingDemand.force || normalizedDemand.force),
        }
      : normalizedDemand
    this.manualBootstrapDemands.set(normalizedDirectory, {
      demand: nextDemand,
      revision: ++this.manualBootstrapDemandRevision,
    })
    this.ensureChild(normalizedDirectory, { bootstrap: false })
    this.queueBootstrap(nextDemand)
  }

  retryFailedBootstraps(): ReadonlySet<string> {
    const queued = new Set<string>()
    if (this.disposed) return queued
    for (const [directory, state] of [...this.bootstrapStates]) {
      if (state === "running") {
        const running = this.runningBootstraps.get(directory)
        const store = this.children.get(directory)
        if (running && !store?.getState().workspace) running.rerunRequested = true
        continue
      }
      if (state !== "failed") continue
      const demand = this.aggregateBootstrapDemand(directory)
      const store = this.children.get(directory)
      if (demand && demand.priority !== "background") {
        this.queueBootstrap({ ...demand, force: true })
        queued.add(directory)
        continue
      }
      if (!demand && !store?.getState().workspace) {
        this.queueBootstrap({ directory, priority: "selected", reason: "server-connected", force: true })
        queued.add(directory)
        continue
      }
      this.staleDirectories.add(directory)
    }
    for (const [directory, initialization] of [...this.initializations]) {
      if (initialization.state === "running") {
        this.initializationRetryRequested.add(directory)
        continue
      }
      if (initialization.state !== "failed" || !initialization.retryable || queued.has(directory)) continue
      if (this.bootstrapStates.get(directory) === "failed") continue
      if (this.bootstrapStates.get(directory) === "queued" || this.bootstrapStates.get(directory) === "running") continue
      if (this.bootstrapQueue.has(directory) || this.runningBootstraps.has(directory)) continue
      const demand = this.aggregateBootstrapDemand(directory)
        ?? { directory, priority: "selected" as const, reason: "server-connected" as const }
      this.queueBootstrap({ ...demand, force: true })
      queued.add(directory)
    }
    return queued
  }

  setBootstrapDemand(owner: string, demands: DirectoryBootstrapDemand[]): void {
    if (!owner || this.disposed) return
    const next = new Map<string, DirectoryBootstrapDemand>()
    for (const demand of demands) {
      const directory = normalizePath(demand.directory)
      if (!directory) continue
      const normalized = { ...demand, directory }
      const existing = next.get(directory)
      if (!existing || BOOTSTRAP_PRIORITY[normalized.priority] < BOOTSTRAP_PRIORITY[existing.priority]) {
        next.set(directory, normalized)
      }
    }
    this.bootstrapDemandsByOwner.set(owner, next)
    this.reconcileBootstrapQueue()
  }

  clearBootstrapDemand(owner: string): void {
    if (!this.bootstrapDemandsByOwner.delete(owner)) return
    this.reconcileBootstrapQueue()
  }

  getBootstrapState(directory: string): DirectoryBootstrapState | undefined {
    const normalizedDirectory = normalizePath(directory)
    return normalizedDirectory ? this.bootstrapStates.get(normalizedDirectory) : undefined
  }

  getBootstrapFailure(directory: string): DirectoryBootstrapFailureReason | undefined {
    const normalizedDirectory = normalizePath(directory)
    return normalizedDirectory ? this.bootstrapFailures.get(normalizedDirectory) : undefined
  }

  getInitializationState(directory: string): DirectoryInitialization["state"] | undefined {
    const normalizedDirectory = normalizePath(directory)
    return normalizedDirectory ? this.initializations.get(normalizedDirectory)?.state : undefined
  }

  getInitializationFailure(directory: string): DirectoryBootstrapFailureReason | undefined {
    const normalizedDirectory = normalizePath(directory)
    const initialization = normalizedDirectory ? this.initializations.get(normalizedDirectory) : undefined
    return initialization?.state === "failed" ? initialization.reason : undefined
  }

  subscribeBootstrap(listener: () => void): () => void {
    this.bootstrapSubscribers.add(listener)
    return () => this.bootstrapSubscribers.delete(listener)
  }

  protected aggregateBootstrapDemand(directory: string): DirectoryBootstrapDemand | undefined {
    let result = this.manualBootstrapDemands.get(directory)?.demand
    for (const demands of this.bootstrapDemandsByOwner.values()) {
      const demand = demands.get(directory)
      if (!demand) continue
      if (!result || BOOTSTRAP_PRIORITY[demand.priority] < BOOTSTRAP_PRIORITY[result.priority]) result = demand
    }
    return result
  }

  protected hasForegroundBootstrapDemand(directory: string): boolean {
    const demand = this.aggregateBootstrapDemand(directory)
    return Boolean(demand && demand.priority !== "background")
  }

  private reconcileBootstrapQueue(): void {
    const directories = new Set<string>()
    for (const demands of this.bootstrapDemandsByOwner.values()) {
      for (const directory of demands.keys()) directories.add(directory)
    }
    for (const directory of this.manualBootstrapDemands.keys()) directories.add(directory)

    let changed = false
    for (const [directory] of this.bootstrapQueue) {
      if (directories.has(directory)) continue
      this.bootstrapQueue.delete(directory)
      if (this.bootstrapStates.get(directory) === "queued") this.bootstrapStates.delete(directory)
      changed = true
    }
    for (const directory of directories) {
      const demand = this.aggregateBootstrapDemand(directory)
      if (!demand) continue
      this.ensureChild(directory, { bootstrap: false })
      changed = this.queueBootstrap(demand, false) || changed
    }
    if (changed) this.notifyBootstrapSubscribers()
    this.pumpBootstrapQueue()
  }

  protected queueBootstrap(input: DirectoryBootstrapDemand, notify = true): boolean {
    const directory = input.directory
    const reuse = !input.force && input.priority !== "background" && this.staleDirectories.has(directory)
    const demand = reuse ? { ...input, force: true } : input
    const store = this.children.get(directory)
    const state = this.bootstrapStates.get(directory)
    if (!demand.force && (state === "complete" || state === "failed" || store?.getState().status === "complete")) {
      return false
    }
    const running = this.runningBootstraps.get(directory)
    if (running) {
      if (demand.force) running.rerunRequested = true
      return false
    }
    this.bootstrapFailures.delete(directory)
    const existing = this.bootstrapQueue.get(directory)
    const next: QueuedBootstrap = existing
      ? {
          ...existing,
          ...demand,
          priority: BOOTSTRAP_PRIORITY[demand.priority] < BOOTSTRAP_PRIORITY[existing.priority]
            ? demand.priority
            : existing.priority,
          force: Boolean(existing.force || demand.force),
        }
      : { ...demand, sequence: ++this.bootstrapSequence, enqueuedAt: Date.now() }
    const changed = !existing
      || next.priority !== existing.priority
      || next.reason !== existing.reason
      || next.force !== existing.force
    this.bootstrapQueue.set(directory, next)
    this.bootstrapStates.set(directory, "queued")
    if (changed && notify) this.notifyBootstrapSubscribers()
    this.pumpBootstrapQueue()
    return changed
  }

  private nextBootstrap(): QueuedBootstrap | undefined {
    const candidates = [...this.bootstrapQueue.values()].sort((left, right) => {
      const priority = BOOTSTRAP_PRIORITY[left.priority] - BOOTSTRAP_PRIORITY[right.priority]
      return priority !== 0 ? priority : left.sequence - right.sequence
    })
    const lowPriorityRunning = [...this.runningBootstraps.values()].filter(
      (entry) => BOOTSTRAP_PRIORITY[entry.priority] >= BOOTSTRAP_PRIORITY.visible,
    ).length
    return candidates.find((entry) => (
      BOOTSTRAP_PRIORITY[entry.priority] < BOOTSTRAP_PRIORITY.visible || lowPriorityRunning === 0
    ))
  }

  protected pumpBootstrapQueue(): void {
    if (!this.onBootstrap || this.disposed || this.isCurrentScope?.() === false) return
    while (this.runningBootstraps.size < this.bootstrapConcurrency) {
      const next = this.nextBootstrap()
      if (!next) return
      this.bootstrapQueue.delete(next.directory)
      this.staleDirectories.delete(next.directory)
      const token = {}
      const running: RunningBootstrap = {
        ...next,
        generation: this.bootstrapGeneration,
        token,
        manualDemandRevision: this.manualBootstrapDemands.get(next.directory)?.revision,
      }
      this.runningBootstraps.set(next.directory, running)
      this.bootstrapStates.set(next.directory, "running")
      this.notifyBootstrapSubscribers()
      const finishPerformanceEvent = startSessionLoadPerformanceEvent({
        operation: "bootstrap.directory",
        caller: next.reason,
        queuedMs: Math.max(0, Date.now() - next.enqueuedAt),
      })

      const runSequence = ++this.bootstrapRunSequence
      this.directoryBootstrapRuns.set(next.directory, runSequence)
      const store = this.children.get(next.directory)
      const isCurrentScope = this.isCurrentScope
      const isCurrent = () => (
        !this.disposed
        && isCurrentScope?.() !== false
        && this.bootstrapGeneration === running.generation
        && this.directoryBootstrapRuns.get(next.directory) === runSequence
        && this.children.get(next.directory) === store
      )
      let bootstrapPromise: Promise<void>
      try {
        bootstrapPromise = Promise.resolve(this.onBootstrap({
          ...next,
          generation: running.generation,
          isCurrent,
          trackInitialization: (initialization) => this.trackInitialization(next, initialization, isCurrent),
        }))
      } catch (error) {
        bootstrapPromise = Promise.reject(error)
      }
      void bootstrapPromise
        .then(() => {
          if (isCurrent()) {
            this.bootstrapStates.set(next.directory, "complete")
            this.bootstrapFailures.delete(next.directory)
            finishPerformanceEvent("complete")
          } else {
            finishPerformanceEvent("stale")
          }
        })
        .catch((error) => {
          if (isCurrent()) {
            this.bootstrapStates.set(next.directory, "failed")
            this.bootstrapFailures.set(
              next.directory,
              isFilesystemError(error) && error.reason === "os-permission" ? "os-permission" : "generic",
            )
            finishPerformanceEvent("error")
          } else {
            finishPerformanceEvent("stale")
          }
        })
        .finally(() => {
          const executionBecameStale = this.bootstrapGeneration !== running.generation || this.disposed || isCurrentScope?.() === false
          if (this.runningBootstraps.get(next.directory)?.token === token) {
            this.runningBootstraps.delete(next.directory)
          }
          const currentManualDemand = this.manualBootstrapDemands.get(next.directory)
          const hasNewForcedManualDemand = currentManualDemand !== undefined
            && currentManualDemand.revision !== running.manualDemandRevision
            && currentManualDemand.demand.force === true
          if (!executionBecameStale && !hasNewForcedManualDemand) {
            this.manualBootstrapDemands.delete(next.directory)
          }
          if ((executionBecameStale || hasNewForcedManualDemand || running.rerunRequested) && !this.disposed) {
            const demand = this.aggregateBootstrapDemand(next.directory)
            if (demand) this.queueBootstrap({ ...demand, force: true }, false)
          }
          this.notifyBootstrapSubscribers()
          this.pumpBootstrapQueue()
        })
    }
  }

  private trackInitialization(
    demand: DirectoryBootstrapDemand,
    initialization: Promise<void>,
    isCurrent: () => boolean,
  ): void {
    const token = Symbol()
    const { directory } = demand
    const canCommit = () => isCurrent() && this.initializations.get(directory)?.token === token
    const finish = startSessionLoadPerformanceEvent({ operation: "bootstrap.environment", caller: demand.reason })
    this.initializations.set(directory, { state: "running", token })
    this.notifyBootstrapSubscribers()
    void initialization.then(() => {
      if (!canCommit()) return finish("stale")
      this.initializationRetryRequested.delete(directory)
      this.initializations.set(directory, { state: "complete", token })
      finish("complete")
      this.notifyBootstrapSubscribers()
    }, (error) => {
      if (!canCommit()) return finish("stale")
      const retryable = isRetryableBootstrapError(error)
      const retryRequested = this.initializationRetryRequested.delete(directory)
      this.initializations.set(directory, {
        state: "failed", token,
        reason: isFilesystemError(error) && error.reason === "os-permission" ? "os-permission" : "generic",
        retryable,
      })
      if (retryable && retryRequested && !this.disposed && isCurrent()) {
        const demand = this.aggregateBootstrapDemand(directory)
          ?? { directory, priority: "selected" as const, reason: "server-connected" as const }
        this.queueBootstrap({ ...demand, force: true })
      }
      finish("error")
      this.notifyBootstrapSubscribers()
    })
  }

  protected forgetDirectoryBootstrap(directory: string): void {
    this.bootstrapQueue.delete(directory)
    this.manualBootstrapDemands.delete(directory)
    this.bootstrapStates.delete(directory)
    this.bootstrapFailures.delete(directory)
    this.directoryBootstrapRuns.delete(directory)
    this.initializations.delete(directory)
    this.initializationRetryRequested.delete(directory)
    this.staleDirectories.delete(directory)
    for (const demands of this.bootstrapDemandsByOwner.values()) demands.delete(directory)
  }

  protected clearBootstraps(): void {
    this.bootstrapQueue.clear()
    this.runningBootstraps.clear()
    this.bootstrapStates.clear()
    this.bootstrapFailures.clear()
    this.initializations.clear()
    this.initializationRetryRequested.clear()
    this.staleDirectories.clear()
    this.directoryBootstrapRuns.clear()
    this.bootstrapDemandsByOwner.clear()
    this.manualBootstrapDemands.clear()
    this.notifyBootstrapSubscribers()
  }
}
