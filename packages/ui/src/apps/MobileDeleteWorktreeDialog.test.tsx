import React, { act } from 'react';
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import { switchRuntimeEndpoint } from '@/lib/runtime-switch';

const remove = mock(async () => undefined);
const restore = mock(async () => ({ failedIds: [] }));
let finishStatus: (value: { isClean: boolean }) => void;
let failStatus: (error: Error) => void;
let finishArchive: () => void;

mock.module('@/components/ui/button', () => ({ Button: 'button' }));
mock.module('@/components/ui/switch', () => ({ Switch: () => null }));
mock.module('@/components/ui/MobileOverlayPanel', () => ({
  MobileOverlayPanel: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => <>{children}{footer}</>,
}));
mock.module('@/components/ui', () => ({ toast: { loading: () => 'loading', dismiss: mock(), success: mock(), error: mock() } }));
mock.module('@/lib/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
mock.module('@/hooks/useRuntimeAPIs', () => ({ useRuntimeAPIs: () => ({}) }));
mock.module('@/lib/gitApi', () => ({
  git: { worktree: { list: async () => [] } },
  resolveGitPrimaryRoot: async () => '/repo',
  getGitBranches: async () => ({ defaultBranches: {} }),
  getGitStatus: (_directory: string, options: { fresh: boolean }) => {
    expect(options.fresh).toBe(true);
    return new Promise<{ isClean: boolean }>((resolve, reject) => { finishStatus = resolve; failStatus = reject; });
  },
}));
mock.module('@/lib/worktrees/worktreeManager', () => ({ removeProjectWorktree: remove, getWorktreeDisplayName: () => 'lane' }));
mock.module('@/lib/worktrees/worktreeUse', () => ({ readSessionsInWorktree: () => [], withSessionsNowInWorktree: () => [] }));
mock.module('@/lib/worktrees/sessionWorktreeMove', () => ({ describeWorktreeKeepError: () => null, moveWorktreeSessionsThenRemove: mock() }));
mock.module('@/stores/useGlobalSessionsStore', () => ({
  useGlobalSessionsStore: () => [{ sessionId: 'session' }], resolveGlobalSessionDirectory: () => '/lane',
}));
mock.module('@/sync/sync-context', () => ({ useAllLiveSessions: () => [], useSyncRuntime: () => ({ childStores: [] }) }));
mock.module('@/sync/session-archive', () => ({
  archiveSessions: () => new Promise((resolve) => { finishArchive = () => resolve({ archivedIds: ['session'], failedIds: [] }); }),
  unarchiveSessions: restore,
}));

const { MobileDeleteWorktreeDialog } = await import('./MobileDeleteWorktreeDialog');
let dom: Window;
let root: Root;
const render = (path: string) => root.render(
  <MobileDeleteWorktreeDialog open project={{ path: '/repo', id: 'project' }} onClose={() => undefined}
    worktree={{ path, branch: 'lane', label: 'lane', projectDirectory: '/repo', status: { isDirty: false } }}
  />,
);
const confirm = () => document.querySelector<HTMLButtonElement>('button[variant="destructive"]')!;

beforeEach(async () => {
  dom = new Window();
  Object.assign(globalThis, { window: dom, document: dom.document, CustomEvent: dom.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => render('/lane'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  dom.close();
});

test('confirmation waits for the exact checkout and never falls back to a cached clean status', async () => {
  expect(confirm().disabled).toBe(true);
  await act(async () => finishStatus({ isClean: false }));
  expect(confirm().disabled).toBe(false);
  expect(document.body.textContent).toContain('mobile.projectEdit.deleteWorktreeDirty');
  await act(async () => render('/another'));
  expect(confirm().disabled).toBe(true);
  await act(async () => failStatus(new Error('offline')));
  expect(document.body.textContent).toContain('diffView.nestedRepository.loadFailed');
  expect(document.body.textContent).toContain('sessions.sidebar.sessionDialogs.worktree.uncommittedWarning');
  expect(remove).not.toHaveBeenCalled();
});

test('switching Hosts while linked chats archive never deletes or restores on the new Host', async () => {
  await act(async () => finishStatus({ isClean: true }));
  await act(async () => confirm().click());
  await act(async () => {
    switchRuntimeEndpoint({ apiBaseUrl: 'http://localhost:31415', runtimeKey: 'other' });
    finishArchive();
  });
  expect(remove).not.toHaveBeenCalled();
  expect(restore).not.toHaveBeenCalled();
});
