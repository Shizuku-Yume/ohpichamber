import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { Window } from 'happy-dom';
import { registerWorkspaceDirectory } from '@/stores/globalSessions';
import type { TodoSendExecution } from '../todoSendExecution';

// The real stores load during this file and read browser globals at module scope.
const dom = new Window();
const descriptors = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
  window: dom,
  document: dom.document,
  HTMLElement: dom.HTMLElement,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

type DirectoryDefaults = { agentName?: string; providerId: string; modelId: string; variant?: string | null };

const projectRef = { id: 'project-1', path: '/repo' };
const worktreeDirectory = '/repo/.oc/worktrees/quiet-otter/app';

let directoryDefaults: Record<string, DirectoryDefaults | null> = {};
const resolvedDirectories: string[] = [];
const sends: Array<{ providerID: string; modelID: string; agent?: string; variant?: string | null }> = [];
const savedSelections: string[] = [];
const createdSessions: string[] = [];

const session = (sessionId: string, directory: string) => {
  const workspaceId = `workspace:${directory}`;
  registerWorkspaceDirectory(workspaceId, directory);
  return {
    sessionId,
    projectId: 'project-1',
    workspaceId,
    displayPath: directory,
    rootSessionId: sessionId,
    createdAt: 1,
    updatedAt: 1,
    epoch: '1',
    headSequence: '0',
    runtimeStatus: 'idle' as const,
    activeRunId: null,
    mode: { kind: 'main' as const },
    metadata: null,
    metadataRevision: '0',
    archiveRevision: '0',
  };
};

mock.module('@/components/ui', () => ({ toast: { success: () => undefined, error: () => undefined } }));
mock.module('@/lib/git/branchNameGenerator', () => ({ generateBranchName: () => 'quiet-otter' }));
mock.module('@/lib/magicPrompts', () => ({
  loadMagicPrompts: async () => ({ render: (key: string) => key }),
}));
mock.module('@/lib/worktreeSessionCreator', () => ({
  createWorktreeSessionForNewBranch: async () => ({
    id: 'session-worktree', branch: 'quiet-otter', path: '/repo/.oc/worktrees/quiet-otter', directory: worktreeDirectory,
  }),
}));

const i18nModule = await import('@/lib/i18n');
spyOn(i18nModule, 'useI18n').mockImplementation((() => ({ t: (key: string) => key })) as typeof i18nModule.useI18n);

const { useConfigStore } = await import('@/stores/useConfigStore');
const { useUIStore } = await import('@/stores/useUIStore');
const { resetUIStore } = await import('@/stores/test-support/uiStore');
const { useInputStore } = await import('@/sync/input-store');
const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { useSelectionStore } = await import('@/sync/selection-store');
const draftMaterialize = await import('@/sync/draft-materialize');
const draftSubmit = await import('@/sync/draft-submit');

const originalConfigState = useConfigStore.getState();
const originalUIState = useUIStore.getState();
const originalInputState = useInputStore.getState();
const originalSessionUIState = useSessionUIStore.getState();
const originalSelectionState = useSelectionStore.getState();

useSessionUIStore.setState({ currentSessionId: 'session-elsewhere' });

spyOn(useConfigStore.getState(), 'resolveDirectoryDefaultSelection').mockImplementation(async (directory: string) => {
  resolvedDirectories.push(directory);
  const defaults = directoryDefaults[directory];
  if (!defaults) return null;
  return {
    agentName: defaults.agentName,
    providerId: defaults.providerId,
    modelId: defaults.modelId,
    variant: defaults.variant ?? undefined,
  };
});
spyOn(useSessionUIStore.getState(), 'initializeNewOhPiChamberSession').mockImplementation(() => undefined);
spyOn(useSessionUIStore.getState(), 'setCurrentSession').mockImplementation(() => undefined);
spyOn(useInputStore.getState(), 'setPendingInputText').mockImplementation(() => undefined);
spyOn(useUIStore.getState(), 'setSessionSwitcherOpen').mockImplementation(() => undefined);
spyOn(useSelectionStore.getState(), 'saveSessionModelSelection').mockImplementation((sessionId: string, providerId: string, modelId: string) => {
  savedSelections.push(`${sessionId} model ${providerId}/${modelId}`);
});
spyOn(useSelectionStore.getState(), 'saveSessionAgentSelection').mockImplementation((sessionId: string, agent: string) => {
  savedSelections.push(`${sessionId} agent ${agent}`);
});
spyOn(useSelectionStore.getState(), 'saveAgentModelForSession').mockImplementation(() => undefined);
spyOn(useSelectionStore.getState(), 'saveAgentModelVariantForSession').mockImplementation((sessionId: string, agent: string, providerId: string, modelId: string, variant: string | null | undefined) => {
  savedSelections.push(`${sessionId} variant ${agent} ${providerId}/${modelId} ${variant ?? '-'}`);
});
spyOn(draftMaterialize, 'createSessionWithDraftLifecycle').mockImplementation(async (_title?: string, directory?: string | null) => {
  createdSessions.push(directory ?? '');
  return session('session-plain', directory ?? '');
});
spyOn(draftSubmit, 'submitSessionMessage').mockImplementation(async (
  _content: string,
  providerID: string,
  modelID: string,
  agent?: string | null,
  _attachments?: readonly object[],
  _mention?: string,
  _parts?: readonly object[],
  variant?: string,
) => {
  sends.push({ providerID, modelID, agent: agent ?? undefined, variant });
});

const { createRoot } = await import('react-dom/client');
const { useProjectTodoSend } = await import('./useProjectTodoSend');

type Send = ReturnType<typeof useProjectTodoSend>;

const host = document.createElement('div');
document.body.append(host);
const root = createRoot(host);
let latest: Send | null = null;

function Probe() {
  latest = useProjectTodoSend({ projectRef, canCreateWorktree: true });
  return null;
}

const send = async (kind: 'worktree' | 'session', execution: TodoSendExecution) => {
  await act(async () => root.render(<Probe />));
  await act(async () => {
    if (kind === 'worktree') latest?.sendToNewWorktreeSession('todo-1', 'Fix the bug');
    else latest?.sendToNewSession('todo-1', 'Fix the bug');
  });
  await act(async () => { await latest?.confirmSend(execution); });
};

// What the dialog captured from the composer of another project.
const capturedElsewhere = (picked: TodoSendExecution['picked']): TodoSendExecution => ({
  providerID: 'other', modelID: 'stale-model', variant: 'low', agent: 'build', picked,
});

beforeEach(() => {
  directoryDefaults = {};
  resolvedDirectories.length = 0;
  sends.length = 0;
  savedSelections.length = 0;
  createdSessions.length = 0;
  resetUIStore();
  useUIStore.setState({ setSessionSwitcherOpen: () => undefined });
});

afterEach(() => {
  act(() => root.render(null));
});

afterAll(() => {
  act(() => root.unmount());
  useConfigStore.setState(originalConfigState, true);
  useUIStore.setState(originalUIState, true);
  useInputStore.setState(originalInputState, true);
  useSessionUIStore.setState(originalSessionUIState, true);
  useSelectionStore.setState(originalSelectionState, true);
  mock.restore();
  for (const [name, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

test('a new worktree session starts on the defaults of the directory it lands in', async () => {
  directoryDefaults[worktreeDirectory] = { agentName: 'plan', providerId: 'anthropic', modelId: 'claude', variant: 'high' };

  await send('worktree', capturedElsewhere({ model: false, variant: false, agent: false }));

  expect(resolvedDirectories).toEqual([worktreeDirectory]);
  expect(sends).toEqual([{ providerID: 'anthropic', modelID: 'claude', agent: 'plan', variant: 'high' }]);
  expect(savedSelections).toEqual([
    'session-worktree model anthropic/claude',
    'session-worktree agent plan',
    'session-worktree variant plan anthropic/claude high',
  ]);
});

test('a pick made in the dialog wins over the directory defaults', async () => {
  directoryDefaults[worktreeDirectory] = { agentName: 'plan', providerId: 'anthropic', modelId: 'claude', variant: 'high' };

  await send('worktree', capturedElsewhere({ model: true, variant: false, agent: false }));

  // The picked model keeps the effort the dialog chose for it; the agent follows the directory.
  expect(sends).toEqual([{ providerID: 'other', modelID: 'stale-model', agent: 'plan', variant: 'low' }]);
});

test('an agent the directory cannot name yet is left to OpenCode for that directory', async () => {
  directoryDefaults[worktreeDirectory] = { providerId: 'anthropic', modelId: 'claude' };

  await send('worktree', capturedElsewhere({ model: false, variant: false, agent: false }));

  expect(sends).toEqual([{ providerID: 'anthropic', modelID: 'claude', agent: undefined, variant: undefined }]);
  expect(savedSelections).toEqual(['session-worktree model anthropic/claude']);
});

test('a session in the project itself sends what the dialog shows', async () => {
  await send('session', capturedElsewhere({ model: false, variant: false, agent: false }));

  expect(resolvedDirectories).toEqual([]);
  expect(createdSessions).toEqual(['/repo']);
  expect(sends).toEqual([{ providerID: 'other', modelID: 'stale-model', agent: 'build', variant: 'low' }]);
});
