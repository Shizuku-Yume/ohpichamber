import { constants as fsConstants } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { DIRECTORY_UNREACHABLE } from '../directory-reachability/index.js';
import { whileReachable } from '../directory-reachability/while-reachable.js';
import type { JsonObject, JsonValue } from '../magic-prompts/runtime.js';
import { hasProperties, isNonNullObject, isRecord, isString } from '../shared/object-guards.js';
import type { SharedProjectDocument, SharedProjectRead } from './contracts.js';
import type { ProjectConfigDependencies } from './project-config.js';
import { createProjectConfigPaths } from './project-config-paths.js';
import { parseSharedProjectConfig } from './project-setup.js';

const isErrorWithCode = (error: unknown, code: string): error is Error & { code: string } => (
  error instanceof Error && 'code' in error && error.code === code
);
export const isJsonArray = (value: JsonValue | undefined): value is JsonValue[] => Array.isArray(value);
export const isJsonObject = (value: JsonValue | undefined): value is JsonObject => isRecord(value);

export const createProjectConfigStore = (deps: ProjectConfigDependencies) => {
  const { fsPromises, path, projectsDirPath } = deps;
  const {
    sanitizeProjectID, resolveProjectConfigPath, resolveLegacyProjectConfigPath,
    checkedSharedProjectPath, assertProjectCheckout,
  } = createProjectConfigPaths(deps);
  const writeLocks = new Map<string, Promise<void>>();
  const PROJECT_FILE_LOCK_WAIT_MS = 10_000;
  const PROJECT_FILE_LOCK_STALE_MS = 60_000;
  const PROJECT_FILE_LOCK_RETRY_MS = 20;

  const isProcessAlive = (pid: number) => {
    if (!Number.isInteger(pid) || pid <= 0) {
      return false;
    }
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return hasProperties(error) && error.code === 'EPERM';
    }
  };

  const acquireProjectFileLock = async (projectID: string | undefined) => {
    const configPath = resolveProjectConfigPath(projectID);
    const lockPath = `${configPath}.lock`;
    const startedAt = Date.now();

    await fsPromises.mkdir(path.dirname(configPath), { recursive: true });

    while (Date.now() - startedAt < PROJECT_FILE_LOCK_WAIT_MS) {
      let handle: FileHandle | undefined;
      try {
        const opened = await fsPromises.open(lockPath, 'wx');
        handle = opened;
        const lockPayload = {
          pid: process.pid,
          at: Date.now(),
        };
        await handle.writeFile(JSON.stringify(lockPayload));
        return {
          release: async () => {
            try {
              await opened.close();
            } catch {
              void 0;
            }
            try {
              const raw = await fsPromises.readFile(lockPath, 'utf8');
              const parsed: JsonValue = JSON.parse(raw);
              if (Number(isJsonObject(parsed) ? parsed.pid : undefined) !== process.pid) {
                return;
              }
              await fsPromises.unlink(lockPath);
            } catch {
              return;
            }
          },
        };
      } catch (error) {
        if (handle) {
          try {
            await handle.close();
          } catch {
            void 0;
          }
        }
        if (!hasProperties(error) || error.code !== 'EEXIST') {
          throw error;
        }

        try {
          const raw = await fsPromises.readFile(lockPath, 'utf8');
          const parsed: JsonValue = JSON.parse(raw);
          const lockPid = Number(isJsonObject(parsed) ? parsed.pid : undefined);
          const lockAt = Number(isJsonObject(parsed) ? parsed.at : undefined);
          const staleByPid = Number.isInteger(lockPid) && lockPid > 0 && !isProcessAlive(lockPid);
          const staleByAge = Number.isFinite(lockAt) && (Date.now() - lockAt) > PROJECT_FILE_LOCK_STALE_MS;
          if (staleByPid || staleByAge || !Number.isInteger(lockPid)) {
            await fsPromises.unlink(lockPath).catch(() => { });
            continue;
          }
        } catch {
          try {
            const stat = await fsPromises.stat(lockPath);
            const mtimeMs = Number(stat?.mtimeMs);
            if (Number.isFinite(mtimeMs) && (Date.now() - mtimeMs) > PROJECT_FILE_LOCK_STALE_MS) {
              await fsPromises.unlink(lockPath).catch(() => { });
              continue;
            }
          } catch {
            void 0;
          }
        }

        await new Promise((resolve) => {
          setTimeout(resolve, PROJECT_FILE_LOCK_RETRY_MS);
        });
      }
    }

    throw new Error(`timeout acquiring project config lock for ${projectID}`);
  };

  const withProjectWriteLock = async <Result>(projectID: string | undefined, mutate: () => Promise<Result>) => {
    const key = sanitizeProjectID(projectID);
    const previous = writeLocks.get(key) || Promise.resolve();
    let release: (() => void) | undefined;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.finally(() => next);
    writeLocks.set(key, chained);

    await previous;
    try {
      const fileLock = await acquireProjectFileLock(projectID);
      try {
        return await mutate();
      } finally {
        await fileLock.release();
      }
    } finally {
      release?.();
      const current = writeLocks.get(key);
      if (current === chained) {
        writeLocks.delete(key);
      }
    }
  };

  const readJsonDocumentIfPresent = async (filePath: string, missingCodes: string[]) => {
    let raw;
    try {
      raw = await fsPromises.readFile(filePath, 'utf8');
    } catch (error) {
      const code = isNonNullObject(error) ? error.code : null;
      if (isString(code) && missingCodes.includes(code)) return null;
      throw error;
    }
    const parsed: JsonValue = JSON.parse(raw);
    return isJsonObject(parsed) ? parsed : {};
  };

  const listProjectConfigFiles = async () => {
    let entries;
    try {
      entries = await fsPromises.readdir(projectsDirPath, { withFileTypes: true });
    } catch (error) {
      if (hasProperties(error) && error.code === 'ENOENT') return [];
      throw error;
    }
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map(({ name }) => ({
        name,
        read: () => readJsonDocumentIfPresent(path.join(projectsDirPath, name), ['ENOENT']),
      }));
  };

  const readRawProjectConfigFromDisk = async (projectID: string | undefined) => {
    const current = await readJsonDocumentIfPresent(resolveProjectConfigPath(projectID), ['ENOENT']);
    if (current) return current;
    const legacyPath = resolveLegacyProjectConfigPath(projectID);
    const legacy = legacyPath ? await readJsonDocumentIfPresent(legacyPath, ['ENOENT', 'ENAMETOOLONG']) : null;
    return legacy ?? {};
  };

  const writeRawProjectConfigToDisk = async (projectID: string | undefined, document: SharedProjectDocument) => {
    const filePath = resolveProjectConfigPath(projectID);
    const parentDirectory = path.dirname(filePath);
    const temporaryPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;

    await fsPromises.mkdir(parentDirectory, { recursive: true });
    try {
      await fsPromises.writeFile(temporaryPath, JSON.stringify(document, null, 2), 'utf8');
      await fsPromises.rename(temporaryPath, filePath);
    } catch (error) {
      await fsPromises.rm(temporaryPath, { force: true }).catch(() => { });
      throw error;
    }
    const legacyPath = resolveLegacyProjectConfigPath(projectID);
    if (legacyPath) {
      await fsPromises.rm(legacyPath, { force: true }).catch(() => { });
    }
  };

  const readSharedProjectFile = async (projectPath: string): Promise<SharedProjectRead<JsonObject>> => {
    let handle: FileHandle | undefined;
    try {
      return await whileReachable(projectPath, async () => {
        const checked = await checkedSharedProjectPath(projectPath);
        if (!checked.fileExists) return { status: 'missing' };
        handle = await fsPromises.open(checked.file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
        return parseSharedProjectConfig(await handle.readFile('utf8'));
      });
    } catch (error) {
      const unreachable = isErrorWithCode(error, DIRECTORY_UNREACHABLE);
      const reason = error instanceof Error ? error.message : String(error);
      return unreachable
        ? { status: 'invalid', unread: true, reason }
        : { status: 'invalid', reason };
    } finally {
      await handle?.close();
    }
  };

  const writeSharedProjectFile = async (projectPath: string, text: string | null) => {
    const checked = await checkedSharedProjectPath(projectPath, text !== null);
    if (text === null) {
      if (checked.fileExists) {
        await checkedSharedProjectPath(projectPath);
        await fsPromises.rm(checked.file);
      }
      if (checked.parentExists) await fsPromises.rmdir(checked.parent).catch(() => { });
      return;
    }
    const temporaryPath = `${checked.file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    try {
      await fsPromises.writeFile(temporaryPath, text, { encoding: 'utf8', flag: 'wx' });
      await checkedSharedProjectPath(projectPath);
      await fsPromises.rename(temporaryPath, checked.file);
    } catch (error) {
      await fsPromises.rm(temporaryPath, { force: true }).catch(() => { });
      throw error;
    }
  };

  return {
    resolveProjectConfigPath,
    withProjectWriteLock,
    listProjectConfigFiles,
    readRawProjectConfigFromDisk,
    writeRawProjectConfigToDisk,
    assertProjectCheckout,
    readSharedProjectFile,
    writeSharedProjectFile,
  };
};

export type ProjectConfigStore = ReturnType<typeof createProjectConfigStore>;
