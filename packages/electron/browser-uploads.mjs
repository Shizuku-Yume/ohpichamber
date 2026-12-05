import path from 'node:path';
import fsp from 'node:fs/promises';

const BROWSER_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
const BROWSER_UPLOAD_KEEP_MS = 24 * 60 * 60 * 1000;

/**
 * Staging area for agent file uploads in the browser panel. The renderer
 * reads the bytes through the browser-control upload ticket and posts them
 * base64-encoded; Chromium's DOM.setFileInputFiles only attaches real paths,
 * so each upload lands in one random folder under the system temp directory,
 * pruned after a day. See DOCUMENTATION.md#browser-panel.
 *
 * @param {string} tempDir system temp directory the upload root sits under
 * @param {{ now?: () => number }} [options]
 */
export const createBrowserUploadStaging = (tempDir, { now = Date.now } = {}) => {
  const root = path.join(tempDir, 'ohpichamber-browser-uploads');
  let lastPruneAt = 0;

  const prune = async () => {
    const nowMs = now();
    if (lastPruneAt !== 0 && nowMs - lastPruneAt <= BROWSER_UPLOAD_KEEP_MS) return;
    lastPruneAt = nowMs;
    const entries = await fsp.readdir(root).catch(() => []);
    const cutoff = nowMs - BROWSER_UPLOAD_KEEP_MS;
    await Promise.all(entries.map(async (entry) => {
      const folder = path.join(root, entry);
      const stat = await fsp.stat(folder).catch(() => null);
      if (stat && stat.mtimeMs < cutoff) await fsp.rm(folder, { recursive: true, force: true }).catch(() => { });
    }));
  };

  /** @param {string} filePath */
  const isStagedUpload = (filePath) => {
    const relative = path.relative(root, path.resolve(filePath));
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  };

  /**
   * @param {Array<{ name: string, base64: string }>} files
   * @returns {Promise<string[]>}
   */
  const stage = async (files) => {
    await prune();
    const folder = path.join(root, globalThis.crypto.randomUUID());
    await fsp.mkdir(folder, { recursive: true });
    let total = 0;
    const paths = [];
    try {
      for (const [index, file] of files.entries()) {
        const name = path.basename(file.name);
        if (!name || name === '.' || name === '..') throw new Error('Every file needs a name');
        const bytes = Buffer.from(file.base64, 'base64');
        total += bytes.length;
        if (total > BROWSER_UPLOAD_MAX_BYTES) throw new Error('The files are larger than an upload may be (25 MB)');
        await fsp.mkdir(path.join(folder, String(index)));
        const target = path.join(folder, String(index), name);
        await fsp.writeFile(target, bytes);
        paths.push(target);
      }
    } catch (error) {
      await fsp.rm(folder, { recursive: true, force: true }).catch(() => { });
      throw error;
    }
    return paths;
  };

  return { isStagedUpload, stage };
};
