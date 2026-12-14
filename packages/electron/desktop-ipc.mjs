import { BrowserWindow, dialog, ipcMain } from 'electron';
import log from 'electron-log/main.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { UI_PROTOCOL, isDev } from './early-startup.mjs';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';
import { isRemoteSafeCommand, redactHostsConfigForRemote } from './remote-page-policy.mjs';
import { isRuntimeConfigFrame } from './packaged-runtime-config.mjs';
import { takeSafeStart } from './renderer-recovery.mjs';
import { createFileDownloadSink } from './file-download-sink.mjs';
import { mintOutsideFileGrant } from 'ohpichamber/server/lib/fs/routes.js';

/**
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {ReturnType<typeof import('./ipc-registry.mjs').createIpcRegistry>} deps.desktopCommands
 * @param {(window: import('electron').BrowserWindow | null, command: string, args?: object) => Promise<unknown>} deps.handleInvoke
 */
export const registerDesktopIpc = ({ state, desktopCommands, handleInvoke }) => {
  // All desktop_* IPC and dialog:open run with full Electron main privileges
  // (fs access, shell.openPath, spawn, app.relaunch, …). The preload shim is
  // injected into every webContents in the window, including remote hosts the
  // user switches to via DesktopHostSwitcher. Without a gate, a malicious
  // remote page could read arbitrary local files, open arbitrary apps, etc.
  //
  // Strategy: commands fall into two buckets by capability, not by origin.
  // Window/host-switcher operations (probe a URL, open a new window, set
  // title, read the hosts list) are safe for any renderer. Filesystem,
  // shell.openPath, installed-app scans, app relaunch, and file dialogs
  // are gated to local senders — even the user's own remote UI shouldn't
  // need them, and a compromised remote can't use them either.
  const isLocalSender = (webContents) => {
    try {
      const raw = typeof webContents?.getURL === 'function' ? webContents.getURL() : '';
      if (!raw) return false;
      const url = new URL(raw);
      if (url.protocol === `${UI_PROTOCOL}:` && url.hostname === 'app') return true;
      // Electron dev renders from Vite while the local API is served on a
      // separate port. This exact loopback HMR origin is trusted only in dev.
      if (isDev && url.origin === `http://127.0.0.1:${process.env.OHPICHAMBER_HMR_UI_PORT || '5173'}`) return true;
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
      if (state.localOrigin) {
        try {
          const allowed = new URL(state.localOrigin);
          if (allowed.origin === url.origin) return true;
        } catch {
          void 0;
        }
      }
      if (state.sidecarUrl) {
        try {
          const allowed = new URL(state.sidecarUrl);
          if (allowed.origin === url.origin) return true;
        } catch {
          void 0;
        }
      }
      return false;
    } catch {
      return false;
    }
  };

  ipcMain.handle('ohpichamber:invoke', async (event, command, args) => {
    if (!isLocalSender(event.sender) && !isRemoteSafeCommand(command, desktopCommands.remoteSafeCommands)) {
      log.warn(`[ipc] rejected ${command} from non-local origin: ${event.sender?.getURL?.() || '(unknown)'}`);
      throw new Error('IPC not available for this origin');
    }
    const local = isLocalSender(event.sender);
    const browserWindow = BrowserWindow.fromWebContents(event.sender);
    const result = await handleInvoke(browserWindow, command, args);
    return !local && command === 'desktop_hosts_get' ? redactHostsConfigForRemote(result) : result;
  });

  // Sync, because preload must know before the page's scripts restore their
  // layout. The answer is about the asking page only, so any origin may ask.
  ipcMain.on('ohpichamber:take-safe-start', (event) => {
    event.returnValue = takeSafeStart(event.sender);
  });

  // Sync, because the document's own scripts read these values as they run.
  ipcMain.on('ohpichamber:read-runtime-config', (event) => {
    event.returnValue = isRuntimeConfigFrame(event.senderFrame)
      ? {
        localOrigin: state.localOrigin || state.sidecarUrl || '',
        apiBaseUrl: state.apiBaseUrl || state.sidecarUrl || '',
        clientToken: state.clientToken || '',
        // The asking window's own: a window opened for another host must not
        // send the main window's headers there.
        requestHeaders: sanitizeRuntimeRequestHeaders(BrowserWindow.fromWebContents(event.sender)?.__ocRuntimeConfig?.requestHeaders || {}),
      }
      : null;
  });

  ipcMain.handle('ohpichamber:dialog:open', async (event, options) => {
    // Native file dialogs expose absolute local paths; never grant to remote.
    if (!isLocalSender(event.sender)) {
      log.warn(`[ipc] rejected dialog:open from non-local origin: ${event.sender?.getURL?.() || '(unknown)'}`);
      throw new Error('IPC not available for this origin');
    }
    const browserWindow = BrowserWindow.fromWebContents(event.sender);
    /** @type {import('electron').OpenDialogOptions} */
    const dialogOptions = {
      title: typeof options?.title === 'string' ? options.title : undefined,
      defaultPath: typeof options?.defaultPath === 'string' && options.defaultPath.trim().length > 0
        ? options.defaultPath.trim()
        : undefined,
      filters: Array.isArray(options?.filters)
        ? options.filters
          .filter((filter) => filter && typeof filter === 'object')
          .map((filter) => ({
            name: typeof filter.name === 'string' && filter.name.trim().length > 0 ? filter.name : 'Files',
            extensions: Array.isArray(filter.extensions)
              ? filter.extensions.filter((extension) => typeof extension === 'string' && extension.trim().length > 0)
              : [],
          }))
        : undefined,
      properties: /** @type {NonNullable<import('electron').OpenDialogOptions['properties']>} */ ([
        options?.directory ? 'openDirectory' : 'openFile',
        options?.multiple ? 'multiSelections' : null,
        'createDirectory',
      ].filter(Boolean)),
    };
    const result = browserWindow
      ? await dialog.showOpenDialog(browserWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled) return null;
    const grantFilePath = async (filePath) => {
      if (options?.directory) return { path: filePath };
      try {
        const grant = await mintOutsideFileGrant(filePath, { scopes: ['stat', 'read', 'raw'], fsPromises: fsp, path });
        return { path: grant.path, outsideFileGrant: grant.outsideFileGrant, expiresAt: grant.expiresAt };
      } catch (error) {
        log.warn(`[ipc] failed to mint outside file grant: ${error instanceof Error ? error.message : String(error)}`);
        return { path: filePath };
      }
    };
    if (options?.returnGrant) {
      if (options?.multiple) {
        return Promise.all(result.filePaths.map((filePath) => grantFilePath(filePath)));
      }
      return result.filePaths[0] ? grantFilePath(result.filePaths[0]) : null;
    }
    if (options?.multiple) return result.filePaths;
    return result.filePaths[0] || null;
  });

  ipcMain.handle('ohpichamber:file:grant-existing', async (event, filePath) => {
    if (!isLocalSender(event.sender)) {
      log.warn(`[ipc] rejected file:grant-existing from non-local origin: ${event.sender?.getURL?.() || '(unknown)'}`);
      throw new Error('IPC not available for this origin');
    }

    const targetPath = typeof filePath === 'string' ? filePath.trim() : '';
    if (!targetPath) {
      throw new Error('Path is required');
    }

    const grant = await mintOutsideFileGrant(targetPath, { scopes: ['stat', 'read', 'raw'], fsPromises: fsp, path });
    return {
      path: grant.path,
      outsideFileGrant: grant.outsideFileGrant,
      expiresAt: grant.expiresAt,
    };
  });

  const downloads = createFileDownloadSink({
    isAllowed: ({ sender, senderFrame }) => {
      const owner = BrowserWindow.fromWebContents(sender);
      if (!owner || owner.webContents !== sender || owner.isDestroyed()
        || !isLocalSender(sender) || senderFrame?.url !== sender.getURL()) return false;
      const url = new URL(senderFrame.url);
      if (url.username || url.password) return false;
      return url.protocol === UI_PROTOCOL + ':' ? isRuntimeConfigFrame(senderFrame) : senderFrame.origin === url.origin;
    },
    chooseFile: async (sender, name) => {
      const owner = BrowserWindow.fromWebContents(sender);
      if (!owner || owner.isDestroyed()) return null;
      const result = await dialog.showSaveDialog(owner, { defaultPath: name });
      return result.canceled ? null : result.filePath;
    },
    warn: (message) => log.warn('[download]', message),
  });
  ipcMain.handle('ohpichamber:file:download', downloads.handle);

  return { isLocalSender, closeDownloads: downloads.closeAll };
};
