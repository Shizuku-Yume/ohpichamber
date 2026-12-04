import type { CanonicalClient } from "@/api/canonicalClient"
import { installHostSession, installQueue, installSessionMetadata } from "./event-reducer"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import type { State } from "./types"

// Archiving tombstones a session in its directory store; an archived session is still readable.
export const isArchivedSession = (sessionId: string): boolean => Boolean(useGlobalSessionsStore.getState().entityById.get(sessionId)?.archivedAt)

const HOST_READ_RETRY_DELAYS_MS = [500, 1000, 2000] as const

/**
 * Retry state for one session's independent Host reads. `failures` counts
 * failed read rounds within one snapshot load, so the retry budget stays
 * bounded no matter how the three reads combine their outcomes.
 */
export type HostReadTracking = {
  failures: number
  retry?: { timer: ReturnType<typeof setTimeout> }
}

export const createHostReadTracking = (): HostReadTracking => ({ failures: 0 })

export const clearHostReadRetry = (tracking: HostReadTracking): void => {
  if (tracking.retry) clearTimeout(tracking.retry.timer)
  tracking.retry = undefined
  tracking.failures = 0
}

type HostReadStore = {
  getState: () => State
  setState: (next: Partial<State>) => void
}

const outcome = <T,>(read: Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> => read.then(
  value => ({ ok: true as const, value }),
  () => ({ ok: false as const }),
)

/**
 * Metadata, queue, and the missing-session list are independent authorities:
 * each read reports its own outcome, a failure never installs empty data, and
 * any failure schedules one bounded backoff round against the same snapshot.
 * `guards` re-verifies generation, runtime, and store identity at fire time.
 */
export async function loadHostState(
  sessionId: string,
  workspaceId: string,
  store: HostReadStore,
  client: CanonicalClient,
  isCurrent: () => boolean,
  tracking: HostReadTracking,
  guards: () => boolean,
): Promise<void> {
  const requestedRevision = store.getState().sessionRevision ?? 0
  const missingSession = !store.getState().session.some(session => session.sessionId === sessionId)
  const sessions = missingSession ? outcome(client.listSessions(workspaceId)) : Promise.resolve(null)
  const metadata = outcome(client.getSessionMetadata(sessionId))
  const queue = outcome(client.getQueue(sessionId))
  const [hostList, hostMetadata, hostQueue] = await Promise.all([sessions, metadata, queue])
  if (!isCurrent()) return
  if ((hostList !== null && !hostList.ok) || !hostMetadata.ok || !hostQueue.ok) {
    tracking.failures += 1
    const spent = tracking.failures - 1
    if (!tracking.retry && spent < HOST_READ_RETRY_DELAYS_MS.length) {
      const timer = setTimeout(() => {
        if (tracking.retry?.timer === timer) tracking.retry = undefined
        if (!guards()) return
        void loadHostState(sessionId, workspaceId, store, client, isCurrent, tracking, guards)
      }, HOST_READ_RETRY_DELAYS_MS[spent])
      tracking.retry = { timer }
    }
  } else {
    tracking.failures = 0
  }
  let next: State = store.getState()
  const deletedRevision = next.sessionDeletedRevision?.[sessionId]
  const deletedAfterRead = deletedRevision !== undefined && (deletedRevision > requestedRevision
    || (!next.session.some(session => session.sessionId === sessionId) && deletedRevision >= requestedRevision
      && !isArchivedSession(sessionId)))
  const hostSession = deletedAfterRead || hostList === null || !hostList.ok ? undefined : hostList.value.items.find(session => session.sessionId === sessionId)
  const runtime = next.snapshot[sessionId]?.session
  if (!deletedAfterRead && hostSession && runtime && hostSession.workspaceId === runtime.workspaceId) next = installHostSession(next, { ...hostSession, ...runtime })
  if (!deletedAfterRead && hostMetadata.ok) next = installSessionMetadata(next, hostMetadata.value)
  if (!deletedAfterRead && hostQueue.ok) next = installQueue(next, hostQueue.value)
  if (next !== store.getState()) store.setState(next)
}
