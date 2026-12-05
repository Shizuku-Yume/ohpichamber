import { canonicalClient, CanonicalApiError } from "@/api/canonicalClient"
import type { ApprovalRequest as PermissionRequest, QuestionRequest as FormRequest, ApprovalReply, QuestionReply, JsonValue } from "@ohpichamber/agent-contract"
import { getRuntimeKey } from "@/lib/runtime-switch"
import { computeSubtreeIds } from "./scoped-blocking-requests"
import type { SyncActionDeps } from "./sync-runtime-registry"
import {
 actionDeps,
 isStaleRuntime,
 waitForConnectionOrThrow,
 type DirectoryStoreApi,
} from "./session-action-deps"
import { refetchSessionMessages } from "./session-lifecycle"

function isFormRequestNotFoundError(cause: unknown): boolean {
 return cause instanceof CanonicalApiError
  && (cause.problem.code === "QUESTION_NOT_FOUND" || cause.problem.code === "QUESTION_EXPIRED")
}

function isPermissionRequestNotFoundError(cause: unknown): boolean {
 return cause instanceof CanonicalApiError
  && (cause.problem.code === "APPROVAL_NOT_FOUND" || cause.problem.code === "APPROVAL_EXPIRED")
}

function recoverStaleBlockingRequest(deps: SyncActionDeps | null, sessionId: string): void {
 if (!deps?.enqueueSessionMaterialization) return
 for (const [directory, store] of deps.childStores.children) {
  const messageId = store.getState().message[sessionId]?.at(-1)?.messageId
  if (messageId) {
   deps.enqueueSessionMaterialization(directory, sessionId, messageId)
   return
  }
 }
}

function removeFormRequestFromChildStores(deps: SyncActionDeps | null, sessionId: string, requestId: string): void {
 for (const store of deps?.childStores.children.values() ?? []) {
  store.setState((state) => {
   const current = state.form[sessionId]
   if (!current?.some((request) => request.questionId === requestId)) return state
   const form = { ...state.form }
   const remaining = current.filter((request) => request.questionId !== requestId)
   if (remaining.length) form[sessionId] = remaining
   else delete form[sessionId]
   return { form }
  })
 }
}

function removePermissionRequestFromChildStores(deps: SyncActionDeps | null, sessionId: string, requestId: string): void {
 for (const store of deps?.childStores.children.values() ?? []) {
  store.setState((state) => {
   const current = state.permission[sessionId]
   if (!current?.some((request) => request.approvalId === requestId)) return state
   const permission = { ...state.permission }
   const remaining = current.filter((request) => request.approvalId !== requestId)
   if (remaining.length) permission[sessionId] = remaining
   else delete permission[sessionId]
   return { permission }
  })
 }
}

function restoreFormRequest(store: DirectoryStoreApi, sessionId: string, form: FormRequest): void {
 store.setState((state) => {
  if (state.sessionDeletedRevision?.[sessionId]) return state
  const session = state.session.find((candidate) => candidate.sessionId === sessionId)
  if (session && session.epoch !== form.epoch) return state
  const forms = state.form[sessionId] ?? []
  if (forms.some((request) => request.questionId === form.questionId)) return state
  return { form: { ...state.form, [sessionId]: [...forms, form] } }
 })
}

function restorePermissionRequest(store: DirectoryStoreApi, sessionId: string, permission: PermissionRequest): void {
 store.setState((state) => {
  if (state.sessionDeletedRevision?.[sessionId]) return state
  const session = state.session.find((candidate) => candidate.sessionId === sessionId)
  if (session && session.epoch !== permission.epoch) return state
  const permissions = state.permission[sessionId] ?? []
  if (permissions.some((request) => request.approvalId === permission.approvalId)) return state
  return { permission: { ...state.permission, [sessionId]: [...permissions, permission] } }
 })
}

async function readPendingApproval(sessionId: string, requestId: string, runtimeKey: string): Promise<PermissionRequest> {
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 const deps = actionDeps()
 for (const store of deps?.childStores.children.values() ?? []) {
  const request = store.getState().permission[sessionId]?.find((candidate) => candidate.approvalId === requestId)
  if (request?.status === "pending") return request
 }
 const snapshot = await canonicalClient.getSnapshot(sessionId)
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 const request = snapshot.approvals.find((candidate) => candidate.approvalId === requestId && candidate.sessionId === sessionId)
 if (!request) throw new CanonicalApiError({
  type: "urn:ohpichamber:problem:APPROVAL_NOT_FOUND", title: "Approval unavailable", status: 404,
  detail: "The approval request is no longer pending.", code: "APPROVAL_NOT_FOUND", retryable: false,
 })
 return request
}

async function readPendingQuestion(sessionId: string, requestId: string, runtimeKey: string): Promise<FormRequest> {
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 const deps = actionDeps()
 for (const store of deps?.childStores.children.values() ?? []) {
  const request = store.getState().form[sessionId]?.find((candidate) => candidate.questionId === requestId)
  if (request?.status === "pending") return request
 }
 const snapshot = await canonicalClient.getSnapshot(sessionId)
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 const request = snapshot.questions.find((candidate) => candidate.questionId === requestId && candidate.sessionId === sessionId)
 if (!request) throw new CanonicalApiError({
  type: "urn:ohpichamber:problem:QUESTION_NOT_FOUND", title: "Question unavailable", status: 404,
  detail: "The question request is no longer pending.", code: "QUESTION_NOT_FOUND", retryable: false,
 })
 return request
}

async function submitApproval(request: PermissionRequest, response: "once" | "always" | "reject", runtimeKey: string): Promise<void> {
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 const deps = actionDeps()
 const identity = { version: request.version, epoch: request.epoch, workerGeneration: request.workerGeneration }
 const reply: ApprovalReply = response === "always"
  ? { ...identity, decision: "always-allow", policyScope: "session" }
  : { ...identity, decision: response === "once" ? "approve" : "reject" }
 try {
  const result = await canonicalClient.respondApproval(request.sessionId, request.approvalId, reply)
  if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
  if (result.sessionId !== request.sessionId || result.approvalId !== request.approvalId) throw new Error("Approval response identified another request")
  removePermissionRequestFromChildStores(deps, request.sessionId, request.approvalId)
 } catch (error) {
  if (!isStaleRuntime(runtimeKey) && isPermissionRequestNotFoundError(error)) {
   removePermissionRequestFromChildStores(deps, request.sessionId, request.approvalId)
   recoverStaleBlockingRequest(deps, request.sessionId)
  }
  throw error
 }
}

async function submitQuestion(request: FormRequest, action: { action: "answer" | "update"; response: JsonValue } | { action: "cancel" }, runtimeKey: string): Promise<void> {
 if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
 const deps = actionDeps()
 const reply: QuestionReply = { version: request.version, epoch: request.epoch, workerGeneration: request.workerGeneration, ...action }
 try {
  const result = await canonicalClient.respondQuestion(request.sessionId, request.questionId, reply)
  if (isStaleRuntime(runtimeKey)) throw new Error("runtime changed")
  if (result.sessionId !== request.sessionId || result.questionId !== request.questionId) throw new Error("Question response identified another request")
  if (action.action !== "update") removeFormRequestFromChildStores(deps, request.sessionId, request.questionId)
 } catch (error) {
  if (!isStaleRuntime(runtimeKey) && isFormRequestNotFoundError(error)) {
   removeFormRequestFromChildStores(deps, request.sessionId, request.questionId)
   recoverStaleBlockingRequest(deps, request.sessionId)
  }
  throw error
 }
}

export async function respondToPermission(
 sessionId: string,
 requestId: string,
 response: "once" | "always" | "reject",
 _directoryOverride?: string,
): Promise<void> {
 void _directoryOverride
 const runtimeKey = getRuntimeKey()
 await waitForConnectionOrThrow()
 const request = await readPendingApproval(sessionId, requestId, runtimeKey)
 await submitApproval(request, response, runtimeKey)
}

export async function dismissPermission(sessionId: string, requestId: string): Promise<void> {
 await respondToPermission(sessionId, requestId, "reject")
}

export async function dismissOpenPermissionsForSession(sessionId: string): Promise<boolean> {
 const deps = actionDeps()
 if (!sessionId || !deps) return false
 const runtimeKey = getRuntimeKey()
 const toDismiss = new Map<string, { permission: PermissionRequest; stores: DirectoryStoreApi[] }>()
 for (const store of deps.childStores.children.values()) {
  const state = store.getState()
  for (const scopedId of computeSubtreeIds(state.session, sessionId)) {
   for (const permission of state.permission[scopedId] ?? []) {
    if (permission.status !== "pending") continue
    const key = JSON.stringify([permission.sessionId, permission.approvalId])
    const existing = toDismiss.get(key)
    if (existing) existing.stores.push(store)
    else toDismiss.set(key, { permission, stores: [store] })
   }
  }
 }
 if (toDismiss.size === 0) return false
 for (const { permission } of toDismiss.values()) {
  removePermissionRequestFromChildStores(deps, permission.sessionId, permission.approvalId)
 }
 await Promise.all([...toDismiss.values()].map(async ({ permission, stores }) => {
  try {
   await submitApproval(permission, "reject", runtimeKey)
  } catch (error) {
   if (isStaleRuntime(runtimeKey) || isPermissionRequestNotFoundError(error)) return
   console.error("[session-request-replies] Failed to dismiss open approval on send:", error)
   try {
    await refetchSessionMessages(permission.sessionId)
   } catch {
    if (isStaleRuntime(runtimeKey)) return
    for (const store of stores) restorePermissionRequest(store, permission.sessionId, permission)
   }
  }
 }))
 return true
}

export async function replyToForm(sessionId: string, formId: string, answer: JsonValue): Promise<void> {
 const runtimeKey = getRuntimeKey()
 await waitForConnectionOrThrow()
 const request = await readPendingQuestion(sessionId, formId, runtimeKey)
 await submitQuestion(request, { action: "answer", response: answer }, runtimeKey)
}

export async function cancelForm(sessionId: string, formId: string): Promise<void> {
 const runtimeKey = getRuntimeKey()
 await waitForConnectionOrThrow()
 const request = await readPendingQuestion(sessionId, formId, runtimeKey)
 await submitQuestion(request, { action: "cancel" }, runtimeKey)
}

export async function updateForm(sessionId: string, formId: string, response: JsonValue): Promise<void> {
 const runtimeKey = getRuntimeKey()
 await waitForConnectionOrThrow()
 const request = await readPendingQuestion(sessionId, formId, runtimeKey)
 await submitQuestion(request, { action: "update", response }, runtimeKey)
}

export async function dismissOpenFormsForSession(sessionId: string): Promise<boolean> {
 const deps = actionDeps()
 if (!sessionId || !deps) return false
 const runtimeKey = getRuntimeKey()
 const toDismiss = new Map<string, { form: FormRequest; stores: DirectoryStoreApi[] }>()
 for (const store of deps.childStores.children.values()) {
  const state = store.getState()
  for (const scopedId of computeSubtreeIds(state.session, sessionId)) {
   for (const form of state.form[scopedId] ?? []) {
    if (form.status !== "pending") continue
    const key = JSON.stringify([form.sessionId, form.questionId])
    const existing = toDismiss.get(key)
    if (existing) existing.stores.push(store)
    else toDismiss.set(key, { form, stores: [store] })
   }
  }
 }
 if (toDismiss.size === 0) return false
 for (const { form } of toDismiss.values()) {
  removeFormRequestFromChildStores(deps, form.sessionId, form.questionId)
 }
 await Promise.all([...toDismiss.values()].map(async ({ form, stores }) => {
  try {
   await submitQuestion(form, { action: "cancel" }, runtimeKey)
  } catch (error) {
   if (isStaleRuntime(runtimeKey) || isFormRequestNotFoundError(error)) return
   console.error("[session-request-replies] Failed to cancel open question on send:", error)
   try {
    await refetchSessionMessages(form.sessionId)
   } catch {
    if (isStaleRuntime(runtimeKey)) return
    for (const store of stores) restoreFormRequest(store, form.sessionId, form)
   }
  }
 }))
 return true
}
