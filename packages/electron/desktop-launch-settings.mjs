import { app } from 'electron';
import log from 'electron-log/main.js';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BACKGROUND_START_ARG, DEEP_LINK_PROTOCOL, getLoginItemOptions } from './early-startup.mjs';
import { shouldRefreshLoginItemSettings } from './login-item-settings.mjs';
import { readLinuxAutostartEnabled, setLinuxAutostartEnabled } from './linux-autostart.mjs';
import { reconcileAppImageDesktopEntry } from './linux-desktop-entry.mjs';

const execFileAsync = promisify(execFile);

export const registerDeepLinkProtocol = () => {
  try {
    if (!app.isDefaultProtocolClient(DEEP_LINK_PROTOCOL)) {
      app.setAsDefaultProtocolClient(DEEP_LINK_PROTOCOL);
    }
  } catch (error) {
    console.warn('[electron] failed to register deep-link protocol:', error);
  }
};

export const launchAtLoginCommands = {
  'desktop_get_launch_at_login': async () => {
    if (process.platform === 'linux') {
      return { supported: true, enabled: await readLinuxAutostartEnabled() };
    }
    if (process.platform !== 'darwin' && process.platform !== 'win32') return { supported: false, enabled: false };
    const settings = app.getLoginItemSettings(getLoginItemOptions());
    return { supported: true, enabled: settings.openAtLogin === true };
  },
  'desktop_set_launch_at_login': async (_browserWindow, args) => {
    if (process.platform === 'linux') {
      const enabled = args.enabled;
      return setLinuxAutostartEnabled({
        enabled,
        appName: app.getName(),
        backgroundArg: BACKGROUND_START_ARG,
      });
    }
    if (process.platform !== 'darwin' && process.platform !== 'win32') return { supported: false, enabled: false };
    const enabled = args.enabled;
    const settingsArgs = {
      openAtLogin: enabled,
      ...(process.platform === 'win32' ? getLoginItemOptions() : { args: enabled ? [BACKGROUND_START_ARG] : [] }),
      ...(process.platform === 'win32' ? { enabled } : {}),
    };
    app.setLoginItemSettings(settingsArgs);
    const settings = app.getLoginItemSettings(getLoginItemOptions());
    return { supported: true, enabled: settings.openAtLogin === true };
  },
};

export const refreshPackagedLoginItem = (loginItemSettings) => {
  if ((process.platform === 'darwin' || process.platform === 'win32') && app.isPackaged
    && shouldRefreshLoginItemSettings(loginItemSettings)) {
    app.setLoginItemSettings({
      openAtLogin: true,
      ...(process.platform === 'darwin' ? { args: [BACKGROUND_START_ARG] } : {}),
      ...(process.platform === 'win32' ? { ...getLoginItemOptions(), enabled: true } : {}),
    });
  }
};

export const reconcileLinuxLaunchSettings = async () => {
  try {
    const enabled = await readLinuxAutostartEnabled();
    if (enabled) {
      await setLinuxAutostartEnabled({
        enabled: true,
        appName: app.getName(),
        backgroundArg: BACKGROUND_START_ARG,
      });
    }
  } catch (error) {
    log.warn('[electron] failed to reconcile Linux autostart entry', error);
  }
  try {
    const desktopResult = await reconcileAppImageDesktopEntry();
    log.info('[electron] AppImage launcher entry', desktopResult);
    if (desktopResult?.status === 'integrated' && desktopResult.desktopPath) {
      try {
        await execFileAsync('update-desktop-database', [path.dirname(desktopResult.desktopPath)]);
      } catch {
        void 0;
      }
      try {
        const { stdout } = await execFileAsync('xdg-mime', ['query', 'default', 'x-scheme-handler/ohpichamber'], { encoding: 'utf8' });
        if (!stdout.trim()) {
          await execFileAsync('xdg-mime', ['default', 'ohpichamber.desktop', 'x-scheme-handler/ohpichamber']);
        }
      } catch {
        void 0;
      }
    }
  } catch (error) {
    log.warn('[electron] failed to reconcile AppImage launcher entry', error);
  }
  registerDeepLinkProtocol();
};
