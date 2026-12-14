import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readInstances, setInstances, persistLocalPort, updateHostRuntime } from './ssh-settings.mjs';
import { withSettingsFileLock } from 'ohpichamber/server/lib/settings/settings-files.js';

import { mutateDesktopSettings, readJsonObjectForUpdate, replaceFileWithRetry } from './windows-file-replace.mjs';

const fileError = (code = 'EPERM') => Object.assign(new Error(code), { code });

test('retries transient Windows rename failures until replacement succeeds', async () => {
  const delays = [];
  let attempts = 0;

  await replaceFileWithRetry('settings.tmp', 'settings.json', {
    platform: 'win32',
    rename: async () => {
      attempts += 1;
      if (attempts < 4) throw fileError();
    },
    wait: async (delay) => delays.push(delay),
  });

  assert.equal(attempts, 4);
  assert.deepEqual(delays, [50, 100, 200]);
});

test('does not retry rename errors that are not transient Windows locks', async () => {
  let attempts = 0;
  const error = fileError('ENOENT');

  await assert.rejects(
    replaceFileWithRetry('settings.tmp', 'settings.json', {
      platform: 'win32',
      rename: async () => {
        attempts += 1;
        throw error;
      },
      wait: async () => assert.fail('unexpected wait'),
    }),
    error,
  );

  assert.equal(attempts, 1);
});

test('does not retry transient error codes outside Windows', async () => {
  let attempts = 0;
  const error = fileError();

  await assert.rejects(
    replaceFileWithRetry('settings.tmp', 'settings.json', {
      platform: 'linux',
      rename: async () => {
        attempts += 1;
        throw error;
      },
      wait: async () => assert.fail('unexpected wait'),
    }),
    error,
  );

  assert.equal(attempts, 1);
});

test('returns the final Windows lock error after the retry window', async () => {
  const delays = [];
  let attempts = 0;

  await assert.rejects(
    replaceFileWithRetry('settings.tmp', 'settings.json', {
      platform: 'win32',
      rename: async () => {
        attempts += 1;
        throw fileError();
      },
      wait: async (delay) => delays.push(delay),
    }),
    { code: 'EPERM' },
  );

  assert.equal(attempts, 8);
  assert.deepEqual(delays, [50, 100, 200, 400, 800, 1_000, 1_000]);
});

test('reads a missing settings file as an empty document', async () => {
  const root = await readJsonObjectForUpdate('settings.json', {
    readFile: async () => { throw fileError('ENOENT'); },
    wait: async () => assert.fail('unexpected wait'),
  });

  assert.deepEqual(root, {});
});

test('reads a settings file again while another program holds it or is mid-write', async () => {
  const contents = [fileError('EBUSY'), '{"projects":[{"id":"a"', '{"projects":[{"id":"a"}]}'];
  const delays = [];

  const root = await readJsonObjectForUpdate('settings.json', {
    readFile: async () => {
      const next = contents.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    wait: async (delay) => delays.push(delay),
  });

  assert.deepEqual(root, { projects: [{ id: 'a' }] });
  assert.deepEqual(delays, [50, 100]);
});

test('refuses to hand out an empty document for a settings file it cannot read', async () => {
  const error = fileError('EBUSY');
  let attempts = 0;

  await assert.rejects(
    readJsonObjectForUpdate('settings.json', {
      readFile: async () => {
        attempts += 1;
        throw error;
      },
      wait: async () => {},
    }),
    error,
  );

  assert.equal(attempts, 8);
});

test('refuses a settings file that does not hold an object', async () => {
  await assert.rejects(
    readJsonObjectForUpdate('settings.json', { readFile: async () => '[]', wait: async () => {} }),
    /does not hold a JSON object/,
  );
});

const fixture = async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ohpi-desktop-settings-'));
  t.after(() => fs.rm(directory, { force: true, recursive: true }));
  return { directory, file: path.join(directory, 'settings.json') };
};

test('desktop and SSH mutations preserve each other and wait for the server lock, including after a rejection', async t => {
  const { directory, file } = await fixture(t);
  const instance = { id: 'test', nickname: 'Build' };
  const manager = { settingsFilePath: file, sanitizeInstance: item => item };
  await fs.writeFile(file, '\uFEFF' + JSON.stringify({ desktopSshInstances: [instance] }));
  assert.deepEqual(readInstances(file), { instances: [instance] });
  let writes;
  await withSettingsFileLock(file, async () => {
    writes = Promise.all([
      mutateDesktopSettings(file, root => { root.desktopKeepAwakeEnabled = true; }),
      setInstances(manager, { instances: [instance] }),
      assert.rejects(mutateDesktopSettings(file, () => { throw new Error('interrupted'); }), /interrupted/),
      updateHostRuntime(file, 'test', 'Build 2', 'http://127.0.0.1:4200/'),
      persistLocalPort(file, 'test', 4200),
    ]);
    await fs.writeFile(file, '\uFEFF{"lastDirectory":"retained"}');
  });
  await writes;
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(saved.lastDirectory, 'retained');
  assert.equal(saved.desktopKeepAwakeEnabled, true);
  assert.equal(saved.desktopSshInstances[0].localForward.preferredLocalPort, 4200);
  assert.deepEqual(saved.desktopHosts.map(host => host.label), ['Build 2']);
  assert.equal(saved.desktopHosts[0].apiUrl, 'http://127.0.0.1:4200/');
  if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(await fs.readdir(directory), ['settings.json']);
});

test('archives a confirmed blank before a desktop save, not a torn or non-object file', async t => {
  const { directory, file } = await fixture(t);
  const blank = '\uFEFF \r\n\0';
  await fs.writeFile(file, blank);
  await mutateDesktopSettings(file, root => { root.recovered = true; });
  const damaged = (await fs.readdir(directory)).filter(name => name.startsWith('settings.json.damaged-'));
  assert.equal(damaged.length, 1);
  assert.equal(await fs.readFile(path.join(directory, damaged[0]), 'utf8'), blank);
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { recovered: true });
  for (const broken of ['\uFEFF{"test":', '\0{"valid":true}', '\uFEFF[]']) {
    await assert.rejects(readJsonObjectForUpdate(file, { readFile: async () => broken, wait: async () => {} }));
  }
});
