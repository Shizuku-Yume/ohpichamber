import { ConnectionLostError } from './connection-lost-error';
import type { NewSessionDraftState } from "./draft-session-state"

import { beginAgentStartupWait } from './agent-startup-wait'
import type { ChildStoreManager } from "./child-store"
import { mergeSessionDirectoryMetadata, resolveGlobalSessionDirectory, useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { useConfigStore } from "@/stores/useConfigStore"
import { registerSessionDirectory } from "./sync-refs"
import { useGlobalSessionStatusStore } from "./global-session-status"
import { getImperativeSessionMessageLoader } from "./session-message-loader"
import { clearSessionPrefetch } from "./session-prefetch-cache"
import { dropSessionCaches } from "./session-cache"
import { useInputStore } from "./input-store"
import { applyRestoredChips, chipsFromMessageParts } from './chat-context-restore'
import { getRuntimeKey, getRuntimeSwitchRevision } from "@/lib/runtime-switch"
import { isRelayModeActive } from "@/lib/relay/runtime-tunnel"
import { retireSessionIdentity } from "./session-rekey-registry"
import { canonicalClient } from "@/api/canonicalClient"
import type { Session as CanonicalSession, Message as CanonicalMessage, SessionSnapshot, SessionBranchResult, SessionMetadataState, Run } from "@ohpichamber/agent-contract"
import { installRuntimeRun, installSessionMetadata, installSessionSnapshot, type RunControlBaseline } from "./event-reducer"
import { findPublishedSession, publishSessionRecord } from "./session-publisher"
import type { State } from "./types"
import { getActiveSyncActionDeps, type SyncActionDeps } from "./sync-runtime-registry"

export function actionDeps(): SyncActionDeps | null {
 return getActiveSyncActionDeps()
}

export function actionStores(deps: SyncActionDeps | null) {
 return { childStores: deps?.childStores ?? null, globalSessions: useGlobalSessionsStore }
}

export type DirectoryStoreApi = ReturnType<ChildStoreManager["ensureChild"]>

export type SessionListSnapshot = {
 directory: string
}

export function isStaleRuntime(expectedRuntimeKey: string | undefined): boolean {
 return expectedRuntimeKey !== undefined && getRuntimeKey() !== expectedRuntimeKey
}

export const toError = (cause: unknown): Error => (cause instanceof Error ? cause : new Error(String(cause)))

export async function readCanonicalSession(sessionId: string, runtimeKey: string, runtimeRevision = getRuntimeSwitchRevision()): Promise<CanonicalSession> {
 if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
 const deps = actionDeps()
 const knownChild = findPublishedSession(actionStores(deps), sessionId)
 if (knownChild?.parentSessionId) {
  const history = await canonicalClient.getHistory(sessionId)
  if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
  if (history.sessionId !== sessionId) throw new Error("Session history identified another session")
  return knownChild
 }
 const snapshot = await canonicalClient.getSession(sessionId)
 if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
 const metadata = await canonicalClient.getSessionMetadata(sessionId)
 if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
 if (snapshot.session.sessionId !== sessionId || metadata.sessionId !== sessionId) throw new Error("Session response identified another session")
 let host = findPublishedSession(actionStores(deps), sessionId)
 if (!host) {
  const page = await canonicalClient.listSessions(snapshot.session.workspaceId)
  if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
  host = page.items.find((session) => session.sessionId === sessionId) ?? null
  if (!host) throw new Error("Host session projection is unavailable")
 }
 const session: CanonicalSession = {
  ...snapshot.session, metadata: metadata.metadata, metadataRevision: metadata.revision,
  archiveRevision: host.archiveRevision,
 }
 if (host.archivedAt !== undefined) session.archivedAt = host.archivedAt
 return session
}

export function publishCanonicalSession(deps: SyncActionDeps | null, session: CanonicalSession, directory?: string): void {
 const ownedDirectory = resolveGlobalSessionDirectory(session) ?? directory
 if (ownedDirectory) registerSessionDirectory(session.sessionId, ownedDirectory)
 publishSessionRecord(actionStores(deps), session, { directory: ownedDirectory })
}

export function publishCanonicalMetadata(deps: SyncActionDeps | null, base: CanonicalSession, metadata: SessionMetadataState): CanonicalSession {
 const current = findPublishedSession(actionStores(deps), base.sessionId) ?? base
 const updated = mergeSessionDirectoryMetadata({ ...current, metadata: metadata.metadata, metadataRevision: metadata.revision }, current)
 for (const store of deps?.childStores.children.values() ?? []) {
  store.setState((state) => installSessionMetadata(state, metadata))
 }
 return publishSessionRecord(actionStores(deps), updated)
}

export function applyCanonicalMetadataEvent(metadata: SessionMetadataState): void {
 const deps = actionDeps()
 const current = findPublishedSession(actionStores(deps), metadata.sessionId)
 if (!current) {
  return
 }
 const updated = mergeSessionDirectoryMetadata(
  { ...current, metadata: metadata.metadata, metadataRevision: metadata.revision },
  current,
 )
 let buffered = false
 for (const store of deps?.childStores.children.values() ?? []) {
  const holdsSession = store.getState().session.some((candidate) => candidate.sessionId === metadata.sessionId)
  store.setState((state) => {
   const next = installSessionMetadata(state, metadata, { bufferUnknown: !buffered && !holdsSession })
   if (next !== state) buffered = true
   return next
  })
 }
 publishSessionRecord(actionStores(deps), updated)
}

export function getGlobalSessionSnapshot(sessionId: string): CanonicalSession | null {
 return useGlobalSessionsStore.getState().entityById.get(sessionId) ?? null
}

type SessionDirectoryResolver = (sessionId: string, selected?: string | null) => string | null | undefined

export type SessionUIStoreAccess = {
 readDraftState(): {
  currentSessionId: string | null
  currentSessionDirectory: string | null
  newSessionDraft: NewSessionDraftState
 }
 replaceDraft(nextDraft: NewSessionDraftState): void
}

export type SessionSelectionAccess = {
 activateConfigForDirectory(directory: string | null | undefined, options?: { preserveManualModel?: boolean }): Promise<void>
 bumpAdmissionNavigationRevision(): void
 runtimeMemoryKey(value?: string | null): string
 writeRuntimeSessionMemory(key: string, patch: { sessionId?: string | null; directory?: string | null; draft?: NewSessionDraftState }): void
}

type HolderBox<T> = { current: T | null }

function directoryResolverHolder(): HolderBox<SessionDirectoryResolver> {
 type Self = typeof directoryResolverHolder & { box?: HolderBox<SessionDirectoryResolver> }
 const self: Self = directoryResolverHolder
 if (!self.box) self.box = { current: null }
 return self.box
}

export function registerSessionDirectoryResolver(fn: SessionDirectoryResolver): void {
 directoryResolverHolder().current = fn
}

function uiStoreAccessHolder(): HolderBox<SessionUIStoreAccess> {
 type Self = typeof uiStoreAccessHolder & { box?: HolderBox<SessionUIStoreAccess> }
 const self: Self = uiStoreAccessHolder
 if (!self.box) self.box = { current: null }
 return self.box
}

export function registerSessionUIStoreAccess(access: SessionUIStoreAccess): void {
 uiStoreAccessHolder().current = access
}

export function sessionUIStoreAccess(): SessionUIStoreAccess | null {
 return uiStoreAccessHolder().current
}

function selectionAccessHolder(): HolderBox<SessionSelectionAccess> {
 type Self = typeof selectionAccessHolder & { box?: HolderBox<SessionSelectionAccess> }
 const self: Self = selectionAccessHolder
 if (!self.box) self.box = { current: null }
 return self.box
}

export function registerSessionSelectionAccess(access: SessionSelectionAccess): void {
 selectionAccessHolder().current = access
}

export function sessionSelectionAccess(): SessionSelectionAccess | null {
 return selectionAccessHolder().current
}

export type SessionNavigationHooks = {
 setCurrentSession(id: string | null, directoryHint?: string | null, transition?: "submitted-draft"): void
 clearSelectionIfCurrent(sessionId: string): void
 markCreated(sessionId: string): void
 setSessionDirectory(sessionId: string, directory: string | null): void
 clearWorktreeMetadata(sessionId: string): void
 currentSessionId(): string | null
}

function navigationHooksHolder(): HolderBox<SessionNavigationHooks> {
 type Self = typeof navigationHooksHolder & { box?: HolderBox<SessionNavigationHooks> }
 const self: Self = navigationHooksHolder
 if (!self.box) self.box = { current: null }
 return self.box
}

export function registerSessionNavigationHooks(hooks: SessionNavigationHooks): void {
 navigationHooksHolder().current = hooks
}

export function sessionNavigationHooks(): SessionNavigationHooks | null {
 return navigationHooksHolder().current
}

export function dirStore(deps: SyncActionDeps | null) {
 if (!deps) throw new Error("Child stores not initialized")
 const d = deps.getDirectory()
 if (!d) throw new Error("No current directory")
 return deps.childStores.ensureChild(d)
}

export function dirStoreForDirectory(deps: SyncActionDeps | null, directory: string) {
 if (!deps) throw new Error("Child stores not initialized")
 if (!directory) throw new Error("No directory")
 return deps.childStores.ensureChild(directory)
}

export function dir(deps: SyncActionDeps | null) {
 return deps?.getDirectory() || undefined
}

export function getSessionDirectory(deps: SyncActionDeps | null, sessionId: string): string | undefined {
 const globalSession = getGlobalSessionSnapshot(sessionId)
 const globalDirectory = globalSession ? resolveGlobalSessionDirectory(globalSession) ?? undefined : undefined
 const uiState = uiStoreAccessHolder().current?.readDraftState()
 const selected = uiState && sessionId === uiState.currentSessionId ? uiState.currentSessionDirectory : null
 return globalDirectory
  || findSessionDirectoryInChildStores(deps, sessionId)
  || directoryResolverHolder().current?.(sessionId, selected)
  || dir(deps)
}

function findSessionDirectoryInChildStores(deps: SyncActionDeps | null, sessionId: string): string | null {
 const stores = deps?.childStores ?? null
 if (!stores || !sessionId) return null

 for (const [directory, store] of stores.children) {
  const state = store.getState()
  if (
   state.session.some((session) => session.sessionId === sessionId)
   || Object.prototype.hasOwnProperty.call(state.message, sessionId)
   || Object.prototype.hasOwnProperty.call(state.session_status ?? {}, sessionId)
   || Object.prototype.hasOwnProperty.call(state.permission ?? {}, sessionId)
   || Object.prototype.hasOwnProperty.call(state.form ?? {}, sessionId)
  ) {
   return directory
  }
 }

 return null
}

function resolveKnownSessionDirectory(sessionId: string): string | null {
 const globalSession = getGlobalSessionSnapshot(sessionId)
 return globalSession ? resolveGlobalSessionDirectory(globalSession) : null
}

export function dirStoreForSession(sessionId: string): { store: DirectoryStoreApi; directory?: string } {
 const deps = actionDeps()
 const directory = getSessionDirectory(deps, sessionId)
 if (directory) {
  return { store: dirStoreForDirectory(deps, directory), directory }
 }
 return { store: dirStore(deps), directory: dir(deps) }
}

function sessionsMutationPatch(
 state: ReturnType<DirectoryStoreApi["getState"]>,
 sessionIds: Iterable<string>,
 deleted: boolean,
) {
 const revision = (state.sessionRevision ?? 0) + 1
 const sessionEventRevision = { ...(state.sessionEventRevision ?? {}) }
 const sessionDeletedRevision = { ...(state.sessionDeletedRevision ?? {}) }
 for (const sessionId of sessionIds) {
  if (deleted) {
   sessionDeletedRevision[sessionId] = revision
   delete sessionEventRevision[sessionId]
  } else {
   sessionEventRevision[sessionId] = revision
   delete sessionDeletedRevision[sessionId]
  }
 }
 return {
  sessionListSource: "live" as const,
  sessionRevision: revision,
  sessionEventRevision,
  sessionDeletedRevision,
 }
}

function sessionMutationPatch(
 state: ReturnType<DirectoryStoreApi["getState"]>,
 sessionId: string,
 deleted: boolean,
) {
 return sessionsMutationPatch(state, [sessionId], deleted)
}

function purgeSessionCaches(state: State, ids: string[]) {
 const next = {
  ...state, message: { ...state.message }, snapshot: { ...state.snapshot }, partOwner: { ...state.partOwner },
  sessionEpoch: { ...state.sessionEpoch }, sessionCursor: { ...state.sessionCursor }, session_status: { ...state.session_status },
  sessionStatusInvalidated: { ...state.sessionStatusInvalidated }, permission: { ...state.permission }, form: { ...state.form }
 }
 dropSessionCaches(next, ids)
 return next
}

export function invalidateSessionLoadBatch(deps: SyncActionDeps | null, ids: string[], directories: Iterable<string | null | undefined>, purgeStores = true): void {
 const loader = deps?.messageLoader ?? getImperativeSessionMessageLoader()
 const owned = new Set(directories)
 const sessionIds = new Set(ids)
 for (const [directory, store] of deps?.childStores.children ?? []) {
  const state = store.getState()
  if (state.session.some((session) => sessionIds.has(session.sessionId)) || ids.some((id) => state.snapshot[id] || state.message[id])) owned.add(directory)
 }
 for (const directory of owned) {
  if (!directory) continue
  clearSessionPrefetch(directory, ids, getRuntimeKey())
  for (const sessionId of ids) loader?.invalidateSession({ directory, sessionId })
  if (purgeStores) deps?.childStores.getChild(directory)?.setState((state) => purgeSessionCaches(state, ids))
 }
}

export function invalidateSessionLoads(deps: SyncActionDeps | null, sessionId: string, directories: Iterable<string | null | undefined>): void {
 invalidateSessionLoadBatch(deps, [sessionId], directories)
}

export function retireRekeyedSession(previousSessionId: string, sessionId: string, directories: Iterable<string | null | undefined>): void {
 const deps = actionDeps()
 const owned = new Set(directories)
 for (const directory of owned) if (directory) deps?.detachSessionStream?.(previousSessionId, directory)
 retireSessionIdentity(previousSessionId, sessionId)
 invalidateSessionLoadBatch(deps, [previousSessionId], owned, true)
}

export function removeSessionFromLiveStores(deps: SyncActionDeps | null, sessionId: string, preferredDirectory?: string): SessionListSnapshot[] {
 if (!deps) return []

 const snapshots: SessionListSnapshot[] = []
 const visited = new Set<string>()
 const candidates: Array<[string, DirectoryStoreApi]> = []

 if (preferredDirectory) {
  const preferredStore = deps.childStores.children.get(preferredDirectory)
  if (preferredStore) {
   candidates.push([preferredDirectory, preferredStore])
   visited.add(preferredDirectory)
  }
 }

 for (const entry of deps.childStores.children.entries()) {
  if (visited.has(entry[0])) continue
  candidates.push(entry)
 }

 for (const [directory, store] of candidates) {
  const current = store.getState()
  if (!current.session.some((session) => session.sessionId === sessionId)) {
   continue
  }
  snapshots.push({ directory })
  const patch: Partial<ReturnType<DirectoryStoreApi["getState"]>> = {
   session: current.session.filter((session) => session.sessionId !== sessionId),
   ...sessionMutationPatch(current, sessionId, true),
  }
  store.setState(patch)
 }

 return snapshots
}

export function removeSessionsFromLiveStores(deps: SyncActionDeps | null, sessionIds: Iterable<string>, preferredDirectory?: string, archive = false): SessionListSnapshot[] {
 const ids = new Set(sessionIds)
 if (!deps || ids.size === 0) return []
 const cacheIds = [...ids]

 const snapshots: SessionListSnapshot[] = []
 const visited = new Set<string>()
 const candidates: Array<[string, DirectoryStoreApi]> = []

 if (preferredDirectory) {
  const preferredStore = deps.childStores.children.get(preferredDirectory)
  if (preferredStore) {
   candidates.push([preferredDirectory, preferredStore])
   visited.add(preferredDirectory)
  }
 }

 for (const entry of deps.childStores.children.entries()) {
  if (visited.has(entry[0])) continue
  candidates.push(entry)
 }

 for (const [directory, store] of candidates) {
  const current = store.getState()
  const removed = current.session.filter((session) => ids.has(session.sessionId)).map((session) => session.sessionId)
  const cached = archive && (directory === preferredDirectory || cacheIds.some((id) => current.snapshot[id] || current.message[id] || current.partOwner[id] || current.sessionEpoch[id] || current.sessionCursor[id] || current.session_status[id] || current.permission[id] || current.form[id]))
  if (removed.length === 0 && !cached) continue

  snapshots.push({ directory })
  const patch = archive ? purgeSessionCaches(current, cacheIds) : { ...current }
  patch.session = current.session.filter((session) => !ids.has(session.sessionId))
  Object.assign(patch, sessionsMutationPatch(current, removed, true))
  if (archive) {
   const invalidated = patch.sessionStatusInvalidated ?? {}
   for (const id of ids) invalidated[id] = true
   patch.sessionStatusInvalidated = invalidated
  }
  store.setState(patch)
 }

 return snapshots
}

export async function acceptActionSnapshot(deps: SyncActionDeps | null, directory: string, snapshot: SessionSnapshot, runtimeKey: string): Promise<void> {
 const sessionId = snapshot.session.sessionId
 const loader = deps?.messageLoader ?? getImperativeSessionMessageLoader()
 if (loader) {
  await loader.refresh({ directory, sessionId }, snapshot)
  if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
  const loaded = loader.getSnapshot({ directory, sessionId })
  if (loaded.status === "error") throw loaded.error ?? new Error("Session snapshot recovery failed")
 } else {
  dirStoreForDirectory(deps, directory).setState((state) => installSessionSnapshot(purgeSessionCaches(state, [sessionId]), snapshot))
 }
}

export async function installAuthoritativeBranch(sessionId: string, result: SessionBranchResult, runtimeKey: string, revertedParts?: readonly CanonicalMessage['parts'][number][]): Promise<void> {
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 const deps = actionDeps()
 const directory = getSessionDirectory(deps, sessionId)
 invalidateSessionLoadBatch(deps, [sessionId], [directory], false)
 const snapshot = await canonicalClient.getSnapshot(sessionId)
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 if (snapshot.session.sessionId !== sessionId || snapshot.branch.branchId !== result.branch.branchId || snapshot.branch.branchVersion !== result.branch.branchVersion)
  throw new Error("Branch snapshot does not match its acknowledged selection")
 if (!directory) throw new Error("Branch directory is unknown")
 await acceptActionSnapshot(deps, directory, snapshot, runtimeKey)
 deps?.messageLoader?.dropOptimisticNotInSnapshot({ directory, sessionId })
 for (const [ownedDirectory, store] of deps?.childStores.children ?? []) {
  if (ownedDirectory === directory) continue
  const state = store.getState()
  if (state.snapshot[sessionId] || state.message[sessionId]) store.setState(purgeSessionCaches(state, [sessionId]))
 }
 if (result.draft && directory) {
  useInputStore.setState({
   pendingComposerRestore: {
    target: { runtimeKey, directory, sessionId }, text: result.draft.text,
    files: result.draft.attachments.map((attachment) => ({ url: attachment.uri, mimeType: attachment.mediaType, filename: attachment.name, size: attachment.size })),
   }
  })
  if (revertedParts) applyRestoredChips(chipsFromMessageParts(revertedParts), { directory, sessionKey: sessionId }, { runtimeKey, directory, sessionId })
 } else {
  const pending = useInputStore.getState().pendingComposerRestore
  if (pending?.target.runtimeKey === runtimeKey && pending.target.sessionId === sessionId) useInputStore.setState({ pendingComposerRestore: null })
 }
}

export function withArchivedAt(deps: SyncActionDeps | null, sessionId: string, archivedAt: number | null): CanonicalSession | null {
 const known = findPublishedSession(actionStores(deps), sessionId)
 if (!known) return null
 const updated = { ...known }
 if (archivedAt === null) delete updated.archivedAt
 else updated.archivedAt = archivedAt
 return updated
}

function connectionLostError(): ConnectionLostError {
 const { hasEverConnected, lastDisconnectReason } = useConfigStore.getState()
 return new ConnectionLostError({ reason: lastDisconnectReason || null, everConnected: hasEverConnected })
}

const CONNECTION_GRACE_MS = 2000
const CONNECTION_PROBE_MS = 500
const RELAY_CONNECTION_GRACE_MS = 3000
const RELAY_CONNECTION_PROBE_MS = 3000

export async function waitForConnectionOrThrow(options: { intent?: 'prompt' } = {}): Promise<void> {
 const finishWait = options.intent === 'prompt' ? beginAgentStartupWait(getRuntimeSwitchRevision()) : undefined
 try {
  const relayed = isRelayModeActive()
  const deadline = Date.now() + (relayed ? RELAY_CONNECTION_GRACE_MS : CONNECTION_GRACE_MS)
  const probeMs = relayed ? RELAY_CONNECTION_PROBE_MS : CONNECTION_PROBE_MS
  while (Date.now() < deadline) {
   if (useConfigStore.getState().isConnected) return
   const remainingMs = deadline - Date.now()
   if (remainingMs <= 0) break
   if (await useConfigStore.getState().probeConnection({ timeoutMs: Math.min(probeMs, remainingMs) })) return
   const sleepMs = Math.min(100, deadline - Date.now())
   if (sleepMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, sleepMs))
   }
  }
  throw connectionLostError()
 } finally {
  finishWait?.()
 }
}

export type RunControlBaselines = ReadonlyMap<string, RunControlBaseline>

export function captureRunControlBaselines(deps: SyncActionDeps | null, sessionId: string): RunControlBaselines {
 const baselines = new Map<string, RunControlBaseline>()
 for (const [directory, store] of deps?.childStores.children ?? []) {
  const state = store.getState()
  const session = state.snapshot[sessionId]?.session ?? state.session.find((item) => item.sessionId === sessionId)
  baselines.set(directory, session ? { epoch: session.epoch, headSequence: session.headSequence } : null)
 }
 return baselines
}

export function publishRuntimeRun(deps: SyncActionDeps | null, run: Run, baselines?: RunControlBaselines): void {
 for (const [directory, store] of deps?.childStores.children ?? []) {
  const state = store.getState()
  if (!state.snapshot[run.sessionId] && !state.session.some((session) => session.sessionId === run.sessionId)) continue
  store.setState((current) => installRuntimeRun(current, run, baselines?.get(directory) ?? null))
 }
}

export type SessionLiveActivity = "unknown" | "idle" | "active"

export function getSessionLiveActivity(sessionId: string): SessionLiveActivity {
 const deps = actionDeps()
 const stores = deps?.childStores ?? null

 if (stores) {
  for (const [, store] of stores.children) {
   const status = store.getState().session_status?.[sessionId]
   if (status && status !== "idle" && status !== "unavailable") return "active"
  }
 }

 const globalStatus = useGlobalSessionStatusStore.getState()
 if (globalStatus.activeSessionIds.has(sessionId)) return "active"
 if (globalStatus.statusById.get(sessionId)?.status === "unavailable") return "unknown"

 if (!stores) return "unknown"
 return hasAuthoritativeIdleCoverage(deps, sessionId, stores) ? "idle" : "unknown"
}

function hasAuthoritativeIdleCoverage(deps: SyncActionDeps | null, sessionId: string, stores: ChildStoreManager): boolean {
 const directory = directoryResolverHolder().current?.(sessionId)
  ?? resolveKnownSessionDirectory(sessionId)
  ?? findSessionDirectoryInChildStores(deps, sessionId)
 if (!directory) return false
 const state = stores.getChild(directory)?.getState()
 if (state?.session_status[sessionId] === "unavailable") return false
 return (state?.sessionStatusReady === true && !state.sessionStatusInvalidated?.[sessionId])
  || state?.session_status[sessionId] === "idle"
}

export function isSessionBusyNow(sessionId: string): boolean {
 return getSessionLiveActivity(sessionId) === "active"
}
