import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { Run, Session } from "@ohpichamber/agent-contract"
import { canonicalClient } from "@/api/canonicalClient"
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import * as chatDirectories from "@/lib/chatDirectories"
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from "@/stores/globalSessions"
import { useConfigStore } from "@/stores/useConfigStore"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { ChildStoreManager } from "./child-store"
import { replaceGlobalSessionStatusById } from "./global-session-status"
import { nativeClient, nativeMessage, nativeSnapshot } from "./session-message-loader-test-fixtures"
import { SessionMessageLoader, setImperativeSessionMessageLoader } from "./session-message-loader"
import { stopCurrentOperation } from "./prompt-take-back"
import { useInputStore } from "./input-store"
import { useInlineCommentDraftStore } from "@/stores/useInlineCommentDraftStore"
import { useSessionUIStore } from "./session-ui-store"
import { createSyncActionDeps, installSyncActionDepsForTests, type SyncActionDeps } from "./sync-runtime-registry"
import { selectUnansweredPrompt } from "./unanswered-prompt"

const originalRuntime = getRuntimeKey()
const originalBase = getRuntimeApiBaseUrl()
const originalUI = useSessionUIStore.getState()
const originalConfig = useConfigStore.getState()
const originalGlobal = useGlobalSessionsStore.getState()
const originalInput = useInputStore.getState()
const directory = "/native/take-back"
let manager: ChildStoreManager
let testDeps: SyncActionDeps
let releaseActionDeps: (() => void) | null

function session(sessionId = "session-a", changes: Partial<Session> = {}): Session {
  return { ...nativeSnapshot(sessionId, []).session, title: "Before", metadata: {}, metadataRevision: "1", archiveRevision: "0", ...changes }
}

function seed(sessions = [session()]) {
  for (const item of sessions) registerWorkspaceDirectory(item.workspaceId, directory)
  const store = manager.ensureChild(directory, { bootstrap: false })
  store.setState({ session: sessions.filter(item => item.archivedAt === undefined) })
  useGlobalSessionsStore.getState().upsertSessions(sessions)
  return store
}

const run: Run = { runId: "run-a", sessionId: "session-a", status: "running", origin: "host", createdAt: 1 }

function runningSnapshot(messages = [nativeMessage("session-a", "prompt-1", 1)]) {
  const snapshot = nativeSnapshot("session-a", messages)
  snapshot.session = { ...snapshot.session, runtimeStatus: "running", activeRunId: run.runId }
  snapshot.activeRun = run
  return snapshot
}

/** Flush the promise chain behind the settle wait, refetch and revert without real timers. */
async function flushMicrotasks(turns = 40): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve()
}

beforeEach(() => {
  switchRuntimeEndpoint({ apiBaseUrl: "https://take-back.test", runtimeKey: "take-back" })
  resetWorkspaceDirectories()
  replaceGlobalSessionStatusById(new Map())
  useGlobalSessionsStore.getState().applySnapshot([], [])
  useGlobalSessionsStore.setState({ hasLoaded: true })
  useConfigStore.setState({ isConnected: true, hasEverConnected: true })
  useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null })
  spyOn(useSessionUIStore.getState(), "setCurrentSession").mockImplementation((sessionId, hint) => {
    useSessionUIStore.setState({ currentSessionId: sessionId, currentSessionDirectory: hint ?? null })
  })
  spyOn(chatDirectories, "deleteChatDirectory").mockResolvedValue(undefined)
  spyOn(canonicalClient, "getSessionMetadata").mockImplementation(async sessionId => ({ sessionId, revision: "0", metadata: null }))
  spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network request"))
  useInputStore.setState({ pendingComposerRestore: null, attachedFiles: [], attachmentDrafts: new Map(), attachmentDraftKey: null })
  useInlineCommentDraftStore.setState({ drafts: {} })
  manager = new ChildStoreManager()
  testDeps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores: manager, messageLoader: null, getDirectory: () => directory })
  testDeps.defaultDirectory = directory
  releaseActionDeps = installSyncActionDepsForTests(testDeps)
  setImperativeSessionMessageLoader(null)
})

afterEach(() => {
  mock.restore()
  setImperativeSessionMessageLoader(null)
  releaseActionDeps?.()
  releaseActionDeps = null
  manager.disposeAll()
  replaceGlobalSessionStatusById(new Map())
  resetWorkspaceDirectories()
  switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime })
  useSessionUIStore.setState(originalUI)
  useConfigStore.setState(originalConfig)
  useGlobalSessionsStore.setState(originalGlobal)
  useInputStore.setState(originalInput)
})

describe("stopCurrentOperation prompt take-back", () => {
  test("a stop before any answer reverts the unanswered prompt and restores its text and files into the composer", async () => {
    const promptMessage = nativeMessage("session-a", "prompt-1", 1)
    promptMessage.parts = [
      { type: "text", partId: "part-text", content: "fix the typo in the readme" },
      {
        type: "text", partId: "part-context", content: "comment context body",
        metadata: { ohpichamberContext: { kind: "file-quote", fileLabel: "src/app.ts", startLine: 4, endLine: 6, quote: "const a = 1", text: "what does this do" } },
      },
      { type: "attachment", partId: "part-file", attachmentId: "attachment-a", name: "notes.txt", mediaType: "text/plain", size: 4, uri: "attachment://attachment-a" },
    ]
    const live = runningSnapshot([promptMessage])
    const store = seed()
    store.setState({
      snapshot: { "session-a": live },
      message: { "session-a": [promptMessage] },
      session_status: { "session-a": "running" },
    })

    const settled = nativeSnapshot("session-a", [promptMessage])
    let currentSnapshot = live
    const abort = spyOn(canonicalClient, "abortSession").mockImplementation(async () => {
      store.setState({ session_status: { "session-a": "idle" } })
      currentSnapshot = settled
      return { run: { ...run, status: "cancelled", finishedAt: 2 } }
    })
    spyOn(canonicalClient, "getSnapshot").mockImplementation(async () => currentSnapshot)
    const select = spyOn(canonicalClient, "selectSessionBranch").mockImplementation(async (_id, request) => {
      const branch = { ...currentSnapshot.branch, branchVersion: String(BigInt(request.branchVersion) + 1n), revert: { messageId: "prompt-1" } }
      currentSnapshot = { ...currentSnapshot, branch }
      return {
        sessionId: "session-a", branch,
        draft: {
          text: "fix the typo in the readme",
          attachments: [{ attachmentId: "attachment-a", name: "notes.txt", mediaType: "text/plain", size: 4, uri: "attachment://attachment-a" }],
        },
      }
    })

    await stopCurrentOperation("session-a")
    // The settle wait resolves through the store subscription the abort mock
    // trips synchronously; flush the promise chain behind refetch and revert.
    await flushMicrotasks()

    expect(abort).toHaveBeenCalledWith("session-a", run.runId)
    expect(select).toHaveBeenCalled()
    expect(select.mock.calls[0]?.[1]).toMatchObject({ action: "revert", messageId: "prompt-1" })
    const restore = useInputStore.getState().pendingComposerRestore
    expect(restore?.text).toBe("fix the typo in the readme")
    expect(restore?.files).toEqual([{ url: "attachment://attachment-a", mimeType: "text/plain", filename: "notes.txt", size: 4 }])
    expect(restore?.target).toMatchObject({ directory, sessionId: "session-a" })
    const drafts = useInlineCommentDraftStore.getState().getDrafts({ directory, sessionKey: "session-a" })
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({ source: "file-quote", fileLabel: "src/app.ts", startLine: 4, endLine: 6, code: "const a = 1", text: "what does this do" })
  })

  test("a quiet take-back removes the optimistic echo of the reverted prompt exactly once", async () => {
    // A first-message send in a fresh session: the canonical user message
    // never reaches the client before the take-back, so the visible bubble is
    // the client-owned optimistic echo keyed by the send's correlation id.
    const promptMessage = nativeMessage("session-a", "prompt-1", 1)
    const live = runningSnapshot([promptMessage])
    const store = seed()

    const correlationId = "echo-correlation-1"
    const echoMessage = {
      messageId: correlationId,
      sessionId: "session-a",
      turnId: "turn-echo",
      role: "user" as const,
      createdAt: 5,
      parts: [{ type: "text" as const, partId: "part-echo", content: "fix the typo in the readme" }],
    }
    const loader = new SessionMessageLoader(manager, {
      runtimeKey: getRuntimeKey(),
      client: nativeClient(),
    })
    setImperativeSessionMessageLoader(loader)
    testDeps.optimisticAdd = (input) => loader.optimisticAdd({ ...input, directory: input.directory || directory })
    testDeps.optimisticRemove = (input) => loader.optimisticRemove({ ...input, directory: input.directory || directory })
    testDeps.optimisticConfirm = (input) => loader.optimisticConfirm({ ...input, directory: input.directory || directory })
    store.setState({
      snapshot: { "session-a": live },
      message: { "session-a": [echoMessage] },
      session_status: { "session-a": "running" },
    })
    loader.optimisticAdd({ sessionId: "session-a", directory, message: echoMessage })
    expect(store.getState().message["session-a"]?.map((message) => message.messageId)).toEqual([correlationId])

    const settled = nativeSnapshot("session-a", [promptMessage])
    let currentSnapshot = live
    spyOn(canonicalClient, "abortSession").mockImplementation(async () => {
      store.setState({ session_status: { "session-a": "idle" } })
      currentSnapshot = settled
      return { run: { ...run, status: "cancelled", finishedAt: 2 } }
    })
    spyOn(canonicalClient, "getSnapshot").mockImplementation(async () => currentSnapshot)
    spyOn(canonicalClient, "selectSessionBranch").mockImplementation(async (_id, request) => {
      const branch = { ...currentSnapshot.branch, branchVersion: String(BigInt(request.branchVersion) + 1n), revert: { messageId: "prompt-1" } }
      // The revert removes the canonical prompt server-side: the post-revert
      // transcript is empty.
      currentSnapshot = { ...nativeSnapshot("session-a", []), branch }
      return {
        sessionId: "session-a", branch,
        draft: { text: "fix the typo in the readme", attachments: [] },
      }
    })

    await stopCurrentOperation("session-a")
    await flushMicrotasks()

    expect(store.getState().message["session-a"] ?? []).toEqual([])
  })

  test("a stop after the answer started keeps the transcript: no revert, no composer restore", async () => {
    const promptMessage = nativeMessage("session-a", "prompt-1", 1)
    const answer = nativeMessage("session-a", "answer-1", 2, "assistant")
    answer.parts = [{ type: "text", partId: "part-answer", content: "Working on it" }]
    const live = runningSnapshot([promptMessage, answer])
    const store = seed()
    store.setState({
      snapshot: { "session-a": live },
      message: { "session-a": [promptMessage, answer] },
      session_status: { "session-a": "running" },
    })
    spyOn(canonicalClient, "getSnapshot").mockResolvedValue(live)
    spyOn(canonicalClient, "abortSession").mockResolvedValue({ run: { ...run, status: "cancelled", finishedAt: 2 } })
    const select = spyOn(canonicalClient, "selectSessionBranch")

    await stopCurrentOperation("session-a")
    await flushMicrotasks(10)

    expect(select).not.toHaveBeenCalled()
    expect(useInputStore.getState().pendingComposerRestore).toBeNull()
  })

  test("reasoning alone does not answer the prompt, so it stays take-back eligible", () => {
    const promptMessage = nativeMessage("session-a", "prompt-1", 1)
    const thinking = nativeMessage("session-a", "answer-1", 2, "assistant")
    thinking.parts = [{ type: "reasoning", partId: "part-thinking", content: "planning" }]
    expect(selectUnansweredPrompt([promptMessage, thinking])?.messageId).toBe("prompt-1")
  })

  test("a composer that already holds an attachment in its draft slot blocks the take-back but not the interrupt", async () => {
    const promptMessage = nativeMessage("session-a", "prompt-1", 1)
    const live = runningSnapshot([promptMessage])
    const store = seed()
    store.setState({
      snapshot: { "session-a": live },
      message: { "session-a": [promptMessage] },
      session_status: { "session-a": "running" },
    })
    // The composer files live in the slot keyed by the chat draft identity.
    const identityKey = JSON.stringify([getRuntimeKey(), directory, "session-a"])
    useInputStore.setState({
      attachmentDraftKey: identityKey,
      attachedFiles: [{
        id: "file-new", file: new File([""], "new.png"), dataUrl: "data:image/png;base64,AA==",
        mimeType: "image/png", filename: "new.png", size: 1, source: "local",
      }],
    })
    spyOn(canonicalClient, "getSnapshot").mockResolvedValue(live)
    const abort = spyOn(canonicalClient, "abortSession").mockResolvedValue({ run: { ...run, status: "cancelled", finishedAt: 2 } })
    const select = spyOn(canonicalClient, "selectSessionBranch")

    await stopCurrentOperation("session-a")
    await flushMicrotasks(10)

    expect(abort).toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
    expect(useInputStore.getState().pendingComposerRestore).toBeNull()
  })
})
