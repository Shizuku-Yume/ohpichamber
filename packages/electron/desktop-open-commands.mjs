import { shell } from 'electron';
import log from 'electron-log/main.js';
import { spawn } from 'node:child_process';
import { tryParseExternalUrl } from './external-url-policy.mjs';
import { openWindowProjectInSshEditor } from './ssh-editor-url.mjs';
import { unsupportedAppSpecificOpenError, validateLocalPath } from './path-open-utils.mjs';

/**
 * @param {object} deps
 * @param {ReturnType<typeof import('./host-windows.mjs').createHostWindows>} deps.hostWindows
 * @param {import('./ssh-manager.mjs').ElectronSshManager} deps.sshManager
 */
export const createDesktopOpenCommands = ({ hostWindows, sshManager }) => {
  const { findConfiguredHostForUrl, sessionRouteFromUrl, openHostWindow, hostRoutingContext } = hostWindows;
  return {
    'desktop_open_path': async (_browserWindow, args) => {
      const targetPath = args.path;
      const appName = args.app?.trim() ?? '';
      const validated = await validateLocalPath(targetPath);
      if (process.platform === 'darwin') {
        const openArgs = appName ? ['-a', appName, validated.path] : [validated.path];
        spawn('open', openArgs, { detached: true, stdio: 'ignore' }).unref();
        return null;
      }
      if (appName && process.platform !== 'linux' && process.platform !== 'win32') {
        throw new Error(unsupportedAppSpecificOpenError('paths'));
      }
      const errorMessage = await shell.openPath(validated.path);
      if (errorMessage) {
        throw new Error(`Failed to open path: ${errorMessage}`);
      }
      return null;
    },
    'desktop_open_external_url': async (_browserWindow, args) => {
      const target = args.url;

      const parsed = tryParseExternalUrl(target);
      if (!parsed) throw new Error('URL scheme cannot be opened externally');

      // A saved instance opens in the app, like a window.open navigation.
      const host = findConfiguredHostForUrl(parsed.toString());
      if (host) {
        const sessionRoute = /** @type {import('./electron-types.d.ts').SessionRoute | null} */ (sessionRouteFromUrl(parsed.toString()));
        await openHostWindow(host, sessionRoute, { reuseOpenWindow: true });
        return null;
      }

      await shell.openExternal(parsed.toString());
      return null;
    },
    'desktop_reveal_path': async (_browserWindow, args) => {
      const validated = await validateLocalPath(args.path);
      if (validated.stats.isDirectory()) {
        const errorMessage = await shell.openPath(validated.path);
        if (errorMessage) {
          throw new Error(`Failed to reveal path: ${errorMessage}`);
        }
        return null;
      }

      shell.showItemInFolder(validated.path);
      return null;
    },
    'desktop_open_in_app_over_ssh': async (browserWindow, args) => {
      return await openWindowProjectInSshEditor(args, {
        window: browserWindow,
        context: hostRoutingContext(),
        liveConnection: (id) => sshManager.connectedSshParsed(id),
        resolveSsh: (destination, sshArgs) => sshManager.dumpSshConfig(destination, sshArgs),
        openExternal: (url) => shell.openExternal(url),
        log: (step, error) => log.warn(`[electron] open in editor over SSH: ${step} failed`, error instanceof Error ? error.message : error),
      });
    },
  };
};
