import type { Message, Turn } from "@ohpichamber/agent-contract"
import { projectPromptOrder, sortMessagesChronologically } from "./message-ordering"

export type OptimisticItem = { message: Message }

export function reconcileOptimisticMessages(
  messages: Message[],
  turns: readonly Turn[],
  pending: Map<string, OptimisticItem>,
  previousWindow?: readonly Message[],
): Message[] {
  // A live echo can precede the send acknowledgement. Retire it even if
  // the replacing window no longer reaches that delivered message.
  if (pending.size) {
    if (previousWindow) for (const message of previousWindow) pending.delete(message.messageId)
    for (const message of messages) pending.delete(message.messageId)
  }
  return projectPromptOrder(messages, turns, Array.from(pending.values(), item => item.message))
}

/** Merge chronologically sorted message arrays by native message identity. */
export function mergeMessages<T extends Message>(existingMessages: readonly T[], incomingMessages: readonly T[]): T[] {
  const messagesById = new Map(existingMessages.map((item) => [item.messageId, item] as const))
  let changed = false
  for (const item of incomingMessages) {
    if (!messagesById.has(item.messageId)) {
      messagesById.set(item.messageId, item)
      changed = true
    }
  }
  if (!changed) return existingMessages as T[]
  return sortMessagesChronologically([...messagesById.values()])
}
