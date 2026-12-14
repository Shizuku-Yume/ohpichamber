import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionFoldersStore } from '../session-folders/routes.js';
import { createOhPiChamberControlService } from './service.js';

const root = {
  projectId: 'project', hostProjectId: 'host', projectDirectory: '/repo', workspaceId: 'main', cwd: '/repo',
  agentDirectory: '/owner', agentDirectoryId: 'owner', rootSessionId: 'caller',
};
const tree = { ...root, workspaceId: 'tree', cwd: '/linked', rootSessionId: 'worker' };
const other = { ...root, projectId: 'foreign', hostProjectId: 'foreign', projectDirectory: '/repo/nested', workspaceId: 'elsewhere', cwd: '/repo/nested', rootSessionId: 'outsider' };
const fixtures = [];
afterEach(async () => {
  for (const { store, directory } of fixtures.splice(0)) {
    await store.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
});

const setup = async ({ caller = root, enabled = true } = {}) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'control-folders-'));
  const onChanged = vi.fn();
  const store = createSessionFoldersStore({ ohpichamberDataDir: directory });
  fixtures.push({ store, directory });
  const sessions = new Map([['caller', caller], ['worker', tree], ['outsider', other]]);
  const workspaces = [caller, tree, other];
  const create = vi.fn(async ({ workspaceId }) => {
    sessions.set('created', { ...workspaces.find((entry) => entry.workspaceId === workspaceId), rootSessionId: 'created' });
    return { sessionId: 'created' };
  });
  const moveToWorktree = vi.fn(async (sessionId) => {
    sessions.set(sessionId, { ...tree, rootSessionId: sessionId });
    return { sessionId, worktree: { path: '/linked' } };
  });
  const control = createOhPiChamberControlService({
    sessionFoldersStore: store,
    onSessionFoldersChanged: onChanged,
    chatRoots: ['/chats'],
    readSettingsFromDiskMigrated: async () => ({ agentControlToolEnabled: enabled }),
    resolveSessionScope: async (id) => sessions.get(id),
    resolveWorkspaceScope: async (id) => workspaces.find((entry) => entry.workspaceId === id),
    listWorkspaceScopes: async () => ({ items: workspaces, errors: {} }),
    listProjects: async () => ({ items: [{ projectId: 'project', workspaceIds: ['main', 'tree'] }], errors: {} }),
    service: { request: vi.fn() },
    sessionService: { open: vi.fn(), history: vi.fn(), create, moveToWorktree },
  });
  const run = (action, input = {}) => control.execute(action, input, caller.cwd, { contextSessionId: 'caller' });
  const invoke = (action, input = {}, scope = caller) => control.invokeHostAction(scope, { sessionId: 'caller', toolName: 'ohpichamber', action, input });
  const read = async () => (await store.get())?.snapshot.foldersMap[caller.projectDirectory] ?? [];
  return { store, onChanged, sessions, run, invoke, read, control, create, moveToWorktree };
};

describe('Host-owned sidebar actions', () => {
  it('registers the catalog actions, serializes sibling creation, and returns only project summaries', async () => {
    const { run, invoke, read, onChanged } = await setup();
    const results = await Promise.all(['Inbox', ' inbox ', 'INBOX'].map((name) => run('folder.create', { name })));
    expect(results.map((entry) => entry.created)).toEqual([true, false, false]);
    expect(onChanged).toHaveBeenCalledTimes(1);
    const parentId = results[0].folder.id;
    const child = await invoke('folder.create', { name: 'Review', parentId });
    expect(child).toMatchObject({ ok: true, value: { created: true, folder: { parentId } } });
    const { id } = child.value.folder;
    expect(await invoke('folder.move', { folder: id })).toMatchObject({ ok: true, value: { moved: true, folder: { id } } });
    const listing = await invoke('folder.list');
    expect(listing.value.currentFolder).toEqual({ id, name: 'Review' });
    expect(listing.value.folders[1]).toEqual({ id, name: 'Review', memberCount: 1, parentId });
    expect((await read())[1].sessionIds).toEqual(['caller']);
    expect(await run('folder.move', { folder: null })).toMatchObject({ moved: true, folder: null });
    expect(await run('folder.move', { folder: null })).toMatchObject({ moved: false });
  });

  it('denies calls without the Host caller, disabled tools and forged scopes', async () => {
    const { invoke, control, read } = await setup();
    await expect(control.execute('folder.create', { name: 'No' }, root.cwd)).rejects.toMatchObject({ statusCode: 403 });
    expect(await invoke('folder.list', {}, { ...root, cwd: other.cwd })).toMatchObject({ ok: false, status: 403 });
    expect(await (await setup({ enabled: false })).invoke('folder.list')).toMatchObject({ ok: false, status: 403 });
    expect(await read()).toEqual([]);
  });

  it('keeps the Host authorization bound even if the calling session changes before the serialized action starts', async () => {
    const { sessions, invoke, store } = await setup();
    const resolve = vi.spyOn(sessions, 'get');
    resolve.mockImplementationOnce(() => root).mockImplementationOnce(() => ({ ...other, rootSessionId: 'caller' }));
    expect(await invoke('folder.create', { name: 'No' })).toMatchObject({ ok: false, status: 403 });
    expect((await store.get())?.snapshot.foldersMap[other.cwd]).toBeUndefined();
  });

  it('does not trust a nested path, a foreign id, an unrelated owner or a child session', async () => {
    const { sessions, store, run, read, create, moveToWorktree } = await setup();
    await store.applyChanges([{ type: 'create', scopeKey: other.cwd, folder: { id: 'foreign-id', name: 'Private', parentId: null, createdAt: 1 } }]);
    sessions.set('child', { ...root, sessionId: 'child' });
    sessions.set('swapped', { ...root, agentDirectoryId: 'not-owner', rootSessionId: 'swapped' });
    for (const input of [{ projectId: other.projectId }, { directory: other.cwd }, { workspaceId: other.workspaceId },
      { sessionId: 'outsider' }, { sessionId: 'swapped' }, { sessionId: 'child' }, { sessionId: 'worker', directory: root.cwd }]) {
      await expect(run('folder.move', { ...input, folder: 'No' })).rejects.toMatchObject({ statusCode: 403 });
    }
    await expect(run('folder.create', { parentId: 'foreign-id', name: 'No' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(run('folder.move', { folder: 'foreign-id' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(run('session.create', { workspaceId: other.workspaceId, folder: 'No' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(run('session.moveToWorktree', { sessionId: 'outsider' })).rejects.toMatchObject({ statusCode: 403 });
    expect(create).not.toHaveBeenCalled();
    expect(moveToWorktree).not.toHaveBeenCalled();
    expect(await read()).toEqual([]);
  });

  it('targets linked worktrees as one member, without re-filing existing worktrees implicitly', async () => {
    const { run, read } = await setup();
    await run('folder.move', { directory: tree.cwd, folder: 'Linked' });
    await run('folder.move', { folder: 'Parent' });
    await run('session.create', { workspaceId: tree.workspaceId });
    expect((await read())[0].sessionIds).toEqual(['worktree:/linked']);
    expect(await run('folder.move', { sessionId: 'worker', folder: 'Parent' })).toMatchObject({ target: { kind: 'worktree' } });
    expect((await read())[1].sessionIds).toEqual(['caller', 'worktree:/linked']);
    await expect(run('folder.move', { directory: root.cwd, folder: 'Other' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('inherits the caller on creation; validates a name before dispatch and honors null', async () => {
    const { run, read, create } = await setup();
    const { folder } = await run('folder.move', { folder: 'New' });
    await expect(run('session.create', { folder: '   ' })).rejects.toMatchObject({ statusCode: 400 });
    expect(create).not.toHaveBeenCalled();
    await run('session.create', { folder: null });
    expect((await read())[0].sessionIds).toEqual(['caller']);
    expect(await run('session.create')).toMatchObject({ sessionId: 'created', folder });
    expect((await read())[0].sessionIds).toEqual(['caller', 'created']);
  });

  it('files managed chats as individual sessions, never as paths', async () => {
    const { run, read } = await setup({ caller: { ...root, projectDirectory: '/chats', cwd: '/chats/a' } });
    await run('folder.move', { folder: 'Chats' });
    await run('session.create');
    expect((await read())[0].sessionIds).toEqual(['caller', 'created']);
  });

  it('moves membership only after a successful, verified relocation', async () => {
    const { run, read, moveToWorktree } = await setup();
    const { folder } = await run('folder.move', { folder: 'Working' });
    moveToWorktree.mockRejectedValueOnce(new Error('admission failed'));
    await expect(run('session.moveToWorktree')).rejects.toThrow('admission failed');
    expect((await read())[0].sessionIds).toEqual(['caller']);
    expect(await run('session.moveToWorktree')).toMatchObject({ folder });
    expect((await read())[0].sessionIds).toEqual(['worktree:/linked']);
  });

  it('rejects ambiguous names and never resurrects a deleted folder during a create', async () => {
    const { store, run, create, sessions, read } = await setup();
    const { folder } = await run('folder.create', { name: 'Both' });
    await run('folder.create', { name: 'Both', parentId: folder.id });
    await expect(run('folder.move', { folder: 'Both' })).rejects.toMatchObject({ statusCode: 400 });
    create.mockImplementationOnce(async () => {
      sessions.set('created', { ...root, rootSessionId: 'created' });
      await store.applyChanges([{ type: 'delete', scopeKey: root.cwd, folderIds: [folder.id] }]);
      return { sessionId: 'created' };
    });
    expect(await run('session.create', { folder: folder.id })).toMatchObject({ sessionId: 'created', folderError: expect.stringContaining('changed') });
    expect(await read()).toEqual([]);
  });

  it('revalidates the actual destination after creation and reports a partial result', async () => {
    const { run, sessions, create, read } = await setup();
    create.mockImplementationOnce(async () => {
      sessions.set('created', { ...other, rootSessionId: 'created' });
      return { sessionId: 'created' };
    });
    expect(await run('session.create', { folder: 'Do not write' })).toMatchObject({ sessionId: 'created', folderError: expect.stringContaining('outside') });
    expect(await read()).toEqual([]);
  });
});
