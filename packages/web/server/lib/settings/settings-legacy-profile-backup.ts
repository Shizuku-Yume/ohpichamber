import { constants } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '../shared/object-guards.js';
import { isNotifiableSettingsKey, parseSettingsJson, profilePartOf, publishSettingsFile } from './settings-files.js';
import type { createSettingsFileState } from './settings-file-state.js';
import type { SettingsDocument } from './settings-helpers.js';
import { hasErrorCode, type SettingsRuntimeDependencies } from './settings-runtime-contracts.js';

const BACKUP_NAME = 'settings.legacy-profile.json';

const parseDocument = (text: string): SettingsDocument => {
  let parsed: unknown;
  try {
    parsed = parseSettingsJson(text);
  } catch {
    throw new Error('Cannot preserve legacy profile: malformed JSON');
  }
  if (!isRecord(parsed)) throw new Error('Cannot preserve legacy profile: expected an object');
  return parsed;
};

const readBackup = async (files: SettingsRuntimeDependencies['fsPromises'], filePath: string) => {
  try {
    const file = await files.open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await file.stat()).isFile()) throw new Error('Expected a regular legacy profile backup file');
      return parseDocument(await file.readFile('utf8'));
    } finally {
      await file.close();
    }
  } catch (error) {
    if (hasErrorCode(error) && error.code === 'ENOENT') return {};
    throw error;
  }
};

export const backupHiddenLegacyProfile = async ({ fsPromises, path, settingsFilePath, settingsFileState, replaceFile }: {
  fsPromises: SettingsRuntimeDependencies['fsPromises'];
  path: SettingsRuntimeDependencies['path'];
  settingsFilePath: string;
  settingsFileState: Pick<ReturnType<typeof createSettingsFileState>, 'readAccepted'>;
  replaceFile: (tmp: string, target: string) => Promise<void>;
}, nextText: string) => {
  const current = settingsFileState.readAccepted('settings');
  const preferences = settingsFileState.readAccepted('preferences');
  if (!current || !preferences) return;
  const next = parseDocument(nextText);
  const hidden = Object.entries(profilePartOf(current)).filter(([key, value]) =>
    isNotifiableSettingsKey(key) && !Object.hasOwn(preferences[key] ?? {}, 'value') && !isDeepStrictEqual(value, next[key]));
  if (!hidden.length) return;
  const backupPath = path.join(path.dirname(settingsFilePath), BACKUP_NAME);
  const kept = await readBackup(fsPromises, backupPath);
  const missing = hidden.filter(([key]) => !Object.hasOwn(kept, key));
  if (!missing.length) return;
  await publishSettingsFile(backupPath, JSON.stringify({ ...kept, ...Object.fromEntries(missing) }, null, 2), { fsPromises, replaceFile });
  console.warn('[settings] Preserved legacy profile keys in %s: %s', BACKUP_NAME, missing.map(([key]) => key).join(', '));
};
