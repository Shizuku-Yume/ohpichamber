import { BrowserWindow, dialog, nativeTheme, session } from 'electron';
import log from 'electron-log/main.js';
import { readSettingsRoot } from './early-startup.mjs';
import { clearAppCache } from './app-cache.mjs';
import { isSplashColor } from './remote-page-policy.mjs';
import { readDesktopKeepAwakeStatus, setDesktopKeepAwakeActive } from './keep-awake.mjs';

const readDesktopMinimizeToTrayStatus = () => {
  const supported = process.platform === 'win32' || process.platform === 'linux';
  return {
    supported,
    enabled: supported && readSettingsRoot().desktopMinimizeToTrayEnabled === true,
  };
};

const canUseTitleBarOverlay = (browserWindow) => (
  process.platform === 'win32' &&
  Boolean(browserWindow?.__ocTitleBarOverlayEnabled) &&
  typeof browserWindow.setTitleBarOverlay === 'function' &&
  !browserWindow.isDestroyed()
);

/**
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['mutateSettingsRoot']} deps.mutateSettingsRoot
 * @param {ReturnType<typeof import('./tray-notifications.mjs').createTrayNotifications>['setupTray']} deps.setupTray
 */
export const createDesktopPreferenceCommands = ({ state, mutateSettingsRoot, setupTray }) => ({
  'desktop_pick_theme_file': async (browserWindow) => {
    const { pickThemeFile } = await import('./theme-file-picker.mjs');
    return pickThemeFile({ showDialog: (options) => dialog.showOpenDialog(browserWindow || undefined, options) });
  },
  'desktop_get_minimize_to_tray': async () => readDesktopMinimizeToTrayStatus(),
  'desktop_set_minimize_to_tray': async (_browserWindow, args) => {
    if (process.platform !== 'win32' && process.platform !== 'linux') return { supported: false, enabled: false };
    const enabled = args.enabled;
    await mutateSettingsRoot((root) => {
      root.desktopMinimizeToTrayEnabled = enabled;
    });
    setupTray();
    return readDesktopMinimizeToTrayStatus();
  },
  'desktop_get_keep_awake': async () => readDesktopKeepAwakeStatus(state),
  'desktop_set_keep_awake': async (_browserWindow, args) => {
    const enabled = args.enabled;
    await mutateSettingsRoot((root) => {
      root.desktopKeepAwakeEnabled = enabled;
    });
    const active = setDesktopKeepAwakeActive(state, enabled);
    return { supported: true, enabled, active };
  },
  'desktop_clear_cache': async () => {
    await clearAppCache({ session: session.defaultSession, windows: BrowserWindow.getAllWindows() });
    return null;
  },
  'desktop_set_window_theme': async (browserWindow, args) => {
    const mode = args.themeMode ?? '';
    const variant = args.themeVariant ?? '';
    const splash = args.splash ?? null;
    if (splash) {
      const colors = {};
      for (const key of ['bgLight', 'fgLight', 'bgDark', 'fgDark']) {
        if (isSplashColor(splash[key])) colors[key] = splash[key];
      }
      if (Object.keys(colors).length === 4) {
        const current = readSettingsRoot().desktopSplashColors;
        const unchanged = current && typeof current === 'object'
          && ['bgLight', 'fgLight', 'bgDark', 'fgDark'].every((key) => current[key] === colors[key]);
        if (!unchanged) {
          mutateSettingsRoot((root) => ({ ...root, desktopSplashColors: colors })).catch((error) => log.warn('[electron] could not save splash colors:', error));
        }
      }
    }
    // Priority order: themeMode expresses the user's intent (including
    // "follow OS"). Variant is just the resolved variant at send time;
    // when mode === 'system' with variant === 'dark' (because OS is
    // currently dark), we must still pin themeSource to 'system' so
    // Chromium keeps reacting to OS theme changes.
    if (mode === 'system') {
      nativeTheme.themeSource = 'system';
    } else if (mode === 'light') {
      nativeTheme.themeSource = 'light';
    } else if (mode === 'dark') {
      nativeTheme.themeSource = 'dark';
    } else if (variant === 'light') {
      nativeTheme.themeSource = 'light';
    } else if (variant === 'dark') {
      nativeTheme.themeSource = 'dark';
    } else {
      nativeTheme.themeSource = 'system';
    }
    if (canUseTitleBarOverlay(browserWindow)) {
      const useDark = nativeTheme.shouldUseDarkColors;
      browserWindow.setTitleBarOverlay({
        color: useDark ? '#151313' : '#f5f5f4',
        symbolColor: useDark ? '#fafaf9' : '#1c1917',
        height: 48,
      });
    }
    return null;
  },
});
