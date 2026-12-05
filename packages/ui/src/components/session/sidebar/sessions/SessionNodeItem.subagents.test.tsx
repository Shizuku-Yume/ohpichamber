import { canonicalSession } from '@/components/session/sidebar/test-utils/canonicalSession';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import { I18nProvider } from '@/lib/i18n';
import type { ApprovalRequest, CanonicalEvent } from '@ohpichamber/agent-contract';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSessionDisplayStore } from '@/stores/useSessionDisplayStore';
import { useSessionMultiSelectStore } from '@/stores/useSessionMultiSelectStore';
import { applyGlobalBlockingRequestEvents, resetGlobalBlockingRequests } from '@/sync/global-blocking-requests';
import { useSessionUIStore } from '@/sync/session-ui-store';
import type { ChildStoreManager } from '@/sync/child-store';
import { createSyncStores } from '@/sync/sync-stores';
import { createSyncActionDeps, installSyncActionDepsForTests } from '@/sync/sync-runtime-registry';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { SyncRuntimeContext, type SyncRuntime } from '@/sync/sync-runtime-context';
import { nativeClient } from '@/sync/session-message-loader-test-fixtures';
import { sessionExpansionKey } from '../sessionSidebarRowModel';
import type { SessionNode } from '../types';
import type { SessionNodeItemProps } from './SessionNodeItem';
import { SessionNodeItem } from './SessionNodeItem';
const approval = (approvalId: string, sessionId: string): ApprovalRequest => ({
  version: '1', epoch: 'epoch_1', workerGeneration: 'worker_1', approvalId, sessionId,
  turnId: 'turn_1', toolCallId: `tool_${approvalId}`, toolName: 'bash', actionType: 'bash_command',
  commandSummary: 'ls', details: {}, status: 'pending', requestedAt: 1,
});

const approvalRequested = (sessionId: string, request: ApprovalRequest): Extract<CanonicalEvent, { type: 'approval.requested' }> => ({
  sessionId, epoch: 'epoch_1', sequence: '1', timestamp: 1, type: 'approval.requested', approval: request,
});

const subagentParentNode = (subagentDirectory = '/project-a'): SessionNode => ({
  session: canonicalSession('ses_parent', '/project-a', { title: 'Ship the release' }),
  children: [{
    session: canonicalSession('ses_subagent', subagentDirectory, { title: 'Run the checks', parentSessionId: 'ses_parent', rootSessionId: 'ses_parent' }),
    children: [],
    worktree: null,
  }],
  worktree: null,
});

const noop = () => undefined;
const selected: Array<[string, string | null]> = [];
const rowProps = (overrides: Partial<SessionNodeItemProps> = {}): SessionNodeItemProps => ({
  node: subagentParentNode(),
  ownsWork: false, projectId: 'project-a', renderContext: 'project',
  folderOwnerKey: 'project-a', groupDirectory: '/project-a',
  pinnedSessionIds: new Set(), expandedParents: new Set(),
  editingId: null, editingRowKey: null, editTitle: '', openSidebarMenuKey: null,
  setEditingId: noop, setEditingRowKey: noop, setEditTitle: noop,
  handleSaveEdit: noop, handleCancelEdit: noop, toggleParent: noop,
  handleSessionSelect: (sessionId, sessionDirectory) => { selected.push([sessionId, sessionDirectory]); },
  handleSessionDoubleClick: noop,
  setOpenSidebarMenuKey: noop, createFolderAndStartRename: () => null,
  handleDeleteSession: noop, handleRestoreSession: noop,
  startSessionWorktreeMenuLoad: () => ({ cachedTargets: [], refreshTargets: Promise.resolve([]) }),
  mobileVariant: false, alwaysShowActions: false,
  subtreeContainsEditing: new Set(), menuOpenSessionId: null, nodeStructureKey: '',
  ...overrides,
});

let win: Window;
let root: Root;
let host: HTMLElement;
let childStores: ChildStoreManager;
let releaseActionDeps: (() => void) | null = null;
const descriptors = new Map<string, PropertyDescriptor | undefined>();
const originalProjects = useProjectsStore.getState();
const originalShowSubagentSessions = useSessionDisplayStore.getState().showSubagentSessions;
const originalSessionUI = useSessionUIStore.getState();
const originalMultiSelect = useSessionMultiSelectStore.getState();

const render = async (props: SessionNodeItemProps): Promise<void> => {
  await act(async () => root.render(
    <I18nProvider>
      <SyncRuntimeContext.Provider value={syncRuntime}>
        <SessionNodeItem {...props} />
      </SyncRuntimeContext.Provider>
    </I18nProvider>,
  ));
};

const syncClient = nativeClient();
let syncStores: ReturnType<typeof createSyncStores>;
let syncRuntime: SyncRuntime;

const askPermissionOn = async (directory: string, sessionId: string): Promise<void> => {
  await act(async () => applyGlobalBlockingRequestEvents(directory, [
    approvalRequested(sessionId, approval(`approval_${sessionId}`, sessionId)),
  ]));
};

const click = async (element: HTMLElement | null): Promise<void> => {
  await act(async () => element?.click());
};

const PERMISSION_BADGE = '[data-pending-request-badge="permission"]';

beforeEach(() => {
  win = new Window({ url: 'http://localhost/' });
  const globals = {
    window: win, document: win.document, navigator: win.navigator,
    Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement,
    HTMLIFrameElement: win.HTMLIFrameElement, Event: win.Event, MouseEvent: win.MouseEvent,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    ResizeObserver: win.ResizeObserver, IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const key of Object.keys(globals)) descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.assign(globalThis, globals);
  useProjectsStore.setState({ projects: [{ id: 'project-a', path: '/project-a' }] });
  syncStores = createSyncStores(syncClient, 'test');
  childStores = syncStores.childStores;
  syncRuntime = {
    childStores,
    messageLoader: syncStores.messageLoader,
    runtimeKey: 'test',
    client: syncClient,
    currentDirectory: { get: () => '', subscribe: () => () => undefined },
  };
  releaseActionDeps = installSyncActionDepsForTests(createSyncActionDeps({
    runtimeKey: getRuntimeKey(),
    childStores,
    messageLoader: null,
    getDirectory: () => '',
  }));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  releaseActionDeps?.();
  releaseActionDeps = null;
  syncStores.messageLoader.dispose();
  childStores.disposeAll();
  resetGlobalBlockingRequests();
  selected.length = 0;
  useProjectsStore.setState(originalProjects, true);
  useSessionDisplayStore.setState({ showSubagentSessions: originalShowSubagentSessions });
  useSessionUIStore.setState(originalSessionUI, true);
  useSessionMultiSelectStore.setState(originalMultiSelect, true);
  await win.happyDOM.close();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test('the badge of a one-line row opens the hidden subagent that asks, in its own worktree, and not the parent', async () => {
  useSessionDisplayStore.setState({ showSubagentSessions: false });
  await askPermissionOn('/worktrees/checks', 'ses_subagent');
  await render({ ...rowProps(), node: subagentParentNode('/worktrees/checks') });

  const badge = host.querySelector<HTMLElement>(PERMISSION_BADGE);
  expect(badge?.tagName).toBe('BUTTON');
  await click(badge);
  expect(selected).toEqual([['ses_subagent', '/worktrees/checks']]);
});

test('in multi-select the badge is a plain mark, and a click on it selects the row', async () => {
  useSessionDisplayStore.setState({ showSubagentSessions: false });
  useSessionMultiSelectStore.setState({ enabled: true, selectedIds: new Set() });
  await askPermissionOn('/project-a', 'ses_subagent');
  await render(rowProps());

  expect(host.querySelector<HTMLElement>(PERMISSION_BADGE)).toBeNull();
  expect(selected).toEqual([]);
});

test('the row stands in for an open session it hides, and only for that one', async () => {
  useSessionDisplayStore.setState({ showSubagentSessions: false });
  await render(rowProps());
  const row = () => host.querySelector('[data-session-row]');

  await act(async () => useSessionUIStore.setState({ currentSessionId: 'ses_subagent' }));
  expect(row()?.getAttribute('aria-current')).toBe('true');

  await act(async () => useSessionUIStore.setState({ currentSessionId: 'ses_parent' }));
  expect(row()?.getAttribute('aria-current')).toBe('page');

  await act(async () => useSessionUIStore.setState({ currentSessionId: 'ses_elsewhere' }));
  expect(row()?.getAttribute('aria-current')).toBeNull();

  // With subagent sessions shown the subagent still has no row while its
  // parent is collapsed, so the row keeps standing in.
  await act(async () => useSessionDisplayStore.setState({ showSubagentSessions: true }));
  await act(async () => useSessionUIStore.setState({ currentSessionId: 'ses_subagent' }));
  expect(row()?.getAttribute('aria-current')).toBe('true');
});

test('a double click on the badge opens the waiting session and leaves the row out of rename', async () => {
  useSessionDisplayStore.setState({ showSubagentSessions: false });
  await askPermissionOn('/project-a', 'ses_subagent');
  const renamed: string[] = [];
  await render({ ...rowProps(), handleSessionDoubleClick: (sessionId: string) => { renamed.push(sessionId); } });
  const badge = host.querySelector<HTMLElement>(PERMISSION_BADGE);
  expect(badge).not.toBeNull();
  await act(async () => badge?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })));
  expect(renamed).toEqual([]);
});

test('an expanded row with subagents shown does not stand in for the open subagent', async () => {
  useSessionDisplayStore.setState({ showSubagentSessions: true });
  await render({ ...rowProps(), expandedParents: new Set([sessionExpansionKey('project', false, 'ses_parent')]) });
  await act(async () => useSessionUIStore.setState({ currentSessionId: 'ses_subagent' }));
  expect(host.querySelector('[data-session-row]')?.getAttribute('aria-current')).toBeNull();
});
