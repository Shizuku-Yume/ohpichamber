import { projectConfigFileStemOf } from '../projects/project-id.js';
import { isString } from '../shared/object-guards.js';
import { parseSettingsJson } from './settings-files.js';
import type { SettingsDocument } from './settings-helpers.js';
import { type SettingsRuntimeDependencies, isObjectLike, hasErrorCode } from './settings-runtime-contracts.js';

export const createProjectStorageMigration = ({ fsPromises, path, crypto, SETTINGS_FILE_PATH }: SettingsRuntimeDependencies) => {
  const PROJECTS_ROOT_DIR = path.join(path.dirname(SETTINGS_FILE_PATH), 'projects');
  const PROJECT_ICONS_DIR = path.join(path.dirname(SETTINGS_FILE_PATH), 'project-icons');

  const sha1Hex = (value: string) => crypto.createHash('sha1').update(value).digest('hex');
  const projectIconBaseName = (projectId: string) => `project-${sha1Hex(projectId)}`;
  const PROJECT_ICON_EXTENSIONS = ['png', 'jpg', 'svg', 'webp', 'ico'];

  const readJsonFile = async (filePath: string): Promise<SettingsDocument | null> => {
    try {
      const raw = await fsPromises.readFile(filePath, 'utf8');
      const parsed: unknown = parseSettingsJson(raw);
      return isObjectLike(parsed) ? parsed : null;
    } catch (error) {
      if (hasErrorCode(error) && error.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  };

  const writeJsonFile = async (filePath: string, value: SettingsDocument) => {
    await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
    await fsPromises.writeFile(filePath, JSON.stringify(value, null, 2), 'utf8');
  };

  const uniqueStrings = (values: SettingsDocument[string][]) =>
    Array.from(new Set(values.filter((value): value is string => isString(value) && value.trim().length > 0)));

  const mergeByKey = (oldItems: SettingsDocument[string], newItems: SettingsDocument[string], getKey: (item: SettingsDocument) => string | undefined): SettingsDocument[] => {
    const result: SettingsDocument[] = [];
    const seen = new Set<string>();
    const candidates = [
      ...(Array.isArray(newItems) ? newItems : []),
      ...(Array.isArray(oldItems) ? oldItems : []),
    ];
    for (const item of candidates) {
      if (!isObjectLike(item)) continue;
      const key = getKey(item);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      result.push(item);
    }
    return result;
  };

  const remapPlanPaths = (entries: SettingsDocument[string], fromDir: string, toDir: string): SettingsDocument[string][] => {
    if (!Array.isArray(entries) || !fromDir || !toDir || fromDir === toDir) {
      return Array.isArray(entries) ? entries : [];
    }
    return entries.map((entry) => {
      if (!isObjectLike(entry) || !isString(entry.path)) {
        return entry;
      }
      const trimmedPath = entry.path.trim();
      const relativePath = path.relative(fromDir, trimmedPath);
      if (relativePath && (relativePath.startsWith('..') || path.isAbsolute(relativePath))) {
        return entry;
      }
      return {
        ...entry,
        path: relativePath ? path.join(toDir, relativePath) : toDir,
      };
    });
  };

  const mergeProjectConfigData = ({ oldConfig, newConfig, oldStorageDir, newStorageDir, projectPath }: {
    oldConfig: SettingsDocument | null;
    newConfig: SettingsDocument | null;
    oldStorageDir: string;
    newStorageDir: string;
    projectPath: string;
  }): SettingsDocument => {
    const oldValue: SettingsDocument = isObjectLike(oldConfig) ? oldConfig : {};
    const newValue: SettingsDocument = isObjectLike(newConfig) ? newConfig : {};
    const oldPlanFiles = remapPlanPaths(oldValue.projectPlanFiles, oldStorageDir, newStorageDir);
    const newPlanFiles = remapPlanPaths(newValue.projectPlanFiles, oldStorageDir, newStorageDir);
    const oldNotes = isString(oldValue.projectNotes) ? oldValue.projectNotes : '';
    const newNotes = isString(newValue.projectNotes) ? newValue.projectNotes : '';

    const merged: SettingsDocument = {
      ...oldValue,
      ...newValue,
    };
    if (isString(projectPath) && projectPath.trim().length > 0) {
      merged.projectPath = projectPath;
    }
    const setupWorktree = uniqueStrings([
      ...(Array.isArray(oldValue['setup-worktree']) ? oldValue['setup-worktree'] : []),
      ...(Array.isArray(newValue['setup-worktree']) ? newValue['setup-worktree'] : []),
    ]);
    if (setupWorktree.length > 0) {
      merged['setup-worktree'] = setupWorktree;
    }
    if (oldNotes || newNotes) {
      merged.projectNotes = newNotes || oldNotes;
    }
    const projectTodos = mergeByKey(oldValue.projectTodos, newValue.projectTodos, (item) => (isString(item.id) ? item.id : undefined));
    if (projectTodos.length > 0) {
      merged.projectTodos = projectTodos;
    }
    const projectActions = mergeByKey(oldValue.projectActions, newValue.projectActions, (item) => (isString(item.id) ? item.id : undefined));
    if (projectActions.length > 0) {
      merged.projectActions = projectActions;
    }
    const scheduledTasks = mergeByKey(oldValue.scheduledTasks, newValue.scheduledTasks, (item) => (isString(item.id) ? item.id : undefined));
    if (scheduledTasks.length > 0) {
      merged.scheduledTasks = scheduledTasks;
    }
    const planFiles = mergeByKey(
      oldPlanFiles,
      newPlanFiles,
      (item) => (isString(item.id) && item.id ? item.id : (isString(item.path) ? item.path : undefined)),
    );
    if (planFiles.length > 0) {
      merged.projectPlanFiles = planFiles;
    }
    if (isString(newValue.projectActionsPrimaryId) && newValue.projectActionsPrimaryId.trim().length > 0) {
      merged.projectActionsPrimaryId = newValue.projectActionsPrimaryId;
    } else if (isString(oldValue.projectActionsPrimaryId) && oldValue.projectActionsPrimaryId.trim().length > 0) {
      merged.projectActionsPrimaryId = oldValue.projectActionsPrimaryId;
    }
    return merged;
  };

  const moveDirectoryContents = async (fromDir: string, toDir: string) => {
    try {
      const entries = await fsPromises.readdir(fromDir, { withFileTypes: true });
      await fsPromises.mkdir(toDir, { recursive: true });

      for (const entry of entries) {
        const fromPath = path.join(fromDir, entry.name);
        const toPath = path.join(toDir, entry.name);
        if (entry.isDirectory()) {
          await moveDirectoryContents(fromPath, toPath);
          continue;
        }
        try {
          await fsPromises.access(toPath);
        } catch {
          await fsPromises.rename(fromPath, toPath);
        }
      }

      await fsPromises.rm(fromDir, { recursive: true, force: true });
    } catch (error) {
      if (!(hasErrorCode(error) && error.code === 'ENOENT')) {
        throw error;
      }
    }
  };

  const migrateProjectIconFiles = async ({ oldId, newId }: { oldId: string; newId: string }) => {
    if (!oldId || !newId || oldId === newId) {
      return;
    }

    const oldBase = projectIconBaseName(oldId);
    const newBase = projectIconBaseName(newId);

    await fsPromises.mkdir(PROJECT_ICONS_DIR, { recursive: true });

    for (const ext of PROJECT_ICON_EXTENSIONS) {
      const oldPath = path.join(PROJECT_ICONS_DIR, `${oldBase}.${ext}`);
      const newPath = path.join(PROJECT_ICONS_DIR, `${newBase}.${ext}`);
      try {
        await fsPromises.access(oldPath);
      } catch (error) {
        if (hasErrorCode(error) && error.code === 'ENOENT') {
          continue;
        }
        throw error;
      }

      try {
        await fsPromises.access(newPath);
      } catch {
        await fsPromises.rename(oldPath, newPath);
        continue;
      }

      await fsPromises.rm(oldPath, { force: true });
    }
  };

  const mergeProjectContextFiles = async (oldStorageDir: string, newStorageDir: string) => {
    const oldContextPath = path.join(oldStorageDir, 'context.json');
    const newContextPath = path.join(newStorageDir, 'context.json');

    const [oldContext, newContext] = await Promise.all([
      readJsonFile(oldContextPath).catch(() => null),
      readJsonFile(newContextPath).catch(() => null),
    ]);

    if (!oldContext || !newContext) {
      return;
    }

    const mergeNotes = () => {
      const oldIsList = Array.isArray(oldContext.notes);
      const newIsList = Array.isArray(newContext.notes);
      if (oldIsList && newIsList) {
        return mergeByKey(oldContext.notes, newContext.notes, (item) => (isString(item.id) ? item.id : undefined));
      }
      if (newIsList) return newContext.notes;
      if (oldIsList) return oldContext.notes;
      return newContext.notes || oldContext.notes || '';
    };

    await writeJsonFile(newContextPath, {
      ...oldContext,
      ...newContext,
      notes: mergeNotes(),
      todos: mergeByKey(oldContext.todos, newContext.todos, (item) => (isString(item.id) ? item.id : undefined)),
      plans: mergeByKey(
        oldContext.plans,
        newContext.plans,
        (item) => (isString(item.id) && item.id ? item.id : (isString(item.file) ? item.file : undefined)),
      ),
    });
    await fsPromises.rm(oldContextPath, { force: true });
  };

  const migrateProjectScopedStorage = async ({ oldId, newId, projectPath }: { oldId: string; newId: string; projectPath: string }) => {
    if (!oldId || !newId || oldId === newId) {
      return;
    }

    const oldConfigPath = path.join(PROJECTS_ROOT_DIR, `${projectConfigFileStemOf(oldId)}.json`);
    const newConfigPath = path.join(PROJECTS_ROOT_DIR, `${projectConfigFileStemOf(newId)}.json`);
    const oldStorageDir = path.join(PROJECTS_ROOT_DIR, projectConfigFileStemOf(oldId));
    const newStorageDir = path.join(PROJECTS_ROOT_DIR, projectConfigFileStemOf(newId));

    const [oldConfig, newConfig] = await Promise.all([
      readJsonFile(oldConfigPath),
      readJsonFile(newConfigPath),
    ]);

    if (oldConfig || newConfig) {
      const merged = mergeProjectConfigData({ oldConfig, newConfig, oldStorageDir, newStorageDir, projectPath });
      await writeJsonFile(newConfigPath, merged);
    }

    await mergeProjectContextFiles(oldStorageDir, newStorageDir);
    await moveDirectoryContents(oldStorageDir, newStorageDir);
    await fsPromises.rm(oldConfigPath, { force: true });
  };

  const migrateRawIdStorageFolder = async (projectId: string) => {
    const stem = projectConfigFileStemOf(projectId);
    if (stem === projectId) return;
    const rawStorageDir = path.join(PROJECTS_ROOT_DIR, projectId);
    try {
      await fsPromises.stat(rawStorageDir);
    } catch (error) {
      if (hasErrorCode(error) && (error.code === 'ENOENT' || error.code === 'ENAMETOOLONG')) return;
      throw error;
    }
    const boundedStorageDir = path.join(PROJECTS_ROOT_DIR, stem);
    await mergeProjectContextFiles(rawStorageDir, boundedStorageDir);
    await moveDirectoryContents(rawStorageDir, boundedStorageDir);
  };

  return {
    PROJECTS_ROOT_DIR, readJsonFile, writeJsonFile, mergeProjectConfigData, moveDirectoryContents,
    migrateProjectScopedStorage, migrateProjectIconFiles, migrateRawIdStorageFolder,
  };
};
