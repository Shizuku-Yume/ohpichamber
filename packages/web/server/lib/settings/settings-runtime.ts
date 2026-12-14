import { isDeepStrictEqual } from 'node:util';
import { isBoolean, isString } from '../shared/object-guards.js';
import {
  buildPreferencesFields,
  isAbandonedSettingsTempFile,
  flattenPreferences,
  instancePartOf,
  isDeviceSettingsKey,
  isProfileSettingsKey,
  legacySettingsDocumentOf,
  normalizeSettingsSurface,
  parseSettingsJson,
  preferencesFilePathFor,
  publishSettingsFile,
  withSettingsRecoveryLock,
  profilePartOf,
  seedPreferencesFrom,
  serializePreferencesDocument,
} from './settings-files.js';
import type { PreferenceReadResult } from './settings-files.js';
import type { SettingsDocument } from './settings-helpers.js';
import type { ManagedRemoteTunnelPreset } from './settings-normalization-runtime.js';
import { createSettingsFileState, SettingsWriteConflict } from './settings-file-state.js';
import { backupHiddenLegacyProfile } from './settings-legacy-profile-backup.js';
import { createExclusiveSettingsSave } from './settings-exclusive-save.js';
import { createRuntimeSettingsApplier } from './settings-reconciliation.js';
import { createMigratedSettingsReader } from './settings-migrated-reader.js';
import { createProjectValidation } from './project-validation.js';
import { type SettingsRuntimeDependencies, isObjectLike, hasErrorCode } from './settings-runtime-contracts.js';
import { createSettingsMigrations } from './settings-legacy-migrations.js';

export type { SettingsRuntimeDependencies } from './settings-runtime-contracts.js';

export interface ValidSettingsSnapshot {
  readonly settings: SettingsDocument;
  readonly unreadable: boolean;
}

const isCallable = (value: unknown): value is (current: SettingsDocument) => SettingsDocument => typeof value === 'function';

export const createSettingsRuntime = (deps: SettingsRuntimeDependencies) => {
  const {
    fsPromises,
    path,
    SETTINGS_FILE_PATH,
    sanitizeProjects,
    sanitizeSettingsUpdate,
    mergePersistedSettings,
    normalizeSettingsPaths,
    refreshCanonicalPaths = async () => { },
    formatSettingsResponse,
    syncManagedRemoteTunnelConfigWithPresets,
    upsertManagedRemoteTunnelToken,
    onMessageSearchEnabledChanged = () => { },
    onMessageSearchReasoningChanged = () => { },
    onPermissionDefaultModeChanged = () => { },
  } = deps;

  const {
    migrateSettings, migrateSettingsToDeterministicProjectIds, migrateSettingsRemoveApprovedDirectories,
  } = createSettingsMigrations(deps);
  const PREFERENCES_FILE_PATH = preferencesFilePathFor(SETTINGS_FILE_PATH, path);
  let preferencesUnavailable = false;
  const settingsFileState = createSettingsFileState({
    fsPromises, path, settingsFilePath: SETTINGS_FILE_PATH, preferencesFilePath: PREFERENCES_FILE_PATH,
    sanitizeSettingsUpdate,
  });

  const readInstanceSettingsFromDisk = async (): Promise<SettingsDocument> => (await settingsFileState.read('settings')).document ?? {};

  const readPreferenceFields = async (): Promise<PreferenceReadResult> => {
    const result = await settingsFileState.readForWrite('preferences');
    if (result.status === 'missing') return { status: 'missing' };
    if (result.status === 'failed') return { status: 'failed', fields: result.document };
    return { status: 'ok', fields: result.document, revision: result.revision, missing: result.missing };
  };

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  const isTransientWindowsReplaceError = (error: unknown): error is { code: 'EPERM' | 'EACCES' | 'EBUSY' } => {
    if (process.platform !== 'win32' || !hasErrorCode(error)) {
      return false;
    }
    return error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'EBUSY';
  };

  const replaceFile = async (tmp: string, target: string) => {
    const maxAttempts = process.platform === 'win32' ? 6 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await fsPromises.rename(tmp, target);
        return;
      } catch (error) {
        if (!isTransientWindowsReplaceError(error) || attempt === maxAttempts) throw error;
        await sleep(25 * attempt);
      }
    }
  };

  const cleanupOrphanedSettingsTempFiles = async (directory: string) => {
    try {
      const entries = await fsPromises.readdir(directory, { withFileTypes: true });
      const cleanupTasks = entries
        .filter((entry) => entry.isFile() && isAbandonedSettingsTempFile(entry.name, Date.now()))
        .map((entry) => fsPromises.rm(path.join(directory, entry.name), { force: true }).catch(() => { }));
      await Promise.all(cleanupTasks);
    } catch {
      void 0;
    }
  };

  const writeJsonFileAtomic = async (filePath: string, text: string, { acknowledge = true, expectedRevision = null }: {
    acknowledge?: boolean;
    expectedRevision?: number | null;
  } = {}) => {
    const source = filePath === SETTINGS_FILE_PATH ? 'settings' : filePath === PREFERENCES_FILE_PATH ? 'preferences' : null;
    if (source && (await settingsFileState.readForWrite(source)).status === 'failed') {
      throw new SettingsWriteConflict(`Cannot replace unreadable ${path.basename(filePath)}`);
    }
    if (source && acknowledge && settingsFileState.hasUnreportedChanges(source)) {
      throw new SettingsWriteConflict(`Cannot replace an external ${path.basename(filePath)} update before reconciliation`);
    }
    const publicationRevision = source ? expectedRevision ?? settingsFileState.getRevision(source) : null;
    if (source && settingsFileState.getRevision(source) !== publicationRevision) {
      throw new SettingsWriteConflict(`${path.basename(filePath)} changed before publication`);
    }
    if (source === 'settings') {
      await backupHiddenLegacyProfile({ fsPromises, path, settingsFilePath: SETTINGS_FILE_PATH, settingsFileState, replaceFile }, text);
    }
    try {
      await publishSettingsFile(filePath, text, {
        fsPromises,
        replaceFile,
        beforeReplace: async () => {
          if (!source) return;
          const latest = await settingsFileState.readForWrite(source);
          if (latest.status === 'failed' || settingsFileState.getRevision(source) !== publicationRevision) {
            throw new SettingsWriteConflict(`${path.basename(filePath)} changed during publication`);
          }
        },
        afterReplace: () => {
          if (source && acknowledge) settingsFileState.acknowledge(filePath, text, { expectedRevision: publicationRevision });
        },
      });
    } catch (error) {
      if (!(error instanceof SettingsWriteConflict)) console.warn(`Failed to write ${path.basename(filePath)}:`, error);
      throw error;
    }
  };

  const normalizeQueueMode = (document: SettingsDocument) => {
    if (!isBoolean(document.queueModeEnabled)) return document;
    const { queueModeEnabled, ...rest } = document;
    const { followUpBehavior } = sanitizeSettingsUpdate({ queueModeEnabled, followUpBehavior: rest.followUpBehavior });
    return { ...rest, followUpBehavior };
  };

  const effectiveSettings = (instance: SettingsDocument, profile: SettingsDocument = {}, profileUnreadable = false) => ({
    settings: { ...normalizeQueueMode(instance), ...normalizeQueueMode(profile) },
    queueMigrated: isBoolean(instance.queueModeEnabled) || isBoolean(profile.queueModeEnabled),
    profileUnreadable,
  });

  const readSettingsWithStatus = async ({ surface = null }: { surface?: SettingsDocument[string] } = {}, seeding = false): Promise<ReturnType<typeof effectiveSettings>> => {
    const instance = await readInstanceSettingsFromDisk();
    const preferences = await readPreferenceFields();
    if (preferences.status === 'failed') {
      preferencesUnavailable = true;
      if (!preferences.fields) return effectiveSettings(instance, {}, true);
      return effectiveSettings(instance, flattenPreferences(preferences.fields, normalizeSettingsSurface(surface)), true);
    }
    preferencesUnavailable = false;
    if (preferences.status === 'missing') {
      if (settingsFileState.isUnreadable('settings')) return effectiveSettings(instance);
      try {
        if (!seeding) return await withSettingsRecoveryLock(SETTINGS_FILE_PATH, () => readSettingsWithStatus({ surface }, true));
        const seeded = seedPreferencesFrom(instance, Date.now());
        await writeJsonFileAtomic(PREFERENCES_FILE_PATH, serializePreferencesDocument(seeded), { expectedRevision: preferences.revision ?? 0 });
      } catch (error) {
        if (error instanceof SettingsWriteConflict && settingsFileState.getRevision('preferences') !== 0) return readSettingsWithStatus({ surface });
        console.warn('Failed to seed preferences file:', error);
      }
      return effectiveSettings(instance);
    }
    return effectiveSettings(instance, flattenPreferences(preferences.fields, normalizeSettingsSurface(surface)));
  };

  const readSettingsFromDisk = async (options: { surface?: SettingsDocument[string] } = {}): Promise<SettingsDocument> => (await readSettingsWithStatus(options)).settings;

  const readValidSettingsSnapshot = (): ValidSettingsSnapshot => {
    const instance = settingsFileState.readAccepted('settings') ?? {};
    const preferences = settingsFileState.readAccepted('preferences');
    const { settings } = effectiveSettings(instance, preferences ? flattenPreferences(preferences) : {});
    return {
      settings,
      unreadable: settingsFileState.isUnreadable('settings') || settingsFileState.isUnreadable('preferences'),
    };
  };

  const readSettingsFromDiskStrict = async (): Promise<SettingsDocument> => {
    let raw: string;
    try {
      raw = await fsPromises.readFile(SETTINGS_FILE_PATH, 'utf8');
    } catch (error) {
      if (hasErrorCode(error) && error.code === 'ENOENT') {
        return {};
      }
      throw error;
    }
    const parsed: unknown = parseSettingsJson(raw);
    if (!isObjectLike(parsed) || Array.isArray(parsed)) {
      throw new Error('Settings file is malformed (non-object payload)');
    }
    return parsed;
  };

  const writeSettingsToDisk = async (
    settings: SettingsDocument,
    { surface = null, changedKeys = null, profileUnreadable = preferencesUnavailable }: { surface?: SettingsDocument[string]; changedKeys?: Iterable<string> | null; profileUnreadable?: boolean } = {},
  ) => {
    const instanceSnapshot = await settingsFileState.readForWrite('settings');
    const current: PreferenceReadResult = profileUnreadable ? { status: 'failed' } : await readPreferenceFields();
    if (settingsFileState.hasUnreportedChanges('settings') || (current.status === 'ok' && settingsFileState.hasUnreportedChanges('preferences'))) {
      throw new SettingsWriteConflict('Cannot replace external settings updates before reconciliation');
    }
    if (current.status === 'failed') {
      if (!profileUnreadable) throw new SettingsWriteConflict('Cannot replace unreadable preferences.json');
      preferencesUnavailable = true;
      const committed = (await settingsFileState.read('preferences')).document;
      const profile = committed ? flattenPreferences(committed) : profilePartOf(await readInstanceSettingsFromDisk());
      await writeJsonFileAtomic(SETTINGS_FILE_PATH, JSON.stringify({ ...instancePartOf(settings), ...profile }, null, 2));
      return;
    }
    const previousFields = current.status === 'ok' ? current.fields : {};
    const nextFields = buildPreferencesFields(previousFields, normalizeQueueMode(settings), Date.now(), {
      surface: normalizeSettingsSurface(surface),
      changedKeys,
    });
    await writeJsonFileAtomic(SETTINGS_FILE_PATH, JSON.stringify(legacySettingsDocumentOf(settings, nextFields), null, 2), { expectedRevision: instanceSnapshot.revision ?? 0 });
    if (current.status === 'ok' && !current.missing && isDeepStrictEqual(nextFields, previousFields)) return;
    await writeJsonFileAtomic(PREFERENCES_FILE_PATH, serializePreferencesDocument(nextFields), { expectedRevision: current.revision ?? 0 });
    const published = await settingsFileState.read('settings');
    if (published.status !== 'ok' || settingsFileState.hasUnreportedChanges('settings')) throw new SettingsWriteConflict('settings.json changed during publication');
  };

  const validateProjectEntries = createProjectValidation(fsPromises);

  const readMigratedSettings = async ({ surface = null }: { surface?: SettingsDocument[string] } = {}): Promise<{ settings: SettingsDocument; writable: boolean }> => {
    const { settings: current, queueMigrated } = await readSettingsWithStatus({ surface });
    await refreshCanonicalPaths(current);
    const { settings, migrated } = await migrateSettings(current);
    const sourceUnreadable = settingsFileState.isUnreadable('settings') || settingsFileState.isUnreadable('preferences');
    const externalPending = settingsFileState.hasUnreportedChanges('settings') || settingsFileState.hasUnreportedChanges('preferences');
    return { settings, writable: (migrated || queueMigrated) && !sourceUnreadable && !externalPending };
  };

  const applyRuntimeSettings = createRuntimeSettingsApplier({
    onMessageSearchEnabledChanged,
    onMessageSearchReasoningChanged,
    onPermissionDefaultModeChanged,
  });

  const exclusive = createExclusiveSettingsSave({
    settingsFileState, sanitizeSettingsUpdate, writeJsonFileAtomic, applyRuntimeSettings,
    settingsFilePath: SETTINGS_FILE_PATH, preferencesFilePath: PREFERENCES_FILE_PATH,
  });

  const { readSettingsFromDiskMigrated, enqueue, updateSettingsFromDisk } = createMigratedSettingsReader({
    cleanupTempFiles: () => cleanupOrphanedSettingsTempFiles(path.dirname(SETTINGS_FILE_PATH)),
    readSettings: readSettingsFromDisk, readMigratedSettings, writeSettings: writeSettingsToDisk, exclusive,
  });

  const applyChanges = async (
    resolveChanges: SettingsDocument | ((current: SettingsDocument) => SettingsDocument),
    surface: SettingsDocument[string],
    preserveProjectIcons: boolean,
  ) => {
    const { settings: current, profileUnreadable } = await readSettingsWithStatus({ surface });
    const pathsIn = isCallable(resolveChanges) ? {} : resolveChanges;
    await refreshCanonicalPaths(current, pathsIn);
    const changes = isCallable(resolveChanges) ? resolveChanges(current) : resolveChanges;
    console.log('[persistSettings] Updating fields:', Object.keys(changes || {}).join(', ') || '(none)');
    const sanitized = sanitizeSettingsUpdate(changes);
    {
      if (preserveProjectIcons && Array.isArray(sanitized.projects)) {
        const iconsByPath = new Map(sanitizeProjects(current.projects)?.map((project) => [project.path, project.iconImage]));
        sanitized.projects = sanitizeProjects(sanitized.projects)?.map((project) => {
          const iconImage = iconsByPath.get(project.path);
          if (iconImage === undefined) {
            const { iconImage: _clientIcon, ...withoutClientIcon } = project;
            return withoutClientIcon;
          }
          return { ...project, iconImage: iconImage ? { ...iconImage } : null };
        });
      }
      for (const key of Object.keys(sanitized)) {
        if (isDeviceSettingsKey(key)) {
          Reflect.deleteProperty(sanitized, key);
        } else if (profileUnreadable && isProfileSettingsKey(key)) {
          console.warn(`[persistSettings] Dropping ${key}: preferences file is unreadable`);
          Reflect.deleteProperty(sanitized, key);
        }
      }
      let next = mergePersistedSettings(current, sanitized);

      const normalizedState = normalizeSettingsPaths(next);
      if (normalizedState.changed) {
        next = normalizedState.settings;
      }

      const deterministicProjectIdMigration = await migrateSettingsToDeterministicProjectIds(next);
      if (deterministicProjectIdMigration.changed) {
        next = deterministicProjectIdMigration.settings;
      }

      const approvedDirectoriesMigration = migrateSettingsRemoveApprovedDirectories(next);
      if (approvedDirectoriesMigration.changed) {
        next = approvedDirectoriesMigration.settings;
      }

      if (Object.prototype.hasOwnProperty.call(sanitized, 'projects') && Array.isArray(next.projects)) {
        const validated = await validateProjectEntries(next.projects);
        next = { ...next, projects: validated };
      }

      if (Array.isArray(next.projects) && next.projects.length > 0) {
        const activeId = isString(next.activeProjectId) ? next.activeProjectId : '';
        const active = next.projects.find((project) => project.id === activeId) || null;
        const firstProject = isObjectLike(next.projects[0]) ? next.projects[0] : null;
        const firstProjectId = firstProject && isString(firstProject.id) ? firstProject.id : undefined;
        if (!active && firstProjectId) {
          console.log(`[persistSettings] Active project ID ${activeId} not found, switching to ${firstProjectId}`);
          next = { ...next, activeProjectId: firstProjectId };
        }
      } else if (next.activeProjectId) {
        console.log(`[persistSettings] No projects found, clearing activeProjectId ${next.activeProjectId}`);
        next = { ...next, activeProjectId: undefined };
      }

      if (Object.prototype.hasOwnProperty.call(sanitized, 'managedRemoteTunnelPresets')) {
        await syncManagedRemoteTunnelConfigWithPresets(next.managedRemoteTunnelPresets);
      }

      if (Object.prototype.hasOwnProperty.call(sanitized, 'managedRemoteTunnelPresetTokens') && sanitized.managedRemoteTunnelPresetTokens) {
        const currentPresets = Array.isArray(next.managedRemoteTunnelPresets) ? next.managedRemoteTunnelPresets : [];
        const presetsById = new Map(
          currentPresets
            .filter((entry): entry is ManagedRemoteTunnelPreset => isObjectLike(entry) && isString(entry.id) && isString(entry.name) && isString(entry.hostname))
            .map((entry) => [entry.id, entry]),
        );
        const updates: Array<{ id: string; name: string; hostname: string; token: string }> = [];
        for (const [presetId, token] of Object.entries(sanitized.managedRemoteTunnelPresetTokens)) {
          const preset = presetsById.get(presetId);
          if (!preset || !isString(token) || token.trim().length === 0) {
            continue;
          }
          updates.push({
            id: preset.id,
            name: preset.name,
            hostname: preset.hostname,
            token: token.trim(),
          });
        }

        for (const update of updates) {
          await upsertManagedRemoteTunnelToken(update);
        }
      }

      const changedKeys = Object.keys(sanitized);
      await writeSettingsToDisk(next, { surface, changedKeys, profileUnreadable });
      return { current, next, changedKeys };
    }
  };

  const persistResolvedSettings = async (
    resolveChanges: SettingsDocument | ((current: SettingsDocument) => SettingsDocument),
    { surface = null, preserveProjectIcons = false }: { surface?: SettingsDocument[string]; preserveProjectIcons?: boolean } = {},
  ) => {
    return enqueue(async () => {
      const { next, changedKeys, current, retried } = await exclusive.exclusiveSave(async (attempt) => ({
        ...await applyChanges(resolveChanges, surface, preserveProjectIcons),
        retried: attempt > 1,
      }));
      await applyRuntimeSettings(retried ? {} : current, next, changedKeys);
      return formatSettingsResponse(next);
    });
  };

  const persistSettings = (
    changes: SettingsDocument,
    options?: { surface?: SettingsDocument[string]; preserveProjectIcons?: boolean },
  ) => persistResolvedSettings(() => changes, options);

  return {
    readSettingsFromDisk,
    readSettingsFromDiskStrict,
    readValidSettingsSnapshot,
    takeSetAsideSettingsFiles: settingsFileState.takeSetAsideFiles,
    readSettingsFromDiskMigrated,
    writeSettingsToDisk: (...args: Parameters<typeof writeSettingsToDisk>) => exclusive.withLock(() => writeSettingsToDisk(...args)),
    persistSettings,
    persistResolvedSettings,
    updateSettingsFromDisk,
    watchSettingsFiles: settingsFileState.watch,
    reconcileExternalSettings: exclusive.createReconcile(enqueue),
    subscribeTakenInSettings: exclusive.subscribeTakenIn,
  };
};
