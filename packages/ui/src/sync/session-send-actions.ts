import { useSessionSuggestionStore } from "@/stores/useSessionSuggestionStore"
import { getRuntimeKey, getRuntimeSwitchRevision } from "@/lib/runtime-switch"
import { recordSendFailure, markSendConfirmation } from "./send-failure-log"
import { getErrorStatus, isAmbiguousSendFailure } from "./send-failure-classification"
import { resendWhileUndelivered, stopPendingResends } from "./prompt-resend"
import { reconcileInterruptedSend } from "./send-reconciliation"
import { canonicalClient } from "@/api/canonicalClient"
import { PromptRequestSchema } from "@ohpichamber/agent-contract"
import type { Message as CanonicalMessage, PromptRequest, Run, SteerAck, FollowUpAck } from "@ohpichamber/agent-contract"
import { registerSteerWait, clearSteerWait } from "./steer-wait-store"
import type { ContextPartMetadata } from '@/lib/messages/contextParts'
import type { State } from "./types"
import type { SyncActionDeps, OptimisticAddInput, OptimisticRemoveInput } from "./sync-runtime-registry"
import {
 actionDeps,
 captureRunControlBaselines,
 getSessionDirectory,
 isStaleRuntime,
 publishRuntimeRun,
 waitForConnectionOrThrow,
} from "./session-action-deps"
import { confirmSteerEchoPromotion, watchSteerDelivery } from "./session-steer-waits"
import { refetchSessionMessages } from "./session-lifecycle"

type SyntheticContextInput = { id?: string; text: string; metadata?: ContextPartMetadata }

export function optimisticAdd(input: OptimisticAddInput): void {
 actionDeps()?.optimisticAdd?.(input)
}

export function optimisticRemove(input: OptimisticRemoveInput): void {
 actionDeps()?.optimisticRemove?.(input)
}

export class AmbiguousSendAdoptedError extends Error {
 correlationId?: string
 sessionId?: string
 constructor(message: string) {
  super(message)
  this.name = "AmbiguousSendAdoptedError"
 }
}

export type SessionSendInput = {
 sessionId: string
 request: PromptRequest
 mode?: "run" | "steer" | "follow-up"
 runtimeKey?: string
 runtimeRevision?: number
 commandId?: string
 directory?: string | null
 optimistic?: boolean
 onOptimisticInsert?: () => void
}

function adoptAmbiguousSend(input: {
 runtimeKey: string
 runtimeRevision: number
 sessionId: string
 directory: string | null | undefined
 correlationId: string
 content: string
 error: unknown
 removePendingEcho: (() => void) | null
 reconcileAccepted: ((runId: string | null) => void) | null
}): AmbiguousSendAdoptedError {
 void reconcileInterruptedSend({
  runtimeKey: input.runtimeKey,
  runtimeRevision: input.runtimeRevision,
  sessionId: input.sessionId,
  directory: input.directory,
  correlationId: input.correlationId,
  content: input.content,
  removePendingEcho: input.removePendingEcho,
  reconcileAccepted: input.reconcileAccepted,
  restoreDraft: () => { },
  notifyResolved: (resolution) => {
   if (resolution.outcome === 'accepted' || resolution.outcome === 'rejected') markSendConfirmation(input.correlationId)
  },
 })
 recordSendFailure({
  sessionId: input.sessionId,
  messageId: input.correlationId,
  directory: input.directory ?? null,
  status: getErrorStatus(input.error),
  ambiguous: true,
  confirmationChecked: false,
  reason: input.error instanceof Error ? input.error.message : String(input.error),
 })
 const adopted = new AmbiguousSendAdoptedError(input.error instanceof Error ? input.error.message : String(input.error))
 adopted.correlationId = input.correlationId
 adopted.sessionId = input.sessionId
 return adopted
}

const pendingSessionSends = new Map<string, { isCurrent: () => boolean; settled: Promise<void> }>()

async function inSessionSendOrder<T>(sessionId: string, isCurrent: () => boolean, run: () => Promise<T>): Promise<T> {
 const earlier = pendingSessionSends.get(sessionId)
 const task = (async () => {
  if (earlier?.isCurrent()) await earlier.settled
  return run()
 })()
 const entry = { isCurrent, settled: task.then(() => undefined, () => undefined) }
 pendingSessionSends.set(sessionId, entry)
 try {
  return await task
 } finally {
  if (pendingSessionSends.get(sessionId) === entry) pendingSessionSends.delete(sessionId)
 }
}

/**
 * Native delivery never generates a message ID or retries an ambiguous send.
 * Returns the accepted outer run for the default mode so callers can correlate
 * the canonical turn and user message with this specific send.
 */
export async function sendMessage(input: SessionSendInput): Promise<Run | null> {
 useSessionSuggestionStore.getState().clearSuggestion(input.sessionId)
 const runtimeKey = input.runtimeKey ?? getRuntimeKey()
 const runtimeRevision = input.runtimeRevision ?? getRuntimeSwitchRevision()
 if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
 const request = PromptRequestSchema.parse(input.request)
 await waitForConnectionOrThrow({ intent: 'prompt' })
 if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")

 const commandId = input.commandId ?? globalThis.crypto.randomUUID()
 const deps = actionDeps()
 const isCurrentRuntime = () => !isStaleRuntime(runtimeKey) && runtimeRevision === getRuntimeSwitchRevision()
 const assertCanSend = () => {
  if (!isCurrentRuntime()) throw new Error("runtime changed")
 }
 return inSessionSendOrder(input.sessionId, isCurrentRuntime, async () => {
  if (input.mode === "steer" || input.mode === "follow-up") {
   const steerDirectory = input.directory ?? getSessionDirectory(deps, input.sessionId)
   const isSteer = input.mode === "steer"
   const canEcho = isSteer && Boolean(deps?.optimisticAdd && deps.optimisticRemove)
   let pendingMessage: CanonicalMessage | undefined
   if (canEcho) {
    const parts: CanonicalMessage['parts'] = [{ type: "text", partId: `${commandId}:0`, content: request.input.text }]
    for (const [index, item] of (request.input.context ?? []).entries()) {
     if (item.kind === "context") parts.push({ type: "text", partId: `${commandId}:context:${index}`, content: item.text, metadata: item.metadata })
    }
    for (const [index, attachment] of (request.input.attachments ?? []).entries()) {
     parts.push({
      type: "attachment",
      partId: `${commandId}:attachment:${index}`,
      attachmentId: attachment.attachmentId,
      name: attachment.name,
      mediaType: attachment.mediaType,
      size: attachment.size,
      uri: attachment.uri,
     })
    }
    pendingMessage = {
     messageId: commandId,
     sessionId: input.sessionId,
     turnId: `turn_${globalThis.crypto.randomUUID()}`,
     role: "user",
     createdAt: Date.now(),
     parts,
    }
    deps?.optimisticAdd!({ sessionId: input.sessionId, directory: steerDirectory, message: pendingMessage })
   }
   try {
    if (isSteer) {
     const deliver = (): Promise<SteerAck> => canonicalClient.steer(input.sessionId, request, commandId)
     const ack = await resendWhileUndelivered(input.sessionId, deliver, assertCanSend)
     if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
     if (ack.sessionId !== input.sessionId) throw new Error("Delivery acknowledgement identified another session")
     if (ack.messageId !== commandId) {
      if (pendingMessage) deps?.optimisticRemove?.({ sessionId: input.sessionId, directory: steerDirectory, messageId: commandId })
      throw new Error("Delivery acknowledgement identified another message")
     }
     if (pendingMessage) {
      registerSteerWait({
       sessionId: input.sessionId,
       messageId: commandId,
       runId: ack.runId,
       directory: steerDirectory ?? null,
       queuedAt: ack.queuedAt,
       text: request.input.text,
       attachments: (request.input.attachments ?? []).map((attachment) => ({
        attachmentId: attachment.attachmentId, name: attachment.name, mediaType: attachment.mediaType, size: attachment.size, uri: attachment.uri,
       })),
       context: (request.input.context ?? []).flatMap((item) => item.kind === "context" ? [{ kind: "context" as const, text: item.text, metadata: item.metadata }] : []),
      })
      confirmSteerEchoPromotion({
       deps, runtimeKey, sessionId: input.sessionId, directory: steerDirectory, pendingMessage, messageId: commandId,
      })
      watchSteerDelivery({
       deps, runtimeKey, sessionId: input.sessionId, directory: steerDirectory, messageId: commandId, runId: ack.runId,
      })
     }
     return null
    }
    const deliver = (): Promise<FollowUpAck> => canonicalClient.followUp(input.sessionId, request, commandId)
    const result = await resendWhileUndelivered(input.sessionId, deliver, assertCanSend)
    if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
    if (result.sessionId !== input.sessionId) throw new Error("Delivery acknowledgement identified another session")
    return null
   } catch (error) {
    if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) {
     if (pendingMessage) deps?.optimisticRemove?.({ sessionId: input.sessionId, directory: steerDirectory, messageId: commandId })
     throw error
    }
    if (isAmbiguousSendFailure(error)) {
     const echo = pendingMessage
     throw adoptAmbiguousSend({
      runtimeKey, runtimeRevision, sessionId: input.sessionId, directory: steerDirectory,
      correlationId: commandId, content: request.input.text, error,
      removePendingEcho: pendingMessage
       ? () => {
        clearSteerWait(input.sessionId, commandId)
        deps?.optimisticRemove?.({ sessionId: input.sessionId, directory: steerDirectory, messageId: commandId })
       }
       : null,
      reconcileAccepted: echo ? (runId) => {
       registerSteerWait({
        sessionId: input.sessionId, messageId: commandId, runId: runId ?? "", directory: steerDirectory ?? null, queuedAt: echo.createdAt,
        text: request.input.text,
        attachments: (request.input.attachments ?? []).map((attachment) => ({
         attachmentId: attachment.attachmentId, name: attachment.name, mediaType: attachment.mediaType, size: attachment.size, uri: attachment.uri,
        })),
        context: (request.input.context ?? []).flatMap((item) => item.kind === "context" ? [{ kind: "context" as const, text: item.text, metadata: item.metadata }] : []),
       })
       confirmSteerEchoPromotion({
        deps, runtimeKey, sessionId: input.sessionId, directory: steerDirectory, pendingMessage: echo, messageId: commandId,
       })
       watchSteerDelivery({ deps, runtimeKey, sessionId: input.sessionId, directory: steerDirectory, messageId: commandId, runId })
      } : null,
     })
    }
    if (pendingMessage) {
     deps?.optimisticRemove?.({ sessionId: input.sessionId, directory: steerDirectory, messageId: commandId })
    }
    throw error
   }
  }
  {
   const directory = input.directory ?? getSessionDirectory(deps, input.sessionId)
   const snapshot = directory ? deps?.childStores.getChild(directory)?.getState().snapshot[input.sessionId] : undefined
   const refreshAfterAcceptance = !snapshot || snapshot.session.runtimeStatus === "unavailable"
   deps?.ensureSessionStream?.(input.sessionId, directory)

   const isOptimistic = Boolean(input.optimistic && deps?.optimisticAdd && deps.optimisticRemove)
   let pendingMessage: CanonicalMessage | undefined
   let knownMessageIds: Set<string> | undefined

   if (isOptimistic) {
    const text = request.input.text
    const parts: CanonicalMessage['parts'] = [{ type: "text", partId: `part_${globalThis.crypto.randomUUID()}`, content: text }]
    for (const item of request.input.context ?? []) {
     if (item.kind === "context") parts.push({ type: "text", partId: `part_${globalThis.crypto.randomUUID()}`, content: item.text, metadata: item.metadata })
    }
    for (const attachment of request.input.attachments ?? []) {
     parts.push({
      type: "attachment",
      partId: `part_${globalThis.crypto.randomUUID()}`,
      attachmentId: attachment.attachmentId,
      name: attachment.name,
      mediaType: attachment.mediaType,
      size: attachment.size,
      uri: attachment.uri,
     })
    }
    pendingMessage = {
     messageId: commandId,
     sessionId: input.sessionId,
     turnId: `turn_${globalThis.crypto.randomUUID()}`,
     role: "user",
     createdAt: Date.now(),
     parts,
    }
    knownMessageIds = new Set(
     (directory ? deps?.childStores.getChild(directory)?.getState().message[input.sessionId] : undefined)
      ?.map((message) => message.messageId) ?? [],
    )
    deps?.optimisticAdd!({ sessionId: input.sessionId, directory, message: pendingMessage })
    input.onOptimisticInsert?.()
   }

   try {
    const baselines = captureRunControlBaselines(deps, input.sessionId)
    const result = await resendWhileUndelivered(input.sessionId, () => canonicalClient.createRun(input.sessionId, request, commandId), assertCanSend)
    if (result.run.sessionId !== input.sessionId) throw new Error("Run response identified another session")
    if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) throw new Error("runtime changed")
    publishRuntimeRun(deps, result.run, baselines)
    if (refreshAfterAcceptance) deps?.ensureSessionStream?.(input.sessionId, directory, { refreshSnapshot: true })

    if (isOptimistic && pendingMessage && knownMessageIds) {
     reconcileAcceptedSend({
      deps,
      runtimeKey,
      sessionId: input.sessionId,
      directory,
      pendingMessage,
      content: request.input.text,
      runId: result.run.runId,
      knownMessageIds,
     })
    }

    return result.run
   } catch (error) {
    const runtimeCurrent = !isStaleRuntime(runtimeKey) && runtimeRevision === getRuntimeSwitchRevision()
    if (isOptimistic && runtimeCurrent && isAmbiguousSendFailure(error) && pendingMessage && knownMessageIds) {
     const echo = pendingMessage
     const known = knownMessageIds
     throw adoptAmbiguousSend({
      runtimeKey,
      runtimeRevision,
      sessionId: input.sessionId,
      directory,
      correlationId: commandId,
      content: request.input.text,
      error,
      removePendingEcho: () => deps?.optimisticRemove?.({ sessionId: input.sessionId, directory, messageId: commandId }),
      reconcileAccepted: (runId) => reconcileAcceptedSend({
       deps, runtimeKey, sessionId: input.sessionId, directory,
       pendingMessage: echo, content: request.input.text, runId, knownMessageIds: known,
      }),
     })
    }
    if (isOptimistic && runtimeCurrent) {
     deps?.optimisticRemove!({ sessionId: input.sessionId, directory, messageId: commandId })
     recordSendFailure({
      sessionId: input.sessionId,
      messageId: commandId,
      directory: directory ?? null,
      status: getErrorStatus(error),
      ambiguous: isAmbiguousSendFailure(error),
      confirmationChecked: false,
      reason: error instanceof Error ? error.message : String(error),
     })
    }
    throw error
   }
  }
 })
}

// Stop may be holding the original echo while a snapshot promotes it under
// the host's own id. Keep the association only as long as that object lives.
const deliveredPromptIds = new WeakMap<CanonicalMessage, string>()
export const deliveredPromptId = (prompt: CanonicalMessage): string => deliveredPromptIds.get(prompt) ?? prompt.messageId

const isUserMessageWithText = (message: CanonicalMessage, content: string): boolean => (
 message.role === "user" && message.parts.some((part) => part.type === "text" && part.content === content)
)

/**
 * Forget an accepted send's pending record once the native transcript owns that
 * message. Native message IDs are allocated by the Agent Service, so the
 * canonical record arrives with a different ID. The accepted run identifies
 * this send's turn. When the turn names a visible canonical user message that
 * message is the counterpart; when it does not — host-origin prompt turns never
 * name the canonical user message — the same content match applies as for a
 * send without a run: only a user message that was absent from the pre-send
 * transcript and repeats this content can be the counterpart. In every case the
 * pending record is removed only after the canonical message is visible, so the
 * two cannot both render.
 */
function reconcileAcceptedSend(input: {
 deps: SyncActionDeps | null
 runtimeKey: string
 sessionId: string
 directory?: string | null
 pendingMessage: CanonicalMessage
 content: string
 runId: string | null
 knownMessageIds: ReadonlySet<string>
}): void {
 const deps = input.deps
 const store = input.directory ? deps?.childStores.getChild(input.directory) : undefined
 if (!store) return
 const messageId = input.pendingMessage.messageId
 const removePending = () => deps?.optimisticRemove?.({ sessionId: input.sessionId, directory: input.directory, messageId })
 // A snapshot can promote an ID the server echoed by replacing the shadow
 // object with the authoritative record. That record is not ours to delete.
 const isPromoted = (messages: readonly CanonicalMessage[] | undefined) => {
  const visible = messages?.find((message) => message.messageId === messageId)
  return Boolean(visible && visible !== input.pendingMessage)
 }
 const confirmPromoted = () => deps?.optimisticConfirm?.({ sessionId: input.sessionId, directory: input.directory, messageId })
 const reconcileCounterpart = (state: State): boolean => {
  // Never match another local echo, even if its submitted text is identical.
  const snapshot = state.snapshot[input.sessionId]
  if (!snapshot) return false
  const turn = input.runId ? snapshot.turns.find(item => item.runId === input.runId) : undefined
  if (turn?.userMessageId === messageId) return false
  const counterpart = snapshot.messages.find(message =>
   message.role === "user" && message.messageId !== messageId
   && !input.knownMessageIds.has(message.messageId)
   && (!input.runId || message.turnId === turn?.turnId)
   && (message.messageId === turn?.userMessageId || isUserMessageWithText(message, input.content)))
  if (!counterpart || !state.message[input.sessionId]?.some(item => item.messageId === counterpart.messageId)) return false
  if (turn) deliveredPromptIds.set(input.pendingMessage, counterpart.messageId)
  return true
 }
 const messagesAtRead = store.getState().message[input.sessionId]
 if (isPromoted(messagesAtRead)) {
  confirmPromoted()
  return
 }
 if (reconcileCounterpart(store.getState())) {
  removePending()
  return
 }
 let unsubscribe = () => { }
 unsubscribe = store.subscribe((state) => {
  const messages = state.message[input.sessionId]
  if (isStaleRuntime(input.runtimeKey)) {
   unsubscribe()
   return
  }
  if (isPromoted(messages)) {
   unsubscribe()
   confirmPromoted()
   return
  }
  // The loader may discard the pending record (invalidation, eviction, or a
  // runtime switch) before a canonical echo appears. Stop waiting then.
  if (!messages?.some((message) => message.messageId === messageId)) {
   unsubscribe()
   return
  }
  if (!reconcileCounterpart(state)) return
  unsubscribe()
  removePending()
 })
}

export async function optimisticSend(input: {
 runtimeKey?: string
 runtimeRevision?: number
 sessionId: string
 content: string
 directory?: string | null
 files?: Array<{ type: "file"; mime: string; url: string; filename: string }>
 context?: SyntheticContextInput[]
 leadingContext?: Promise<SyntheticContextInput | null>
 appendSubmissions?: () => void
 onOptimisticInsert?: () => void
 onMessageID?: (messageID: string) => void
 beforeOptimisticInsert?: () => void
 send: (messageID: string, context: SyntheticContextInput[]) => Promise<Run | null>
}): Promise<void> {
 const deps = actionDeps()
 if (!deps?.optimisticAdd || !deps.optimisticRemove) {
  throw new Error("Optimistic refs not set — is useSync() mounted?")
 }
 const runtimeKey = input.runtimeKey ?? getRuntimeKey()
 const runtimeRevision = input.runtimeRevision ?? getRuntimeSwitchRevision()
 const assertRuntimeUnchanged = () => {
  if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) throw new Error("Message was not sent because the runtime changed.")
 }
 assertRuntimeUnchanged()
 await waitForConnectionOrThrow({ intent: 'prompt' })
 assertRuntimeUnchanged()
 const directory = input.directory ?? getSessionDirectory(deps, input.sessionId)
 const context = (input.context ?? []).filter((item) => item.text.trim())
 const leading = await input.leadingContext
 assertRuntimeUnchanged()
 if (leading?.text.trim()) context.unshift(leading)
 const correlationId = globalThis.crypto.randomUUID()

 const pendingMessage: CanonicalMessage = {
  messageId: correlationId,
  sessionId: input.sessionId,
  turnId: `turn_${globalThis.crypto.randomUUID()}`,
  role: "user",
  createdAt: Date.now(),
  parts: [{ type: "text", partId: `part_${globalThis.crypto.randomUUID()}`, content: input.content }],
 }
 const knownMessageIds = new Set(
  (directory ? deps.childStores.getChild(directory)?.getState().message[input.sessionId] : undefined)
   ?.map((message) => message.messageId) ?? [],
 )
 input.onMessageID?.(correlationId)
 input.appendSubmissions?.()
 input.beforeOptimisticInsert?.()
 deps.optimisticAdd({ sessionId: input.sessionId, directory, message: pendingMessage })
 input.onOptimisticInsert?.()
 let acceptedRun: Run | null = null
 try {
  assertRuntimeUnchanged()
  acceptedRun = await input.send(correlationId, context)
 } catch (error) {
  if (error instanceof AmbiguousSendAdoptedError) throw error
  if (!isStaleRuntime(runtimeKey) && runtimeRevision === getRuntimeSwitchRevision()) {
   if (isAmbiguousSendFailure(error)) {
    throw adoptAmbiguousSend({
     runtimeKey,
     runtimeRevision,
     sessionId: input.sessionId,
     directory,
     correlationId,
     content: input.content,
     error,
     removePendingEcho: () => deps.optimisticRemove?.({ sessionId: input.sessionId, directory, messageId: correlationId }),
     reconcileAccepted: (runId) => reconcileAcceptedSend({
      deps, runtimeKey, sessionId: input.sessionId, directory, pendingMessage, content: input.content, runId, knownMessageIds,
     }),
    })
   }
   deps.optimisticRemove({ sessionId: input.sessionId, directory, messageId: correlationId })
   recordSendFailure({
    sessionId: input.sessionId, messageId: correlationId, directory: directory ?? null,
    status: getErrorStatus(error), ambiguous: isAmbiguousSendFailure(error), confirmationChecked: false,
    reason: error instanceof Error ? error.message : String(error),
   })
  }
  throw error
 }
 assertRuntimeUnchanged()
 // Delivery already succeeded. A failed read cannot turn that acceptance
 // into a send failure (which would invite an unsafe duplicate submission).
 try {
  await refetchSessionMessages(input.sessionId)
  assertRuntimeUnchanged()
 } catch (error) {
  if (isStaleRuntime(runtimeKey) || runtimeRevision !== getRuntimeSwitchRevision()) throw error
  console.warn("[session-send-actions] accepted review send history refresh failed", error)
 }
 reconcileAcceptedSend({
  deps, runtimeKey, sessionId: input.sessionId, directory, pendingMessage, content: input.content,
  runId: acceptedRun?.runId ?? null, knownMessageIds,
 })
}


export async function abortCurrentOperation(sessionId: string): Promise<void> {
 stopPendingResends(sessionId)
 const runtimeKey = getRuntimeKey()
 const snapshot = await canonicalClient.getSnapshot(sessionId)
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 if (snapshot.session.sessionId !== sessionId) throw new Error("Snapshot response identified another session")
 if (snapshot.compacting && !snapshot.activeRun) {
  await canonicalClient.abortCompaction(sessionId)
  if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
  return
 }
 if (!snapshot.activeRun) {
  await refetchSessionMessages(sessionId)
  return
 }
 const result = await canonicalClient.abortSession(sessionId, snapshot.activeRun.runId)
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 if (result.run.sessionId !== sessionId || result.run.runId !== snapshot.activeRun.runId) throw new Error("Abort response identified another run")
 // The abort ack is the native terminal record for this run; publish it so
 // the stop control clears without waiting for the event stream to recover.
 publishRuntimeRun(actionDeps(), result.run)
}
export async function compactSession(sessionId: string, instructions?: string): Promise<void> {
 const runtimeKey = getRuntimeKey()
 const result = await canonicalClient.compactSession(sessionId, instructions)
 if (isStaleRuntime(runtimeKey)) throw new Error('runtime changed')
 if (result.type !== 'compact') throw new Error('Compact response identified another control')
}
export async function runBuiltinCommand(sessionId: string, text: string): Promise<string> {
 const runtimeKey = getRuntimeKey()
 const result = await canonicalClient.runBuiltinCommand(sessionId, text)
 if (isStaleRuntime(runtimeKey)) throw new Error('runtime changed')
 if (result.type !== 'command') throw new Error('Command response identified another control')
 return result.output
}

