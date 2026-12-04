import type { Part, Subagent } from "@ohpichamber/agent-contract"
import type { ChildStoreManager } from "./child-store"
import { getSessionMaterializationStatus, type SessionMaterializationStatus } from "./materialization"
import type { State } from "./types"
import { getActiveSyncActionDeps, requireSyncActionDeps, type SyncActionDeps } from "./sync-runtime-registry"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { useSubagentsStore } from "@/stores/useSubagentsStore"

/**
 * Session reads outside React resolve the mounted provider's dependency bag
 * for the active runtime. A bag is replaced wholesale when its provider
 * unmounts — nothing here survives into a replacement runtime's stores.
 */

/** Remember explicit session routing before directory discovery catches up. */
export function registerSessionDirectory(sessionId: string, directory: string) {
  if (!sessionId || !directory) return
  getActiveSyncActionDeps()?.sessionDirectories.set(sessionId, directory)
}

export function getSyncChildStores(): ChildStoreManager {
  return requireSyncActionDeps().childStores
}

export function getDirectoryState(directory?: string): State | undefined {
  const deps = getActiveSyncActionDeps()
  if (!deps) return undefined
  const dir = directory || deps.defaultDirectory || deps.getDirectory()
  if (!dir) return undefined
  return deps.childStores.getState(dir)
}

/**
 * Re-read initialized directories' canonical environments after a settings
 * write moved a fact they all derive: the model catalog carries
 * `planRoleAvailable`, which reads `modelRoles.plan`, and the composer disables
 * Plan from that value.
 *
 * `modelRoles` is one record in the shared agent directory, so a write changes
 * `planRoleAvailable` for every workspace. The Settings page names its own
 * directory, which is not necessarily the one a composer reads — a session in
 * a managed-chat or another project's directory kept the pre-write catalog, and
 * Plan stayed disabled while every catalog the settings page could see said the
 * role existed. Invalidating the fact therefore means re-running the bootstrap
 * lane for every directory the client has initialized; the lane owns the read,
 * so this asks for a forced run instead of fetching catalogs beside it.
 */
export function refreshDirectoryCatalogs(): void {
  const deps = getActiveSyncActionDeps()
  if (!deps) return
  for (const directory of deps.childStores.children.keys()) {
    deps.childStores.requestBootstrap({ directory, priority: "selected", reason: "action-demand", force: true })
  }
}

/** Read sessions from current directory's child store */
export function getSyncSessions(directory?: string): State["session"] {
  return getDirectoryState(directory)?.session ?? []
}

export function getSyncSessionSlices(): Array<readonly [string, State["session"]]> {
  const deps = getActiveSyncActionDeps()
  if (!deps) return []
  return Array.from(deps.childStores.children, ([directory, store]) => [directory, store.getState().session] as const)
}

export function getSyncMessageSlices(): Array<readonly [string, State["message"]]> {
  const deps = getActiveSyncActionDeps()
  if (!deps) return []
  return Array.from(deps.childStores.children, ([directory, store]) => [directory, store.getState().message] as const)
}

/** Read sessions across all initialized child stores */
export function getAllSyncSessions(): State["session"] {
  return Array.from(getAllSyncSessionMap().values())
}

function sessionMapFor(deps: SyncActionDeps): ReadonlyMap<string, State["session"][number]> {
  const stores = deps.childStores
  let changed = deps.cachedSessionSlices.size !== stores.children.size
  for (const [directory, store] of stores.children) {
    if (deps.cachedSessionSlices.get(directory) !== store.getState().session) {
      changed = true
      break
    }
  }
  if (!changed) return deps.cachedSessionsById

  const nextSlices = new Map<string, State["session"]>()
  const nextSessionsById = new Map<string, State["session"][number]>()
  const nextDirectoriesById = new Map<string, string>()
  for (const [directory, store] of stores.children) {
    const sessions = store.getState().session
    nextSlices.set(directory, sessions)
    for (const session of sessions) {
      if (!session?.sessionId) continue
      nextSessionsById.set(session.sessionId, session)
      nextDirectoriesById.set(session.sessionId, directory)
    }
  }
  deps.cachedSessionSlices = nextSlices
  deps.cachedSessionsById = nextSessionsById
  deps.cachedSessionDirectoryById = nextDirectoriesById
  return deps.cachedSessionsById
}

export function getAllSyncSessionMap(): ReadonlyMap<string, State["session"][number]> {
  const deps = getActiveSyncActionDeps()
  if (!deps) return new Map()
  return sessionMapFor(deps)
}

export function getSyncSessionDirectory(sessionId: string): string | null {
  const deps = getActiveSyncActionDeps()
  if (!deps || !sessionId) return null
  sessionMapFor(deps)
  return deps.sessionDirectories.get(sessionId) ?? deps.cachedSessionDirectoryById.get(sessionId) ?? null
}

/** Read messages for a session from current directory's child store */
export function getSyncMessages(sessionId: string, directory?: string): State["message"][string] {
  return getDirectoryState(directory)?.message[sessionId] ?? []
}

/** Read renderability of a session snapshot from current directory's child store */
export function getSyncSessionMaterializationStatus(sessionId: string, directory?: string): SessionMaterializationStatus {
  const state = getDirectoryState(directory)
  if (!state) return { hasMessages: false, renderable: false, missingPartMessageIDs: [] }
  return getSessionMaterializationStatus(state, sessionId)
}

/** Read parts for a message from current directory's child store */
export function getSyncParts(messageId: string, directory?: string): Part[] {
  const messages = getDirectoryState(directory)?.message
  if (!messages) return []
  for (const sessionMessages of Object.values(messages)) {
    const message = sessionMessages.find((item) => item.messageId === messageId)
    if (message) return message.parts
  }
  return []
}

export function syncSubagentUpdate(parentSessionId: string, subagent: Subagent): void {
  useSubagentsStore.getState().applySubagentUpdate(parentSessionId, subagent)
  if (!subagent.childSessionId || subagent.childSessionId === subagent.subagentId) return
  const global = useGlobalSessionsStore.getState()
  const parent = getAllSyncSessionMap().get(parentSessionId) ?? global.entityById.get(parentSessionId)
  if (parent) global.upsertSubagents(parent, [subagent])
}
