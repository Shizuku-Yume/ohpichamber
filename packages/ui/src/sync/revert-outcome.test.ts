import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { toast } from "sonner"
import type { Message, Session } from "@ohpichamber/agent-contract"
import { canonicalClient } from "@/api/canonicalClient"
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from "@/stores/globalSessions"
import { useConfigStore } from "@/stores/useConfigStore"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { ChildStoreManager } from "./child-store"
import { revertAndReportFiles } from "./revert-outcome"
import { handleSlashUndo, handleSlashRedo } from "./session-lifecycle"
import { setImperativeSessionMessageLoader } from "./session-message-loader"
import { nativeMessage, nativeSnapshot } from "./session-message-loader-test-fixtures"
import { useSessionUIStore } from "./session-ui-store"
import { createSyncActionDeps, installSyncActionDepsForTests } from "./sync-runtime-registry"

const originalRuntime = getRuntimeKey()
const originalBase = getRuntimeApiBaseUrl()
const originalUI = useSessionUIStore.getState()
const originalConfig = useConfigStore.getState()
const originalGlobal = useGlobalSessionsStore.getState()
const directory = "/native/revert-outcome"
let manager: ChildStoreManager
let releaseActionDeps: (() => void) | null

function session(sessionId = "session-a"): Session {
  return { ...nativeSnapshot(sessionId, []).session, title: "Revert test", metadata: {}, metadataRevision: "1", archiveRevision: "0" }
}

function seedMessages(messages: Message[]) {
  const rec = session()
  registerWorkspaceDirectory(rec.workspaceId, directory)
  const store = manager.ensureChild(directory, { bootstrap: false })
  const snapshot = nativeSnapshot("session-a", messages)
  store.setState({ session: [rec], snapshot: { "session-a": snapshot }, message: { "session-a": messages } })
  useGlobalSessionsStore.getState().upsertSessions([rec])
  return { store, snapshot }
}

beforeEach(() => {
  switchRuntimeEndpoint({ apiBaseUrl: "https://revert.test", runtimeKey: "revert" })
  resetWorkspaceDirectories()
  useGlobalSessionsStore.getState().applySnapshot([], [])
  useGlobalSessionsStore.setState({ hasLoaded: true })
  useConfigStore.setState({ isConnected: true, hasEverConnected: true })
  manager = new ChildStoreManager()
  const deps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores: manager, messageLoader: null, getDirectory: () => directory })
  deps.defaultDirectory = directory
  releaseActionDeps = installSyncActionDepsForTests(deps)
  setImperativeSessionMessageLoader(null)
})

afterEach(() => {
  setImperativeSessionMessageLoader(null)
  releaseActionDeps?.()
  releaseActionDeps = null
  manager.disposeAll()
  mock.restore()
  resetWorkspaceDirectories()
  switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime })
  useSessionUIStore.setState(originalUI)
  useConfigStore.setState(originalConfig)
  useGlobalSessionsStore.setState(originalGlobal)
})

describe("revertAndReportFiles", () => {
  test("warns that files on disk were not modified when reverting a turn", async () => {
    const first = nativeMessage("session-a", "msg-1", 1)
    let current = seedMessages([first]).snapshot
    spyOn(canonicalClient, "getSnapshot").mockImplementation(async () => current)
    spyOn(canonicalClient, "selectSessionBranch").mockImplementation(async (_id, request) => {
      current = nativeSnapshot("session-a", [])
      current.branch = {
        ...current.branch,
        branchVersion: String(BigInt(request.branchVersion) + 1n),
        revert: request.action === "revert" ? { messageId: request.messageId } : undefined,
      }
      return { sessionId: "session-a", branch: current.branch, draft: null }
    })
    const warn = spyOn(toast, "warning").mockImplementation(() => "toast-warn")

    const outcome = await revertAndReportFiles("session-a", "msg-1")

    expect(outcome).toEqual({ filesUnchanged: true })
    expect(warn).toHaveBeenCalledWith("Chat reverted. Files weren't changed.")
  })

  test("handleSlashUndo shows the files-unchanged warning instead of chat.revert.toast.undo while handleSlashRedo keeps its toast", async () => {
    const first: Message = {
      ...nativeMessage("session-a", "msg-1", 1),
      role: "user",
      parts: [{ type: "text", partId: "prt-1", content: "edit foo.txt" }],
    }
    let current = seedMessages([first]).snapshot
    spyOn(canonicalClient, "getSnapshot").mockImplementation(async () => current)
    spyOn(canonicalClient, "selectSessionBranch").mockImplementation(async (_id, request) => {
      current = nativeSnapshot("session-a", request.action === "restore" ? [first] : [])
      current.branch = {
        ...current.branch,
        branchVersion: String(BigInt(request.branchVersion) + 1n),
        revert: request.action === "revert" ? { messageId: request.messageId } : undefined,
      }
      return { sessionId: "session-a", branch: current.branch, draft: null }
    })
    const warn = spyOn(toast, "warning").mockImplementation(() => "toast-warn")
    const success = spyOn(toast, "success").mockImplementation(() => "toast-ok")

    await handleSlashUndo("session-a")
    expect(warn).toHaveBeenCalledWith("Chat reverted. Files weren't changed.")
    expect(success).not.toHaveBeenCalled()

    await handleSlashRedo("session-a")
    expect(success).toHaveBeenCalledWith("Redone")
  })

  test("does not emit a warning toast if the runtime switches while reverting", async () => {
    const first = nativeMessage("session-a", "msg-1", 1)
    let current = seedMessages([first]).snapshot
    let calls = 0
    spyOn(canonicalClient, "getSnapshot").mockImplementation(async () => {
      calls += 1
      if (calls === 3) {
        switchRuntimeEndpoint({ apiBaseUrl: "https://revert-next.test", runtimeKey: "revert-next" })
      }
      return current
    })
    spyOn(canonicalClient, "selectSessionBranch").mockImplementation(async (_id, request) => {
      current = nativeSnapshot("session-a", [])
      current.branch = {
        ...current.branch,
        branchVersion: String(BigInt(request.branchVersion) + 1n),
        revert: request.action === "revert" ? { messageId: request.messageId } : undefined,
      }
      return { sessionId: "session-a", branch: current.branch, draft: null }
    })
    const warn = spyOn(toast, "warning").mockImplementation(() => "toast-warn")

    await expect(revertAndReportFiles("session-a", "msg-1")).rejects.toThrow("runtime changed")
    expect(warn).not.toHaveBeenCalled()
  })
})
