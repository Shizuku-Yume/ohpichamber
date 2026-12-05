import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { Session } from "@ohpichamber/agent-contract"
import { canonicalClient } from "@/api/canonicalClient"
import { hostFilesystem } from '@/lib/host-filesystem'
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import * as gitApi from "@/lib/gitApi"
import * as ohpichamberConfig from "@/lib/ohpichamberConfig"
import { clearIntegrateCheckouts, publishIntegrateCheckouts } from "@/lib/worktrees/integrateCheckouts"
import { resetWorkspaceDirectories } from "@/stores/globalSessions"
import { useConfigStore } from "@/stores/useConfigStore"
import { useDirectoryStore } from "@/stores/useDirectoryStore"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { useProjectsStore } from "@/stores/useProjectsStore"
import { useCommandsStore } from "@/stores/useCommandsStore"
import { useSkillsStore } from "@/stores/useSkillsStore"
import { usePermissionStore } from "@/stores/permissionStore"
import { useSessionGoalArmStore } from "@/stores/useSessionGoalArmStore"
import { getDeferredSafeStorage } from "@/stores/utils/safeStorage"
import { ChildStoreManager } from "../child-store"
import { createSyncActionDeps, installSyncActionDepsForTests } from "../sync-runtime-registry"
import { setImperativeSessionMessageLoader } from "../session-message-loader"
import { subscribeSessionAdmission } from "../session-admission"
import { nativeSnapshot } from "../session-message-loader-test-fixtures"
import { useSessionUIStore } from "../session-ui-store"
import { materializeOpenDraftSession } from "../draft-materialize"
import { useSelectionStore } from "../selection-store"
import { useSessionWorktreeStore } from "../session-worktree-store"

const originalRuntime = getRuntimeKey()
const originalBase = getRuntimeApiBaseUrl()
const originalUI = useSessionUIStore.getState()
const originalConfig = useConfigStore.getState()
const originalDirectory = useDirectoryStore.getState()
const originalGlobal = useGlobalSessionsStore.getState()
const originalProjects = useProjectsStore.getState()
const originalCommands = useCommandsStore.getState()
const originalSkills = useSkillsStore.getState()
const originalPermission = usePermissionStore.getState()
const originalGoal = useSessionGoalArmStore.getState()
const originalSelection = useSelectionStore.getState()
const originalWorktrees = useSessionWorktreeStore.getState()
const storage = getDeferredSafeStorage()
const draftTargetKey = "oc.chatInput.lastDraftTarget"
const originalDraftTarget = storage.getItem(draftTargetKey)
type CreateRequest = Parameters<typeof canonicalClient.createSession>[0]
const createSessionCalls: Array<CreateRequest & { directory: string | null }> = []
const resolveWorkspaceCalls: string[] = []
let manager: ChildStoreManager
let releaseActionDeps: (() => void) | null = null
let runtimeNumber = 0
const nativeSession = (sessionId: string, workspaceId = "workspace-draft-start"): Session => ({
  ...nativeSnapshot(sessionId, []).session,
  projectId: "project-1",
  workspaceId,
  metadata: null,
  metadataRevision: "0",
  archiveRevision: "0",
})

beforeEach(async () => {
  switchRuntimeEndpoint({ apiBaseUrl: "https://draft-start.test", runtimeKey: `draft-start-${++runtimeNumber}` })
  storage.removeItem(draftTargetKey)
  createSessionCalls.length = 0
  resolveWorkspaceCalls.length = 0
  resetWorkspaceDirectories()
  clearIntegrateCheckouts()
  useGlobalSessionsStore.getState().resetForRuntimeSwitch()
  useProjectsStore.setState({ projects: [], activeProjectId: null })
  useCommandsStore.setState({ commands: [], commandsByDirectory: {} })
  useSkillsStore.setState({ skills: [], skillsByDirectory: {} })
  usePermissionStore.getState().reset()
  useSessionGoalArmStore.getState().setArmed(false, null)
  useSessionWorktreeStore.setState({ attachments: new Map() })
  useSelectionStore.setState({
    sessionModelSelections: new Map(), sessionAgentSelections: new Map(),
    sessionFollowedAgents: new Map(), sessionFollowedModels: new Map(),
    sessionAgentModelSelections: new Map(), agentModelVariantSelections: new Map(), lastUsedProvider: null,
  })
  useConfigStore.setState({
    currentAgentName: "agent-default", currentProviderId: "provider", currentModelId: "model",
    currentVariantSelection: { override: undefined, inherited: "high" },
    selectionSource: "auto", agentSelectionSource: "auto",
    isConnected: true, hasEverConnected: true,
  })
  useDirectoryStore.setState({ currentDirectory: "", directoryHistory: [], historyIndex: -1, homeDirectory: "/home/test", isHomeReady: true })
  useSessionUIStore.setState({
    currentSessionId: null, currentSessionDirectory: null, materializedDraftSessionId: null,
    newSessionDraft: { draftId: 0, open: false, directoryOverride: null, parentID: null, target: "chat" },
    error: null,
  })
  useSessionWorktreeStore.setState({
    availableWorktreesByProject: new Map(), availableWorktrees: [], worktreeMetadata: new Map(),
  })
  manager = new ChildStoreManager()
  const deps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores: manager, messageLoader: null, getDirectory: () => useDirectoryStore.getState().currentDirectory })
  deps.defaultDirectory = "/repo"
  releaseActionDeps = installSyncActionDepsForTests(deps)
  setImperativeSessionMessageLoader(null)
  spyOn(useConfigStore.getState(), "activateDirectory").mockImplementation(async () => undefined)
  spyOn(useConfigStore.getState(), "applyDefaultModelAgentSelection").mockImplementation(() => undefined)
  spyOn(hostFilesystem, "getFilesystemHomeInfo").mockResolvedValue({ home: "/home/test" })
  spyOn(hostFilesystem, "createDirectory").mockImplementation(async path => ({ success: true, path }))
  spyOn(hostFilesystem, "getDirectoryAvailability").mockResolvedValue("available")
  spyOn(hostFilesystem, "getDirectory").mockReturnValue(undefined)
  spyOn(hostFilesystem, "setDirectory").mockImplementation(() => undefined)
  spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (String(input).includes("/auth/url-token")) return Response.json({ token: "issue-token", expiresAt: 999 })
    if (String(input).includes("/api/permission-auto-accept/sessions/") && init?.method === "PUT") {
      return Response.json({ sessions: { ses_draft_start: true }, modes: { ses_draft_start: "auto" }, revision: 1 })
    }
    throw new Error(`Unexpected network request: ${String(input)}`)
  })
  spyOn(canonicalClient, "resolveWorkspace").mockImplementation(async directory => {
    resolveWorkspaceCalls.push(directory)
    return { workspaceId: "workspace-draft-start", projectId: "project-1", name: "Workspace", displayPath: "." }
  })
  spyOn(canonicalClient, "createSession").mockImplementation(async request => {
    createSessionCalls.push({ ...request, directory: resolveWorkspaceCalls.at(-1) ?? null })
    return { session: nativeSession("ses_draft_start", request.workspaceId) }
  })
  spyOn(ohpichamberConfig, "getWorktreeSetupWaitEnabled").mockResolvedValue(false)
})

afterEach(() => {
  releaseActionDeps?.()
  releaseActionDeps = null
  setImperativeSessionMessageLoader(null)
  manager.disposeAll()
  mock.restore()
  resetWorkspaceDirectories()
  clearIntegrateCheckouts()
  useSessionUIStore.setState(originalUI)
  useConfigStore.setState(originalConfig)
  useDirectoryStore.setState(originalDirectory)
  useGlobalSessionsStore.setState(originalGlobal)
  useProjectsStore.setState(originalProjects)
  useCommandsStore.setState(originalCommands)
  useSkillsStore.setState(originalSkills)
  usePermissionStore.setState(originalPermission)
  useSessionGoalArmStore.setState(originalGoal)
  useSelectionStore.setState(originalSelection)
  useSessionWorktreeStore.setState(originalWorktrees)
  if (originalDraftTarget === null) storage.removeItem(draftTargetKey)
  else storage.setItem(draftTargetKey, originalDraftTarget)
  switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime })
})

describe("draft start directory resolution", () => {
  test("a draft aimed at an integrate checkout root starts inside the project folder of that checkout", async () => {
    // The project occupies a folder inside its repository; a checkout root
    // draft must land in that same folder inside the checkout.
    spyOn(gitApi, "resolveGitRepositoryPrefix").mockResolvedValue("sub/project")
    spyOn(gitApi, "validateWorktreeDirectory").mockResolvedValue({ valid: true, insideWorktreeRoot: true, resolvedWorktreeRoot: "/checkouts/feature-x", resolvedCwd: "/checkouts/feature-x/sub/project" })
    useProjectsStore.setState({
      projects: [{ id: "project-1", path: "/repo/sub/project" }],
      activeProjectId: "project-1",
    })
    publishIntegrateCheckouts("/repo/sub/project", "/repo", ["/checkouts/feature-x"])
    useSessionUIStore.getState().openNewSessionDraft({
      target: "project",
      selectedProjectId: "project-1",
      directoryOverride: "/checkouts/feature-x",
    })
    expect(useSessionUIStore.getState().newSessionDraft.directoryOverride).toBe("/checkouts/feature-x")

    const stopAdmission = subscribeSessionAdmission()
    try {
      const created = await materializeOpenDraftSession({ providerId: "provider", modelId: "model" })
      expect(created?.sessionId).toBe("ses_draft_start")
      expect(createSessionCalls).toHaveLength(1)
      expect(resolveWorkspaceCalls.at(-1)).toBe("/checkouts/feature-x/sub/project")
    } finally {
      stopAdmission()
    }
  })

  test("a draft aimed at a plain project directory passes through unchanged", async () => {
    const prefixSpy = spyOn(gitApi, "resolveGitRepositoryPrefix").mockResolvedValue("")
    useProjectsStore.setState({
      projects: [{ id: "project-1", path: "/repo" }],
      activeProjectId: "project-1",
    })
    useSessionUIStore.getState().openNewSessionDraft({
      target: "project",
      selectedProjectId: "project-1",
      directoryOverride: "/repo",
    })

    const stopAdmission = subscribeSessionAdmission()
    try {
      const created = await materializeOpenDraftSession({ providerId: "provider", modelId: "model" })
      expect(created?.sessionId).toBe("ses_draft_start")
      expect(resolveWorkspaceCalls.at(-1)).toBe("/repo")
      expect(prefixSpy).not.toHaveBeenCalled()
    } finally {
      stopAdmission()
    }
  })

  test("a draft aimed inside a worktree but not at its root passes through unchanged", async () => {
    const prefixSpy = spyOn(gitApi, "resolveGitRepositoryPrefix").mockResolvedValue("sub/project")
    useProjectsStore.setState({
      projects: [{ id: "project-1", path: "/repo/sub/project" }],
      activeProjectId: "project-1",
    })
    publishIntegrateCheckouts("/repo/sub/project", "/repo", ["/checkouts/feature-x"])
    useSessionUIStore.getState().openNewSessionDraft({
      target: "project",
      selectedProjectId: "project-1",
      directoryOverride: "/checkouts/feature-x/sub/project/deep",
    })

    const stopAdmission = subscribeSessionAdmission()
    try {
      const created = await materializeOpenDraftSession({ providerId: "provider", modelId: "model" })
      expect(created?.sessionId).toBe("ses_draft_start")
      expect(resolveWorkspaceCalls.at(-1)).toBe("/checkouts/feature-x/sub/project/deep")
      expect(prefixSpy).not.toHaveBeenCalled()
    } finally {
      stopAdmission()
    }
  })
})
