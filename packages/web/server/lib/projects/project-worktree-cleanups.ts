import type { PlatformPath } from 'node:path';
import { z } from 'zod';
import type { JsonValue } from '../magic-prompts/runtime.js';
import { readProcessInstance } from '../scheduled-tasks/process-instance.js';
import { hasProperties, isString } from '../shared/object-guards.js';
import type { ScheduledWorktreeCleanup, SharedProjectDocument } from './contracts.js';
import { isJsonArray, isJsonObject, type ProjectConfigStore } from './project-config-store.js';

const worktreeCleanupSchema = z.object({
  projectID: z.string().regex(/^[a-zA-Z0-9._:-]+$/),
  projectDirectory: z.string().min(1),
  worktreeDirectory: z.string().min(1),
  directoryIdentity: z.string().min(1),
  sessionID: z.string().min(1),
  branch: z.string().nullable(),
  startedAt: z.number().finite(),
  ownerPID: z.number().int().nonnegative(),
  ownerInstance: z.string().min(1).optional(),
  phase: z.enum(['waiting', 'removing']),
});

type CleanupDecision = ScheduledWorktreeCleanup | null | undefined;
type CleanupInput = Omit<ScheduledWorktreeCleanup, 'projectID'>;

const cleanupSessionIDOf = (value: JsonValue) => isJsonObject(value) ? value.sessionID : undefined;

export const createProjectWorktreeCleanups = (store: ProjectConfigStore, path: PlatformPath) => {
  const {
    withProjectWriteLock, readRawProjectConfigFromDisk, writeRawProjectConfigToDisk,
    resolveProjectConfigPath, listProjectConfigFiles,
  } = store;

  const parseWorktreeCleanup = (value: JsonValue | (CleanupInput & { projectID: string })) => {
    const record = worktreeCleanupSchema.parse(value);
    if (!path.isAbsolute(record.projectDirectory) || !path.isAbsolute(record.worktreeDirectory)) {
      throw new Error('Worktree cleanup directories must be absolute');
    }
    return record;
  };

  const listScheduledWorktreeCleanups = async () => {
    const records: ScheduledWorktreeCleanup[] = [];
    for (const entry of await listProjectConfigFiles()) {
      try {
        const document = await entry.read();
        const stored = document?.scheduledWorktreeCleanups ?? [];
        if (!isJsonArray(stored) && !isString(stored)) throw new TypeError('object is not iterable (cannot read property Symbol(Symbol.iterator))');
        for (const value of stored) {
          try {
            const record = parseWorktreeCleanup(value);
            if (path.basename(resolveProjectConfigPath(record.projectID)) !== entry.name) {
              throw new Error('Cleanup record belongs to another project config');
            }
            records.push(record);
          } catch (error) {
            console.warn('[ScheduledTasks] invalid worktree cleanup record', entry.name, (hasProperties(error) ? error.message : undefined) ?? error);
          }
        }
      } catch (error) {
        console.warn('[ScheduledTasks] failed to read worktree cleanup records', entry.name, (hasProperties(error) ? error.message : undefined) ?? error);
      }
    }
    return records;
  };

  const saveScheduledWorktreeCleanup = async (projectID: string, value: CleanupInput) => withProjectWriteLock(projectID, async () => {
    const record = parseWorktreeCleanup({ ...value, projectID });
    const raw = await readRawProjectConfigFromDisk(projectID);
    const records = raw.scheduledWorktreeCleanups ?? [];
    const document: SharedProjectDocument = raw;
    if (!isJsonArray(records)) throw new TypeError('records.filter is not a function');
    const remaining: (JsonValue | ScheduledWorktreeCleanup)[] = records.filter((entry) => cleanupSessionIDOf(entry) !== record.sessionID);
    remaining.push(record);
    document.scheduledWorktreeCleanups = remaining;
    await writeRawProjectConfigToDisk(projectID, document);
    return record;
  });

  const changeScheduledWorktreeCleanup = <Decision extends CleanupDecision>(
    projectID: string, sessionID: string, decide: (record: ScheduledWorktreeCleanup) => Decision | Promise<Decision>, signal?: AbortSignal,
  ) => withProjectWriteLock(projectID, async () => {
    signal?.throwIfAborted();
    const raw = await readRawProjectConfigFromDisk(projectID);
    signal?.throwIfAborted();
    const records = raw.scheduledWorktreeCleanups ?? [];
    const document: SharedProjectDocument = raw;
    if (!isJsonArray(records)) throw new TypeError('records.find is not a function');
    const value = records.find((entry) => cleanupSessionIDOf(entry) === sessionID);
    if (!value) return;
    const record = parseWorktreeCleanup(value);
    const next = await decide(record);
    signal?.throwIfAborted();
    if (next === undefined) return;
    const remaining: (JsonValue | ScheduledWorktreeCleanup)[] = records.filter((entry) => cleanupSessionIDOf(entry) !== sessionID);
    if (next) remaining.push(next);
    document.scheduledWorktreeCleanups = remaining;
    if (remaining.length === 0) delete document.scheduledWorktreeCleanups;
    await writeRawProjectConfigToDisk(projectID, document);
    return next ?? true;
  });

  const finishScheduledWorktreeCleanup = async (
    projectID: string, sessionID: string, remove: ((record: ScheduledWorktreeCleanup, resumingRemoval: boolean) => Promise<void>) | null,
    { signal }: { signal?: AbortSignal } = {},
  ) => {
    signal?.throwIfAborted();
    if (!remove) {
      return Boolean(await changeScheduledWorktreeCleanup(projectID, sessionID,
        (record) => record.phase === 'removing' ? undefined : null, signal));
    }
    const ownerInstance = await readProcessInstance(process.pid);
    if (!ownerInstance) throw new Error('Cannot identify the worktree cleanup owner');
    let resumingRemoval = false;
    const claimed = await changeScheduledWorktreeCleanup(projectID, sessionID, async (record): Promise<ScheduledWorktreeCleanup | undefined> => {
      if (record.phase === 'removing' && record.ownerInstance
        && await readProcessInstance(record.ownerPID) === record.ownerInstance) return;
      resumingRemoval = record.phase === 'removing';
      return { ...record, phase: 'removing', ownerPID: process.pid, ownerInstance };
    }, signal);
    if (!claimed) return false;
    try {
      signal?.throwIfAborted();
      await remove(claimed, resumingRemoval);
      await changeScheduledWorktreeCleanup(projectID, sessionID, () => null, signal);
    } catch (error) {
      await changeScheduledWorktreeCleanup(projectID, sessionID, (record) => ({ ...record, ownerPID: 0 }));
      throw error;
    }
    return true;
  };

  return { listScheduledWorktreeCleanups, saveScheduledWorktreeCleanup, finishScheduledWorktreeCleanup };
};
