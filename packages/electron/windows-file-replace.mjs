import fsp from 'node:fs/promises';
import path from 'node:path';
import { confirmBlankSettingsFile, isBlankSettingsText, parseSettingsJson, publishSettingsFile, withSettingsFileLock } from 'ohpichamber/server/lib/settings/settings-files.js';
import { z } from 'zod';

const settingsRootSchema = z.looseObject({});

const WINDOWS_RETRY_DELAYS_MS = [50, 100, 200, 400, 800, 1_000, 1_000];

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const isTransientWindowsFileError = (error, platform) => {
  if (platform !== 'win32') return false;
  const code = error?.code;
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
};

export const replaceFileWithRetry = async (source, target, options = {}) => {
  const platform = options.platform ?? process.platform;
  const rename = options.rename ?? fsp.rename;
  const wait = options.wait ?? sleep;

  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(source, target);
      return;
    } catch (error) {
      const delay = WINDOWS_RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !isTransientWindowsFileError(error, platform)) throw error;
      await wait(delay);
    }
  }
};

export const readJsonObjectForUpdate = async (filePath, options = {}) => {
  const readFile = options.readFile ?? ((target) => fsp.readFile(target, 'utf8'));
  const wait = options.wait ?? sleep;

  for (let attempt = 0; ; attempt += 1) {
    try {
      let text = await readFile(filePath);
      if (options.recoverBlank && isBlankSettingsText(text)) {
        text = await confirmBlankSettingsFile(filePath, fsp, (backup) => {
          console.warn(`[electron] Empty settings file moved to ${backup} before saving.`);
        });
        if (text === null) return {};
      }
      const parsed = settingsRootSchema.safeParse(parseSettingsJson(text));
      if (parsed.success) return parsed.data;
      throw new Error(`${path.basename(filePath)} does not hold a JSON object`);
    } catch (error) {
      if ((/** @type {{ code?: unknown }} */ (error))?.code === 'ENOENT') return {};
      const delay = WINDOWS_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) throw error;
      await wait(delay);
    }
  }
};

const pendingWrites = new Map();
export const mutateDesktopSettings = (filePath, mutate) => {
  const target = path.resolve(filePath);
  const previous = pendingWrites.get(target) ?? Promise.resolve();
  const next = previous.then(() => withSettingsFileLock(target, async () => {
    const current = await readJsonObjectForUpdate(target, { recoverBlank: true });
    const root = await mutate(current) ?? current;
    await publishSettingsFile(target, JSON.stringify(root, null, 2), { replaceFile: replaceFileWithRetry });
  }));
  const settled = next.catch(() => {}).finally(() => {
    if (pendingWrites.get(target) === settled) pendingWrites.delete(target);
  });
  pendingWrites.set(target, settled);
  return next;
};
