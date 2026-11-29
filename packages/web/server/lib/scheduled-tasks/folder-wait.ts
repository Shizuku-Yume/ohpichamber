import { directoryReachability, directoryUnreachableError } from '../directory-reachability/index.js';
import type { ScheduledTask, ScheduledTaskStatePatch, ScheduledTaskStateResult } from '../projects/contracts.js';

const RECHECK_MS = 15_000;

export interface FolderWaitStore {
  updateScheduledTaskState: (projectID: string, taskID: string, patch: ScheduledTaskStatePatch) => Promise<ScheduledTaskStateResult>;
  updateScheduledTaskStateIf: (
    projectID: string,
    taskID: string,
    predicate: (task: ScheduledTask) => boolean,
    patch: ScheduledTaskStatePatch,
  ) => Promise<ScheduledTaskStateResult>;
}

export interface FolderWait {
  pendingFor: (task: ScheduledTask) => number | null;
  offlineFolder: (projectID: string) => Promise<string | null>;
  wait: (projectID: string, task: ScheduledTask, due: number, options?: { claimed?: boolean }) => Promise<ScheduledTaskStateResult>;
  staleWaitPatch: (task: ScheduledTask) => ScheduledTaskStatePatch;
  recheckMs: number;
}

const isOnce = (task: ScheduledTask) => task.schedule.kind === 'once';

export const createFolderWait = ({ store, dueMsOf, folderOf, isUnreachable = directoryReachability.isUnreachable, recheckMs = RECHECK_MS }: {
  store: FolderWaitStore;
  dueMsOf: (task: ScheduledTask) => number | null;
  folderOf: (projectID: string) => Promise<string | null>;
  isUnreachable?: ((directory: string) => Promise<boolean>) | undefined;
  recheckMs?: number | undefined;
}): FolderWait => {
  const pendingFor = (task: ScheduledTask): number | null => {
    const due = task.state?.waitingForFolder;
    return due !== undefined && task.enabled && isOnce(task) && dueMsOf(task) === due ? due : null;
  };

  const offlineFolder = async (projectID: string): Promise<string | null> => {
    const folder = await folderOf(projectID);
    return folder && await isUnreachable(folder) ? folder : null;
  };

  const wait = async (projectID: string, task: ScheduledTask, due: number, { claimed = false }: { claimed?: boolean } = {}) => {
    const folder = await folderOf(projectID);
    const patch: ScheduledTaskStatePatch = {
      waitingForFolder: due,
      lastStatus: 'queued',
      lastError: directoryUnreachableError(folder ?? '').message,
      nextRunAt: undefined,
    };
    if (claimed) patch.lastScheduledFor = undefined;
    const belongs = (candidate: ScheduledTask) => (
      candidate.enabled && isOnce(candidate) && dueMsOf(candidate) === due
      && (claimed || candidate.state.lastScheduledFor !== due)
    );
    if (store.updateScheduledTaskStateIf) return store.updateScheduledTaskStateIf(projectID, task.id, belongs, patch);
    const result = await store.updateScheduledTaskState(projectID, task.id, patch);
    return { ...result, updated: Boolean(result.task) };
  };

  const staleWaitPatch = (task: ScheduledTask): ScheduledTaskStatePatch => (
    task.state?.waitingForFolder !== undefined && pendingFor(task) === null
      ? { waitingForFolder: undefined, lastStatus: 'idle', lastError: undefined }
      : {}
  );

  return { pendingFor, offlineFolder, wait, staleWaitPatch, recheckMs };
};
