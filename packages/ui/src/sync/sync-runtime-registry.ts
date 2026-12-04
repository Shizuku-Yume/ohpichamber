import { getRuntimeKey } from "@/lib/runtime-switch"
import type { ChildStoreManager } from "./child-store"
import type { SessionMessageLoader } from "./session-message-loader"
import type { State } from "./types"
import type { Message as CanonicalMessage } from "@ohpichamber/agent-contract"

export type OptimisticAddInput = { sessionId: string; directory?: string | null; message: CanonicalMessage }
export type OptimisticRemoveInput = { sessionId: string; directory?: string | null; messageId: string }
export type OptimisticConfirmInput = OptimisticRemoveInput

export type SyncActionDeps = {
  readonly token: object
  readonly runtimeKey: string
  readonly childStores: ChildStoreManager
  readonly messageLoader: SessionMessageLoader | null
  readonly getDirectory: () => string
  enqueueSessionMaterialization: ((directory: string, sessionID: string, messageID: string) => void) | null
  ensureSessionStream: ((sessionId: string, directory?: string | null, options?: { refreshSnapshot: boolean }) => void) | null
  detachSessionStream: ((sessionId: string, directory: string) => void) | null
  optimisticAdd: ((input: OptimisticAddInput) => void) | null
  optimisticRemove: ((input: OptimisticRemoveInput) => void) | null
  optimisticConfirm: ((input: OptimisticConfirmInput) => void) | null
  readonly sessionDirectories: Map<string, string>
  defaultDirectory: string
  cachedSessionSlices: Map<string, State["session"]>
  cachedSessionsById: Map<string, State["session"][number]>
  cachedSessionDirectoryById: Map<string, string>
}

export function createSyncActionDeps(input: {
  runtimeKey: string
  childStores: ChildStoreManager
  messageLoader: SessionMessageLoader | null
  getDirectory: () => string
}): SyncActionDeps {
  return {
    token: {},
    runtimeKey: input.runtimeKey,
    childStores: input.childStores,
    messageLoader: input.messageLoader,
    getDirectory: input.getDirectory,
    enqueueSessionMaterialization: null,
    ensureSessionStream: null,
    detachSessionStream: null,
    optimisticAdd: null,
    optimisticRemove: null,
    optimisticConfirm: null,
    sessionDirectories: new Map(),
    defaultDirectory: "",
    cachedSessionSlices: new Map(),
    cachedSessionsById: new Map(),
    cachedSessionDirectoryById: new Map(),
  }
}

const depsByRuntimeKey = new Map<string, SyncActionDeps>()

function lookupActive(): SyncActionDeps | null {
  const deps = depsByRuntimeKey.get(getRuntimeKey()) ?? null
  if (!deps) return null
  if (!isActiveSyncDeps(deps)) {
    depsByRuntimeKey.delete(deps.runtimeKey)
    return null
  }
  return deps
}

export function isActiveSyncDeps(deps: SyncActionDeps): boolean {
  return deps.runtimeKey === getRuntimeKey() && depsByRuntimeKey.get(deps.runtimeKey) === deps
}

export function registerSyncActionDeps(deps: SyncActionDeps): () => void {
  const previous = depsByRuntimeKey.get(deps.runtimeKey)
  if (previous !== deps) depsByRuntimeKey.set(deps.runtimeKey, deps)
  return () => {
    if (depsByRuntimeKey.get(deps.runtimeKey) === deps) depsByRuntimeKey.delete(deps.runtimeKey)
  }
}

export function getActiveSyncActionDeps(): SyncActionDeps | null {
  return lookupActive()
}

export function requireSyncActionDeps(): SyncActionDeps {
  const deps = lookupActive()
  if (!deps) throw new Error("ChildStoreManager not initialized for this runtime — is SyncProvider mounted?")
  return deps
}

export function installSyncActionDepsForTests(deps: SyncActionDeps): () => void {
  return registerSyncActionDeps(deps)
}
