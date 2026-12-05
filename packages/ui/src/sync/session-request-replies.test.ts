import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { ApprovalRequest, Session } from "@ohpichamber/agent-contract"
import { CanonicalApiError, canonicalClient } from "@/api/canonicalClient"
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import * as chatDirectories from "@/lib/chatDirectories"
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from "@/stores/globalSessions"
import { useConfigStore } from "@/stores/useConfigStore"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { useSessionPinnedStore } from "@/stores/useSessionPinnedStore"
import { ChildStoreManager } from "./child-store"
import { replaceGlobalSessionStatusById } from "./global-session-status"
import { resetSessionActionFailures } from "./session-action-failures"
import { SessionMessageLoader, setImperativeSessionMessageLoader } from "./session-message-loader"
import { deferred, nativeApproval, nativeMessage, nativeQuestion, nativeSnapshot } from "./session-message-loader-test-fixtures"
import { useSessionUIStore } from "./session-ui-store"
import { createSyncActionDeps, installSyncActionDepsForTests, type SyncActionDeps } from "./sync-runtime-registry"
import { cancelForm, dismissOpenFormsForSession, dismissOpenPermissionsForSession, dismissPermission, replyToForm, respondToPermission } from "./session-request-replies"
import { resetSendReconciliationForTests, setSendReconciliationTestClock } from "./send-reconciliation"

const originalRuntime = getRuntimeKey()
const originalBase = getRuntimeApiBaseUrl()
const originalUI = useSessionUIStore.getState()
const originalConfig = useConfigStore.getState()
const originalGlobal = useGlobalSessionsStore.getState()
const directory = "/native/actions"
let manager: ChildStoreManager
let loader: SessionMessageLoader | null
let currentDirectory: string
let testDeps: SyncActionDeps
let releaseActionDeps: (() => void) | null

function session(sessionId = "session-a", changes: Partial<Session> = {}): Session {
  return { ...nativeSnapshot(sessionId, []).session, title: "Before", metadata: {}, metadataRevision: "1", archiveRevision: "0", ...changes }
}

function seed(sessions = [session()], ownedDirectory = directory) {
  for (const item of sessions) registerWorkspaceDirectory(item.workspaceId, ownedDirectory)
  const store = manager.ensureChild(ownedDirectory, { bootstrap: false })
  store.setState({ session: sessions.filter(item => item.archivedAt === undefined) })
  useGlobalSessionsStore.getState().upsertSessions(sessions)
  return store
}

function changeRuntime() {
  switchRuntimeEndpoint({ apiBaseUrl: "https://actions-next.test", runtimeKey: "actions-next" })
}

function problem(code: "APPROVAL_NOT_FOUND" | "QUESTION_EXPIRED" | "SESSION_NOT_FOUND") {
  return new CanonicalApiError({ type: `urn:ohpichamber:problem:${code}`, title: "Unavailable", status: 404, detail: "No longer available", code, retryable: false })
}

beforeEach(() => {
  switchRuntimeEndpoint({ apiBaseUrl: "https://actions.test", runtimeKey: "actions" })
  setSendReconciliationTestClock((() => {
    let virtualNow = 0
    return {
      pollDelays: [1, 2, 4],
      steadyDelay: 5,
      retentionMs: 60_000,
      sleep: async (ms) => { virtualNow += ms },
      now: () => virtualNow,
    }
  })())
  resetWorkspaceDirectories()
  replaceGlobalSessionStatusById(new Map())
  resetSessionActionFailures()
  useGlobalSessionsStore.getState().applySnapshot([], [])
  useGlobalSessionsStore.setState({ hasLoaded: true })
  useSessionPinnedStore.setState({ pendingPins: new Map() })
  useConfigStore.setState({ isConnected: true, hasEverConnected: true })
  useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null })
  spyOn(useSessionUIStore.getState(), "setCurrentSession").mockImplementation((sessionId, hint) => {
    useSessionUIStore.setState({ currentSessionId: sessionId, currentSessionDirectory: hint ?? null })
  })
  spyOn(chatDirectories, "deleteChatDirectory").mockResolvedValue(undefined)
  spyOn(canonicalClient, "getSessionMetadata").mockImplementation(async sessionId => ({ sessionId, revision: "0", metadata: null }))
  spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network request"))
  manager = new ChildStoreManager()
  currentDirectory = directory
  loader = null
  testDeps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores: manager, messageLoader: null, getDirectory: () => currentDirectory })
  testDeps.defaultDirectory = directory
  releaseActionDeps = installSyncActionDepsForTests(testDeps)
  setImperativeSessionMessageLoader(null)
})

afterEach(() => {
  testDeps.optimisticAdd = null
  testDeps.optimisticRemove = null
  testDeps.optimisticConfirm = null
  testDeps.enqueueSessionMaterialization = null
  testDeps.ensureSessionStream = null
  testDeps.detachSessionStream = null
  releaseActionDeps?.()
  releaseActionDeps = null
  resetSendReconciliationForTests()
  setImperativeSessionMessageLoader(null)
  loader?.dispose()
  manager.disposeAll()
  mock.restore()
  replaceGlobalSessionStatusById(new Map())
  resetSessionActionFailures()
  resetWorkspaceDirectories()
  switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime })
  useSessionUIStore.setState(originalUI)
  useConfigStore.setState(originalConfig)
  useGlobalSessionsStore.setState(originalGlobal)
  useSessionPinnedStore.setState({ pendingPins: new Map() })
})

describe("native approval and question CAS", () => {
  const approval: ApprovalRequest = { ...nativeApproval(), policyTarget: { toolName: "bash", pattern: "pwd" } }
  const question = nativeQuestion()
  const identity = { version: approval.version, epoch: approval.epoch, workerGeneration: approval.workerGeneration }

  function requests() {
    const store = seed()
    store.setState({ permission: { "session-a": [approval] }, form: { "session-a": [question] } })
    return store
  }

  test("approval once, always and reject carry the pending CAS identity and clear confirmed cards", async () => {
    const store = requests()
    const reply = spyOn(canonicalClient, "respondApproval").mockImplementation(async (_sessionId, _approvalId, response) => ({
      ...approval, status: response.decision === "reject" ? "rejected" : "approved", version: "2", resolvedAt: 2,
      resolution: response.decision === "always-allow"
        ? { decision: "always-allow", policy: { policyId: "policy-a", revision: "1", persistence: "committed", scope: "session" } }
        : { decision: response.decision === "reject" ? "reject" : "approve" },
    }))
    for (const [response, decision] of [["once", "approve"], ["always", "always-allow"], ["reject", "reject"]] as const) {
      store.setState({ permission: { "session-a": [approval] } })
      await respondToPermission("session-a", approval.approvalId, response)
      const expected = response === "always"
        ? { ...identity, decision, policyScope: "session" }
        : { ...identity, decision }
      expect(reply).toHaveBeenLastCalledWith("session-a", approval.approvalId, expected)
      expect(store.getState().permission["session-a"]).toBeUndefined()
    }
  })

  test("question answers and cancellation carry the native CAS identity", async () => {
    const store = requests()
    const answer = { choice: "yes", count: 2 }
    const reply = spyOn(canonicalClient, "respondQuestion").mockResolvedValue({ ...question, status: "answered", version: "2", response: answer, answeredAt: 2, resolvedAt: 2 })
    await replyToForm("session-a", question.questionId, answer)
    expect(reply).toHaveBeenLastCalledWith("session-a", question.questionId, { ...identity, action: "answer", response: answer })
    expect(store.getState().form["session-a"]).toBeUndefined()
    store.setState({ form: { "session-a": [question] } })
    reply.mockResolvedValue({ ...question, status: "cancelled", version: "2", resolvedAt: 2 })
    await cancelForm("session-a", question.questionId)
    expect(reply).toHaveBeenLastCalledWith("session-a", question.questionId, { ...identity, action: "cancel" })
    expect(store.getState().form["session-a"]).toBeUndefined()
  })

  test("missing local cards are read from the native pending-set snapshot", async () => {
    seed()
    const snapshot = nativeSnapshot()
    snapshot.approvals = [approval]
    snapshot.questions = [question]
    const read = spyOn(canonicalClient, "getSnapshot").mockResolvedValue(snapshot)
    const approve = spyOn(canonicalClient, "respondApproval").mockResolvedValue({ ...approval, status: "approved", version: "2", resolvedAt: 2, resolution: { decision: "approve" } })
    const answer = spyOn(canonicalClient, "respondQuestion").mockResolvedValue({ ...question, status: "answered", version: "2", response: { choice: "yes" }, answeredAt: 2, resolvedAt: 2 })
    await respondToPermission("session-a", approval.approvalId, "once")
    await replyToForm("session-a", question.questionId, { choice: "yes" })
    expect(read).toHaveBeenCalledTimes(2)
    expect(approve).toHaveBeenCalledWith("session-a", approval.approvalId, { ...identity, decision: "approve" })
    expect(answer).toHaveBeenCalledWith("session-a", question.questionId, { ...identity, action: "answer", response: { choice: "yes" } })
  })

  test("transient reply failure preserves both pending cards", async () => {
    const store = requests()
    spyOn(canonicalClient, "respondApproval").mockRejectedValue(new Error("offline"))
    spyOn(canonicalClient, "respondQuestion").mockRejectedValue(new Error("offline"))
    await expect(dismissPermission("session-a", approval.approvalId)).rejects.toThrow("offline")
    await expect(cancelForm("session-a", question.questionId)).rejects.toThrow("offline")
    expect(store.getState().permission["session-a"]).toEqual([approval])
    expect(store.getState().form["session-a"]).toEqual([question])
  })

  test("canonical terminal-request errors clear stale cards and request tail recovery", async () => {
    const store = requests()
    const message = nativeMessage()
    store.setState({ message: { "session-a": [message] } })
    const materialize = mock(() => { })
    testDeps.enqueueSessionMaterialization = materialize
    testDeps.ensureSessionStream = null
    spyOn(canonicalClient, "respondApproval").mockRejectedValue(problem("APPROVAL_NOT_FOUND"))
    spyOn(canonicalClient, "respondQuestion").mockRejectedValue(problem("QUESTION_EXPIRED"))
    await expect(dismissPermission("session-a", approval.approvalId)).rejects.toBeInstanceOf(CanonicalApiError)
    await expect(cancelForm("session-a", question.questionId)).rejects.toBeInstanceOf(CanonicalApiError)
    expect(store.getState().permission["session-a"]).toBeUndefined()
    expect(store.getState().form["session-a"]).toBeUndefined()
    expect(materialize).toHaveBeenCalledTimes(2)
    expect(materialize).toHaveBeenCalledWith(directory, "session-a", message.messageId)
  })

  test("subtree dismissal removes duplicate pending cards immediately and sends once per identity", async () => {
    const child = session("child", { parentSessionId: "session-a", rootSessionId: "session-a" })
    const store = seed([session(), child, session("unrelated")])
    const childApproval = { ...nativeApproval("child"), approvalId: "approval-child" }
    const childQuestion = { ...nativeQuestion("child"), questionId: "question-child" }
    const unrelatedApproval = nativeApproval("unrelated")
    const unrelatedQuestion = nativeQuestion("unrelated")
    store.setState({ permission: { "session-a": [approval], child: [childApproval], unrelated: [unrelatedApproval] }, form: { "session-a": [question], child: [childQuestion], unrelated: [unrelatedQuestion] } })
    const duplicate = manager.ensureChild("/another-index", { bootstrap: false })
    duplicate.setState({ session: [session(), child], permission: { "session-a": [approval], child: [childApproval] }, form: { "session-a": [question], child: [childQuestion] } })
    const gate = deferred<void>()
    const approve = spyOn(canonicalClient, "respondApproval").mockImplementation(async (sessionId, approvalId) => {
      await gate.promise
      return { ...nativeApproval(sessionId), approvalId, status: "rejected", version: "2", resolvedAt: 2, resolution: { decision: "reject" } }
    })
    const answer = spyOn(canonicalClient, "respondQuestion").mockImplementation(async (sessionId, questionId) => {
      await gate.promise
      return { ...nativeQuestion(sessionId), questionId, status: "cancelled", version: "2", resolvedAt: 2 }
    })
    const approving = dismissOpenPermissionsForSession("session-a")
    const answering = dismissOpenFormsForSession("session-a")
    expect(store.getState().permission["session-a"]).toBeUndefined()
    expect(store.getState().form.child).toBeUndefined()
    expect(duplicate.getState().permission.child).toBeUndefined()
    expect(approve).toHaveBeenCalledTimes(2)
    expect(answer).toHaveBeenCalledTimes(2)
    gate.resolve()
    expect(await approving).toBe(true)
    expect(await answering).toBe(true)
    expect(store.getState().permission.unrelated).toEqual([unrelatedApproval])
    expect(store.getState().form.unrelated).toEqual([unrelatedQuestion])
  })

  for (const kind of ["approval", "question"] as const) {
    test(`${kind} dismissal restores an unresolved card only when snapshot recovery also fails`, async () => {
      const store = requests()
      spyOn(canonicalClient, "getSnapshot").mockRejectedValue(new Error("snapshot offline"))
      spyOn(canonicalClient, "respondApproval").mockRejectedValue(new Error("reply offline"))
      spyOn(canonicalClient, "respondQuestion").mockRejectedValue(new Error("reply offline"))
      const pending = kind === "approval" ? dismissOpenPermissionsForSession("session-a") : dismissOpenFormsForSession("session-a")
      expect(kind === "approval" ? store.getState().permission["session-a"] : store.getState().form["session-a"]).toBeUndefined()
      expect(await pending).toBe(true)
      expect(kind === "approval" ? store.getState().permission["session-a"] : store.getState().form["session-a"]).toEqual([kind === "approval" ? approval : question])
    })

    test(`${kind} dismissal accepts an authoritative empty pending set instead of restoring stale cards`, async () => {
      const store = requests()
      spyOn(canonicalClient, "getSnapshot").mockResolvedValue(nativeSnapshot("session-a", []))
      spyOn(canonicalClient, "respondApproval").mockRejectedValue(new Error("reply offline"))
      spyOn(canonicalClient, "respondQuestion").mockRejectedValue(new Error("reply offline"))
      expect(await (kind === "approval" ? dismissOpenPermissionsForSession("session-a") : dismissOpenFormsForSession("session-a"))).toBe(true)
      expect(kind === "approval" ? store.getState().permission["session-a"] : store.getState().form["session-a"]).toEqual([])
    })

    test(`${kind} dismissal never restores a card after the session epoch changes`, async () => {
      const store = requests()
      const failed = async () => { store.setState({ session: [session("session-a", { epoch: "new-epoch" })] }); throw new Error("offline") }
      spyOn(canonicalClient, "respondApproval").mockImplementation(failed)
      spyOn(canonicalClient, "respondQuestion").mockImplementation(failed)
      spyOn(canonicalClient, "getSnapshot").mockRejectedValue(new Error("snapshot offline"))
      expect(await (kind === "approval" ? dismissOpenPermissionsForSession("session-a") : dismissOpenFormsForSession("session-a"))).toBe(true)
      expect(kind === "approval" ? store.getState().permission["session-a"] : store.getState().form["session-a"]).toBeUndefined()
    })

    test(`${kind} dismissal never restores a card after a confirmed session deletion`, async () => {
      const store = requests()
      const failed = async () => { store.setState({ sessionDeletedRevision: { "session-a": 2 } }); throw new Error("offline") }
      spyOn(canonicalClient, "respondApproval").mockImplementation(failed)
      spyOn(canonicalClient, "respondQuestion").mockImplementation(failed)
      spyOn(canonicalClient, "getSnapshot").mockRejectedValue(new Error("snapshot offline"))
      expect(await (kind === "approval" ? dismissOpenPermissionsForSession("session-a") : dismissOpenFormsForSession("session-a"))).toBe(true)
      expect(kind === "approval" ? store.getState().permission["session-a"] : store.getState().form["session-a"]).toBeUndefined()
    })
  }

  test("a pending reply resolved after runtime replacement leaves current cards unchanged", async () => {
    const store = requests()
    const response = deferred<ApprovalRequest>()
    const started = deferred<void>()
    spyOn(canonicalClient, "respondApproval").mockImplementation(() => { started.resolve(); return response.promise })
    const pending = respondToPermission("session-a", approval.approvalId, "once")
    await started.promise
    changeRuntime()
    response.resolve({ ...approval, status: "approved", version: "2", resolvedAt: 2, resolution: { decision: "approve" } })
    await expect(pending).rejects.toThrow("runtime changed")
    expect(store.getState().permission["session-a"]).toEqual([approval])
  })

  test("no pending subtree work returns false without remote replies", async () => {
    seed()
    const approve = spyOn(canonicalClient, "respondApproval")
    const answer = spyOn(canonicalClient, "respondQuestion")
    expect(await dismissOpenPermissionsForSession("session-a")).toBe(false)
    expect(await dismissOpenFormsForSession("session-a")).toBe(false)
    expect(approve).not.toHaveBeenCalled()
    expect(answer).not.toHaveBeenCalled()
  })
})
