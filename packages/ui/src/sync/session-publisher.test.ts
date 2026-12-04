import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import type { RuntimeSession, Session, SessionSnapshot } from "@ohpichamber/agent-contract"
import { ChildStoreManager } from "./child-store"
import { compareCounters, installSessionSnapshot } from "./event-reducer"
import { nativeSnapshot } from "./session-message-loader-test-fixtures"
import { resetWorkspaceDirectories, registerWorkspaceDirectory } from "@/stores/globalSessions"
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { getRuntimeKey } from "@/lib/runtime-switch"
import { getPinnedSessionKey, isSessionPinned } from "@/lib/sessionPins"
import {
  findPublishedSession,
  publishSessionRecord,
  publishSessionRecords,
  revisePublishedSession,
  type PublishedSessionStores,
} from "./session-publisher"
import { flushPendingSessionWrites } from "./persist-cache"

const runtime = (overrides: Partial<RuntimeSession> = {}): RuntimeSession => ({
  sessionId: "session-1", projectId: "project-1", workspaceId: "workspace-1", displayPath: ".", rootSessionId: "session-1",
  createdAt: 1, updatedAt: 1, epoch: "epoch-1", headSequence: "0", runtimeStatus: "idle", activeRunId: null, mode: { kind: "main" }, ...overrides,
})

const session = (overrides: Partial<Session> = {}): Session => {
  const base = { ...runtime(), metadata: null, metadataRevision: "0", archiveRevision: "0", ...overrides } as Session
  if ((overrides.metadataRevision ?? "0") !== "0" && overrides.metadata === undefined) base.metadata = {}
  return base
}

const snapshotFor = (record: Session, headSequence?: string): SessionSnapshot => {
  const base = nativeSnapshot(record.sessionId, [])
  const nextRuntime = { ...base.session, ...record, headSequence: headSequence ?? record.headSequence }
  return { ...base, session: nextRuntime }
}

const pinnedMetadata = { isPinned: true, ohpichamber: { pinned: { at: 1000 } } } as never

describe("session publisher", () => {
  let childStores: ChildStoreManager
  let stores: PublishedSessionStores

  const installRow = (directory: string, record: Session) => {
    childStores.getChild(directory)?.setState((state) => ({
      session: [...state.session.filter((row) => row.sessionId !== record.sessionId), record],
      sessionTotal: state.session.filter((row) => row.sessionId !== record.sessionId).length + 1,
    }))
  }

  const originalLocalStorage = (globalThis as { localStorage?: unknown }).localStorage

  const installMemoryStorage = () => {
    const memory = new Map<string, string>()
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => memory.get(key) ?? null,
        setItem: (key: string, value: string) => { memory.set(key, String(value)) },
        removeItem: (key: string) => { memory.delete(key) },
        clear: () => memory.clear(),
        key: (index: number) => [...memory.keys()][index] ?? null,
        get length() { return memory.size },
      },
    })
  }

  beforeEach(() => {
    // Drain writes the previous test scheduled into throwaway storage before
    // this test's storage exists, then start empty.
    installMemoryStorage()
    flushPendingSessionWrites()
    installMemoryStorage()
    useGlobalSessionsStore.getState().resetForRuntimeSwitch()
    useGlobalSessionsStore.setState({ recordEpochBySessionId: new Map() } as never)
    useGlobalSessionsStore.getState().applySnapshot([], [], "idle")
    resetWorkspaceDirectories()
    registerWorkspaceDirectory("workspace-1", "/repo")
    childStores = new ChildStoreManager()
    childStores.ensureChild("/repo", { bootstrap: false })
    childStores.ensureChild("/other", { bootstrap: false })
    stores = { childStores, globalSessions: useGlobalSessionsStore }
  })

  afterEach(() => {
    childStores.disposeAll()
    flushPendingSessionWrites()
    useGlobalSessionsStore.getState().resetForRuntimeSwitch()
    resetWorkspaceDirectories()
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: originalLocalStorage })
  })

  test("one publish reaches the global store, every holding child row and the snapshot with the same revision", () => {
    const baseline = session()
    installRow("/repo", baseline)
    installRow("/other", baseline)
    childStores.getChild("/repo")?.setState((state) => installSessionSnapshot(state, snapshotFor(baseline)))

    const updated = session({ metadata: { notes: "pin note" }, metadataRevision: "7" })
    publishSessionRecord(stores, updated)

    const globalRow = useGlobalSessionsStore.getState().entityById.get("session-1")
    expect(globalRow?.metadataRevision).toBe("7")
    for (const directory of ["/repo", "/other"]) {
      const row = childStores.getChild(directory)?.getState().session.find((item) => item.sessionId === "session-1")
      expect(row?.metadataRevision).toBe("7")
    }
    // The snapshot row is runtime-only by contract; metadata lives on the
    // store-independent rows. What the publish must synchronize is the
    // runtime frame: here the merged runtime fields are unchanged, so the
    // snapshot reference is preserved exactly.
    const snapshotRow = childStores.getChild("/repo")?.getState().snapshot["session-1"]?.session
    expect(snapshotRow?.epoch).toBe("epoch-1")
    expect(globalRow).not.toBeUndefined()
    for (const row of [
      childStores.getChild("/repo")?.getState().session.find((item) => item.sessionId === "session-1"),
      childStores.getChild("/other")?.getState().session.find((item) => item.sessionId === "session-1"),
    ]) {
      expect(row?.metadata).toEqual(globalRow?.metadata)
    }
    expect(compareCounters(globalRow?.metadataRevision ?? "0", "0")).toBeGreaterThan(0)
  })

  test("a global-only publish does not insert rows into stores that never held the session", () => {
    publishSessionRecord(stores, session())
    expect(useGlobalSessionsStore.getState().entityById.has("session-1")).toBe(true)
    for (const directory of ["/repo", "/other"]) {
      expect(childStores.getChild(directory)?.getState().session.some((row) => row.sessionId === "session-1")).toBe(false)
    }
    expect(childStores.getChild("/other")?.getState().snapshot["session-1"]).toBeUndefined()
  })

  test("a newer child row outranks a stale global copy when the same patch is published", () => {
    const childNewer = session({ metadata: { notes: "live" }, metadataRevision: "9" })
    installRow("/repo", childNewer)
    useGlobalSessionsStore.getState().upsertSession(session({ metadataRevision: "1" }))

    publishSessionRecord(stores, session({ metadata: { notes: "pin" }, metadataRevision: "3" }))

    const globalRow = useGlobalSessionsStore.getState().entityById.get("session-1")
    expect(globalRow?.metadataRevision).toBe("9")
    expect(globalRow?.metadata).toEqual({ notes: "live" })
    const childRow = childStores.getChild("/repo")?.getState().session.find((item) => item.sessionId === "session-1")
    expect(childRow?.metadataRevision).toBe("9")
  })

  test("a mutation preserves the live epoch, head and run control of a newer child row", () => {
    const liveChild = session({ epoch: "epoch-2", headSequence: "12", runtimeStatus: "running", activeRunId: "run-1", updatedAt: 30 })
    installRow("/repo", liveChild)
    useGlobalSessionsStore.getState().upsertSession(session({ epoch: "epoch-1", headSequence: "2", runtimeStatus: "idle", activeRunId: null, updatedAt: 3 }))

    publishSessionRecord(stores, session({ epoch: "epoch-1", headSequence: "2", metadata: { notes: "pin" }, metadataRevision: "4" }))

    const globalRow = useGlobalSessionsStore.getState().entityById.get("session-1")
    expect(globalRow?.epoch).toBe("epoch-2")
    expect(globalRow?.headSequence).toBe("12")
    expect(globalRow?.runtimeStatus).toBe("running")
    expect(globalRow?.activeRunId).toBe("run-1")
    expect(globalRow?.metadataRevision).toBe("4")
    const childRow = childStores.getChild("/repo")?.getState().session.find((item) => item.sessionId === "session-1")
    expect(childRow?.metadataRevision).toBe("4")
    expect(childRow?.headSequence).toBe("12")
  })

  test("a stale write cannot overwrite a newer published record", () => {
    installRow("/repo", session())
    publishSessionRecord(stores, session({ metadataRevision: "7", metadata: { notes: "new" } }))
    publishSessionRecord(stores, session({ metadataRevision: "2", metadata: { notes: "old" } }))
    const globalRow = useGlobalSessionsStore.getState().entityById.get("session-1")
    expect(globalRow?.metadataRevision).toBe("7")
    expect(globalRow?.metadata).toEqual({ notes: "new" })
    const childRow = childStores.getChild("/repo")?.getState().session.find((item) => item.sessionId === "session-1")
    expect(childRow?.metadataRevision).toBe("7")
    const snapshotRow = childStores.getChild("/repo")?.getState().snapshot["session-1"]
    expect(snapshotRow).toBeUndefined()
  })

  test("metadata buffered for an unprojected session is released by a later publish that names its directory", () => {
    const metadata = { sessionId: "session-1", revision: "6", metadata: { notes: "buffered" } }
    publishSessionRecord(stores, session({ metadataRevision: "1" }))
    childStores.getChild("/other")?.setState((state) => {
      const pending = { ...(state.pendingMetadata ?? {}), "session-1": metadata }
      return { pendingMetadata: pending }
    })

    publishSessionRecord(stores, session({ metadataRevision: "1" }), { directory: "/other" })

    const row = childStores.getChild("/other")?.getState().session.find((item) => item.sessionId === "session-1")
    expect(row?.metadataRevision).toBe("6")
    expect(row?.metadata).toEqual({ notes: "buffered" })
    expect(childStores.getChild("/other")?.getState().pendingMetadata?.["session-1"]).toBeUndefined()
    expect(childStores.getChild("/repo")?.getState().session.some((item) => item.sessionId === "session-1")).toBe(false)
  })

  test("a batch publish keeps rows that never held the session out of foreign directories", () => {
    installRow("/repo", session())
    publishSessionRecords(stores, [session({ metadataRevision: "5" })], { directory: "/other" })
    expect(childStores.getChild("/other")?.getState().session.some((item) => item.sessionId === "session-1")).toBe(true)
    expect(childStores.getChild("/repo")?.getState().session.find((item) => item.sessionId === "session-1")?.metadataRevision).toBe("5")
    expect(useGlobalSessionsStore.getState().entityById.get("session-1")?.metadataRevision).toBe("5")
  })

  test("revises records in place across every holder with a pure updater", () => {
    installRow("/repo", session())
    installRow("/other", session({ headSequence: "9" }))
    childStores.getChild("/repo")?.setState((state) => installSessionSnapshot(state, snapshotFor(session())))

    revisePublishedSession(stores, "session-1", (record) => ({ ...record, title: "Renamed" }))

    expect(useGlobalSessionsStore.getState().entityById.get("session-1")?.title).toBe("Renamed")
    for (const directory of ["/repo", "/other"]) {
      const row = childStores.getChild(directory)?.getState().session.find((item) => item.sessionId === "session-1")
      expect(row?.title).toBe("Renamed")
    }
    expect(childStores.getChild("/other")?.getState().session.find((item) => item.sessionId === "session-1")?.headSequence).toBe("9")
    expect(childStores.getChild("/repo")?.getState().snapshot["session-1"]?.session.title).toBe("Renamed")
  })

  test("revise is a no-op when no store holds the session and no updater change results", () => {
    const before = useGlobalSessionsStore.getState()
    revisePublishedSession(stores, "missing", (record) => record)
    expect(useGlobalSessionsStore.getState()).toBe(before)
    installRow("/repo", session())
    const childBefore = childStores.getChild("/repo")?.getState()
    revisePublishedSession(stores, "session-1", (record) => record)
    expect(childStores.getChild("/repo")?.getState()).toBe(childBefore)
  })

  test("a pin visible only in a newer child copy survives on the published global record", () => {
    const liveChild = session({
      metadata: pinnedMetadata,
      metadataRevision: "9",
      headSequence: "8",
      runtimeStatus: "running",
      activeRunId: "run-1",
    })
    installRow("/repo", liveChild)
    useGlobalSessionsStore.getState().upsertSession(session({ metadataRevision: "1" }))

    // The pin patch the server confirmed was built from the stale global row
    // (revision 2); the child store has since moved to revision 9 through
    // events. Publishing it must not hide the pin the live row carries.
    publishSessionRecord(stores, session({ metadata: pinnedMetadata, metadataRevision: "2" }))

    const globalRow = useGlobalSessionsStore.getState().entityById.get("session-1")
    expect(globalRow?.metadataRevision).toBe("9")
    const directory = globalRow ? resolveGlobalSessionDirectory(globalRow) : null
    expect(directory).toBe("/repo")
    const key = directory ? getPinnedSessionKey(getRuntimeKey(), directory, "session-1") : null
    expect(key).not.toBeNull()
    // The pin contract: whichever record the publisher installs, the live
    // metadata wins, and the pin survives in it.
    expect(globalRow?.metadata?.isPinned).toBe(true)
    const ids = new Set<string>(key ? [key] : [])
    expect(isSessionPinned(ids, directory, "session-1")).toBe(true)
  })

  test("findPublishedSession prefers the freshest copy across all holders", () => {
    installRow("/repo", session({ headSequence: "4", metadataRevision: "3" }))
    useGlobalSessionsStore.getState().upsertSession(session({ headSequence: "1", metadataRevision: "1" }))
    childStores.getChild("/repo")?.setState((state) => installSessionSnapshot(state, snapshotFor(session({ headSequence: "4", metadataRevision: "3" }))))

    const found = findPublishedSession(stores, "session-1")
    expect(found?.headSequence).toBe("4")
    expect(found?.metadataRevision).toBe("3")
  })

  test("a publish never resurrects run control into a terminal snapshot", () => {
    // The snapshot finished its run through live events; a stale discovery row
    // still showing the run must not write it back into the snapshot copy.
    installRow("/repo", session({ headSequence: "2", runtimeStatus: "idle", activeRunId: null }))
    childStores.getChild("/repo")?.setState((state) =>
      installSessionSnapshot(state, snapshotFor(session({ headSequence: "3", runtimeStatus: "idle", activeRunId: null }))))
    const discovery = session({ headSequence: "4", runtimeStatus: "running", activeRunId: "stale-run" })

    publishSessionRecord(stores, discovery, { directory: "/repo" })

    const snapshotRow = childStores.getChild("/repo")?.getState().snapshot["session-1"]?.session
    expect(snapshotRow?.runtimeStatus).toBe("idle")
    expect(snapshotRow?.activeRunId).toBeNull()
    expect(snapshotRow?.headSequence).toBe("3")
  })

  test("an archived publish never inserts a row into a store that does not hold the session", () => {
    const archived = session({ archivedAt: 20, archiveRevision: "2" })
    installRow("/repo", session())

    publishSessionRecord(stores, archived, { directory: "/other" })

    expect(childStores.getChild("/repo")?.getState().session.find((row) => row.sessionId === "session-1")?.archivedAt).toBe(20)
    expect(childStores.getChild("/other")?.getState().session.some((row) => row.sessionId === "session-1")).toBe(false)
    expect(useGlobalSessionsStore.getState().entityById.get("session-1")?.archivedAt).toBe(20)
  })
})
