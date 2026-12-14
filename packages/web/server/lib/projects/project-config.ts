import type { promises as fsPromises } from 'node:fs';
import type { PlatformPath } from 'node:path';
import type { StorageSwitch } from '../project-context/contracts.js';
import { createProjectConfigStore } from './project-config-store.js';
import { createProjectScheduledTasks } from './project-scheduled-tasks.js';
import { createProjectSetupRuntime } from './project-setup-runtime.js';
import { createProjectWorktreeCleanups } from './project-worktree-cleanups.js';

export interface ProjectConfigDependencies {
  fsPromises: Pick<typeof fsPromises, 'lstat' | 'mkdir' | 'open' | 'readFile' | 'readdir' | 'realpath' | 'rename' | 'rm' | 'rmdir' | 'stat' | 'unlink' | 'writeFile'>;
  path: PlatformPath;
  projectsDirPath: string;
  createTaskID?: () => string;
  switchNotesTodosStorage?: (projectID: string, change: StorageSwitch) => Promise<void>;
}

export const createProjectConfigRuntime = (deps: ProjectConfigDependencies) => {
  const store = createProjectConfigStore(deps);
  const setup = createProjectSetupRuntime(store, deps);
  const tasks = createProjectScheduledTasks(store, deps.createTaskID);
  const cleanups = createProjectWorktreeCleanups(store, deps.path);

  return {
    readProjectSetup: setup.readProjectSetup,
    readWorktreeDirectory: setup.readWorktreeDirectory,
    updateProjectSetup: setup.updateProjectSetup,
    updateSharedProjectSetup: setup.updateSharedProjectSetup,
    readSharedProjectFile: setup.readSharedProjectFile,
    updateSharedProjectEntry: setup.updateSharedProjectEntry,
    resolveSharedPlansDir: setup.resolveSharedPlansDir,
    resolveNotesTodosFile: setup.resolveNotesTodosFile,
    migrateProjectScheduledTasks: tasks.migrateProjectScheduledTasks,
    listScheduledTasks: tasks.listScheduledTasks,
    listScheduledWorktreeCleanups: cleanups.listScheduledWorktreeCleanups,
    saveScheduledWorktreeCleanup: cleanups.saveScheduledWorktreeCleanup,
    finishScheduledWorktreeCleanup: cleanups.finishScheduledWorktreeCleanup,
    upsertScheduledTask: tasks.upsertScheduledTask,
    deleteScheduledTask: tasks.deleteScheduledTask,
    updateScheduledTaskState: tasks.updateScheduledTaskState,
    updateScheduledTaskStateIf: tasks.updateScheduledTaskStateIf,
    reconcileLoopTasks: tasks.reconcileLoopTasks,
    setLoopApproval: tasks.setLoopApproval,
    resolveProjectConfigPath: store.resolveProjectConfigPath,
  };
};
