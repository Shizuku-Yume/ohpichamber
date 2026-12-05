import { afterEach, beforeEach, spyOn } from 'bun:test';
import type { Mock } from 'bun:test';
import type { Run, RunCreateRequest, Session } from '@ohpichamber/agent-contract';
import { canonicalClient } from '@/api/canonicalClient';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { ensureChatsRootDirectory } from '@/lib/chatDirectories';
import { hostFilesystem } from '@/lib/host-filesystem';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useSkillsStore } from '@/stores/useSkillsStore';
import { useCommandsStore } from '@/stores/useCommandsStore';
import { useSessionGoalArmStore } from '@/stores/useSessionGoalArmStore';
import { useConfigStore } from '@/stores/useConfigStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { resetWorkspaceDirectories } from '@/stores/globalSessions';
import { ChildStoreManager } from './child-store';
import type { SyncActionDeps } from './sync-runtime-registry';
import { createSyncActionDeps, installSyncActionDepsForTests } from './sync-runtime-registry';
import { useSessionWorktreeStore } from './session-worktree-store';
import { useSessionUIStore } from './session-ui-store';
import { resetSendReconciliationForTests, setSendReconciliationTestClock } from './send-reconciliation';
import { nativeSnapshot } from './session-message-loader-test-fixtures';

const originalRuntime = getRuntimeKey();
const originalBase = getRuntimeApiBaseUrl();
const originalFetch = globalThis.fetch;
const originalConfig = useConfigStore.getState();
const originalSkills = useSkillsStore.getState();
const originalCommands = useCommandsStore.getState();
const originalProjects = useProjectsStore.getState();
const originalDirectory = useDirectoryStore.getState();
type MockableFunction<Args extends never[], Result> = (...args: Args) => Result;
type MockedMethod<T> = Extract<T, MockableFunction<never[], unknown>>;
type MockOf<T> = Mock<MockedMethod<T>>;

export type ExpandRequest = { workspaceId: string; method: string; body: { text: string } };
export type RunCall = { sessionId: string; request: RunCreateRequest; commandId?: string };
export type RunAck = { run: Run };

export type Harness = {
  readonly manager: ChildStoreManager;
  readonly testDeps: SyncActionDeps;
  readonly restorers: Array<() => void>;
  readonly resolvedDirectories: string[];
  readonly runCalls: RunCall[];
  hostSession(sessionId: string, workspaceId?: string): Session;
  runAck(sessionId: string): RunAck;
  stub<T extends object, K extends keyof T>(owner: T, method: K, implementation: T[K]): MockOf<T[K]>;
  seedCanonicalSession(): void;
  fakeFileResources(handlers?: {
    expand?: (input: { workspaceId: string; body: { text: string } }) => Response | Promise<Response>;
    fallback?: (request: Request) => Response | Promise<Response>;
  }): ExpandRequest[];
};

export function installHarness(): Harness {
  let manager!: ChildStoreManager;
  let testDeps!: SyncActionDeps;
  let releaseActionDeps: (() => void) | null = null;
  const restorers: Array<() => void> = [];
  let resolvedDirectories: string[] = [];
  let runCalls: RunCall[] = [];

  const hostSession = (sessionId: string, workspaceId = 'workspace-a'): Session => ({
    ...nativeSnapshot(sessionId, []).session,
    workspaceId,
    metadata: null,
    metadataRevision: '0',
    archiveRevision: '0',
  });

  const runAck = (sessionId: string): RunAck => ({
    run: { runId: 'run-a', sessionId, status: 'running', origin: 'host', createdAt: 1 },
  });

  const stub = <T extends object, K extends keyof T>(owner: T, method: K, implementation: T[K]): MockOf<T[K]> => {
    // SAFETY: mockImplementation is contravariant in the method's own function type; the implementation is already typed as T[K].
    const spy = spyOn(owner, method).mockImplementation(implementation as never);
    restorers.push(() => spy.mockRestore());
    return spy;
  };

  const seedCanonicalSession = () => {
    manager.ensureChild('/repo', { bootstrap: false });
    manager.children.get('/repo')!.setState({ session: [hostSession('session-a')] });
  };

  const fakeFileResources: Harness['fakeFileResources'] = ({ expand, fallback } = {}) => {
    const requests: ExpandRequest[] = [];
    const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      const match = /^\/api\/agent\/v1\/workspaces\/([^/]+)\/commands\/expand-text$/.exec(path);
      if (!match) {
        if (path.startsWith('/api/agent/')) throw new Error(`Unexpected canonical request ${request.method} ${path}`);
        return fallback ? fallback(request) : Response.json({ text: '', signature: '' });
      }
      const workspaceId = decodeURIComponent(match[1]);
      const body: { text: string } = await request.json();
      requests.push({ workspaceId, method: request.method, body });
      return expand ? expand({ workspaceId, body }) : Response.json({ kind: 'text', content: body.text });
    };
    globalThis.fetch = fakeFetch;
    return requests;
  };

  let runtimeNumber = 0;

  beforeEach(async () => {
    switchRuntimeEndpoint({ apiBaseUrl: 'https://ui-native.test', runtimeKey: `ui-native-${++runtimeNumber}` });
    setSendReconciliationTestClock((() => {
      let virtualNow = 0;
      return {
        pollDelays: [1, 2, 4],
        steadyDelay: 5,
        retentionMs: 60_000,
        sleep: async (ms: number) => { virtualNow += ms; },
        now: () => virtualNow,
      };
    })());
    stub(hostFilesystem, 'getFilesystemHomeInfo', async () => ({
      home: '/Users/tester',
      chatsRoot: '/Users/tester/.config/ohpichamber/chats',
      canonicalChatsRoot: '/Users/tester/.config/ohpichamber/chats',
      canonicalLegacyChatsRoot: '/Users/tester/.config/opencode/chats',
    }));
    await ensureChatsRootDirectory();
    manager = new ChildStoreManager();
    testDeps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores: manager, messageLoader: null, getDirectory: () => '/repo' });
    testDeps.defaultDirectory = '/repo';
    releaseActionDeps = installSyncActionDepsForTests(testDeps);
    resetWorkspaceDirectories();
    useGlobalSessionsStore.getState().resetForRuntimeSwitch();
    useSessionWorktreeStore.setState({ attachments: new Map(), availableWorktreesByProject: new Map(), availableWorktrees: [], worktreeMetadata: new Map() });
    useSessionGoalArmStore.getState().setArmed(false, null);
    useSkillsStore.setState({ skills: [], skillsByDirectory: {} });
    useCommandsStore.setState({ commands: [], commandsByDirectory: {} });
    useProjectsStore.setState({ projects: [], activeProjectId: null });
    useConfigStore.setState({
      isConnected: true, hasEverConnected: true, activateDirectory: async () => { },
      currentProviderId: 'provider-a', currentModelId: 'model-a', currentAgentName: 'build',
      currentVariant: undefined, currentVariantSelection: { override: undefined, inherited: undefined },
    });
    useDirectoryStore.setState({ currentDirectory: '/repo', homeDirectory: '/Users/tester', isHomeReady: true });
    useSessionUIStore.setState({
      currentSessionId: 'session-a', currentSessionDirectory: '/repo', materializedDraftSessionId: null,
      newSessionDraft: { draftId: 1, open: false, directoryOverride: null, parentID: null, target: 'chat' },
      abortPromptSessionId: null, abortPromptExpiresAt: null, sessionAbortFlags: new Map(), error: null,
    });
    resolvedDirectories = [];
    runCalls = [];
    fakeFileResources();
    stub(hostFilesystem, 'getDirectoryAvailability', async () => 'available');
    stub(canonicalClient, 'resolveWorkspace', async (directory) => {
      resolvedDirectories.push(directory);
      return { workspaceId: `workspace-${resolvedDirectories.length}`, projectId: 'project-a', name: 'Workspace' };
    });
    stub(canonicalClient, 'createRun', async (sessionId, request, commandId) => {
      runCalls.push({ sessionId, request, commandId });
      return runAck(sessionId);
    });
    stub(canonicalClient, 'getSkillsCatalog', async (scope) => ({
      runtimeStatus: 'ready', persistedSources: { workspace: '1', agent: '1' }, appliedSources: { workspace: '1', agent: '1' },
      catalogRevision: '1', worker: { rootSessionId: scope.rootSessionId, workspaceId: scope.workspaceId, workerGeneration: 'worker-a' },
      agentDirectoryId: 'agent-dir', skills: [{ skillId: 'skill-review', name: 'review', description: '', scope: 'workspace' }],
    }));
    stub(canonicalClient, 'expandSkill', async (scope, input) => ({
      worker: { rootSessionId: scope.rootSessionId, workspaceId: scope.workspaceId, workerGeneration: input.workerGeneration },
      skillId: input.skillId, catalogRevision: input.catalogRevision, message: `Expanded ${input.skillId} ${input.arguments}`.trim(),
    }));
  });

  afterEach(() => {
    resetSendReconciliationForTests();
    manager.disposeAll();
    testDeps.optimisticAdd = null;
    testDeps.optimisticRemove = null;
    testDeps.optimisticConfirm = null;
    releaseActionDeps?.();
    releaseActionDeps = null;
    for (const restore of restorers.splice(0).reverse()) restore();
    globalThis.fetch = originalFetch;
    useSkillsStore.setState(originalSkills);
    useCommandsStore.setState(originalCommands);
    useSessionGoalArmStore.getState().setArmed(false, null);
    useGlobalSessionsStore.getState().resetForRuntimeSwitch();
    resetWorkspaceDirectories();
    useConfigStore.setState(originalConfig);
    useProjectsStore.setState(originalProjects);
    useDirectoryStore.setState(originalDirectory);
    switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime });
  });

  return {
    get manager() { return manager; },
    get testDeps() { return testDeps; },
    get restorers() { return restorers; },
    get resolvedDirectories() { return resolvedDirectories; },
    get runCalls() { return runCalls; },
    hostSession,
    runAck,
    stub,
    seedCanonicalSession,
    fakeFileResources,
  };
}
