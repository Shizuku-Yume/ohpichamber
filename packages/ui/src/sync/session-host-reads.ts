import type { CanonicalClient } from "@/api/canonicalClient"
import { afterDelay } from "@/lib/timing/afterDelay"
import { installHostSession, installQueue, installSessionMetadata } from "./event-reducer"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import type { State } from "./types"

export const isArchivedSession = (sessionId: string): boolean => Boolean(useGlobalSessionsStore.getState().entityById.get(sessionId)?.archivedAt)

const HOST_READ_RETRY_DELAYS_MS = [500, 1000, 2000] as const

export type HostReadTracking = {
  failures: number
  retry?: { cancel: () => void }
}

export const createHostReadTracking = (): HostReadTracking => ({ failures: 0 })

export const clearHostReadRetry = (tracking: HostReadTracking): void => {
  tracking.retry?.cancel()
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
      tracking.retry = {
        cancel: afterDelay(HOST_READ_RETRY_DELAYS_MS[spent], () => {
          tracking.retry = undefined
          if (!guards()) return
          void loadHostState(sessionId, workspaceId, store, client, isCurrent, tracking, guards)
        }),
      }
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
