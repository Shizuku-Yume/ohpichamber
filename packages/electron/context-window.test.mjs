import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createContextWindowController } from './context-window-controller.mjs';

const OWNER_A = 'owner-aaaa-1111';
const OWNER_B = 'owner-bbbb-2222';

const makeWindow = (id, { url = 'http://127.0.0.1:4096/index.html', destroyed = false } = {}) => {
  const listeners = new Map();
  return {
    id,
    __ocContextWindowOwnerId: undefined,
    webContents: { getURL: () => url },
    isDestroyed: () => destroyed,
    on: (event, fn) => listeners.set(event, fn),
    emit: (event) => listeners.get(event)?.(),
    removeListener: (event) => listeners.delete(event),
    setBounds(bounds) { this.bounds = bounds; },
    maximize() { this.maximized = true; },
    hide() { this.hidden = true; },
    showInactive() { this.hidden = false; },
    show: () => { },
    isVisible: () => false,
    isFocused: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    isMinimized: () => false,
    isMaximized: () => false,
    isFullScreen: () => false,
  };
};

const harness = ({ settings = {}, mainWindowId = 1 } = {}) => {
  const root = JSON.parse(JSON.stringify(settings));
  const windows = new Map();
  const mutations = [];
  const created = [];
  const controller = createContextWindowController({
    BrowserWindow: { fromId: (id) => windows.get(id) ?? null },
    createBrowserWindow: ({ url }) => {
      const win = makeWindow(100 + created.length, { url });
      created.push(win);
      windows.set(win.id, win);
      return win;
    },
    nextWindowLabel: () => 'panel',
    resolveRuntimeConfig: () => ({}),
    mutateSettingsRoot: async (mutator) => {
      mutations.push('mutate');
      await mutator(root);
    },
    readSettingsRoot: () => root,
    emitToWindow: () => { },
    isQuitting: () => false,
    isMainWindow: (win) => win.id === mainWindowId,
    isBrowserPanelPopup: () => false,
    getWindowStateSnapshot: () => null,
    clampWindowBoundsToVisibleWorkArea: (bounds) => bounds,
    log: { warn: () => { } },
  });
  return { controller, root, windows, mutations, created };
};

describe('context window restore list', () => {
  it('opens a panel keyed by the invoking window and hands back the persisted owner once', async () => {
    const { controller, root } = harness({ settings: { desktopContextWindowOwners: [OWNER_A] } });
    const main = makeWindow(1);
    assert.deepEqual(await controller.invoke(main, 'desktop_take_context_window_restore'), [OWNER_A]);
    assert.deepEqual(await controller.invoke(main, 'desktop_take_context_window_restore'), []);
    root.desktopContextWindowOwners = [OWNER_B];
    assert.deepEqual(await controller.invoke(main, 'desktop_take_context_window_restore'), []);
  });

  it('answers a non-main window with an empty list without consuming the restore', async () => {
    const { controller } = harness({ settings: { desktopContextWindowOwners: [OWNER_A] }, mainWindowId: 1 });
    const secondary = makeWindow(2);
    assert.deepEqual(await controller.invoke(secondary, 'desktop_take_context_window_restore'), []);
    const main = makeWindow(1);
    assert.deepEqual(await controller.invoke(main, 'desktop_take_context_window_restore'), [OWNER_A]);
  });

  it('persists open panel owner ids and forgets them when the panel closes outside quit', async () => {
    const { controller, root, created } = harness();
    const main = makeWindow(1);
    const opened = await controller.invoke(main, 'desktop_open_context_window', { ownerId: OWNER_A });
    assert.equal(opened.ok, true);
    assert.deepEqual(root.desktopContextWindowOwners, [OWNER_A]);
    created[0].emit('closed');
    assert.deepEqual(root.desktopContextWindowOwners, []);
  });

  it('keeps the owners list when the panel closes during quit', async () => {
    let quitting = false;
    const root = {};
    const created = [];
    const controller = createContextWindowController({
      BrowserWindow: { fromId: () => null },
      createBrowserWindow: () => {
        const win = makeWindow(100 + created.length);
        created.push(win);
        return win;
      },
      nextWindowLabel: () => 'panel',
      resolveRuntimeConfig: () => ({}),
      mutateSettingsRoot: async (mutator) => { await mutator(root); },
      readSettingsRoot: () => root,
      emitToWindow: () => { },
      isQuitting: () => quitting,
      isMainWindow: () => true,
      isBrowserPanelPopup: () => false,
      getWindowStateSnapshot: () => null,
      clampWindowBoundsToVisibleWorkArea: (bounds) => bounds,
      log: { warn: () => { } },
    });
    const main = makeWindow(1);
    await controller.invoke(main, 'desktop_open_context_window', { ownerId: OWNER_A });
    assert.deepEqual(root.desktopContextWindowOwners, [OWNER_A]);
    quitting = true;
    created[0].emit('closed');
    assert.deepEqual(root.desktopContextWindowOwners, [OWNER_A]);
  });

  it('ignores malformed persisted owner lists', async () => {
    const { controller } = harness({ settings: { desktopContextWindowOwners: ['x', null, 42] } });
    const main = makeWindow(1);
    assert.deepEqual(await controller.invoke(main, 'desktop_take_context_window_restore'), []);
  });

  it('has no save command and no caller-keyed restore store', async () => {
    const { controller } = harness({ settings: { desktopContextWindowOwners: [OWNER_A] } });
    assert.equal('restoreChannel' in controller, false);
    const main = makeWindow(1);
    assert.equal(await controller.invoke(main, 'desktop_save_context_window_restore', { ownerId: OWNER_B, state: { planted: true } }), undefined);
    assert.deepEqual(await controller.invoke(main, 'desktop_take_context_window_restore'), [OWNER_A]);
  });
});

describe('context panel window ownership', () => {
  it('restores marked normal bounds and unregisters visibility listeners on close', async () => {
    const normal = { x: 22, y: 44, width: 1120, height: 670 };
    const { controller, created } = harness({ settings: {
      desktopContextWindowState: { ...normal, maximized: true, boundsSource: 'normal' },
    } });
    const owner = makeWindow(1);
    await controller.invoke(owner, 'desktop_open_context_window');
    const [panel] = created;
    assert.deepEqual(panel.bounds, normal);
    assert.equal(panel.maximized, true);
    owner.emit('hide');
    assert.equal(panel.hidden, true);
    owner.emit('show');
    assert.equal(panel.hidden, false);
    panel.emit('closed');
    owner.emit('hide');
    assert.equal(panel.hidden, false);
  });
});
