import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';

import { canInstallOnQuit, createSystemShutdownTracker, handleDesktopUpdatePreferenceCommand, readAutoUpdateEnabled } from './auto-update.mjs';

test('readAutoUpdateEnabled defaults to true and respects explicit false', () => {
  assert.equal(readAutoUpdateEnabled(() => ({})), true);
  assert.equal(readAutoUpdateEnabled(() => ({ desktopAutoUpdateEnabled: true })), true);
  assert.equal(readAutoUpdateEnabled(() => ({ desktopAutoUpdateEnabled: false })), false);
});

test('the preference command reads, saves, validates and triggers a download when enabled', async () => {
  const root = {};
  const downloads = [];
  const deps = {
    readAutoUpdateEnabled: () => readAutoUpdateEnabled(() => root),
    isSupported: () => true,
    mutateSettingsRoot: async (mutate) => { mutate(root); },
    onAutoUpdateEnabled: () => downloads.push('download'),
  };

  assert.deepEqual(await handleDesktopUpdatePreferenceCommand({ command: 'desktop_get_auto_update', args: {}, ...deps }), { enabled: true, supported: true });
  assert.deepEqual(await handleDesktopUpdatePreferenceCommand({ command: 'desktop_set_auto_update', args: { enabled: false }, ...deps }), { enabled: false, supported: true });
  assert.equal(root.desktopAutoUpdateEnabled, false);
  assert.equal(downloads.length, 0);
  assert.deepEqual(await handleDesktopUpdatePreferenceCommand({ command: 'desktop_set_auto_update', args: { enabled: true }, ...deps }), { enabled: true, supported: true });
  assert.equal(downloads.length, 1);

  await assert.rejects(
    handleDesktopUpdatePreferenceCommand({ command: 'desktop_set_auto_update', args: { enabled: 'yes' }, ...deps }),
    /Invalid auto-update flag/,
  );
  assert.equal(root.desktopAutoUpdateEnabled, true);
  assert.equal(await handleDesktopUpdatePreferenceCommand({ command: 'desktop_unrelated', args: {}, ...deps }), undefined);
});

test('unsupported installs report the stored preference as unavailable', async () => {
  const result = await handleDesktopUpdatePreferenceCommand({
    command: 'desktop_get_auto_update',
    args: {},
    readAutoUpdateEnabled: () => true,
    isSupported: () => false,
    mutateSettingsRoot: async () => {},
  });
  assert.deepEqual(result, { enabled: true, supported: false });
});

const shutdownFixture = (platform) => {
  const app = new EventEmitter();
  const powerMonitor = new EventEmitter();
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  let commits = 0;
  let time = 0;
  const shutdown = createSystemShutdownTracker({ platform, now: () => time, onCommitted: () => { commits++; } });
  shutdown.attach({ app, BrowserWindow: { getAllWindows: () => [window] }, powerMonitor });
  return { app, powerMonitor, window, shutdown, advance: (ms) => { time += ms; }, commits: () => commits };
};

test('Windows watches existing and new windows once, renewing a cancellable query and latching session end', () => {
  const { app, window, shutdown, advance, commits } = shutdownFixture('win32');
  const later = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  app.emit('browser-window-created', {}, window);
  app.emit('browser-window-created', {}, later);
  assert.equal(window.listenerCount('query-session-end'), 1);
  assert.equal(shutdown.isActive(), false);
  window.emit('query-session-end');
  advance(59_999);
  assert.equal(shutdown.isActive(), true);
  later.emit('query-session-end');
  advance(1);
  assert.equal(shutdown.isActive(), true);
  advance(59_999);
  assert.equal(shutdown.isActive(), false);
  assert.equal(commits(), 0);
  later.emit('session-end');
  window.emit('session-end');
  advance(120_000);
  assert.equal(shutdown.isActive(), true);
  assert.equal(commits(), 1);
});

test('macOS shutdown expires after a cancelled shutdown; Linux shutdown is final and neither intercepts sleep', () => {
  for (const platform of ['darwin', 'linux']) {
    const { powerMonitor, shutdown, advance, commits } = shutdownFixture(platform);
    powerMonitor.emit('suspend');
    powerMonitor.emit('resume');
    assert.equal(shutdown.isActive(), false);
    powerMonitor.emit('shutdown');
    assert.equal(shutdown.isActive(), true);
    assert.equal(shutdown.isCommitted(), platform === 'linux');
    advance(60_000);
    assert.equal(shutdown.isActive(), platform === 'linux');
    assert.equal(commits(), platform === 'linux' ? 1 : 0);
  }
});

test('only an unchanged downloaded candidate can install on user quit, including a second check after cleanup', async () => {
  const { window, shutdown } = shutdownFixture('win32');
  const candidate = { downloaded: true };
  const eligible = (overrides = {}) => canInstallOnQuit({
    candidate, current: candidate, shutdown, relaunch: false, enabled: () => true, ...overrides,
  });
  assert.equal(eligible(), true);
  assert.equal(eligible({ relaunch: true }), false);
  assert.equal(eligible({ current: { ...candidate } }), false);
  assert.equal(eligible({ enabled: () => false }), false);
  candidate.downloaded = false;
  assert.equal(eligible(), false);
  candidate.downloaded = true;
  const cleanup = Promise.withResolvers();
  const handoff = cleanup.promise.then(() => eligible());
  window.emit('query-session-end');
  cleanup.resolve();
  assert.equal(await handoff, false);
  shutdown.commit();
  assert.equal(eligible(), false);
});
