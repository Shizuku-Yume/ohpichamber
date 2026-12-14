import { whileReachable } from '../directory-reachability/while-reachable.js';
import { asNonEmptyString, isNonNullObject, isString } from '../shared/object-guards.js';
import type { SharedProjectDocument } from './contracts.js';
import type { ProjectConfigDependencies } from './project-config.js';
import { projectConfigFileStemOf, projectPathFromId } from './project-id.js';

export const projectPathOf = (projectID: string | undefined, personalRaw: SharedProjectDocument) => (
  projectPathFromId(projectID ?? '') || (isString(personalRaw.projectPath) ? personalRaw.projectPath.trim() : '')
);

export const createProjectConfigPaths = ({ fsPromises, path, projectsDirPath }: ProjectConfigDependencies) => {
  const sanitizeProjectID = (projectID: string | undefined) => {
    const value = asNonEmptyString(projectID);
    if (!value) {
      throw new Error('projectId is required');
    }
    if (!/^[a-zA-Z0-9._:-]+$/.test(value)) {
      throw new Error('projectId contains unsupported characters');
    }
    return value;
  };

  const resolveProjectConfigPath = (projectID: string | undefined) => {
    const safeProjectID = sanitizeProjectID(projectID);
    return path.join(projectsDirPath, `${projectConfigFileStemOf(safeProjectID)}.json`);
  };

  const resolveLegacyProjectConfigPath = (projectID: string | undefined) => {
    const safeProjectID = sanitizeProjectID(projectID);
    if (projectConfigFileStemOf(safeProjectID) === safeProjectID) return null;
    return path.join(projectsDirPath, `${safeProjectID}.json`);
  };

  const checkedSharedProjectPath = async (projectPath: string, createParent = false) => {
    const root = await fsPromises.realpath(projectPath);
    if (!(await fsPromises.stat(root)).isDirectory()) throw new Error('project checkout not found');
    const parent = path.join(root, '.ohpichamber');
    const file = path.join(parent, 'project.json');
    const inspect = async (entry: string, directory: boolean) => {
      let info;
      try { info = await fsPromises.lstat(entry); }
      catch (error) { if (isNonNullObject(error) && error.code === 'ENOENT') return false; throw error; }
      if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile())) {
        throw Object.assign(new Error('unsafe shared project configuration path'), { code: 'shared_config_invalid' });
      }
      const resolved = await fsPromises.realpath(entry);
      const relative = path.relative(root, resolved);
      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw Object.assign(new Error('unsafe shared project configuration path'), { code: 'shared_config_invalid' });
      }
      return true;
    };
    let parentExists = await inspect(parent, true);
    if (!parentExists && createParent) {
      try { await fsPromises.mkdir(parent); }
      catch (error) { if (!isNonNullObject(error) || error.code !== 'EEXIST') throw error; }
      parentExists = await inspect(parent, true);
      if (!parentExists) throw new Error('shared project configuration directory unavailable');
    }
    const fileExists = parentExists ? await inspect(file, false) : false;
    return { parent, file, parentExists, fileExists };
  };

  const assertProjectCheckout = async (projectPath: string) => {
    if (!projectPath) throw new Error('project checkout not found');
    try {
      if (!(await whileReachable(projectPath, () => fsPromises.stat(projectPath))).isDirectory()) throw new Error('project checkout not found');
    } catch {
      throw new Error('project checkout not found');
    }
  };

  return { sanitizeProjectID, resolveProjectConfigPath, resolveLegacyProjectConfigPath, checkedSharedProjectPath, assertProjectCheckout };
};
