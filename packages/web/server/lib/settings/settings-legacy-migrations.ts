import { createProjectIdFromPath } from '../projects/project-id.js';
import { isBoolean, isString } from '../shared/object-guards.js';
import type { SettingsDocument } from './settings-helpers.js';
import { directoryReachability } from '../directory-reachability/index.js';
import { type SettingsRuntimeDependencies, isObjectLike, hasErrorCode } from './settings-runtime-contracts.js';
import { createProjectIdMigration } from './settings-project-migration.js';

interface NotificationTemplateEntry {
  title: string;
  message: string;
}

type NotificationEventKey = 'completion' | 'error' | 'question' | 'subtask';

const NOTIFICATION_EVENT_KEYS = ['completion', 'error', 'question', 'subtask'] as const;
const DEFAULT_NOTIFICATION_TEMPLATES = {
  completion: { title: '{agent_name} is ready', message: '{model_name} completed the task' },
  error: { title: 'Tool error', message: '{last_message}' },
  question: { title: 'Input needed', message: '{last_message}' },
  subtask: { title: '{agent_name} is ready', message: '{model_name} completed the task' },
} satisfies Record<NotificationEventKey, NotificationTemplateEntry>;

const normalizeNotificationTemplates = (templates: SettingsDocument[string]) => {
  const input: SettingsDocument = isObjectLike(templates) ? templates : {};
  let changed = false;
  const next: Partial<Record<NotificationEventKey, NotificationTemplateEntry>> = {};

  for (const event of NOTIFICATION_EVENT_KEYS) {
    const currentEntry = isObjectLike(input[event]) ? input[event] : null;
    const base = DEFAULT_NOTIFICATION_TEMPLATES[event];
    const currentTitle = currentEntry && isString(currentEntry.title) ? currentEntry.title : base.title;
    const currentMessage = currentEntry && isString(currentEntry.message) ? currentEntry.message : base.message;
    if (!currentEntry || !isString(currentEntry.title) || !isString(currentEntry.message)) {
      changed = true;
    }
    next[event] = { title: currentTitle, message: currentMessage };
  }

  return { templates: next, changed };
};

export const createSettingsMigrations = (deps: SettingsRuntimeDependencies) => {
  const {
    fsPromises, path, managedChatsRoot, resolveDirectoryCandidate, sanitizeProjects, mergePersistedSettings,
    normalizeSettingsPaths, normalizeStringArray, normalizeManagedRemoteTunnelHostname, normalizeManagedRemoteTunnelPresets,
    normalizeManagedRemoteTunnelPresetTokens,
  } = deps;
  const migrateSettingsToDeterministicProjectIds = createProjectIdMigration(deps);

  const isManagedChatDirectory = async (candidate: string) => {
    if (!managedChatsRoot) return false;
    const root = await fsPromises.realpath(managedChatsRoot).catch((error) => {
      if (hasErrorCode(error) && error.code === 'ENOENT') return null;
      throw error;
    });
    if (!root) return false;
    const directory = await fsPromises.realpath(candidate);
    const relative = path.relative(root, directory);
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  };

  const migrateSettingsFromLegacyLastDirectory = async (current: SettingsDocument) => {
    const settings: SettingsDocument = isObjectLike(current) ? current : {};
    const now = Date.now();

    const sanitizedProjects = sanitizeProjects(settings.projects) || [];
    let nextProjects = sanitizedProjects;
    let nextActiveProjectId = isString(settings.activeProjectId) ? settings.activeProjectId : undefined;
    let changed = false;

    if (nextProjects.length === 0) {
      const legacy = isString(settings.lastDirectory) ? settings.lastDirectory.trim() : '';
      const candidate = legacy ? resolveDirectoryCandidate(legacy) : null;

      if (candidate && !await directoryReachability.isUnreachable(candidate)) {
        try {
          const stats = await fsPromises.stat(candidate);
          if (stats.isDirectory() && !await isManagedChatDirectory(candidate)) {
            const id = createProjectIdFromPath(candidate);
            nextProjects = [
              {
                id,
                path: candidate,
                addedAt: now,
                lastOpenedAt: now,
              },
            ];
            nextActiveProjectId = id;
            changed = true;
          }
        } catch {
          void 0;
        }
      }
    }

    if (nextProjects.length > 0) {
      const active = nextProjects.find((project) => project.id === nextActiveProjectId) || null;
      if (!active) {
        nextActiveProjectId = nextProjects[0]?.id;
        changed = true;
      }
    } else if (nextActiveProjectId) {
      nextActiveProjectId = undefined;
      changed = true;
    }

    if (!changed) {
      return { settings, changed: false };
    }

    const nextSettings: SettingsDocument = {
      ...settings,
      projects: nextProjects,
      activeProjectId: nextActiveProjectId ?? undefined,
    };
    const merged = mergePersistedSettings(settings, nextSettings);

    return { settings: merged, changed: true };
  };

  const migrateSettingsFromLegacyThemePreferences = async (current: SettingsDocument) => {
    const settings: SettingsDocument = isObjectLike(current) ? current : {};

    const themeId = isString(settings.themeId) ? settings.themeId.trim() : '';
    const themeVariant = isString(settings.themeVariant) ? settings.themeVariant.trim() : '';

    const hasLight = isString(settings.lightThemeId) && settings.lightThemeId.trim().length > 0;
    const hasDark = isString(settings.darkThemeId) && settings.darkThemeId.trim().length > 0;

    if (hasLight && hasDark) {
      return { settings, changed: false };
    }

    const defaultLight = 'ohpichamber-light';
    const defaultDark = 'ohpichamber-dark';

    let nextLightThemeId = hasLight && isString(settings.lightThemeId) ? settings.lightThemeId : undefined;
    let nextDarkThemeId = hasDark && isString(settings.darkThemeId) ? settings.darkThemeId : undefined;

    if (!hasLight) {
      nextLightThemeId = themeId && themeVariant === 'light' ? themeId : defaultLight;
    }

    if (!hasDark) {
      nextDarkThemeId = themeId && themeVariant === 'dark' ? themeId : defaultDark;
    }

    const patch: SettingsDocument = { ...settings };
    if (nextLightThemeId) patch.lightThemeId = nextLightThemeId;
    if (nextDarkThemeId) patch.darkThemeId = nextDarkThemeId;
    const merged = mergePersistedSettings(settings, patch);

    return { settings: merged, changed: true };
  };

  const migrateSettingsFromLegacyCollapsedProjects = async (current: SettingsDocument) => {
    const settings: SettingsDocument = isObjectLike(current) ? current : {};
    const collapsed = Array.isArray(settings.collapsedProjects)
      ? normalizeStringArray(settings.collapsedProjects)
      : [];

    if (collapsed.length === 0 || !Array.isArray(settings.projects)) {
      if (collapsed.length === 0) {
        return { settings, changed: false };
      }
      const next = { ...settings };
      delete next.collapsedProjects;
      return { settings: next, changed: true };
    }

    const set = new Set(collapsed);
    const projects = sanitizeProjects(settings.projects) || [];
    let changed = false;

    const nextProjects = projects.map((project) => {
      const shouldCollapse = set.has(project.id);
      if (project.sidebarCollapsed !== shouldCollapse) {
        changed = true;
        return { ...project, sidebarCollapsed: shouldCollapse };
      }
      return project;
    });

    if (!changed) {
      if (Object.prototype.hasOwnProperty.call(settings, 'collapsedProjects')) {
        const next = { ...settings };
        delete next.collapsedProjects;
        return { settings: next, changed: true };
      }
      return { settings, changed: false };
    }

    const next: SettingsDocument = { ...settings, projects: nextProjects };
    delete next.collapsedProjects;
    return { settings: next, changed: true };
  };

  const migrateSettingsNotificationDefaults = async (current: SettingsDocument) => {
    const settings: SettingsDocument = isObjectLike(current) ? current : {};
    let changed = false;
    const next: SettingsDocument = { ...settings };

    if (!isBoolean(settings.notifyOnSubtasks)) {
      next.notifyOnSubtasks = true;
      changed = true;
    }
    if (!isBoolean(settings.notifyOnCompletion)) {
      next.notifyOnCompletion = true;
      changed = true;
    }
    if (!isBoolean(settings.notifyOnError)) {
      next.notifyOnError = true;
      changed = true;
    }
    if (!isBoolean(settings.notifyOnQuestion)) {
      next.notifyOnQuestion = true;
      changed = true;
    }

    const { templates, changed: templatesChanged } = normalizeNotificationTemplates(settings.notificationTemplates);
    if (templatesChanged || !isObjectLike(settings.notificationTemplates)) {
      next.notificationTemplates = templates;
      changed = true;
    }

    return { settings: changed ? next : settings, changed };
  };

  const migrateSettingsFromLegacyNamedTunnelKeys = async (current: SettingsDocument) => {
    const settings: SettingsDocument = isObjectLike(current) ? current : {};
    const next: SettingsDocument = { ...settings };
    let changed = false;

    if (!Object.prototype.hasOwnProperty.call(next, 'managedRemoteTunnelHostname')
      && Object.prototype.hasOwnProperty.call(next, 'namedTunnelHostname')) {
      next.managedRemoteTunnelHostname = normalizeManagedRemoteTunnelHostname(next.namedTunnelHostname);
      changed = true;
    }

    if (!Object.prototype.hasOwnProperty.call(next, 'managedRemoteTunnelToken')
      && Object.prototype.hasOwnProperty.call(next, 'namedTunnelToken')) {
      if (next.namedTunnelToken === null) {
        next.managedRemoteTunnelToken = null;
      } else if (isString(next.namedTunnelToken)) {
        next.managedRemoteTunnelToken = next.namedTunnelToken.trim();
      }
      changed = true;
    }

    if (!Object.prototype.hasOwnProperty.call(next, 'managedRemoteTunnelPresets')
      && Object.prototype.hasOwnProperty.call(next, 'namedTunnelPresets')) {
      next.managedRemoteTunnelPresets = normalizeManagedRemoteTunnelPresets(next.namedTunnelPresets);
      changed = true;
    }

    if (!Object.prototype.hasOwnProperty.call(next, 'managedRemoteTunnelPresetTokens')
      && Object.prototype.hasOwnProperty.call(next, 'namedTunnelPresetTokens')) {
      next.managedRemoteTunnelPresetTokens = normalizeManagedRemoteTunnelPresetTokens(next.namedTunnelPresetTokens);
      changed = true;
    }

    const legacyKeys = [
      'namedTunnelHostname',
      'namedTunnelToken',
      'namedTunnelPresets',
      'namedTunnelPresetTokens',
      'namedTunnelSelectedPresetId',
    ];
    for (const key of legacyKeys) {
      if (Object.prototype.hasOwnProperty.call(next, key)) {
        delete next[key];
        changed = true;
      }
    }

    return { settings: changed ? next : settings, changed };
  };

  const migrateSettingsRemoveApprovedDirectories = (current: SettingsDocument) => {
    const settings: SettingsDocument = isObjectLike(current) ? current : {};
    if (!Object.prototype.hasOwnProperty.call(settings, 'approvedDirectories')) {
      return { settings, changed: false };
    }
    const next = { ...settings };
    delete next.approvedDirectories;
    return { settings: next, changed: true };
  };

  const migrateSettings = async (current: SettingsDocument) => {
    const migration1 = await migrateSettingsFromLegacyLastDirectory(current);
    const migration2 = await migrateSettingsFromLegacyThemePreferences(migration1.settings);
    const migration3 = await migrateSettingsFromLegacyCollapsedProjects(migration2.settings);
    const migration4 = await migrateSettingsNotificationDefaults(migration3.settings);
    const migration5 = await migrateSettingsFromLegacyNamedTunnelKeys(migration4.settings);
    const migration6 = normalizeSettingsPaths(migration5.settings);
    const migration7 = await migrateSettingsToDeterministicProjectIds(migration6.settings);
    const migration8 = migrateSettingsRemoveApprovedDirectories(migration7.settings);
    const migrated = migration1.changed || migration2.changed || migration3.changed || migration4.changed || migration5.changed || migration6.changed || migration7.changed || migration8.changed;
    return { settings: migration8.settings, migrated };
  };

  return { migrateSettings, migrateSettingsToDeterministicProjectIds, migrateSettingsRemoveApprovedDirectories };
};
