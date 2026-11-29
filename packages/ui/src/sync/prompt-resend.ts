import { CanonicalApiError } from "@/api/canonicalClient"
import { markUndeliveredTransportFailure } from "@/lib/relay/transport-error"
import { delay } from "@/lib/timing/delay"

const UNDELIVERED_RESEND_DELAYS_MS = [500, 1_000, 2_000, 4_000]
const UNDELIVERED_RESEND_WINDOW_MS = 10_000

type PromptResendClock = {
 sleep?: (ms: number) => Promise<void>
 now?: () => number
}

let testClock: PromptResendClock | null = null

export function setPromptResendTestClock(clock: PromptResendClock | null): void {
 testClock = clock
}

const isUndeliveredPromptFailure = (error: Error): error is CanonicalApiError =>
 error instanceof CanonicalApiError && error.problem.code === "AGENT_UNREACHABLE"

const asUndeliveredSendFailure = (error: CanonicalApiError): CanonicalApiError =>
 markUndeliveredTransportFailure(error)

const pendingResends = new Map<string, { generation: number; live: number }>()

export const pendingResendStopCount = (): number => pendingResends.size

export const stopPendingResends = (sessionId: string): void => {
 const entry = pendingResends.get(sessionId)
 if (!entry) return
 entry.generation += 1
}

const stopGenerationOf = (sessionId: string): number => pendingResends.get(sessionId)?.generation ?? 0

export async function resendWhileUndelivered<T>(
 sessionId: string,
 send: () => Promise<T>,
 assertCanSend: () => void,
): Promise<T> {
 const entry = pendingResends.get(sessionId) ?? { generation: 0, live: 0 }
 entry.live += 1
 pendingResends.set(sessionId, entry)
 const release = () => {
  entry.live -= 1
  if (entry.live <= 0 && pendingResends.get(sessionId) === entry) pendingResends.delete(sessionId)
 }
 const stopGeneration = entry.generation
 const sleep = testClock?.sleep ?? delay
 const now = testClock?.now ?? (() => Date.now())
 const deadline = now() + UNDELIVERED_RESEND_WINDOW_MS
 try {
  try {
   return await send()
  } catch (thrown) {
   if (!(thrown instanceof Error)) throw thrown
   if (!isUndeliveredPromptFailure(thrown)) throw thrown
   let lastError: CanonicalApiError = thrown
   for (const delayMs of UNDELIVERED_RESEND_DELAYS_MS) {
    if (now() + delayMs > deadline) break
    await sleep(delayMs)
    assertCanSend()
    if (stopGenerationOf(sessionId) !== stopGeneration) break
    try {
     return await send()
    } catch (resendError) {
     if (!(resendError instanceof Error)) throw resendError
     if (!isUndeliveredPromptFailure(resendError)) throw resendError
     lastError = resendError
    }
   }
   throw asUndeliveredSendFailure(lastError)
  }
 } finally {
  release()
 }
}
