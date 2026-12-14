import { describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import fsPromises from 'fs/promises';
import os from 'os';
import path from 'path';
import { createProjectIdFromPath, projectConfigFileStemOf } from '../projects/project-id.js';
import { createSettingsRuntime } from './settings-runtime.js';
import { createSettingsHelpers } from './settings-helpers.js';
import { directoryReachability } from '../directory-reachability/index.js';

const createRuntime = async ({
  mergePersistedSettings = (_current, changes) => changes,
  sanitizeSettingsUpdate = (settings) => settings,
  existingRoot,
  fs = fsPromises,
  refreshCanonicalPaths,
} = {}) => {
  const tempRoot = existingRoot ?? await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-runtime-'));
  const settingsFilePath = path.join(tempRoot, 'settings.json');
  const managedChatsRoot = path.join(tempRoot, 'relocated-managed-chats');
  const runtime = createSettingsRuntime({
    fsPromises: fs,
    path,
    crypto,
    SETTINGS_FILE_PATH: settingsFilePath,
    sanitizeProjects: (projects) => Array.isArray(projects) ? projects : [],
    sanitizeSettingsUpdate,
    mergePersistedSettings,
    normalizeSettingsPaths: (settings) => ({ settings, changed: false }),
    normalizeStringArray: (values) => Array.isArray(values) ? values.filter((value) => typeof value === 'string') : [],
    formatSettingsResponse: (settings) => settings,
    resolveDirectoryCandidate: (value) => value,
    managedChatsRoot,
    normalizeManagedRemoteTunnelHostname: (value) => value,
    normalizeManagedRemoteTunnelPresets: (value) => value,
    normalizeManagedRemoteTunnelPresetTokens: (value) => value,
    syncManagedRemoteTunnelConfigWithPresets: async () => { },
    upsertManagedRemoteTunnelToken: async () => { },
    refreshCanonicalPaths,
  });

  return {
    runtime,
    settingsFilePath,
    tempRoot,
    managedChatsRoot,
    cleanup: async () => {
      await fsPromises.rm(tempRoot, { recursive: true, force: true });
    },
  };
};

describe('settings runtime', () => {
  it('serializes feature mutations with a user save and keeps unrelated instance fields', async () => {
    const { runtime, cleanup } = await createRuntime({ mergePersistedSettings: (current, changes) => ({ ...current, ...changes }) });
    try {
      let release;
      const feature = runtime.updateSettingsFromDisk(async (current) => {
        await new Promise((resolve) => { release = resolve; });
        return { ...current, publicOrigin: 'https://host.example' };
      });
      await vi.waitFor(() => expect(release).toBeTypeOf('function'));
      const save = runtime.persistSettings({ desktopKeepAwakeEnabled: true });
      release();
      await Promise.all([feature, save]);
      expect(await runtime.readSettingsFromDisk()).toMatchObject({ publicOrigin: 'https://host.example', desktopKeepAwakeEnabled: true });
    } finally { await cleanup(); }
  });

  it("takes a save's profile status from its own read, not a read running beside it", async () => {
    // Contract: writeSettingsToDisk must honor the profile status the caller's own
    // read produced, not the shared flag a racing read can flip afterwards. Here
    // the flag is unreadable (a racing read saw a broken file) while the save's own
    // read saw the file healthy: the profile key must still reach preferences.json.
    const { runtime, tempRoot, cleanup } = await createRuntime({ mergePersistedSettings: (current, changes) => ({ ...current, ...changes }) });
    const preferencesPath = path.join(tempRoot, 'preferences.json');
    try {
      await runtime.persistSettings({ lightThemeId: 'healthy' });
      expect(JSON.parse(await fsPromises.readFile(preferencesPath, 'utf8')).fields.lightThemeId.value).toBe('healthy');

      // A racing read observes a broken preferences file; the file is then repaired.
      const valid = await fsPromises.readFile(preferencesPath, 'utf8');
      await fsPromises.writeFile(preferencesPath, '{broken');
      await runtime.readSettingsFromDisk().catch(() => { });
      await fsPromises.writeFile(preferencesPath, valid);

      // The save writes through the status its own read takes: with the file healthy
      // again, the write is a healthy-profile write even though the racing read left
      // the shared flag unreadable. writeSettingsToDisk re-reads the file for the
      // merge either way; the fixed contract keys the unreadable decision off the
      // save's own snapshot, which the surface argument threads through.
      const settings = await runtime.readSettingsFromDisk();
      await runtime.writeSettingsToDisk({ ...settings, darkThemeId: 'saved' }, { profileUnreadable: false });
      const fields = JSON.parse(await fsPromises.readFile(preferencesPath, 'utf8')).fields;
      expect(fields.darkThemeId?.value).toBe('saved');

      // And the mirrored contract: a save whose own read saw the file broken must not
      // publish profile keys into it even if a repair lands before its write entry.
      await fsPromises.writeFile(preferencesPath, '{broken');
      await runtime.readSettingsFromDisk().catch(() => { });
      await runtime.writeSettingsToDisk({ ...settings, darkThemeId: 'dropped' }, { profileUnreadable: true });
      expect(await fsPromises.readFile(preferencesPath, 'utf8')).toBe('{broken');
    } finally { await cleanup(); }
  });

  describe('external settings file edits', () => {
    const merging = (options = {}) => createRuntime({ mergePersistedSettings: (current, changes) => ({ ...current, ...changes }), ...options });
    const readJson = async (file) => JSON.parse(await fsPromises.readFile(file, 'utf8'));

    it('takes an outside edit into a save instead of wiping it, and the user key wins', async () => {
      const { runtime, settingsFilePath, tempRoot, cleanup } = await merging();
      const preferencesFile = path.join(tempRoot, 'preferences.json');
      try {
        await runtime.persistSettings({ lightThemeId: 'old', lastDirectory: '/kept' });
        // An editor outside the app changes both files directly.
        const preferences = await readJson(preferencesFile);
        preferences.fields.lightThemeId = { value: 'outside-light', updatedAt: 2 };
        await fsPromises.writeFile(preferencesFile, JSON.stringify(preferences));
        await fsPromises.writeFile(settingsFilePath, JSON.stringify({ ...await readJson(settingsFilePath), desktopLocalPort: 4321 }));
        await runtime.persistSettings({ fontSize: 120, lightThemeId: 'mine' });
        const settings = await runtime.readSettingsFromDisk();
        expect(settings.fontSize).toBe(120);
        expect(settings.lightThemeId).toBe('mine');
        expect(settings.desktopLocalPort).toBe(4321);
      } finally { await cleanup(); }
    });

    it('never wipes projects when settings.json is torn mid-write outside', async () => {
      const { runtime, settingsFilePath, tempRoot, cleanup } = await merging();
      const projectDir = path.join(tempRoot, 'work');
      await fsPromises.mkdir(projectDir);
      try {
        await runtime.persistSettings({ projects: [{ id: 'p1', path: projectDir }], lastDirectory: projectDir });
        const before = await readJson(settingsFilePath);
        expect(before.projects).toHaveLength(1);
        // A torn file stands in for one another program holds open mid-replace.
        await fsPromises.writeFile(settingsFilePath, '{"projects":[{"id":"p1"');
        // Saves must fail rather than replace the file with a partial read.
        await expect(runtime.persistSettings({ fontSize: 120 })).rejects.toThrow();
        expect(await fsPromises.readFile(settingsFilePath, 'utf8')).toBe('{"projects":[{"id":"p1"');
        // Reads serve the last valid snapshot: the project list survives.
        const settings = await runtime.readSettingsFromDisk();
        expect(settings.projects).toEqual([expect.objectContaining({ path: projectDir })]);
      } finally { await cleanup(); }
    });

    it('keeps the last valid enablement snapshot across a settings read failure', async () => {
      const { runtime, tempRoot, cleanup } = await merging();
      const preferencesFile = path.join(tempRoot, 'preferences.json');
      try {
        await runtime.persistSettings({ agentTerminalToolEnabled: true, desktopKeepAwakeEnabled: true });
        const healthy = runtime.readValidSettingsSnapshot();
        expect(healthy.unreadable).toBe(false);
        expect(healthy.settings.agentTerminalToolEnabled).toBe(true);
        expect(healthy.settings.desktopKeepAwakeEnabled).toBe(true);

        // A torn preferences file must not flip its keys to file-absent
        // defaults: the default-off terminal key stays true, and instance
        // content (the device key) survives beside it.
        const validPreferences = await fsPromises.readFile(preferencesFile, 'utf8');
        await fsPromises.writeFile(preferencesFile, '{"fields":{"agentTerminalToolEnabled":{"value": tru');
        await runtime.readSettingsFromDisk().catch(() => { });
        const torn = runtime.readValidSettingsSnapshot();
        expect(torn.unreadable).toBe(true);
        expect(torn.settings.agentTerminalToolEnabled).toBe(true);
        expect(torn.settings.desktopKeepAwakeEnabled).toBe(true);

        // A repaired file restores a healthy read on its own content.
        const repairedPreferences = JSON.parse(validPreferences);
        repairedPreferences.fields.agentTerminalToolEnabled = { value: false, updatedAt: 9 };
        await fsPromises.writeFile(preferencesFile, JSON.stringify(repairedPreferences));
        await runtime.readSettingsFromDisk();
        const repaired = runtime.readValidSettingsSnapshot();
        expect(repaired.unreadable).toBe(false);
        expect(repaired.settings.agentTerminalToolEnabled).toBe(false);
      } finally { await cleanup(); }
    });

    it('keeps last valid preference fields in the migrated read across a preferences read failure', async () => {
      const { runtime, tempRoot, cleanup } = await merging();
      const preferencesFile = path.join(tempRoot, 'preferences.json');
      try {
        await runtime.persistSettings({ agentTerminalToolEnabled: true, desktopKeepAwakeEnabled: true });
        const healthy = await runtime.readSettingsFromDiskMigrated();
        expect(healthy.agentTerminalToolEnabled).toBe(true);
        expect(healthy.desktopKeepAwakeEnabled).toBe(true);

        await fsPromises.writeFile(preferencesFile, '{"fields":{"agentTerminalToolEnabled":{"value": tru');
        const torn = await runtime.readSettingsFromDiskMigrated();
        expect(torn.agentTerminalToolEnabled).toBe(true);
        expect(torn.desktopKeepAwakeEnabled).toBe(true);
      } finally { await cleanup(); }
    });

    it('restores a missing preferences.json from its last valid content on the next save', async () => {
      const { runtime, tempRoot, cleanup } = await merging();
      const preferencesFile = path.join(tempRoot, 'preferences.json');
      try {
        await runtime.persistSettings({ lightThemeId: 'kept' });
        await fsPromises.rm(preferencesFile);
        await runtime.persistSettings({ darkThemeId: 'mine' });
        const fields = (await readJson(preferencesFile)).fields;
        expect(fields.lightThemeId.value).toBe('kept');
        expect(fields.darkThemeId.value).toBe('mine');
      } finally { await cleanup(); }
    });

    it('keeps explicit usage and effort resets across a save, mirror edit and reload', async () => {
      const { mergePersistedSettings, sanitizeSettingsUpdate } = createSettingsHelpers({});
      const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime({ mergePersistedSettings, sanitizeSettingsUpdate });
      const original = {
        recentEfforts: { model: ['high'] }, lastUsedEfforts: { model: null },
        usageSelectedModels: { github: ['model'] }, usageExpandedFamilies: { github: ['family'] },
      };
      const keys = Object.keys(original);
      const cleared = Object.fromEntries(keys.map((key) => [key, {}]));
      const readProfile = async () => {
        const { fields } = await readJson(path.join(tempRoot, 'preferences.json'));
        return Object.fromEntries(keys.map((key) => [key, fields[key]?.value]));
      };
      try {
        await runtime.persistSettings(original);
        for (const bad of [null, [], { model: 42 }, { model: [false] }]) {
          await runtime.persistSettings(Object.fromEntries(keys.map((key) => [key, bad])));
          expect(await readProfile()).toEqual(original);
        }
        await runtime.persistSettings({ recentEfforts: {}, usageSelectedModels: { github: [] } });
        expect(await readProfile()).toEqual({ ...original, recentEfforts: {}, usageSelectedModels: {} });
        await fsPromises.writeFile(settingsFilePath, JSON.stringify({ ...await readJson(settingsFilePath), ...cleared }));
        await runtime.reconcileExternalSettings({ source: 'settings', changedKeys: keys });
        await runtime.persistSettings({ fontSize: 120 });
        expect(await readProfile()).toEqual(cleared);
        const mirror = await readJson(settingsFilePath);
        expect(Object.fromEntries(keys.map((key) => [key, mirror[key]]))).toEqual(cleared);
        const reloaded = await createRuntime({ existingRoot: tempRoot, mergePersistedSettings, sanitizeSettingsUpdate });
        const settings = await reloaded.runtime.readSettingsFromDisk();
        expect(Object.fromEntries(keys.map((key) => [key, settings[key]]))).toEqual(cleared);
      } finally { await cleanup(); }
    });

    it('reconciles a legacy mirror profile edit into preferences and reports the changed keys', async () => {
      const { runtime, settingsFilePath, tempRoot, cleanup } = await merging();
      try {
        await runtime.persistSettings({ lightThemeId: 'old' });
        await fsPromises.writeFile(settingsFilePath, JSON.stringify({ ...await readJson(settingsFilePath), darkThemeId: 'outside-dark' }));
        const changes = await runtime.reconcileExternalSettings({ source: 'settings', changedKeys: ['darkThemeId'] });
        expect(changes).toEqual(expect.arrayContaining([
          expect.objectContaining({ source: 'settings', changedKeys: ['darkThemeId'] }),
        ]));
        expect((await runtime.readSettingsFromDisk()).darkThemeId).toBe('outside-dark');
        const fields = (await readJson(path.join(tempRoot, 'preferences.json'))).fields;
        expect(fields.darkThemeId?.value).toBe('outside-dark');
      } finally { await cleanup(); }
    });

    it('takes an edit in when the reconcile runs after the save in the queue', async () => {
      const { runtime, tempRoot, cleanup } = await merging();
      const preferencesFile = path.join(tempRoot, 'preferences.json');
      try {
        await runtime.persistSettings({ lightThemeId: 'orig' });
        // The save goes first in the queue; the outside edit lands while it writes.
        const save = runtime.persistSettings({ darkThemeId: 'user-pick' });
        const preferences = JSON.parse(await fsPromises.readFile(preferencesFile, 'utf8'));
        preferences.fields.lightThemeId = { value: 'outside', updatedAt: 5000 };
        await fsPromises.writeFile(preferencesFile, JSON.stringify(preferences));
        await save;
        // The watcher now fires and reconciliation runs AFTER the save.
        await runtime.reconcileExternalSettings({ source: 'preferences', changedKeys: ['lightThemeId'] });
        const after = await runtime.readSettingsFromDisk();
        expect(after.darkThemeId).toBe('user-pick');
        expect(after.lightThemeId).toBe('outside');
      } finally { await cleanup(); }
    });

    it('saves the user key when an outside edit lands just before the save', async () => {
      const { runtime, tempRoot, cleanup } = await merging();
      const preferencesFile = path.join(tempRoot, 'preferences.json');
      try {
        await runtime.persistSettings({ lightThemeId: 'orig' });
        const preferences = JSON.parse(await fsPromises.readFile(preferencesFile, 'utf8'));
        preferences.fields.lightThemeId = { value: 'outside', updatedAt: 5000 };
        await fsPromises.writeFile(preferencesFile, JSON.stringify(preferences));
        await runtime.persistSettings({ darkThemeId: 'user-pick' });
        const after = await runtime.readSettingsFromDisk();
        expect(after.darkThemeId).toBe('user-pick');
        expect(after.lightThemeId).toBe('outside');
      } finally { await cleanup(); }
    });

    it('keeps the user key when the outside edit lands mid-write and the reconcile follows', async () => {
      // Mirror of the observed live-server loss: the edit lands after the save's
      // read but before publication; the conflict retry and the following
      // reconcile must still end with both keys on disk.
      let armed = true;
      const fs = {
        ...fsPromises, writeFile: async (file, text, options) => {
          await fsPromises.writeFile(file, text, options);
          if (armed && path.basename(file).startsWith('settings.json.tmp-')) {
            armed = false;
            const preferencesFile = path.join(path.dirname(file), 'preferences.json');
            const preferences = JSON.parse(await fsPromises.readFile(preferencesFile, 'utf8'));
            preferences.fields.lightThemeId = { value: 'outside', updatedAt: 5000 };
            await fsPromises.writeFile(preferencesFile, JSON.stringify(preferences));
          }
        }
      };
      const { runtime, cleanup } = await merging({ fs });
      try {
        await runtime.persistSettings({ lightThemeId: 'orig' });
        armed = true;
        await runtime.persistSettings({ darkThemeId: 'user-pick' });
        await runtime.reconcileExternalSettings({ source: 'preferences', changedKeys: ['lightThemeId'] });
        const after = await runtime.readSettingsFromDisk();
        expect(after.darkThemeId).toBe('user-pick');
        expect(after.lightThemeId).toBe('outside');
      } finally { await cleanup(); }
    });

    it('keeps a save made while a read is writing a migration', async () => {
      let hold = false;
      let release;
      const released = new Promise((resolve) => { release = resolve; });
      let reached;
      const held = new Promise((resolve) => { reached = resolve; });
      const fs = {
        ...fsPromises, rename: async (from, to) => {
          if (hold && path.basename(to) === 'settings.json') {
            hold = false;
            reached();
            await released;
          }
          return fsPromises.rename(from, to);
        }
      };
      const { runtime, settingsFilePath, cleanup } = await merging({ fs });
      try {
        await fsPromises.writeFile(settingsFilePath, JSON.stringify({ approvedDirectories: ['/old'] }));
        hold = true;
        const read = runtime.readSettingsFromDiskMigrated();
        await held;
        const save = runtime.persistSettings({ lightThemeId: 'saved' });
        for (let turn = 0; turn < 30; turn += 1) await runtime.readSettingsFromDisk();
        release();
        await read;
        await expect(save).resolves.toMatchObject({ lightThemeId: 'saved' });
        const after = await runtime.readSettingsFromDisk();
        expect(after.lightThemeId).toBe('saved');
        expect(after).not.toHaveProperty('approvedDirectories');
      } finally { release(); await cleanup(); }
    });
  });

  it('reads the latest document for each feature write and recovers from a failed mutation', async () => {
    const { runtime, cleanup } = await createRuntime();
    try {
      await expect(runtime.updateSettingsFromDisk(() => { throw new Error('failed feature'); })).rejects.toThrow('failed feature');
      await Promise.all([
        runtime.updateSettingsFromDisk((current) => ({ ...current, publicOrigin: 'https://host.example' })),
        runtime.updateSettingsFromDisk((current) => ({ ...current, privateRelay: { enabled: false } })),
      ]);
      expect(await runtime.readSettingsFromDisk()).toMatchObject({ publicOrigin: 'https://host.example', privateRelay: { enabled: false } });
    } finally { await cleanup(); }
  });

  it('round-trips both archived-only retention states through instance settings', async () => {
    const { runtime, settingsFilePath, cleanup } = await createRuntime();
    try {
      for (const sessionRetentionOnlyArchived of [true, false]) {
        const settings = { sessionRetentionOnlyArchived, sessionRetentionAction: 'delete', autoDeleteAfterDays: 30 };
        await runtime.persistSettings(settings);
        expect(await runtime.readSettingsFromDisk()).toEqual(settings);
        expect(JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'))).toEqual(settings);
      }
    } finally {
      await cleanup();
    }
  });

  it('turns a stored last directory into a project only while one is stored', async () => {
    const { runtime, tempRoot, cleanup } = await createRuntime();
    try {
      const directory = path.join(tempRoot, 'removed-project');
      await fsPromises.mkdir(directory);
      // The legacy migration: no projects, a last directory on disk.
      await runtime.writeSettingsToDisk({ projects: [], lastDirectory: directory });
      expect((await runtime.readSettingsFromDiskMigrated()).projects).toEqual([
        expect.objectContaining({ path: directory }),
      ]);
      // Removing the last project forgets the last directory with ''.
      await runtime.writeSettingsToDisk({ projects: [], lastDirectory: '' });
      expect((await runtime.readSettingsFromDiskMigrated()).projects).toEqual([]);
    } finally {
      await cleanup();
    }
  });

  it('does not migrate a legacy last directory whose folder does not answer', async () => {
    const { runtime, cleanup } = await createRuntime();
    const spy = vi.spyOn(directoryReachability, 'isUnreachable').mockImplementation(async (directory) => directory.startsWith('/offline'));
    try {
      await runtime.writeSettingsToDisk({ projects: [], lastDirectory: '/offline/share/project' });
      const migrated = await runtime.readSettingsFromDiskMigrated();
      expect(migrated.projects).toEqual([]);
      expect(migrated.lastDirectory).toBe('/offline/share/project');
    } finally {
      spy.mockRestore();
      await cleanup();
    }
  });

  it('keeps a project added outside while folders are checked at startup', async () => {
    // A canonical-path refresh can run while another machine or process adds a
    // project: the migration must re-read the file after the refresh instead of
    // clobbering the addition with its pre-refresh copy.
    let outside;
    let injected = false;
    const refreshCanonicalPaths = async () => {
      if (injected) return;
      injected = true;
      const current = JSON.parse(await fsPromises.readFile(harness.settingsFilePath, 'utf8'));
      await harness.runtime.writeSettingsToDisk({ ...current, projects: [{ id: 'outside', path: outside, addedAt: 1, lastOpenedAt: 1 }] });
    };
    const harness = await createRuntime({ refreshCanonicalPaths });
    try {
      outside = path.join(harness.tempRoot, 'outside-project');
      await fsPromises.mkdir(outside, { recursive: true });
      await harness.runtime.writeSettingsToDisk({ projects: [], lastDirectory: '' });
      await harness.runtime.readSettingsFromDiskMigrated();
      const saved = JSON.parse(await fsPromises.readFile(harness.settingsFilePath, 'utf8'));
      expect(saved.projects).toEqual([expect.objectContaining({ path: outside })]);
      expect(saved.projects).toHaveLength(1);
    } finally {
      await harness.cleanup();
    }
  });

  it('never auto-promotes canonical or aliased managed chat directories, including after restart', async () => {
    const { runtime, tempRoot, managedChatsRoot, cleanup } = await createRuntime();
    try {
      const physicalRoot = path.join(tempRoot, 'physical-chats');
      const directory = path.join(physicalRoot, 'day', 'session-one');
      await fsPromises.mkdir(directory, { recursive: true });
      await fsPromises.symlink(physicalRoot, managedChatsRoot, 'dir');
      const alias = path.join(tempRoot, 'chat-alias');
      await fsPromises.symlink(directory, alias, 'dir');
      for (const lastDirectory of [managedChatsRoot, directory, path.join(managedChatsRoot, 'day', 'session-one'), alias]) {
        await runtime.writeSettingsToDisk({ projects: [], lastDirectory, activeProjectId: 'stale-project' });
        const migrated = await runtime.readSettingsFromDiskMigrated();
        expect(migrated.projects).toEqual([]);
        expect(migrated.activeProjectId).toBeUndefined();
        expect(migrated.lastDirectory).toBe(lastDirectory);
        const restarted = await createRuntime({ existingRoot: tempRoot });
        expect((await restarted.runtime.readSettingsFromDiskMigrated()).projects).toEqual([]);
      }
    } finally {
      await cleanup();
    }
  });

  it('preserves explicit overlapping projects and promotes ordinary directories beside or aliased outside the managed root', async () => {
    const { runtime, managedChatsRoot, cleanup } = await createRuntime();
    try {
      await fsPromises.mkdir(managedChatsRoot);
      const explicit = { id: createProjectIdFromPath(managedChatsRoot), path: managedChatsRoot, addedAt: 1, lastOpenedAt: 1 };
      await runtime.writeSettingsToDisk({ projects: [explicit], activeProjectId: explicit.id, lastDirectory: managedChatsRoot });
      expect((await runtime.readSettingsFromDiskMigrated()).projects).toEqual([explicit]);
      const ordinary = `${managedChatsRoot}-project`;
      await fsPromises.mkdir(ordinary);
      const alias = path.join(managedChatsRoot, 'external-project');
      await fsPromises.symlink(ordinary, alias, 'dir');
      for (const lastDirectory of [ordinary, alias]) {
        await runtime.writeSettingsToDisk({ projects: [], lastDirectory });
        expect((await runtime.readSettingsFromDiskMigrated()).projects).toEqual([
          expect.objectContaining({ path: lastDirectory }),
        ]);
      }
    } finally {
      await cleanup();
    }
  });

  it('uses OhPiChamber themes when a new install has no theme preferences', async () => {
    const { runtime, cleanup } = await createRuntime();
    try {
      await expect(runtime.readSettingsFromDiskMigrated()).resolves.toMatchObject({
        lightThemeId: 'ohpichamber-light',
        darkThemeId: 'ohpichamber-dark',
      });
    } finally {
      await cleanup();
    }
  });

  it('preserves existing theme preferences during theme migration', async () => {
    const { runtime, settingsFilePath, cleanup } = await createRuntime();
    try {
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({
        lightThemeId: 'flexoki-light',
        darkThemeId: 'flexoki-dark',
      }), 'utf8');

      await expect(runtime.readSettingsFromDiskMigrated()).resolves.toMatchObject({
        lightThemeId: 'flexoki-light',
        darkThemeId: 'flexoki-dark',
      });
    } finally {
      await cleanup();
    }
  });

  it('round-trips shared sidebar preferences through preferences.json', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    const preferences = {
      sidebarProjectDisplayMode: 'single',
      sidebarGrouping: 'time',
      sidebarProjectSortOrder: 'date-added',
      sidebarShowChatsSection: false,
    };
    try {
      await runtime.persistSettings(preferences);

      await expect(runtime.readSettingsFromDisk()).resolves.toEqual(preferences);
      // Profile keys live in preferences.json; settings.json keeps a legacy copy for older builds.
      expect(JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'))).toEqual(preferences);
      const stored = JSON.parse(await fsPromises.readFile(path.join(tempRoot, 'preferences.json'), 'utf8'));
      expect(Object.fromEntries(Object.entries(stored.fields).map(([key, entry]) => [key, entry.value]))).toEqual(preferences);
    } finally {
      await cleanup();
    }
  });

  it.skipIf(process.platform === 'win32')('writes settings with restrictive directory and file permissions', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      await runtime.writeSettingsToDisk({ desktopUiPassword: 'secret' });

      expect((await fsPromises.stat(tempRoot)).mode & 0o777).toBe(0o700);
      expect((await fsPromises.stat(settingsFilePath)).mode & 0o777).toBe(0o600);
    } finally {
      await cleanup();
    }
  });

  it('only remaps project plan paths within the migrated storage directory', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      const projectPath = path.join(tempRoot, 'project');
      const oldProjectId = 'legacy-project-id';
      const newProjectId = createProjectIdFromPath(projectPath);
      const projectsRoot = path.join(path.dirname(settingsFilePath), 'projects');
      const oldStorageDir = path.join(projectsRoot, oldProjectId);
      const newStorageDir = path.join(projectsRoot, newProjectId);
      const siblingStorageDir = `${oldStorageDir}-sibling`;

      await fsPromises.mkdir(projectPath, { recursive: true });
      await fsPromises.mkdir(projectsRoot, { recursive: true });
      await fsPromises.writeFile(
        settingsFilePath,
        JSON.stringify({
          projects: [{ id: oldProjectId, path: projectPath, addedAt: 1, lastOpenedAt: 1 }],
          activeProjectId: oldProjectId,
        }, null, 2),
        'utf8',
      );
      await fsPromises.writeFile(
        path.join(projectsRoot, `${oldProjectId}.json`),
        JSON.stringify({
          projectPlanFiles: [
            { id: 'inside', path: path.join(oldStorageDir, 'plans', 'inside.md') },
            { id: 'sibling', path: path.join(siblingStorageDir, 'plans', 'outside.md') },
          ],
        }, null, 2),
        'utf8',
      );

      await runtime.readSettingsFromDiskMigrated();

      const migratedConfig = JSON.parse(await fsPromises.readFile(path.join(projectsRoot, `${newProjectId}.json`), 'utf8'));
      expect(migratedConfig.projectPlanFiles).toEqual([
        { id: 'inside', path: path.join(newStorageDir, 'plans', 'inside.md') },
        { id: 'sibling', path: path.join(siblingStorageDir, 'plans', 'outside.md') },
      ]);
    } finally {
      await cleanup();
    }
  });

  it('migrates a legacy id into the bounded file of a project whose path is too long for a file name', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    try {
      const projectPath = path.join(tempRoot, 'a'.repeat(160));
      const oldProjectId = 'legacy-project-id';
      const newProjectId = createProjectIdFromPath(projectPath);
      expect(newProjectId.length).toBeGreaterThan(200);
      const projectsRoot = path.join(path.dirname(settingsFilePath), 'projects');
      const boundedPath = path.join(projectsRoot, `${projectConfigFileStemOf(newProjectId)}.json`);
      expect(path.basename(boundedPath).startsWith('path_sha256_')).toBe(true);

      await fsPromises.mkdir(projectPath, { recursive: true });
      await fsPromises.mkdir(projectsRoot, { recursive: true });
      await fsPromises.writeFile(
        settingsFilePath,
        JSON.stringify({
          projects: [{ id: oldProjectId, path: projectPath, addedAt: 1, lastOpenedAt: 1 }],
          activeProjectId: oldProjectId,
        }, null, 2),
        'utf8',
      );
      await fsPromises.writeFile(
        path.join(projectsRoot, `${oldProjectId}.json`),
        JSON.stringify({ 'setup-worktree': ['bun install'] }, null, 2),
        'utf8',
      );

      const settings = await runtime.readSettingsFromDiskMigrated();

      expect(settings.projects[0].id).toBe(newProjectId);
      const migratedConfig = JSON.parse(await fsPromises.readFile(boundedPath, 'utf8'));
      expect(migratedConfig['setup-worktree']).toEqual(['bun install']);
      await expect(fsPromises.readFile(path.join(projectsRoot, `${oldProjectId}.json`), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      // A second pass sees the bounded file beside the settings; it is the
      // project's own file, not a stray from the random-id era.
      await runtime.readSettingsFromDiskMigrated();
      expect(JSON.parse(await fsPromises.readFile(boundedPath, 'utf8'))['setup-worktree']).toEqual(['bun install']);
      expect(warn.mock.calls.some((call) => String(call[0]).includes('orphan'))).toBe(false);
    } finally {
      warn.mockRestore();
      await cleanup();
    }
  });

  it('preserves the original if atomic settings replacement remains blocked', async () => {
    const tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-runtime-'));
    const settingsFilePath = path.join(tempRoot, 'settings.json');
    const wrappedFs = {
      ...fsPromises,
      rename: async () => {
        const error = new Error('operation not permitted');
        error.code = 'EPERM';
        throw error;
      },
    };
    const runtime = createSettingsRuntime({
      fsPromises: wrappedFs,
      path,
      crypto,
      SETTINGS_FILE_PATH: settingsFilePath,
      sanitizeProjects: (projects) => Array.isArray(projects) ? projects : [],
      sanitizeSettingsUpdate: (settings) => settings,
      mergePersistedSettings: (_current, changes) => changes,
      normalizeSettingsPaths: (settings) => ({ settings, changed: false }),
      normalizeStringArray: (values) => Array.isArray(values) ? values.filter((value) => typeof value === 'string') : [],
      formatSettingsResponse: (settings) => settings,
      resolveDirectoryCandidate: (value) => value,
      normalizeManagedRemoteTunnelHostname: (value) => value,
      normalizeManagedRemoteTunnelPresets: (value) => value,
      normalizeManagedRemoteTunnelPresetTokens: (value) => value,
      syncManagedRemoteTunnelConfigWithPresets: async () => { },
      upsertManagedRemoteTunnelToken: async () => { },
    });

    try {
      const original = JSON.stringify({ projects: [{ id: 'keep' }] });
      await fsPromises.writeFile(settingsFilePath, original);
      await expect(runtime.writeSettingsToDisk({ theme: 'dark' })).rejects.toMatchObject({ code: 'EPERM' });
      await expect(fsPromises.readFile(settingsFilePath, 'utf8')).resolves.toBe(original);
      expect(await fsPromises.readdir(tempRoot)).toEqual(['settings.json']);
    } finally {
      await fsPromises.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('moves project storage into the bounded folder when the canonical id is too long for a folder name', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      const projectPath = path.join(tempRoot, `${'segment-'.repeat(18)}`, 'demo-repo');
      const oldProjectId = 'legacy-project-id';
      const newProjectId = createProjectIdFromPath(projectPath);
      const stem = projectConfigFileStemOf(newProjectId);
      expect(newProjectId.length).toBeGreaterThan(240);
      expect(stem).not.toBe(newProjectId);
      const projectsRoot = path.join(path.dirname(settingsFilePath), 'projects');
      const oldStorageDir = path.join(projectsRoot, oldProjectId);
      const newStorageDir = path.join(projectsRoot, stem);

      await fsPromises.mkdir(projectPath, { recursive: true });
      await fsPromises.mkdir(path.join(oldStorageDir, 'plans'), { recursive: true });
      await fsPromises.writeFile(path.join(oldStorageDir, 'context.json'), JSON.stringify({ version: 2, notes: [], todos: [{ id: 't1', text: 'keep', completed: false, createdAt: 1 }], plans: [] }), 'utf8');
      await fsPromises.writeFile(path.join(oldStorageDir, 'plans', 'inside.md'), '# Inside\n', 'utf8');
      await fsPromises.writeFile(path.join(oldStorageDir, 'memory.json'), JSON.stringify({ version: 1, entries: [] }), 'utf8');
      await fsPromises.writeFile(
        settingsFilePath,
        JSON.stringify({
          projects: [{ id: oldProjectId, path: projectPath, addedAt: 1, lastOpenedAt: 1 }],
          activeProjectId: oldProjectId,
        }, null, 2),
        'utf8',
      );
      await fsPromises.writeFile(
        path.join(projectsRoot, `${oldProjectId}.json`),
        JSON.stringify({ projectPlanFiles: [{ id: 'inside', path: path.join(oldStorageDir, 'plans', 'inside.md') }] }, null, 2),
        'utf8',
      );

      const settings = await runtime.readSettingsFromDiskMigrated();

      expect(settings.projects.map((project) => project.id)).toEqual([newProjectId]);
      const migratedConfig = JSON.parse(await fsPromises.readFile(path.join(projectsRoot, `${stem}.json`), 'utf8'));
      expect(migratedConfig.projectPlanFiles).toEqual([{ id: 'inside', path: path.join(newStorageDir, 'plans', 'inside.md') }]);
      expect(JSON.parse(await fsPromises.readFile(path.join(newStorageDir, 'context.json'), 'utf8')).todos).toHaveLength(1);
      await fsPromises.access(path.join(newStorageDir, 'plans', 'inside.md'));
      await fsPromises.access(path.join(newStorageDir, 'memory.json'));
      expect((await fsPromises.readdir(projectsRoot)).sort()).toEqual([stem, `${stem}.json`]);
    } finally {
      await cleanup();
    }
  });

  it('moves a folder an older build created under a raw id that still fit a folder name into the bounded folder', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      // Long enough for the bounded name, short enough that an older build
      // could still have created `<id>/` on this filesystem. The temp root
      // differs per OS (a few characters on Linux runners, dozens on macOS),
      // so pad to a fixed path length instead of a fixed segment.
      const projectPathLength = 170;
      const segment = 'x'.repeat(Math.max(1, projectPathLength - path.join(tempRoot, 'demo-repo').length - 1));
      const projectPath = path.join(tempRoot, segment, 'demo-repo');
      const projectId = createProjectIdFromPath(projectPath);
      const stem = projectConfigFileStemOf(projectId);
      expect(projectId.length).toBeGreaterThan(200);
      expect(projectId.length).toBeLessThanOrEqual(255);
      expect(stem).not.toBe(projectId);
      const projectsRoot = path.join(path.dirname(settingsFilePath), 'projects');
      const rawStorageDir = path.join(projectsRoot, projectId);
      const boundedStorageDir = path.join(projectsRoot, stem);

      await fsPromises.mkdir(projectPath, { recursive: true });
      await fsPromises.mkdir(path.join(rawStorageDir, 'plans'), { recursive: true });
      await fsPromises.writeFile(path.join(rawStorageDir, 'context.json'), JSON.stringify({ version: 2, notes: [{ id: 'n1', body: 'old note', createdAt: 1, updatedAt: 1 }], todos: [], plans: [] }), 'utf8');
      await fsPromises.writeFile(path.join(rawStorageDir, 'plans', 'old.md'), '# Old\n', 'utf8');
      await fsPromises.writeFile(path.join(rawStorageDir, 'memory.json'), JSON.stringify({ version: 1, entries: [{ id: 'm1', title: 'Old memory', body: 'x', type: 'fact', createdAt: 1, updatedAt: 1 }] }), 'utf8');
      // The bounded folder already holds newer context: both sides survive.
      await fsPromises.mkdir(boundedStorageDir, { recursive: true });
      await fsPromises.writeFile(path.join(boundedStorageDir, 'context.json'), JSON.stringify({ version: 2, notes: [{ id: 'n2', body: 'new note', createdAt: 2, updatedAt: 2 }], todos: [], plans: [] }), 'utf8');
      await fsPromises.writeFile(
        settingsFilePath,
        JSON.stringify({ projects: [{ id: projectId, path: projectPath, addedAt: 1, lastOpenedAt: 1 }], activeProjectId: projectId }, null, 2),
        'utf8',
      );

      const settings = await runtime.readSettingsFromDiskMigrated();

      expect(settings.projects.map((project) => project.id)).toEqual([projectId]);
      const context = JSON.parse(await fsPromises.readFile(path.join(boundedStorageDir, 'context.json'), 'utf8'));
      expect(context.notes.map((note) => note.id).sort()).toEqual(['n1', 'n2']);
      await fsPromises.access(path.join(boundedStorageDir, 'plans', 'old.md'));
      expect(JSON.parse(await fsPromises.readFile(path.join(boundedStorageDir, 'memory.json'), 'utf8')).entries).toHaveLength(1);
      await expect(fsPromises.access(rawStorageDir)).rejects.toMatchObject({ code: 'ENOENT' });

      // A second startup finds nothing left to move.
      await runtime.readSettingsFromDiskMigrated();
      expect(JSON.parse(await fsPromises.readFile(path.join(boundedStorageDir, 'context.json'), 'utf8')).notes).toHaveLength(2);
    } finally {
      await cleanup();
    }
  });

  it('cleans up orphaned settings.json.tmp files during startup migration', async () => {
    const { runtime, settingsFilePath, cleanup } = await createRuntime();
    try {
      const settingsDir = path.dirname(settingsFilePath);
      const orphan1 = path.join(settingsDir, 'settings.json.tmp-1234-11111-abc');
      const orphan2 = path.join(settingsDir, 'settings.json.tmp-5678-22222-def');
      const unrelated = path.join(settingsDir, 'other-file.json');

      await fsPromises.writeFile(orphan1, '{"broken": true}', 'utf8');
      await fsPromises.writeFile(orphan2, '{"broken": true}', 'utf8');
      await fsPromises.writeFile(unrelated, '{"keep": true}', 'utf8');
      await fsPromises.writeFile(settingsFilePath, '{"theme": "light"}', 'utf8');

      await runtime.readSettingsFromDiskMigrated();

      const files = await fsPromises.readdir(settingsDir);
      expect(files).toContain('settings.json');
      expect(files).toContain('other-file.json');
      expect(files).not.toContain('settings.json.tmp-1234-11111-abc');
      expect(files).not.toContain('settings.json.tmp-5678-22222-def');
    } finally {
      await cleanup();
    }
  });

  it('writes the next save after one failed with a full disk', async () => {
    let failNextSettingsWrite = true;
    const fs = {
      ...fsPromises,
      writeFile: async (file, ...rest) => {
        if (failNextSettingsWrite && path.basename(String(file)).startsWith('settings.json.tmp-')) {
          failNextSettingsWrite = false;
          const error = new Error('ENOSPC: no space left on device, write');
          error.code = 'ENOSPC';
          throw error;
        }
        return fsPromises.writeFile(file, ...rest);
      },
    };
    const { runtime, settingsFilePath, cleanup } = await createRuntime({
      fs,
      mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    const log = vi.spyOn(console, 'log').mockImplementation(() => { });
    try {
      await expect(runtime.persistSettings({ lightThemeId: 'flexoki-light' })).rejects.toThrow('ENOSPC');
      await expect(runtime.persistSettings({ lastDirectory: '/work/a' })).resolves.toMatchObject({ lastDirectory: '/work/a' });
      const onDisk = JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'));
      expect(onDisk.lastDirectory).toBe('/work/a');
      expect((await runtime.readSettingsFromDisk()).lightThemeId).toBeUndefined();
    } finally {
      warn.mockRestore();
      log.mockRestore();
      await cleanup();
    }
  });

  it('writes a save already queued behind one that fails with a full disk', async () => {
    let failNextSettingsWrite = true;
    const fs = {
      ...fsPromises,
      writeFile: async (file, ...rest) => {
        if (failNextSettingsWrite && path.basename(String(file)).startsWith('settings.json.tmp-')) {
          failNextSettingsWrite = false;
          const error = new Error('ENOSPC: no space left on device, write');
          error.code = 'ENOSPC';
          throw error;
        }
        return fsPromises.writeFile(file, ...rest);
      },
    };
    const { runtime, settingsFilePath, cleanup } = await createRuntime({
      fs,
      mergePersistedSettings: (current, changes) => ({ ...current, ...changes }),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    const log = vi.spyOn(console, 'log').mockImplementation(() => { });
    try {
      const first = runtime.persistSettings({ lightThemeId: 'flexoki-light' });
      const second = runtime.persistSettings({ lastDirectory: '/work/b' });
      await expect(first).rejects.toThrow('ENOSPC');
      await expect(second).resolves.toMatchObject({ lastDirectory: '/work/b' });
      const onDisk = JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'));
      expect(onDisk.lastDirectory).toBe('/work/b');
      expect((await runtime.readSettingsFromDisk()).lightThemeId).toBeUndefined();
    } finally {
      warn.mockRestore();
      log.mockRestore();
      await cleanup();
    }
  });

  it('removes temp file when writeSettingsToDisk encounters a write error', async () => {
    const tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-runtime-'));
    const settingsFilePath = path.join(tempRoot, 'settings.json');
    let capturedTmp = null;
    const wrappedFs = {
      ...fsPromises,
      rename: async (src) => {
        capturedTmp = src;
        const error = new Error('unexpected disk failure');
        error.code = 'EIO';
        throw error;
      },
    };
    const runtime = createSettingsRuntime({
      fsPromises: wrappedFs,
      path,
      crypto,
      SETTINGS_FILE_PATH: settingsFilePath,
      sanitizeProjects: (projects) => Array.isArray(projects) ? projects : [],
      sanitizeSettingsUpdate: (settings) => settings,
      mergePersistedSettings: (_current, changes) => changes,
      normalizeSettingsPaths: (settings) => ({ settings, changed: false }),
      normalizeStringArray: (values) => Array.isArray(values) ? values.filter((value) => typeof value === 'string') : [],
      formatSettingsResponse: (settings) => settings,
      resolveDirectoryCandidate: (value) => value,
      normalizeManagedRemoteTunnelHostname: (value) => value,
      normalizeManagedRemoteTunnelPresets: (value) => value,
      normalizeManagedRemoteTunnelPresetTokens: (value) => value,
      syncManagedRemoteTunnelConfigWithPresets: async () => { },
      upsertManagedRemoteTunnelToken: async () => { },
    });

    try {
      await expect(runtime.writeSettingsToDisk({ theme: 'dark' })).rejects.toThrow('unexpected disk failure');
      expect(capturedTmp).toBeTruthy();
      const files = await fsPromises.readdir(tempRoot);
      expect(files.some((f) => f.startsWith('settings.json.tmp-'))).toBe(false);
    } finally {
      await fsPromises.rm(tempRoot, { recursive: true, force: true });
    }
  });
  it('writes settings even when settings.json holds a removed legacy locale value, preserving unrelated keys', async () => {
    const realHelpers = createSettingsHelpers({
      normalizePathForPersistence: (value) => value,
      normalizeTunnelBootstrapTtlMs: (value) => value,
      normalizeTunnelSessionTtlMs: (value) => value,
      normalizeTunnelProvider: (value) => value,
      normalizeTunnelMode: (value) => value,
      normalizeOptionalPath: (value) => value,
      normalizeManagedRemoteTunnelHostname: (value) => value,
      normalizeManagedRemoteTunnelPresets: () => undefined,
      normalizeManagedRemoteTunnelPresetTokens: () => undefined,
      sanitizeTypographySizesPartial: () => undefined,
      normalizeStringArray: (input) => input,
      sanitizeModelRefs: () => undefined,
      sanitizeSkillCatalogs: () => undefined,
      sanitizeProjects: () => undefined,
    });
    const tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-runtime-'));
    const settingsFilePath = path.join(tempRoot, 'settings.json');
    await fsPromises.writeFile(
      settingsFilePath,
      JSON.stringify({ locale: 'de', inputHistoryLimit: 42, linearClientId: 'legacy-kept', someUnrelatedKey: 'kept' }, null, 2),
      'utf8',
    );
    const runtime = createSettingsRuntime({
      fsPromises,
      path,
      crypto,
      SETTINGS_FILE_PATH: settingsFilePath,
      sanitizeProjects: (projects) => Array.isArray(projects) ? projects : [],
      sanitizeSettingsUpdate: realHelpers.sanitizeSettingsUpdate,
      mergePersistedSettings: realHelpers.mergePersistedSettings,
      normalizeSettingsPaths: (settings) => ({ settings, changed: false }),
      normalizeStringArray: (values) => values,
      formatSettingsResponse: realHelpers.formatSettingsResponse,
      resolveDirectoryCandidate: (value) => value,
      managedChatsRoot: path.join(tempRoot, 'relocated-managed-chats'),
      normalizeManagedRemoteTunnelHostname: (value) => value,
      normalizeManagedRemoteTunnelPresets: (value) => value,
      normalizeManagedRemoteTunnelPresetTokens: (value) => value,
      syncManagedRemoteTunnelConfigWithPresets: async () => { },
      upsertManagedRemoteTunnelToken: async () => { },
    });
    try {
      const current = await runtime.readSettingsFromDisk();
      expect(current.locale).toBeUndefined();
      expect(current.inputHistoryLimit).toBe(42);

      await runtime.writeSettingsToDisk({ ...current, inputHistoryLimit: 100 });

      const onDisk = JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'));
      expect(onDisk.inputHistoryLimit).toBe(100);
      expect(onDisk.linearClientId).toBe('legacy-kept');
      expect(onDisk.someUnrelatedKey).toBe('kept');
    } finally {
      await fsPromises.rm(tempRoot, { recursive: true, force: true });
    }
  });
});

describe('settings runtime: preferences.json split', () => {
  const readJson = async (filePath) => JSON.parse(await fsPromises.readFile(filePath, 'utf8'));

  it.each([[true, 'queue'], [false, 'steer']])('migrates legacy queueModeEnabled=%j without losing unrelated fields', async (value, expected) => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime(createSettingsHelpers({}));
    const preferences = path.join(tempRoot, 'preferences.json');
    try {
      const original = { queueModeEnabled: value, inputHistoryLimit: 40, customKey: 'keep' };
      await fsPromises.writeFile(settingsFilePath, JSON.stringify(original));
      expect(await runtime.readSettingsFromDisk()).toMatchObject({ followUpBehavior: expected, inputHistoryLimit: 40 });
      expect(await readJson(settingsFilePath)).toEqual(original);
      expect(runtime.readValidSettingsSnapshot().settings.followUpBehavior).toBe(expected);
      const migrated = await runtime.readSettingsFromDiskMigrated();
      expect(migrated).not.toHaveProperty('queueModeEnabled');
      expect(await readJson(settingsFilePath)).toMatchObject({ followUpBehavior: expected, customKey: 'keep' });
      expect(await readJson(settingsFilePath)).not.toHaveProperty('queueModeEnabled');
      const { fields } = await readJson(preferences);
      expect(fields.followUpBehavior.value).toBe(expected);
      expect(fields.inputHistoryLimit.value).toBe(40);
      expect(fields).not.toHaveProperty('queueModeEnabled');
      await runtime.readSettingsFromDiskMigrated();
      expect((await readJson(preferences)).fields).toEqual(fields);
      await expect(fsPromises.stat(path.join(tempRoot, 'settings.legacy-profile.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await cleanup(); }
  });

  it.each([
    [{ queueModeEnabled: { value: false, updatedAt: 10 } }, 'steer'],
    [{ queueModeEnabled: { value: false, updatedAt: 10 }, followUpBehavior: { value: 'queue', updatedAt: 20 } }, 'queue'],
  ])('prefers the profile over the mirror, then modern over legacy within it (%j)', async (fields, expected) => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime(createSettingsHelpers({}));
    const preferences = path.join(tempRoot, 'preferences.json');
    try {
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ followUpBehavior: 'queue' }));
      await fsPromises.writeFile(preferences, JSON.stringify({ version: 1, fields }));
      expect((await runtime.readSettingsFromDisk()).followUpBehavior).toBe(expected);
      await runtime.persistSettings({ inputHistoryLimit: 19 });
      const saved = (await readJson(preferences)).fields;
      expect(saved.followUpBehavior.value).toBe(expected);
      expect(saved).not.toHaveProperty('queueModeEnabled');
      expect(await readJson(settingsFilePath)).toMatchObject({ followUpBehavior: expected, inputHistoryLimit: 19 });
    } finally { await cleanup(); }
  });

  it('backs up only displaced profile bases, never overwrites an earlier value and keeps the file private', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    const backup = path.join(tempRoot, 'settings.legacy-profile.json');
    const fields = {
      fontSize: { updatedAt: 1, surfaces: { mobile: { value: 130, updatedAt: 1 } } },
      inputHistoryLimit: { value: 30, updatedAt: 2 },
    };
    try {
      const original = {
        fontSize: 120, inputHistoryLimit: 20, lightThemeId: 'legacy', darkThemeId: 'same',
        projects: [], mobileKeyboardMode: 'native', arbitrary: 'ignored', managedRemoteTunnelPresetTokens: { demo: 'not-for-backup' },
      };
      await fsPromises.writeFile(settingsFilePath, JSON.stringify(original));
      await fsPromises.writeFile(path.join(tempRoot, 'preferences.json'), JSON.stringify({ version: 1, fields }));
      await fsPromises.writeFile(backup, JSON.stringify({ lightThemeId: 'first' }));
      await runtime.writeSettingsToDisk({ fontSize: 100, darkThemeId: 'same' });
      expect(await readJson(backup)).toEqual({ fontSize: 120, lightThemeId: 'first' });
      if (process.platform !== 'win32') expect((await fsPromises.stat(backup)).mode & 0o777).toBe(0o600);
      expect((await runtime.readSettingsFromDisk({ surface: 'mobile' })).fontSize).toBe(130);
    } finally { await cleanup(); }
  });

  it('preserves the legacy boolean before the modern preference displaces it', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime(createSettingsHelpers({}));
    try {
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ queueModeEnabled: false }));
      const fields = { followUpBehavior: { value: 'queue', updatedAt: 20 } };
      await fsPromises.writeFile(path.join(tempRoot, 'preferences.json'), JSON.stringify({ version: 1, fields }));
      expect((await runtime.readSettingsFromDiskMigrated()).followUpBehavior).toBe('queue');
      expect(await readJson(path.join(tempRoot, 'settings.legacy-profile.json'))).toEqual({ queueModeEnabled: false });
    } finally { await cleanup(); }
  });

  it('does not overwrite a corrupt backup or displace legacy keys if publishing the backup fails', async () => {
    const fs = {
      ...fsPromises,
      rename: async (source, target) => {
        if (target.endsWith('settings.legacy-profile.json')) throw new Error('backup write failed');
        await fsPromises.rename(source, target);
      },
    };
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime({ fs });
    const backup = path.join(tempRoot, 'settings.legacy-profile.json');
    const preferences = path.join(tempRoot, 'preferences.json');
    try {
      const original = { fontSize: 120 };
      const profile = { version: 1, fields: {} };
      await fsPromises.writeFile(settingsFilePath, JSON.stringify(original));
      await fsPromises.writeFile(preferences, JSON.stringify(profile));
      for (const [text, message] of [['{torn', 'malformed JSON'], ['[]', 'expected an object'], ['{"darkThemeId":"first"}', 'backup write failed']]) {
        await fsPromises.writeFile(backup, text);
        await expect(runtime.writeSettingsToDisk({ fontSize: 110 })).rejects.toThrow(message);
        expect(await fsPromises.readFile(backup, 'utf8')).toBe(text);
        expect(await readJson(settingsFilePath)).toEqual(original);
        expect(await readJson(preferences)).toEqual(profile);
        expect((await fsPromises.readdir(tempRoot)).filter((name) => name.includes('.tmp-'))).toEqual([]);
      }
    } finally { await cleanup(); }
  });

  it('does not seed a preferences file from a torn legacy document and retries after repair', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime(createSettingsHelpers({}));
    const preferences = path.join(tempRoot, 'preferences.json');
    try {
      await fsPromises.writeFile(settingsFilePath, '{"queueModeEnabled":');
      await runtime.readSettingsFromDiskMigrated();
      expect(runtime.readValidSettingsSnapshot().unreadable).toBe(true);
      await expect(fsPromises.stat(preferences)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await fsPromises.readFile(settingsFilePath, 'utf8')).toBe('{"queueModeEnabled":');
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ queueModeEnabled: false, fontSize: 110 }));
      await runtime.readSettingsFromDiskMigrated();
      expect((await readJson(preferences)).fields).toMatchObject({ followUpBehavior: { value: 'steer' }, fontSize: { value: 110 } });
    } finally { await cleanup(); }
  });

  it('seeds preferences.json from the profile keys of an existing settings.json and leaves that file intact', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      const legacy = { projects: [], fontSize: 110, themeId: 'ohpichamber-dark', desktopLanAccessEnabled: true };
      await fsPromises.writeFile(settingsFilePath, JSON.stringify(legacy));

      const merged = await runtime.readSettingsFromDisk();
      expect(merged).toMatchObject(legacy);

      const preferences = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(preferences.version).toBe(1);
      expect(Object.keys(preferences.fields).sort()).toEqual(['fontSize', 'themeId']);
      expect(preferences.fields.fontSize.value).toBe(110);
      expect(typeof preferences.fields.fontSize.updatedAt).toBe('number');
      expect(await readJson(settingsFilePath)).toEqual(legacy);
    } finally {
      await cleanup();
    }
  });

  it('routes profile keys to preferences.json, keeps a legacy copy of them in settings.json, and drops device keys', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      await runtime.persistSettings({ fontSize: 120, desktopLanAccessEnabled: true, mobileKeyboardMode: 'native' });

      const settings = await readJson(settingsFilePath);
      expect(settings.desktopLanAccessEnabled).toBe(true);
      // Older builds read only settings.json: the profile's base values stay there as a copy.
      expect(settings.fontSize).toBe(120);
      expect(settings).not.toHaveProperty('mobileKeyboardMode');

      const preferences = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(preferences.fields.fontSize.value).toBe(120);
      expect(preferences.fields).not.toHaveProperty('mobileKeyboardMode');
      expect(preferences.fields).not.toHaveProperty('desktopLanAccessEnabled');

      expect(await runtime.readSettingsFromDisk()).toMatchObject({ fontSize: 120, desktopLanAccessEnabled: true });
    } finally {
      await cleanup();
    }
  });

  it('keeps the timestamp of an unchanged profile key and restamps a changed one', async () => {
    const { runtime, tempRoot, cleanup } = await createRuntime();
    try {
      const preferencesPath = path.join(tempRoot, 'preferences.json');
      await runtime.persistSettings({ fontSize: 100, padding: 100 });
      const first = await readJson(preferencesPath);
      await new Promise((resolve) => setTimeout(resolve, 5));
      await runtime.persistSettings({ fontSize: 100, padding: 120 });
      const second = await readJson(preferencesPath);

      expect(second.fields.fontSize.updatedAt).toBe(first.fields.fontSize.updatedAt);
      expect(second.fields.padding.updatedAt).toBeGreaterThan(first.fields.padding.updatedAt);
      expect(second.fields.padding.value).toBe(120);
    } finally {
      await cleanup();
    }
  });

  it('publishes the initial preferences only once when startup readers overlap', async () => {
    const readerCount = 7;
    const initialReads = Promise.withResolvers();
    let completedReads = 0;
    const readFile = async (filePath, ...args) => {
      try {
        return await fsPromises.readFile(filePath, ...args);
      } finally {
        if (path.basename(filePath) === 'preferences.json') {
          if (++completedReads === readerCount) initialReads.resolve();
          await initialReads.promise;
        }
      }
    };
    const writeFile = vi.fn(fsPromises.writeFile);
    const { runtime, tempRoot, cleanup } = await createRuntime({ fs: { ...fsPromises, readFile, writeFile } });
    try {
      const results = await Promise.all(Array.from({ length: readerCount }, () => runtime.readSettingsFromDisk()));
      expect(results).toEqual(Array.from({ length: readerCount }, () => ({})));
      expect(writeFile.mock.calls.filter(([file]) => file.includes('preferences.json.tmp-'))).toHaveLength(1);
      expect(await readJson(path.join(tempRoot, 'preferences.json'))).toEqual({ version: 1, fields: {} });
    } finally {
      await cleanup();
    }
  });

  it.each([
    ['before', 1],
    ['during', 3],
  ])('preserves a save racing %s seed publication without a warning', async (phase, heldRead) => {
    let preferencesReads = 0;
    let releaseSeedRead;
    let seedReadHeld;
    const seedReadStarted = new Promise((resolve) => { seedReadHeld = resolve; });
    const release = new Promise((resolve) => { releaseSeedRead = resolve; });
    const fs = {
      ...fsPromises,
      readFile: (file, ...rest) => {
        const read = fsPromises.readFile(file, ...rest);
        if (path.basename(String(file)) !== 'preferences.json' || ++preferencesReads !== heldRead) return read;
        seedReadHeld();
        const settle = () => release;
        return read.then((value) => settle().then(() => value), (error) => settle().then(() => { throw error; }));
      },
    };
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime({ fs });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    try {
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ projects: [], fontSize: 110 }));
      const seeding = runtime.readSettingsFromDisk();
      await seedReadStarted;
      const saving = runtime.persistSettings({ fontSize: 120 });
      // Once the seed owns the lock, a competing save must wait for it.
      if (phase === 'before') await saving;
      else await fsPromises.access(`${settingsFilePath}.lock`);
      releaseSeedRead();

      expect(await seeding).toMatchObject({ fontSize: phase === 'before' ? 120 : 110 });
      await saving;
      expect(await runtime.readSettingsFromDisk()).toMatchObject({ fontSize: 120 });
      expect(warn).not.toHaveBeenCalled();
      expect((await readJson(path.join(tempRoot, 'preferences.json'))).fields.fontSize.value).toBe(120);
    } finally {
      releaseSeedRead();
      warn.mockRestore();
      await cleanup();
    }
  });

  it.each([
    ['NUL bytes', '\0'.repeat(2048)],
    ['nothing', ''],
    ['whitespace', ' \r\n'],
  ])('moves aside a preferences.json holding only %s, reseeds it and saves profile keys again', async (_label, blank) => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime({ mergePersistedSettings: (current, changes) => ({ ...current, ...changes }) });
    try {
      const preferencesPath = path.join(tempRoot, 'preferences.json');
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ projects: [], fontSize: 115 }));
      await fsPromises.writeFile(preferencesPath, blank);

      expect(await runtime.readSettingsFromDisk()).toMatchObject({ fontSize: 115 });
      await runtime.persistSettings({ notifyOnCompletion: false });

      expect((await readJson(preferencesPath)).fields).toMatchObject({ fontSize: { value: 115 }, notifyOnCompletion: { value: false } });
      const [backup, ...others] = runtime.takeSetAsideSettingsFiles();
      expect(others).toEqual([]);
      expect(backup).toMatch(/^preferences\.json\.damaged-/);
      expect(await fsPromises.readFile(path.join(tempRoot, backup), 'utf8')).toBe(blank);
      expect(runtime.takeSetAsideSettingsFiles()).toEqual([]);
    } finally {
      await cleanup();
    }
  });

  it('moves aside a settings.json holding only NUL bytes and saves again', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      await fsPromises.writeFile(settingsFilePath, '\0'.repeat(512));

      await runtime.readSettingsFromDiskMigrated();
      await runtime.persistSettings({ desktopKeepAwakeEnabled: true, fontSize: 120 });

      expect(await readJson(settingsFilePath)).toMatchObject({ desktopKeepAwakeEnabled: true, fontSize: 120 });
      const setAside = runtime.takeSetAsideSettingsFiles();
      expect(setAside).toHaveLength(1);
      expect(setAside[0]).toMatch(/^settings\.json\.damaged-/);
      expect(await fsPromises.readdir(tempRoot)).toContain(setAside[0]);
    } finally {
      await cleanup();
    }
  });

  it('treats an unreadable preferences.json as failure: no seed, no overwrite, profile writes refused, instance still served', async () => {
    const { runtime, settingsFilePath, tempRoot, cleanup } = await createRuntime();
    try {
      const preferencesPath = path.join(tempRoot, 'preferences.json');
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ desktopLanAccessEnabled: true }));
      await fsPromises.writeFile(preferencesPath, '{ not json');

      expect(await runtime.readSettingsFromDisk()).toEqual({ desktopLanAccessEnabled: true });

      await runtime.persistSettings({ fontSize: 130, desktopKeepAwakeEnabled: true });

      expect(await fsPromises.readFile(preferencesPath, 'utf8')).toBe('{ not json');
      const settings = await readJson(settingsFilePath);
      expect(settings.desktopKeepAwakeEnabled).toBe(true);
      // The refused profile write must not land in the legacy copy either.
      expect(settings).not.toHaveProperty('fontSize');
    } finally {
      await cleanup();
    }
  });
});

describe('settings runtime: per-surface profile keys', () => {
  it('persists chatFontSize per-surface and uiFontWeight in the base profile', async () => {
    const { runtime, tempRoot, cleanup } = await createMergingRuntime();
    try {
      await runtime.persistSettings({ chatFontSize: 100, uiFontWeight: 'regular' });
      await runtime.persistSettings({ chatFontSize: 120, uiFontWeight: 'strong' }, { surface: 'mobile' });

      const stored = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(stored.fields.chatFontSize.value).toBe(100);
      expect(stored.fields.chatFontSize.surfaces.mobile.value).toBe(120);
      expect(stored.fields.uiFontWeight.value).toBe('strong');
      expect(stored.fields.uiFontWeight.surfaces).toBeUndefined();

      expect((await runtime.readSettingsFromDisk({ surface: 'mobile' })).chatFontSize).toBe(120);
      expect((await runtime.readSettingsFromDisk({ surface: 'desktop' })).chatFontSize).toBe(100);
      expect((await runtime.readSettingsFromDisk({ surface: 'mobile' })).uiFontWeight).toBe('strong');
      expect((await runtime.readSettingsFromDisk({ surface: 'desktop' })).uiFontWeight).toBe('strong');
    } finally {
      await cleanup();
    }
  });

  const readJson = async (filePath) => JSON.parse(await fsPromises.readFile(filePath, 'utf8'));
  // These sequences persist several times; the default stub replaces the
  // document with the changes, the real merge keeps the current document.
  const createMergingRuntime = () => createRuntime({ mergePersistedSettings: (current, changes) => ({ ...current, ...changes }) });

  it('stores a per-surface key under the writing surface and leaves the base alone', async () => {
    const { runtime, tempRoot, cleanup } = await createMergingRuntime();
    try {
      await runtime.persistSettings({ fontSize: 100 }); // base (no surface): migrations and legacy callers
      await runtime.persistSettings({ fontSize: 130, showReasoningTraces: false }, { surface: 'mobile' });

      const stored = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(stored.fields.fontSize.value).toBe(100);
      expect(stored.fields.fontSize.surfaces.mobile.value).toBe(130);
      // Not per-surface: written to the base regardless of the surface.
      expect(stored.fields.showReasoningTraces.value).toBe(false);
      expect(stored.fields.showReasoningTraces.surfaces).toBeUndefined();

      expect((await runtime.readSettingsFromDisk({ surface: 'mobile' })).fontSize).toBe(130);
      expect((await runtime.readSettingsFromDisk({ surface: 'desktop' })).fontSize).toBe(100);
      expect((await runtime.readSettingsFromDisk()).fontSize).toBe(100);
      expect((await runtime.readSettingsFromDiskMigrated({ surface: 'mobile' })).fontSize).toBe(130);
    } finally {
      await cleanup();
    }
  });

  it('a per-surface key set only from one surface has no base and stays absent elsewhere', async () => {
    const { runtime, tempRoot, cleanup } = await createMergingRuntime();
    try {
      await runtime.persistSettings({ stickyUserHeader: false }, { surface: 'mobile' });
      const stored = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(stored.fields.stickyUserHeader).not.toHaveProperty('value');
      expect(stored.fields.stickyUserHeader.surfaces.mobile.value).toBe(false);
      expect((await runtime.readSettingsFromDisk({ surface: 'desktop' })).stickyUserHeader).toBeUndefined();
      expect((await runtime.readSettingsFromDisk({ surface: 'mobile' })).stickyUserHeader).toBe(false);
    } finally {
      await cleanup();
    }
  });

  it('a per-surface key set only from one surface survives writes from other surfaces and the base', async () => {
    const { runtime, tempRoot, cleanup } = await createMergingRuntime();
    try {
      await runtime.persistSettings({ chatWidth: 'wider' }, { surface: 'desktop' });
      await runtime.persistSettings({ showReasoningTraces: true }, { surface: 'web' });
      await runtime.persistSettings({ showReasoningTraces: false });
      const stored = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(stored.fields.chatWidth.surfaces.desktop.value).toBe('wider');
      expect((await runtime.readSettingsFromDisk({ surface: 'desktop' })).chatWidth).toBe('wider');
    } finally {
      await cleanup();
    }
  });

  it('a surface write of an unrelated key does not copy the resolved per-surface view into the file', async () => {
    const { runtime, tempRoot, cleanup } = await createMergingRuntime();
    try {
      await runtime.persistSettings({ fontSize: 100 });
      await runtime.persistSettings({ fontSize: 130 }, { surface: 'mobile' });
      await runtime.persistSettings({ showReasoningTraces: true }, { surface: 'mobile' });
      const stored = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(stored.fields.fontSize.value).toBe(100);
      expect(stored.fields.fontSize.surfaces.mobile.value).toBe(130);
      expect(stored.fields.fontSize.surfaces.desktop).toBeUndefined();
    } finally {
      await cleanup();
    }
  });

  it('ignores an unknown surface header value and writes the base', async () => {
    const { runtime, tempRoot, cleanup } = await createMergingRuntime();
    try {
      await runtime.persistSettings({ fontSize: 90 }, { surface: 'toaster' });
      const stored = await readJson(path.join(tempRoot, 'preferences.json'));
      expect(stored.fields.fontSize.value).toBe(90);
      expect(stored.fields.fontSize.surfaces).toBeUndefined();
    } finally {
      await cleanup();
    }
  });
});
