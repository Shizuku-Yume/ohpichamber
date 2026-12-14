import { dialog } from 'electron';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const MAX_CAPTURE_PAGE_RECT_AREA = 4_000_000;

export const desktopFileCommands = {
  'desktop_capture_page_rect': async (browserWindow, args) => {
    if (!browserWindow || browserWindow.isDestroyed()) {
      throw new Error('Window is not available');
    }

    const bounds = browserWindow.getContentBounds();
    const x = Math.max(0, Math.floor(args.x));
    const y = Math.max(0, Math.floor(args.y));
    const width = Math.max(1, Math.floor(args.width));
    const height = Math.max(1, Math.floor(args.height));
    const clampedX = Math.min(x, Math.max(0, bounds.width - 1));
    const clampedY = Math.min(y, Math.max(0, bounds.height - 1));
    const rect = {
      x: clampedX,
      y: clampedY,
      width: Math.min(width, Math.max(1, bounds.width - clampedX)),
      height: Math.min(height, Math.max(1, bounds.height - clampedY)),
    };
    if (rect.width * rect.height > MAX_CAPTURE_PAGE_RECT_AREA) {
      throw new Error('Capture area is too large');
    }

    const image = await browserWindow.webContents.capturePage(rect);
    const buffer = image.toJPEG(82);
    return {
      mime: 'image/jpeg',
      base64: buffer.toString('base64'),
      width: image.getSize().width,
      height: image.getSize().height,
    };
  },
  'desktop_save_markdown_file': async (browserWindow, args) => {
    const defaultPath = args.defaultFileName;

    const content = args.content ?? '';
    const result = await dialog.showSaveDialog(browserWindow || undefined, {
      defaultPath,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (result.canceled || !result.filePath) {
      return null;
    }

    await fsp.writeFile(result.filePath, content, 'utf8');
    return result.filePath;
  },
  'desktop_read_file': async (_browserWindow, args) => {
    const rawPath = args.path;
    // Defense in depth behind the IPC origin gate: even our own UI (or a
    // prompt-injected agent) can't read credential stores. Resolve the
    // path, require it under $HOME or tmpdir, and refuse known secret dirs
    // / dotfiles commonly holding keys.
    const filePath = path.resolve(rawPath);
    const home = os.homedir() || '';
    const tmp = os.tmpdir() || '';
    const underHome = home && (filePath === home || filePath.startsWith(home + path.sep));
    const underTmp = tmp && (filePath === tmp || filePath.startsWith(tmp + path.sep));
    if (!underHome && !underTmp) {
      throw new Error('File is outside the allowed workspace');
    }
    const DENIED_SEGMENTS = ['.ssh', '.aws', '.gnupg', '.gpg', '.config/gh', '.config/ohpichamber/credentials'];
    const relFromHome = underHome ? filePath.slice(home.length + 1) : '';
    const relNormalized = relFromHome.split(path.sep).join('/');
    if (DENIED_SEGMENTS.some((segment) => relNormalized === segment || relNormalized.startsWith(`${segment}/`))) {
      throw new Error('Access to this path is not allowed');
    }
    const basename = path.basename(filePath).toLowerCase();
    if (basename === '.env' || basename.startsWith('.env.') || basename.endsWith('.pem') || basename.endsWith('.key')) {
      throw new Error('Access to this path is not allowed');
    }
    const stats = await fsp.stat(filePath);
    if (stats.size > 50 * 1024 * 1024) {
      throw new Error('File is too large. Maximum size is 50MB.');
    }
    const bytes = await fsp.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mime = ({
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.svg': 'image/svg+xml',
      '.bmp': 'image/bmp',
      '.ico': 'image/x-icon',
      '.pdf': 'application/pdf',
      '.txt': 'text/plain',
      '.md': 'text/markdown',
      '.json': 'application/json',
      '.js': 'text/javascript',
      '.ts': 'text/typescript',
      '.tsx': 'text/typescript-jsx',
      '.jsx': 'text/javascript-jsx',
      '.html': 'text/html',
      '.css': 'text/css',
      '.py': 'text/x-python',
    })[ext] || 'application/octet-stream';
    return { mime, base64: bytes.toString('base64'), size: bytes.length };
  },
};
