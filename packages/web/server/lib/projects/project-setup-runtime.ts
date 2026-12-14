import type { JsonObject, JsonValue } from '../magic-prompts/runtime.js';
import type { SharedProjectDocument, SharedProjectRead } from './contracts.js';
import type { ProjectConfigDependencies } from './project-config.js';
import { projectPathOf } from './project-config-paths.js';
import type { ProjectConfigStore } from './project-config-store.js';
import {
  DEFAULT_PLANS_DIR,
  EMPTY_SHARED_PROJECT_CONFIG,
  NOTES_TODOS_RELATIVE_PATH,
  SHARED_CONFIG_RELATIVE_PATH,
  SHARED_SETUP_KEYS,
  applySharedProjectSetupPatch,
  defineOwnEntry,
  isSharedProjectConfigEmpty,
  mergeProjectSetup,
  projectSetupPatchToStored,
  projectSetupViewOf,
  serializeSharedProjectConfig,
  sharedTrustHashOf,
  worktreeDirectoryOf,
} from './project-setup.js';

type SharedEntryMutation = (stored: JsonValue | undefined) => JsonValue | undefined;

export const createProjectSetupRuntime = (store: ProjectConfigStore, { path, switchNotesTodosStorage }: ProjectConfigDependencies) => {
  const {
    withProjectWriteLock, readRawProjectConfigFromDisk, writeRawProjectConfigToDisk,
    assertProjectCheckout, readSharedProjectFile, writeSharedProjectFile,
  } = store;

  const readSharedProjectConfig = async (projectID: string | undefined, personalRaw: SharedProjectDocument): Promise<SharedProjectRead<JsonObject>> => {
    const projectPath = projectPathOf(projectID, personalRaw);
    if (!projectPath) return { status: 'missing' };
    return readSharedProjectFile(projectPath);
  };

  const mergedProjectSetupOf = async (projectID: string | undefined, personalRaw: SharedProjectDocument) => (
    mergeProjectSetup(projectSetupViewOf(personalRaw), await readSharedProjectConfig(projectID, personalRaw))
  );

  const readProjectSetup = async (projectID: string | undefined) => mergedProjectSetupOf(projectID, await readRawProjectConfigFromDisk(projectID));

  const readWorktreeDirectory = async (projectID: string | undefined) => (
    worktreeDirectoryOf(await readRawProjectConfigFromDisk(projectID))
  );

  const updateProjectSetup = async (projectID: string | undefined, patch: SharedProjectDocument) => {
    const stored = projectSetupPatchToStored(patch);
    return withProjectWriteLock(projectID, async () => {
      const existing = await readRawProjectConfigFromDisk(projectID);
      const merged: SharedProjectDocument = { ...existing, ...stored };
      for (const [key, value] of Object.entries(stored)) {
        if (value === undefined) delete merged[key];
      }
      const commit = () => writeRawProjectConfigToDisk(projectID, merged);
      const enabled = merged.notesTodosInRepository === true;
      if ((existing.notesTodosInRepository === true) !== enabled && switchNotesTodosStorage && projectID !== undefined) {
        await switchNotesTodosStorage(projectID, { enabled, file: notesTodosFileOf(projectID, merged), commit });
      } else {
        await commit();
      }
      return mergedProjectSetupOf(projectID, merged);
    });
  };

  const updateSharedProjectSetup = async (projectID: string | undefined, patch: SharedProjectDocument) => (
    withProjectWriteLock(projectID, async () => {
      const personalRaw = await readRawProjectConfigFromDisk(projectID);
      const projectPath = projectPathOf(projectID, personalRaw);
      await assertProjectCheckout(projectPath);
      const currentRead = await readSharedProjectConfig(projectID, personalRaw);
      if (currentRead.status === 'invalid' && currentRead.unread) throw new Error(currentRead.reason);
      const current = currentRead.status === 'ok' ? currentRead.config : EMPTY_SHARED_PROJECT_CONFIG;
      const document = currentRead.document ?? {};
      const next = applySharedProjectSetupPatch(current, patch);

      await writeSharedProjectFile(
        projectPath,
        isSharedProjectConfigEmpty(next, document) ? null : serializeSharedProjectConfig(next, document),
      );

      const hash = sharedTrustHashOf(next);
      const personalNext = { ...personalRaw };
      if (hash) personalNext.sharedTrust = { hash, trustedAt: Date.now() };
      else delete personalNext.sharedTrust;
      await writeRawProjectConfigToDisk(projectID, personalNext);
      return mergedProjectSetupOf(projectID, personalNext);
    })
  );

  const updateSharedProjectEntry = async (projectID: string, projectPath: string, key: string, mutate: SharedEntryMutation) => {
    if (SHARED_SETUP_KEYS.includes(key)) throw new Error(`${key} belongs to the shared setup writer`);
    return withProjectWriteLock(projectID, async () => {
      await assertProjectCheckout(projectPath);
      const currentRead = await readSharedProjectFile(projectPath);
      if (currentRead.status === 'invalid') {
        throw Object.assign(new Error(`${SHARED_CONFIG_RELATIVE_PATH} is invalid: ${currentRead.reason}`), { code: 'shared_config_invalid' });
      }
      const document = currentRead.status === 'ok' ? currentRead.document : { version: 1 };
      const current = Object.prototype.hasOwnProperty.call(document, key) ? document[key] : undefined;
      const next = mutate(current);
      if (next === current) return current;

      const nextDocument: SharedProjectDocument = {};
      for (const [entryKey, value] of Object.entries(document)) {
        if (entryKey !== key) defineOwnEntry(nextDocument, entryKey, value);
      }
      if (next !== undefined) defineOwnEntry(nextDocument, key, next);
      const onlyVersion = Object.keys(nextDocument).every((entryKey) => entryKey === 'version');
      await writeSharedProjectFile(projectPath, onlyVersion ? null : `${JSON.stringify(nextDocument, null, 2)}\n`);
      return next;
    });
  };

  const resolveSharedPlansDir = async (projectID: string) => {
    const personalRaw = await readRawProjectConfigFromDisk(projectID);
    const projectPath = projectPathOf(projectID, personalRaw);
    if (!projectPath) return null;
    const shared = await readSharedProjectConfig(projectID, personalRaw);
    const relative = shared.status === 'ok' && shared.config.plansDir ? shared.config.plansDir : DEFAULT_PLANS_DIR;
    return path.join(projectPath, ...relative.split('/'));
  };

  const notesTodosFileOf = (projectID: string | undefined, personalRaw: SharedProjectDocument) => {
    const projectPath = projectPathOf(projectID, personalRaw);
    return projectPath ? path.join(projectPath, ...NOTES_TODOS_RELATIVE_PATH.split('/')) : null;
  };

  const resolveNotesTodosFile = async (projectID: string) => {
    const personalRaw = await readRawProjectConfigFromDisk(projectID);
    if (personalRaw.notesTodosInRepository !== true) return null;
    const file = notesTodosFileOf(projectID, personalRaw);
    if (!file) throw new Error('project checkout not found');
    return file;
  };

  return {
    readProjectSetup,
    readWorktreeDirectory,
    updateProjectSetup,
    updateSharedProjectSetup,
    readSharedProjectFile,
    updateSharedProjectEntry,
    resolveSharedPlansDir,
    resolveNotesTodosFile,
  };
};
