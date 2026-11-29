import { CanonicalApiError } from "@/api/canonicalClient"
import { markUndeliveredTransportFailure } from "@/lib/relay/transport-error"
import { delay } from "@/lib/timing/delay"

const UNDELIVERED_RESEND_DELAYS_MS = [500, 1_000, 2_000, 4_000]
const UNDELIVERED_RESEND_WINDOW_MS = 10_000

const isUndeliveredPromptFailure = (error: unknown): error is CanonicalApiError =>
 error instanceof CanonicalApiError && error.problem.code === "AGENT_UNREACHABLE"

const asUndeliveredSendFailure = (error: CanonicalApiError): CanonicalApiError =>
 markUndeliveredTransportFailure(error)

const stopGenerations = new Map<string, number>()

export const stopPendingResends = (sessionId: string): void => {
 stopGenerations.set(sessionId, (stopGenerations.get(sessionId) ?? 0) + 1)
}

const stopGenerationOf = (sessionId: string): number => stopGenerations.get(sessionId) ?? 0

export async function resendWhileUndelivered<T>(
 sessionId: string,
 send: () => Promise<T>,
 assertCanSend: () => void,
): Promise<T> {
 const stopGeneration = stopGenerationOf(sessionId)
 const deadline = Date.now() + UNDELIVERED_RESEND_WINDOW_MS
 try {
  return await send()
 } catch (error) {
  if (!isUndeliveredPromptFailure(error)) throw error
  let lastError = error
  for (const delayMs of UNDELIVERED_RESEND_DELAYS_MS) {
   if (Date.now() + delayMs > deadline) break
   await delay(delayMs)
   assertCanSend()
   if (stopGenerationOf(sessionId) !== stopGeneration) break
   try {
    return await send()
   } catch (resendError) {
    if (!isUndeliveredPromptFailure(resendError)) throw resendError
    lastError = resendError
   }
  }
  if (lastError instanceof CanonicalApiError) throw asUndeliveredSendFailure(lastError)
  throw lastError
 }
}
