import { describe, expect, it } from 'vitest';
import fsPromises from 'fs/promises';
import os from 'os';
import path from 'path';
import { createSettingsFileState } from './settings-file-state.js';
import { createSettingsHelpers } from './settings-helpers.js';
import { serializePreferencesDocument } from './settings-files.js';

const createRealSanitizer = () => createSettingsHelpers({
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
}).sanitizeSettingsUpdate;

const createHarness = async (files = fsPromises) => {
  const tempRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'oc-settings-file-state-'));
  const warnings = [];
  const state = createSettingsFileState({
    fsPromises: files,
    path,
    settingsFilePath: path.join(tempRoot, 'settings.json'),
    preferencesFilePath: path.join(tempRoot, 'preferences.json'),
    sanitizeSettingsUpdate: createRealSanitizer(),
    logger: { warn: (message) => warnings.push(String(message)) },
  });
  return {
    state,
    warnings,
    tempRoot,
    settingsFilePath: path.join(tempRoot, 'settings.json'),
    preferencesFilePath: path.join(tempRoot, 'preferences.json'),
    cleanup: () => fsPromises.rm(tempRoot, { recursive: true, force: true }),
  };
};

describe('settings file state legacy value tolerance', () => {
  it.each([true, false, 'false'])('validates legacy queueModeEnabled=%j independently in both files', async (value) => {
    const { state, settingsFilePath, preferencesFilePath, cleanup } = await createHarness();
    try {
      const fields = { queueModeEnabled: { value, updatedAt: 12 }, inputHistoryLimit: { value: 40, updatedAt: 7 } };
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ queueModeEnabled: value, inputHistoryLimit: 40 }));
      await fsPromises.writeFile(preferencesFilePath, serializePreferencesDocument(fields));
      const instance = await state.readForWrite('settings');
      const profile = await state.readForWrite('preferences');
      expect(instance.status).toBe('ok');
      expect(profile.status).toBe('ok');
      expect(instance.document.inputHistoryLimit).toBe(40);
      expect(profile.document.inputHistoryLimit).toEqual(fields.inputHistoryLimit);
      expect(instance.document.queueModeEnabled).toBe(typeof value === 'boolean' ? value : undefined);
      expect(profile.document.queueModeEnabled).toEqual(typeof value === 'boolean' ? fields.queueModeEnabled : undefined);
    } finally { await cleanup(); }
  });

  it('reads settings.json holding a removed locale enum value, dropping only that key and keeping the file writable', async () => {
    const { state, settingsFilePath, cleanup } = await createHarness();
    try {
      const seed = { locale: 'de', inputHistoryLimit: 42, someUnrelatedKey: 'kept' };
      await fsPromises.writeFile(settingsFilePath, JSON.stringify(seed, null, 2), 'utf8');

      const result = await state.read('settings');

      expect(result.status).toBe('ok');
      expect(result.document.locale).toBeUndefined();
      expect(result.document.inputHistoryLimit).toBe(42);
      expect(result.document.someUnrelatedKey).toBe('kept');
      expect(state.isUnreadable('settings')).toBe(false);
      expect((await state.readForWrite('settings')).status).toBe('ok');
      expect(JSON.parse(await fsPromises.readFile(settingsFilePath, 'utf8'))).toEqual(seed);
    } finally {
      await cleanup();
    }
  });

  it('tolerates every legacy removed locale value without rejecting the document', async () => {
    for (const locale of ['de', 'fr', 'nl', 'zh-TW', 'uk', 'es', 'pt-BR', 'ko', 'pl', 'ja', 'tr', 'ar', 'he']) {
      const { state, settingsFilePath, cleanup } = await createHarness();
      try {
        await fsPromises.writeFile(settingsFilePath, JSON.stringify({ locale, other: 1 }), 'utf8');
        const result = await state.read('settings');
        expect(result.status).toBe('ok');
        expect(result.document.locale).toBeUndefined();
        expect(result.document.other).toBe(1);
        expect(state.isUnreadable('settings')).toBe(false);
      } finally {
        await cleanup();
      }
    }
  });

  it('keeps a still-valid locale value rather than dropping it', async () => {
    const { state, settingsFilePath, cleanup } = await createHarness();
    try {
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ locale: 'zh-CN', other: 1 }), 'utf8');
      const result = await state.read('settings');
      expect(result.status).toBe('ok');
      expect(result.document.locale).toBe('zh-CN');
    } finally {
      await cleanup();
    }
  });

  it('passes keys removed from the registry straight through without rejecting the file', async () => {
    const { state, settingsFilePath, cleanup } = await createHarness();
    try {
      await fsPromises.writeFile(settingsFilePath, JSON.stringify({ linearApiKey: 'lin_x', gitlabClientId: 'abc', other: 2 }), 'utf8');
      const result = await state.read('settings');
      expect(result.status).toBe('ok');
      expect(result.document.linearApiKey).toBe('lin_x');
      expect(result.document.other).toBe(2);
      expect(state.isUnreadable('settings')).toBe(false);
    } finally {
      await cleanup();
    }
  });

  it('drops an invalid value inside preferences.json without rejecting the whole profile', async () => {
    const { state, preferencesFilePath, cleanup } = await createHarness();
    try {
      const fields = {
        locale: { value: 'de', updatedAt: 1 },
        inputHistoryLimit: { value: 7, updatedAt: 1 },
      };
      await fsPromises.writeFile(preferencesFilePath, serializePreferencesDocument(fields), 'utf8');

      const result = await state.read('preferences');

      expect(result.status).toBe('ok');
      expect(result.document.locale?.value).toBeUndefined();
      expect(result.document.inputHistoryLimit?.value).toBe(7);
      expect(state.isUnreadable('preferences')).toBe(false);
    } finally {
      await cleanup();
    }
  });

  it('drops only the invalid surface override inside preferences.json, keeping valid surfaces', async () => {
    const { state, preferencesFilePath, cleanup } = await createHarness();
    try {
      const fields = {
        locale: {
          updatedAt: 1,
          surfaces: {
            web: { value: 'de', updatedAt: 1 },
            desktop: { value: 'en', updatedAt: 1 },
          },
        },
      };
      await fsPromises.writeFile(preferencesFilePath, serializePreferencesDocument(fields), 'utf8');

      const result = await state.read('preferences');

      expect(result.status).toBe('ok');
      expect(result.document.locale?.surfaces?.web).toBeUndefined();
      expect(result.document.locale?.surfaces?.desktop?.value).toBe('en');
      expect(state.isUnreadable('preferences')).toBe(false);
    } finally {
      await cleanup();
    }
  });

  it('still treats genuinely corrupt JSON as unreadable and pausing writes', async () => {
    const { state, settingsFilePath, warnings, cleanup } = await createHarness();
    try {
      await fsPromises.writeFile(settingsFilePath, '{ not valid json', 'utf8');
      const result = await state.read('settings');
      expect(result.status).toBe('failed');
      expect(state.isUnreadable('settings')).toBe(true);
      expect((await state.readForWrite('settings')).status).toBe('failed');
      expect(warnings.some((message) => message.includes('Could not read settings.json'))).toBe(true);
    } finally {
      await cleanup();
    }
  });

  it('still treats a wrong top-level type as unreadable', async () => {
    const { state, settingsFilePath, cleanup } = await createHarness();
    try {
      await fsPromises.writeFile(settingsFilePath, JSON.stringify(['en', 'de']), 'utf8');
      const result = await state.read('settings');
      expect(result.status).toBe('failed');
      expect(state.isUnreadable('settings')).toBe(true);
    } finally {
      await cleanup();
    }
  });
});

describe('settings file encoding and blank recovery', () => {
  it('does not move aside a repair that arrived after the first blank read', async () => {
    const replacement = { version: 1, fields: { darkThemeId: { value: 'replacement', updatedAt: 2 } } };
    const { state, tempRoot, preferencesFilePath, cleanup } = await createHarness({
      ...fsPromises,
      async readFile(file, ...args) {
        const text = await fsPromises.readFile(file, ...args);
        if (text === '\0') await fsPromises.writeFile(file, '\uFEFF' + JSON.stringify(replacement));
        return text;
      },
    });
    try {
      await fsPromises.writeFile(preferencesFilePath, '\0');
      await expect(state.read('preferences')).resolves.toMatchObject({ status: 'ok', document: replacement.fields });
      expect(await fsPromises.readdir(tempRoot)).toEqual(['preferences.json']);
      expect(state.takeSetAsideFiles()).toEqual([]);
    } finally { await cleanup(); }
  });

  it('keeps nonblank damage untouched and refuses to replace it even with a BOM', async () => {
    const { state, settingsFilePath, cleanup } = await createHarness();
    try {
      await fsPromises.writeFile(settingsFilePath, '\uFEFF{"lightThemeId":"kept"}');
      await expect(state.read('settings')).resolves.toMatchObject({ status: 'ok', document: { lightThemeId: 'kept' } });
      for (const broken of ['\0{', '\uFEFF[1]', '\uFEFF{"a":', 'null']) {
        await fsPromises.writeFile(settingsFilePath, broken);
        await expect(state.readForWrite('settings')).resolves.toMatchObject({ status: 'failed', document: { lightThemeId: 'kept' } });
        expect(await fsPromises.readFile(settingsFilePath, 'utf8')).toBe(broken);
      }
      expect(state.takeSetAsideFiles()).toEqual([]);
    } finally { await cleanup(); }
  });
});
