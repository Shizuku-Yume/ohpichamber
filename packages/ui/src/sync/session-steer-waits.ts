import type { Message as CanonicalMessage } from "@ohpichamber/agent-contract"
import { clearSteerWait, steerWaitsForSession } from "./steer-wait-store"
import { getRuntimeKey } from "@/lib/runtime-switch"
import type { State } from "./types"
import type { SyncActionDeps } from "./sync-runtime-registry"
import { actionDeps, isStaleRuntime } from "./session-action-deps"

export function confirmSteerEchoPromotion(input: {
 deps: SyncActionDeps | null
 runtimeKey: string
 sessionId: string
 directory?: string | null
 pendingMessage: CanonicalMessage
 messageId: string
}): void {
 const deps = input.deps
 const store = input.directory ? deps?.childStores.getChild(input.directory) : undefined
 if (!store) return
 const promoted = (messages: readonly CanonicalMessage[] | undefined) => {
  const visible = messages?.find((message) => message.messageId === input.messageId)
  return Boolean(visible && visible !== input.pendingMessage)
 }
 if (promoted(store.getState().message[input.sessionId])) {
  deps?.optimisticConfirm?.({ sessionId: input.sessionId, directory: input.directory, messageId: input.messageId })
  return
 }
 const unsubscribe = store.subscribe((state) => {
  if (isStaleRuntime(input.runtimeKey)) {
   unsubscribe()
   return
  }
  if (!state.message[input.sessionId]?.some((message) => message.messageId === input.messageId)) {
   unsubscribe()
   return
  }
  if (!promoted(state.message[input.sessionId])) return
  unsubscribe()
  deps?.optimisticConfirm?.({ sessionId: input.sessionId, directory: input.directory, messageId: input.messageId })
 })
}

const restoredSteerWatches = new Map<string, () => void>()

export function resetRestoredSteerWatchesForTests(): void {
 for (const release of restoredSteerWatches.values()) release()
 restoredSteerWatches.clear()
}

export function watchSteerDelivery(input: {
 deps: SyncActionDeps | null
 runtimeKey: string
 sessionId: string
 directory?: string | null
 messageId: string
 runId: string | null
 onEnd?: () => void
}): () => void {
 const endWatch = () => input.onEnd?.()
 const deps = input.deps
 const store = input.directory ? deps?.childStores.getChild(input.directory) : undefined
 if (!store) {
  endWatch()
  return () => { }
 }
 const delivered = (state: State): boolean =>
  Boolean(state.snapshot[input.sessionId]?.turns.some((turn) => turn.userMessageId === input.messageId))
 const runEnded = (state: State): boolean => {
  if (!input.runId) return false
  const snapshot = state.snapshot[input.sessionId]
  if (!snapshot) return false
  return snapshot.session.activeRunId !== input.runId
 }
 const settle = (state: State): boolean => {
  if (delivered(state)) {
   clearSteerWait(input.sessionId, input.messageId)
   return true
  }
  if (runEnded(state)) {
   clearSteerWait(input.sessionId, input.messageId)
   deps?.optimisticRemove?.({ sessionId: input.sessionId, directory: input.directory, messageId: input.messageId })
   return true
  }
  return false
 }
 if (settle(store.getState())) {
  endWatch()
  return () => { }
 }
 const unsubscribe = store.subscribe((state) => {
  const echoGone = !(state.message[input.sessionId]?.some((message) => message.messageId === input.messageId))
  if (echoGone) {
   endWatch()
   unsubscribe()
   return
  }
  if (isStaleRuntime(input.runtimeKey) || settle(state)) {
   endWatch()
   unsubscribe()
  }
 })
 return () => {
  endWatch()
  unsubscribe()
 }
}

function releaseRestoredSteerWatch(sessionId: string, messageId: string): void {
 const key = `${getRuntimeKey()}\n${sessionId}\n${messageId}`
 const release = restoredSteerWatches.get(key)
 if (release === undefined) return
 restoredSteerWatches.delete(key)
 release()
}

function armRestoredSteerWatch(input: {
 deps: SyncActionDeps | null
 runtimeKey: string
 sessionId: string
 directory?: string | null
 messageId: string
 runId: string | null
}): void {
 const key = `${input.runtimeKey}\n${input.sessionId}\n${input.messageId}`
 if (restoredSteerWatches.has(key)) return
 let disarmed: () => void = () => { }
 const release = watchSteerDelivery({
  ...input,
  onEnd: () => {
   if (restoredSteerWatches.get(key) !== disarmed) return
   restoredSteerWatches.delete(key)
  },
 })
 disarmed = () => {
  if (restoredSteerWatches.get(key) !== disarmed) return
  restoredSteerWatches.delete(key)
  release()
 }
 restoredSteerWatches.set(key, disarmed)
}

export function settleSteerWaitsForRunEnd(sessionId: string, directory: string, runId: string): void {
 const deps = actionDeps()
 const store = deps?.childStores.getChild(directory)
 if (!store) return
 const turns = store.getState().snapshot[sessionId]?.turns ?? []
 for (const record of steerWaitsForSession(sessionId)) {
  if (record.runId !== runId) continue
  if (record.directory && record.directory !== directory) continue
  if (turns.some((turn) => turn.userMessageId === record.messageId)) {
   releaseRestoredSteerWatch(sessionId, record.messageId)
   clearSteerWait(sessionId, record.messageId)
   continue
  }
  releaseRestoredSteerWatch(sessionId, record.messageId)
  clearSteerWait(sessionId, record.messageId)
  deps?.optimisticRemove?.({ sessionId, directory, messageId: record.messageId })
 }
}

export function restoreQueuedSteers(sessionId: string, directory?: string | null): void {
 const deps = actionDeps()
 const store = directory ? deps?.childStores.getChild(directory) : undefined
 if (!store || !deps?.optimisticAdd) return
 const records = steerWaitsForSession(sessionId)
 if (records.length === 0) return
 const state = store.getState()
 const snapshot = state.snapshot[sessionId]
 if (!snapshot) return
 const visible = state.message[sessionId] ?? []
 for (const record of records) {
  if (record.directory && record.directory !== directory) continue
  const delivered = snapshot.turns.some((turn) => turn.userMessageId === record.messageId)
  if (delivered) {
   releaseRestoredSteerWatch(sessionId, record.messageId)
   clearSteerWait(sessionId, record.messageId)
   continue
  }
  if (snapshot.session.activeRunId !== record.runId) {
   releaseRestoredSteerWatch(sessionId, record.messageId)
   clearSteerWait(sessionId, record.messageId)
   deps.optimisticRemove?.({ sessionId, directory, messageId: record.messageId })
   continue
  }
  if (!visible.some((message) => message.messageId === record.messageId)) {
   const parts: CanonicalMessage['parts'] = [{ type: "text", partId: `${record.messageId}:0`, content: record.text }]
   for (const [index, item] of (record.context ?? []).entries()) {
    parts.push({ type: "text", partId: `${record.messageId}:context:${index}`, content: item.text, metadata: item.metadata })
   }
   for (const [index, attachment] of record.attachments.entries()) {
    parts.push({
     type: "attachment",
     partId: `${record.messageId}:attachment:${index}`,
     attachmentId: attachment.attachmentId,
     name: attachment.name,
     mediaType: attachment.mediaType,
     size: attachment.size,
     uri: attachment.uri,
    })
   }
   deps.optimisticAdd({
    sessionId,
    directory,
    message: {
     messageId: record.messageId,
     sessionId,
     turnId: `turn_${globalThis.crypto.randomUUID()}`,
     role: "user",
     createdAt: record.queuedAt,
     parts,
    },
   })
  }
  armRestoredSteerWatch({
   deps, runtimeKey: getRuntimeKey(), sessionId, directory, messageId: record.messageId, runId: record.runId,
  })
 }
}
