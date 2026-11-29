import { describe, expect, test } from "bun:test"
import { CanonicalApiError } from "@/api/canonicalClient"
import { pendingResendStopCount, resendWhileUndelivered, stopPendingResends } from "./prompt-resend"

const unreachable = () => new CanonicalApiError({
 type: "urn:ohpichamber:problem:AGENT_UNREACHABLE",
 title: "Agent Service unavailable", status: 503,
 detail: "The Agent Service is not ready, so the command never reached the agent runtime.",
 code: "AGENT_UNREACHABLE", retryable: true,
})

describe("prompt resend stop bookkeeping", () => {
 test("drops the session entry once its resends settle", async () => {
  for (const sessionId of ["session-gone-a", "session-gone-b"]) {
   let attempts = 0
   stopPendingResends(sessionId)
   const sent = await resendWhileUndelivered(sessionId, async () => {
    attempts += 1
    if (attempts === 1) throw unreachable()
    return "done"
   }, () => { })
   expect(sent).toBe("done")
  }
  expect(pendingResendStopCount()).toBe(0)
 })

 test("leaves no stop state once resends settle, so a stale abort cannot cancel a new send", async () => {
  const sessionId = "session-cleanup"
  let firstAttempts = 0
  const first = await resendWhileUndelivered(sessionId, async () => {
   firstAttempts += 1
   if (firstAttempts === 1) throw unreachable()
   return "sent"
  }, () => { })
  expect(first).toBe("sent")
  expect(firstAttempts).toBe(2)
  stopPendingResends(sessionId)
  let secondAttempts = 0
  const second = await resendWhileUndelivered(sessionId, async () => {
   secondAttempts += 1
   if (secondAttempts === 1) throw unreachable()
   return "resent"
  }, () => { })
  expect(second).toBe("resent")
  expect(secondAttempts).toBe(2)
 })

 test("an abort during a live resend still cancels it", async () => {
  const sessionId = "session-abort"
  let attempts = 0
  let firstFailed!: () => void
  const failed = new Promise<void>(resolve => { firstFailed = resolve })
  const sending = resendWhileUndelivered(sessionId, async () => {
   attempts += 1
   if (attempts === 1) {
    firstFailed()
    throw unreachable()
   }
   return "delivered"
  }, () => { })
  await failed
  stopPendingResends(sessionId)
  await expect(sending).rejects.toMatchObject({ problem: { code: "AGENT_UNREACHABLE" } })
  expect(attempts).toBe(1)
 })

 test("settled resends release their entry while a newer resend of the same session keeps its own", async () => {
  const sessionId = "session-overlap"
  let gate!: () => void
  const blocked = new Promise<void>(resolve => { gate = resolve })
  let firstAttempts = 0
  let firstFailed!: () => void
  const failed = new Promise<void>(resolve => { firstFailed = resolve })
  const first = resendWhileUndelivered(sessionId, async () => {
   firstAttempts += 1
   if (firstAttempts === 1) {
    firstFailed()
    throw unreachable()
   }
   await blocked
   return "first-done"
  }, () => { })
  await failed
  const second = await resendWhileUndelivered(sessionId, async () => "second-done", () => { })
  expect(second).toBe("second-done")
  gate()
  expect(await first).toBe("first-done")
  stopPendingResends(sessionId)
  let attempts = 0
  const third = await resendWhileUndelivered(sessionId, async () => {
   attempts += 1
   if (attempts === 1) throw unreachable()
   return "third-done"
  }, () => { })
  expect(third).toBe("third-done")
  expect(attempts).toBe(2)
 })
})
