import type { Message, Turn } from "@ohpichamber/agent-contract"

// Canonical authoring order inside one turn: the prompt header first, then the
// assistant message, then independently authored tool results. This is the
// projection's order and makes equal-time messages deterministic before the
// identity tie-break.
const ROLE_ORDER = {
  user: 0,
  assistant: 1,
  system: 2,
} satisfies Record<Message['role'], number>

/** Native message IDs are identity keys; creation time is transcript order. */
const compareMessagesChronologically = (left: Message, right: Message): number => {
  const createdAtDifference = left.createdAt - right.createdAt
  if (createdAtDifference !== 0) return createdAtDifference
  // Keep all messages authored at one instant grouped by their turn before
  // ordering within that turn. A pairwise role check alone would interleave
  // turn headers and assistants and break comparator transitivity.
  if (left.turnId !== right.turnId) return left.turnId < right.turnId ? -1 : 1
  const roleDifference = ROLE_ORDER[left.role] - ROLE_ORDER[right.role]
  if (roleDifference !== 0) return roleDifference
  if (left.messageId !== right.messageId) return left.messageId < right.messageId ? -1 : 1
  return 0
}

export const sortMessagesChronologically = <T extends Message>(messages: readonly T[]): T[] => (
  [...messages].sort(compareMessagesChronologically)
)

export const findMessageIndex = (messages: readonly Message[], messageId: string): number => (
  messages.findIndex((message) => message.messageId === messageId)
)

export function projectPromptOrder(messages: Message[], turns: readonly Turn[] | undefined, waiting: readonly Message[]): Message[] {
  if (!turns) {
    const visible = [...messages]
    for (const prompt of waiting) insertMessageChronologically(visible, prompt)
    return visible
  }
  const promptByTurn = new Map(turns.map(turn => [turn.turnId, turn.userMessageId]))
  const unplaced = new Map<string, Message>()
  for (const message of messages) {
    if (message.role === "user") unplaced.set(message.messageId, message)
  }
  for (const prompt of waiting) unplaced.set(prompt.messageId, prompt)
  let visible: Message[] | undefined
  for (const [index, message] of messages.entries()) {
    if (message.role === "user" && !unplaced.delete(message.messageId)) continue
    if (message.role === "assistant") {
      const promptId = promptByTurn.get(message.turnId)
      const prompt = promptId && unplaced.get(promptId)
      if (prompt) {
        visible ??= messages.slice(0, index)
        visible.push(prompt)
        unplaced.delete(prompt.messageId)
      }
    }
    visible?.push(message)
  }
  if (unplaced.size) return [...(visible ?? messages), ...unplaced.values()]
  return visible ?? messages
}

/** Re-project live headers without ever storing local parts in the journal. */
export function projectLiveDelivery(messages: Message[], turns: readonly Turn[], previous: readonly Message[]): Message[] {
  const prior = new Map(previous.map(message => [message.messageId, message]))
  const created = messages[messages.length - 1]!
  // A host-origin prompt can have different turn, message and correlation
  // ids. Do not move an existing echo behind the empty header while we wait
  // for the first content that can identify its counterpart.
  if (created.role === "user" && !prior.has(created.messageId)
    && turns.find(turn => turn.turnId === created.turnId)?.userMessageId !== created.messageId) {
    return [...previous, created]
  }
  let display = messages
  for (const [index, message] of messages.entries()) {
    const echo = prior.get(message.messageId)
    prior.delete(message.messageId)
    if (message.role !== "user" || message.parts.length || !echo?.parts.length) continue
    if (display === messages) display = [...messages]
    display[index] = { ...message, parts: echo.parts }
  }
  return projectPromptOrder(display, turns, [...prior.values()])
}

export const insertMessageChronologically = <T extends Message>(messages: T[], message: T): number => {
  let low = 0
  let high = messages.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (compareMessagesChronologically(messages[middle], message) < 0) low = middle + 1
    else high = middle
  }
  messages.splice(low, 0, message)
  return low
}

export const messagesBefore = <T extends Message>(messages: T[], messageId?: string): T[] => {
  if (!messageId) return messages
  const index = findMessageIndex(messages, messageId)
  return index < 0 ? messages : messages.slice(0, index)
}

export const messagesFrom = <T extends Message>(messages: readonly T[], messageId?: string): T[] => {
  if (!messageId) return []
  const index = findMessageIndex(messages, messageId)
  return index < 0 ? [] : messages.slice(index)
}
