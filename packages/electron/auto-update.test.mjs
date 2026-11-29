import assert from 'node:assert/strict';
import test from 'node:test';

import { handleDesktopUpdatePreferenceCommand, readAutoUpdateEnabled } from './auto-update.mjs';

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
