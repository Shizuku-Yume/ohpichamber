import { createProjectIdFromPath, projectConfigFileStemOf } from '../projects/project-id.js';
import { isString } from '../shared/object-guards.js';
import type { SettingsDocument } from './settings-helpers.js';
import type { NormalizedProject } from './settings-normalization-runtime.js';
import { type SettingsRuntimeDependencies, isObjectLike, hasErrorCode } from './settings-runtime-contracts.js';
import { createProjectStorageMigration } from './settings-project-storage.js';

interface OrphanProjectFile {
  orphanId: string;
  filePath: string;
  content: SettingsDocument;
}

export const createProjectIdMigration = (deps: SettingsRuntimeDependencies) => {
  const { fsPromises, path, sanitizeProjects } = deps;
  const {
    PROJECTS_ROOT_DIR, readJsonFile, writeJsonFile, mergeProjectConfigData, moveDirectoryContents,
    migrateProjectScopedStorage, migrateProjectIconFiles, migrateRawIdStorageFolder,
  } = createProjectStorageMigration(deps);
  let orphanRecoveryDone = false;

  const recoverOrphanProjectFiles = async (canonicalProjects: NormalizedProject[]) => {
    let entries;
    try {
      entries = await fsPromises.readdir(PROJECTS_ROOT_DIR, { withFileTypes: true });
    } catch (error) {
      if (hasErrorCode(error) && error.code === 'ENOENT') return;
      throw error;
    }

    const canonicalIds = new Set(canonicalProjects.map((project) => project.id));
    const orphanFiles = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name.replace(/\.json$/, ''))
      .filter((id) => id && !id.startsWith('path_') && !canonicalIds.has(id));

    if (orphanFiles.length === 0) return;

    console.warn(`[projects] Found ${orphanFiles.length} orphan project config(s) without projectPath.`);

    const orphans: OrphanProjectFile[] = [];
    for (const orphanId of orphanFiles) {
      const filePath = path.join(PROJECTS_ROOT_DIR, `${orphanId}.json`);
      const content = await readJsonFile(filePath);
      if (!content) continue;
      const hasContent = [
        isString(content.projectNotes) && content.projectNotes.trim().length > 0,
        Array.isArray(content.projectTodos) && content.projectTodos.length > 0,
        Array.isArray(content.projectActions) && content.projectActions.length > 0,
        Array.isArray(content['setup-worktree']) && content['setup-worktree'].length > 0,
        Array.isArray(content.projectPlanFiles) && content.projectPlanFiles.length > 0,
      ].some(Boolean);
      if (!hasContent) continue;
      orphans.push({ orphanId, filePath, content });
    }

    if (orphans.length === 0) return;

    const basenameOf = (projectPath: string) => {
      if (!isString(projectPath)) return '';
      const normalized = projectPath.replace(/\\/g, '/').replace(/\/+$/g, '');
      const idx = normalized.lastIndexOf('/');
      return (idx >= 0 ? normalized.slice(idx + 1) : normalized).toLowerCase();
    };

    const extractRootRelPaths = (orphan: OrphanProjectFile) => {
      const setupCommands = Array.isArray(orphan.content['setup-worktree']) ? orphan.content['setup-worktree'] : [];
      const actionCommands = Array.isArray(orphan.content.projectActions)
        ? orphan.content.projectActions.map((a) => (isObjectLike(a) && isString(a.command) ? a.command : ''))
        : [];
      const commands = [...setupCommands, ...actionCommands].filter((s): s is string => isString(s));
      const results = new Set<string>();
      const re = /\$(?:\{)?ROOT_(?:PROJECT|WORKTREE)_PATH\}?\/([A-Za-z0-9._/-]+)/g;
      for (const cmd of commands) {
        let match: RegExpExecArray | null;
        while ((match = re.exec(cmd)) !== null) {
          if (match[1]) results.add(match[1]);
        }
      }
      return Array.from(results);
    };

    const fileExistsInProject = async (projectPath: string, relPath: string) => {
      try {
        await fsPromises.access(path.join(projectPath, relPath));
        return true;
      } catch {
        return false;
      }
    };

    const orphanMatchesProject = async (orphan: OrphanProjectFile, project: NormalizedProject) => {
      if (!isString(project.path) || !project.path.trim()) return false;
      const rels = extractRootRelPaths(orphan);
      for (const rel of rels) {
        if (await fileExistsInProject(project.path, rel)) {
          return true;
        }
      }
      const name = basenameOf(project.path);
      if (!name) return false;
      const setupLines = Array.isArray(orphan.content['setup-worktree']) ? orphan.content['setup-worktree'] : [];
      const actionLines = Array.isArray(orphan.content.projectActions)
        ? orphan.content.projectActions.map((a) => (isObjectLike(a) ? `${isString(a.name) ? a.name : ''} ${isString(a.command) ? a.command : ''}` : ''))
        : [];
      const haystacks = [...setupLines, ...actionLines].join(' ').toLowerCase();
      return haystacks.includes(name);
    };

    const matches = new Map<string, OrphanProjectFile[]>();
    for (const orphan of orphans) {
      const matchedProjects: NormalizedProject[] = [];
      for (const project of canonicalProjects) {
        if (await orphanMatchesProject(orphan, project)) {
          matchedProjects.push(project);
        }
      }
      if (matchedProjects.length === 1) {
        const project = matchedProjects[0];
        if (project) {
          const list = matches.get(project.id) || [];
          list.push(orphan);
          matches.set(project.id, list);
        }
      }
    }

    const orphansConsumed = new Set<string>();
    for (const [projectId, orphansForProject] of matches.entries()) {
      const project = canonicalProjects.find((p) => p.id === projectId);
      if (!project) continue;
      const targetStem = projectConfigFileStemOf(project.id);
      const targetPath = path.join(PROJECTS_ROOT_DIR, `${targetStem}.json`);
      const targetStorageDir = path.join(PROJECTS_ROOT_DIR, targetStem);

      for (const orphan of orphansForProject) {
        const targetExisting = (await readJsonFile(targetPath)) || {};
        const orphanStorageDir = path.join(PROJECTS_ROOT_DIR, orphan.orphanId);
        const merged = mergeProjectConfigData({
          oldConfig: orphan.content,
          newConfig: targetExisting,
          oldStorageDir: orphanStorageDir,
          newStorageDir: targetStorageDir,
          projectPath: project.path,
        });
        await writeJsonFile(targetPath, merged);
        await moveDirectoryContents(orphanStorageDir, targetStorageDir);
        await fsPromises.rm(orphan.filePath, { force: true });
        orphansConsumed.add(orphan.orphanId);
        console.log(`[projects] Recovered orphan ${orphan.orphanId} -> ${project.id} (${project.path})`);
      }
    }

    const remaining = orphans.filter((orphan) => !orphansConsumed.has(orphan.orphanId));
    if (remaining.length > 0) {
      console.warn(`[projects] ${remaining.length} orphan project file(s) could not be auto-matched: ${remaining.map((o) => o.orphanId).join(', ')}`);
    }
  };

  return async (current: SettingsDocument) => {
    const settings: SettingsDocument = isObjectLike(current) ? current : {};
    const projects = sanitizeProjects(settings.projects) || [];
    if (projects.length === 0) {
      return { settings, changed: false };
    }

    let changed = false;
    const projectIdMap = new Map<string, string>();
    const nextProjects: NormalizedProject[] = [];

    for (const project of projects) {
      const canonicalId = createProjectIdFromPath(project.path);
      const nextId = canonicalId || project.id;
      projectIdMap.set(project.id, nextId);
      if (nextId !== project.id) {
        changed = true;
        await migrateProjectScopedStorage({ oldId: project.id, newId: nextId, projectPath: project.path });
        await migrateProjectIconFiles({ oldId: project.id, newId: nextId });
      }
      await migrateRawIdStorageFolder(nextId);
      nextProjects.push({ ...project, id: nextId });
    }

    if (!orphanRecoveryDone) {
      orphanRecoveryDone = true;
      try {
        await recoverOrphanProjectFiles(nextProjects);
      } catch (error) {
        console.warn('[projects] Orphan recovery failed, continuing startup:', error);
      }
    }

    if (!changed) {
      return { settings, changed: false };
    }

    const currentActiveId = isString(settings.activeProjectId) ? settings.activeProjectId : '';
    const nextActiveProjectId = projectIdMap.get(currentActiveId) || currentActiveId || nextProjects[0]?.id;
    const nextSettings: SettingsDocument = {
      ...settings,
      projects: nextProjects,
    };
    if (nextActiveProjectId) {
      nextSettings.activeProjectId = nextActiveProjectId;
    }

    return {
      settings: nextSettings,
      changed: true,
    };
  };
};
