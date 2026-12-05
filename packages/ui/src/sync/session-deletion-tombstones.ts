import { getRuntimeKey } from "@/lib/runtime-switch"

const tombstonesByRuntime = new Map<string, Set<string>>()

export function tombstoneDeletedSessions(sessionIds: Iterable<string>): void {
  const key = getRuntimeKey()
  let set = tombstonesByRuntime.get(key)
  if (!set) {
    set = new Set()
    tombstonesByRuntime.set(key, set)
  }
  for (const sessionId of sessionIds) set.add(sessionId)
}

export function isSessionDeletionTombstoned(sessionId: string): boolean {
  return tombstonesByRuntime.get(getRuntimeKey())?.has(sessionId) === true
}

export function noteSessionRelisted(sessionId: string): void {
  for (const set of tombstonesByRuntime.values()) set.delete(sessionId)
}

export function clearSessionDeletionTombstonesForTests(): void {
  tombstonesByRuntime.clear()
}
