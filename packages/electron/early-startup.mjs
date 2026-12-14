
import { app, BrowserWindow, nativeTheme, protocol, screen } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createShellEnvironmentLoader } from './shell-environment.mjs';
import { savedWindowBoundsAreNormal } from './window-state.mjs';
import { isSplashColor } from './remote-page-policy.mjs';
import { UI_PROTOCOL } from './packaged-ui-routing.mjs';
import { clearAppImageArgv0FromProcessEnv } from 'ohpichamber/server/lib/inherited-env.js';
import { WINDOWS_REGISTRY_PATH_KEYS, expandWindowsEnvReferences, parseWindowsRegistryPath, windowsRegistryPathQuery } from 'ohpichamber/server/lib/environment/windows-registry-path.js';

export { UI_PROTOCOL };

export const isDev = process.env.OHPICHAMBER_ELECTRON_DEV === '1' || !app.isPackaged;

export const DEEP_LINK_PROTOCOL = 'ohpichamber';
const PACKAGED_APP_USER_MODEL_ID = 'dev.ohpichamber.desktop';
const DEV_APP_USER_MODEL_ID = 'dev.ohpichamber.desktop.dev';
export const APP_USER_MODEL_ID = app.isPackaged ? PACKAGED_APP_USER_MODEL_ID : DEV_APP_USER_MODEL_ID;
export const BACKGROUND_START_ARG = '--background';

export const getLoginItemOptions = () => {
  if (process.platform === 'win32') {
    return {
      path: process.execPath,
      args: [BACKGROUND_START_ARG],
      name: APP_USER_MODEL_ID,
    };
  }
  return {};
};

export const readLoginItemSettings = () => {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return null;
  try {
    return app.getLoginItemSettings(getLoginItemOptions());
  } catch {
    return null;
  }
};

export const shouldStartInBackground = (loginItemSettings = readLoginItemSettings()) => {
  return (
    process.argv.includes(BACKGROUND_START_ARG) ||
    loginItemSettings?.wasOpenedAtLogin === true
  );
};

export const startupStartedAt = performance.now();

const pendingStartupMarks = [];
/** @type {((mark: { phase: string, at: number, totalDurationMs: number }) => void) | null} */
let startupMarkSink = null;
export const recordEarlyStartupMark = (phase, details = {}) => {
  const mark = {
    phase,
    at: Date.now(),
    totalDurationMs: Math.max(0, performance.now() - startupStartedAt),
    ...details,
  };
  if (startupMarkSink) startupMarkSink(mark);
  else pendingStartupMarks.push(mark);
};
export const installStartupMarkSink = (sink) => {
  startupMarkSink = sink;
  for (const mark of pendingStartupMarks.splice(0)) sink(mark);
};

export const MIN_WINDOW_WIDTH = 800;
export const MIN_WINDOW_HEIGHT = 520;
const MIN_RESTORE_WINDOW_WIDTH = 900;
const MIN_RESTORE_WINDOW_HEIGHT = 560;
const DEFAULT_WINDOW_WIDTH = 1280;
const DEFAULT_WINDOW_HEIGHT = 800;

export const settingsFilePath = () => {
  if (typeof process.env.OHPICHAMBER_DATA_DIR === 'string' && process.env.OHPICHAMBER_DATA_DIR.trim()) {
    return path.join(process.env.OHPICHAMBER_DATA_DIR.trim(), 'settings.json');
  }
  return path.join(os.homedir(), '.config', 'ohpichamber', 'settings.json');
};

const readJsonFile = (filePath) => {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
    console.warn('[electron] failed to read JSON file', filePath, error);
    return {};
  }
};

export const readSettingsRoot = () => {
  const root = readJsonFile(settingsFilePath());
  return root && typeof root === 'object' && !Array.isArray(root) ? root : {};
};

const readPreferencesValues = () => {
  const root = readJsonFile(path.join(path.dirname(settingsFilePath()), 'preferences.json'));
  const fields = root && typeof root === 'object' && root.version === 1 && root.fields && typeof root.fields === 'object'
    ? root.fields
    : {};
  const values = {};
  for (const [key, entry] of Object.entries(fields)) {
    if (!entry || typeof entry !== 'object') continue;
    const own = entry.surfaces && typeof entry.surfaces === 'object' ? entry.surfaces.desktop : undefined;
    if (own && typeof own === 'object' && 'value' in own) {
      values[key] = own.value;
    } else if ('value' in entry) {
      values[key] = entry.value;
    }
  }
  return values;
};

export const readThemeSource = () => {
  const settings = { ...readSettingsRoot(), ...readPreferencesValues() };
  if (settings.themeMode === 'system' || settings.useSystemTheme === true) return 'system';
  if (settings.themeMode === 'light') return 'light';
  if (settings.themeMode === 'dark') return 'dark';
  if (settings.themeVariant === 'light') return 'light';
  if (settings.themeVariant === 'dark') return 'dark';
  return 'system';
};

export const detectSystemLocale = (preferredLanguages) => {
  for (const language of preferredLanguages) {
    const normalized = language.toLowerCase().replace(/_/g, '-');
    if (normalized.startsWith('zh')) return 'zh-CN';
    if (normalized.startsWith('en')) return 'en';
  }
  return 'en';
};

const systemLocaleTags = () => {
  const languages = app.getPreferredSystemLanguages();
  return languages.length ? languages : [app.getLocale()];
};

export const readPreferredLocale = (systemLanguages) => {
  const { locale } = { ...readSettingsRoot(), ...readPreferencesValues() };
  if (locale === 'en' || locale === 'zh-CN') return locale;
  return detectSystemLocale(systemLanguages ?? systemLocaleTags());
};

export const getWindowIconPath = () => {
  if (process.platform !== 'win32' && process.platform !== 'linux') return undefined;
  const devWindowsIcon = isDev && process.platform === 'win32';
  const iconFileName = devWindowsIcon ? 'dev-icon.ico' : process.platform === 'linux' ? 'icon.png' : 'icon.ico';
  const iconPath = isDev
    ? path.join(app.getAppPath(), 'resources', 'icons', iconFileName)
    : path.join(process.resourcesPath, 'icons', iconFileName);
  return fs.existsSync(iconPath) ? iconPath : undefined;
};

const readWindowState = () => {
  const stateValue = readSettingsRoot().desktopWindowState;
  return stateValue && typeof stateValue === 'object' ? stateValue : null;
};

export const clampWindowBoundsToVisibleWorkArea = (bounds, displayBounds = bounds) => {
  const width = Math.max(MIN_RESTORE_WINDOW_WIDTH, Math.round(Number(bounds?.width) || 0));
  const height = Math.max(MIN_RESTORE_WINDOW_HEIGHT, Math.round(Number(bounds?.height) || 0));
  const x = Math.round(Number(bounds?.x));
  const y = Math.round(Number(bounds?.y));

  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { width, height };
  }

  try {
    const display = screen.getDisplayMatching(displayBounds === bounds ? { x, y, width, height } : {
      x,
      y,
      width: Math.max(1, Math.round(Number(displayBounds.width) || 0)),
      height: Math.max(1, Math.round(Number(displayBounds.height) || 0)),
    }) || screen.getPrimaryDisplay();
    const workArea = display.workArea;
    const clampedWidth = Math.min(width, Math.max(MIN_WINDOW_WIDTH, workArea.width));
    const clampedHeight = Math.min(height, Math.max(MIN_WINDOW_HEIGHT, workArea.height));
    const maxX = workArea.x + workArea.width - clampedWidth;
    const maxY = workArea.y + workArea.height - clampedHeight;

    return {
      x: clampedWidth >= workArea.width ? workArea.x : Math.min(Math.max(x, workArea.x), maxX),
      y: clampedHeight >= workArea.height ? workArea.y : Math.min(Math.max(y, workArea.y), maxY),
      width: clampedWidth,
      height: clampedHeight,
    };
  } catch {
    return { x, y, width, height };
  }
};

/** @type {number | null} */
let cachedMacosMajorVersion = null;

export const macosMajorVersion = () => {
  if (process.platform !== 'darwin') return 0;
  if (cachedMacosMajorVersion !== null) return cachedMacosMajorVersion;
  const raw = typeof process.getSystemVersion === 'function'
    ? process.getSystemVersion()
    : (spawnSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).stdout || '').trim();
  const [majorRaw, minorRaw] = raw.split('.');
  const major = Number.parseInt(majorRaw || '0', 10);
  const minor = Number.parseInt(minorRaw || '0', 10);
  cachedMacosMajorVersion = major === 10 ? minor : major;
  return cachedMacosMajorVersion;
};

/** @type {Readonly<import('electron').Point> | null} */
let cachedMacTrafficLightPosition = null;

export const macTrafficLightPosition = () => {
  if (!cachedMacTrafficLightPosition) {
    cachedMacTrafficLightPosition = Object.freeze(macosMajorVersion() >= 26 ? { x: 14, y: 15 } : { x: 16, y: 17 });
  }
  return cachedMacTrafficLightPosition;
};

const SPLASH_DEFAULTS = { bgLight: '#FFFCF0', fgLight: '#100F0F', bgDark: '#151313', fgDark: '#CECDC3' };

const readSplashColor = (settings, key, fallback) => {
  const owned = settings.desktopSplashColors && typeof settings.desktopSplashColors === 'object'
    ? settings.desktopSplashColors[key]
    : undefined;
  const legacy = settings[`splash${key.charAt(0).toUpperCase()}${key.slice(1)}`];
  const value = typeof owned === 'string' ? owned : legacy;
  return isSplashColor(value) ? value : fallback;
};

const buildStartupSplashHtml = () => {
  const settings = readSettingsRoot();
  const splashBgLight = readSplashColor(settings, 'bgLight', SPLASH_DEFAULTS.bgLight);
  const splashFgLight = readSplashColor(settings, 'fgLight', SPLASH_DEFAULTS.fgLight);
  const splashBgDark = readSplashColor(settings, 'bgDark', SPLASH_DEFAULTS.bgDark);
  const splashFgDark = readSplashColor(settings, 'fgDark', SPLASH_DEFAULTS.fgDark);

  return `<!doctype html>
  <html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      :root { color-scheme: light dark; }
      :root {
        --splash-background: ${splashBgLight};
        --splash-stroke: ${splashFgLight};
      }
      body {
        margin: 0;
        font-family: "SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
        display: grid;
        place-items: center;
        height: 100vh;
        background: var(--splash-background);
        color: var(--splash-stroke);
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --splash-background: ${splashBgDark};
          --splash-stroke: ${splashFgDark};
        }
      }
      .stack {
        display: grid;
        justify-items: center;
        /* The window is on screen in the theme colour before this document
           paints; the logo eases in over the same 0.3s the application's own
           splash takes to ease out. */
        animation: splash-logo-in 0.3s ease-out both;
      }
      @keyframes splash-logo-in {
        from { opacity: 0; }
        to { opacity: 1; }
      }
    </style>
  </head>
  <body>
    <div class="stack">
      <svg width="120" height="120" viewBox="-50 -50 100 100" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="OhPiChamber loading icon">
        <!-- brand:flat-logo:start --><defs><linearGradient id="oc-logo-l" gradientUnits="userSpaceOnUse" x1="-42" y1="-20" x2="-2" y2="12"><stop offset="0" stop-color="currentColor" stop-opacity="0.025"/><stop offset="0.72" stop-color="currentColor" stop-opacity="0.143"/><stop offset="1" stop-color="currentColor" stop-opacity="0.198"/></linearGradient><linearGradient id="oc-logo-r" gradientUnits="userSpaceOnUse" x1="40" y1="3" x2="3" y2="-16"><stop offset="0" stop-color="currentColor" stop-opacity="0.071"/><stop offset="0.68" stop-color="currentColor" stop-opacity="0.174"/><stop offset="1" stop-color="currentColor" stop-opacity="0.223"/></linearGradient></defs><path d="M-41.568 -24 L-41.568 24 L0 0 Z" fill="url(#oc-logo-l)"/><path d="M41.568 -24 L0 0 L41.568 24 Z" fill="url(#oc-logo-r)"/><path d="M0 -48 L41.568 -24 L0 0 L-41.568 -24 Z" fill="currentColor" fill-opacity="0.08"/><path data-tier="0" data-rest="0.12" data-lit="0.55" d="M0 -43.2 L33.254 -24 L0 -4.8 L-33.254 -24 Z" fill="currentColor" fill-opacity="0.22"/><path data-tier="1" data-rest="0.15" data-lit="0.48" d="M0 -37.92 L24.109 -24 L0 -10.08 L-24.109 -24 Z" fill="currentColor" fill-opacity="0.27"/><path data-tier="2" data-rest="0.38" data-lit="0.85" d="M0 -32.64 L14.964 -24 L0 -15.36 L-14.964 -24 Z" fill="currentColor" fill-opacity="0.85"/><g fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"><path d="M0 -48 L-41.568 -24 L0 0 L41.568 -24 Z"/><path d="M-41.568 -24 L-41.568 24 L0 48 L41.568 24 L41.568 -24"/><path d="M0 0 L0 48"/></g><path d="M-32.817 -20.447 L0 -1.5 L0 48 L-8.97 42.821 L-8.97 5.432 L-17.94 0.253 L-17.94 25.263 L-26.691 20.211 L-26.691 -4.8 L-32.817 -8.337 Z" fill="currentColor"/><path d="M1 -2.077 L11.939 -8.393 L11.939 3.717 L2.5 9.167 L2.5 46.557 L1 47.423 Z" fill="currentColor"/><!-- brand:flat-logo:end -->
      </svg>
    </div>
  </body>
  </html>`;
};


export const resolveRestoredWindowBounds = (saved) => {
  if (!saved || !Number.isFinite(saved.width) || !Number.isFinite(saved.height)) return null;
  if (savedWindowBoundsAreNormal(saved)) return clampWindowBoundsToVisibleWorkArea(saved);

  const fallback = { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT };
  if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    fallback.x = saved.x;
    fallback.y = saved.y;
  }
  return clampWindowBoundsToVisibleWorkArea(fallback, saved);
};

export const resolveMainWindowBounds = () => {
  const saved = readWindowState();
  return {
    bounds: resolveRestoredWindowBounds(saved),
    maximized: saved?.maximized === true,
  };
};

export const resolveSplashBackgroundColor = (themeSource = nativeTheme.themeSource) => {
  const settings = readSettingsRoot();
  const dark = themeSource === 'dark' || (themeSource !== 'light' && nativeTheme.shouldUseDarkColors);
  return dark
    ? readSplashColor(settings, 'bgDark', SPLASH_DEFAULTS.bgDark)
    : readSplashColor(settings, 'bgLight', SPLASH_DEFAULTS.bgLight);
};

export const isMacMenuBarEnabled = () => (
  process.platform !== 'darwin' || readSettingsRoot().desktopMacMenuBarEnabled !== false
);

export const resolvePreloadPath = () => path.join(app.getAppPath(), 'preload.mjs');

export const resolveBrowserPanelPreloadPath = () => (
  isDev ? fileURLToPath(new URL('./browser-panel-preload.cjs', import.meta.url)) : path.join(app.getAppPath(), 'browser-panel-preload.cjs')
);

const resolveDevUiOrigin = () => (
  isDev ? `http://127.0.0.1:${process.env.OHPICHAMBER_HMR_UI_PORT || '5173'}` : ''
);

/**
 * @param {object} [input]
 * @param {string} [input.localOrigin]
 * @param {string} [input.devUiOrigin]
 * @param {string} [input.apiBaseUrl]
 * @param {string} [input.clientToken]
 * @param {Record<string, string>} [input.requestHeaders]
 * @param {import('./electron-types.d.ts').BootOutcome | null} [input.bootOutcome]
 * @param {string} [input.relayHostId]
 * @param {boolean} [input.explicitRuntime]
 * @param {boolean} [input.trayEnabled]
 * @param {boolean} [input.nativeFrame]
 * @returns {string[]}
 */
export const buildRendererAdditionalArguments = ({
  localOrigin = '',
  devUiOrigin = resolveDevUiOrigin(),
  apiBaseUrl = '',
  clientToken = '',
  requestHeaders = {},
  bootOutcome = null,
  relayHostId = '',
  explicitRuntime = false,
  trayEnabled = isMacMenuBarEnabled(),
  nativeFrame = usesLinuxNativeFrame(),
} = {}) => [
    `--ohpichamber-local-origin=${localOrigin}`,
    `--ohpichamber-dev-ui-origin=${devUiOrigin}`,
    `--ohpichamber-api-base-url=${apiBaseUrl}`,
    `--ohpichamber-client-token=${clientToken}`,
    `--ohpichamber-runtime-headers=${JSON.stringify(requestHeaders)}`,
    `--ohpichamber-home=${os.homedir() || ''}`,
    `--ohpichamber-macos-major=${String(macosMajorVersion())}`,
    `--ohpichamber-tray-enabled=${trayEnabled ? '1' : '0'}`,
    `--ohpichamber-boot-outcome=${JSON.stringify(bootOutcome)}`,
    `--ohpichamber-relay-host-id=${relayHostId}`,
    `--ohpichamber-explicit-runtime=${explicitRuntime ? '1' : '0'}`,
    `--ohpichamber-native-frame=${nativeFrame ? '1' : '0'}`,
  ];

export const usesLinuxNativeFrame = () => (
  process.platform === 'linux' && readSettingsRoot().desktopLinuxNativeFrame === true
);

export const usesFramelessChrome = () => (
  process.platform === 'win32' || (process.platform === 'linux' && !usesLinuxNativeFrame())
);

export const buildMainWindowOptions = ({ bounds, backgroundColor, additionalArguments }) => {
  const usesCustomTitleBar = process.platform === 'darwin' || usesFramelessChrome();
  /** @type {import('electron').BrowserWindowConstructorOptions} */
  const options = {
    title: 'OhPiChamber',
    width: bounds?.width ?? DEFAULT_WINDOW_WIDTH,
    height: bounds?.height ?? DEFAULT_WINDOW_HEIGHT,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    icon: getWindowIconPath(),
    show: false,
    backgroundColor,
    frame: usesLinuxNativeFrame(),
    autoHideMenuBar: process.platform !== 'darwin',
    titleBarStyle: usesCustomTitleBar ? 'hidden' : 'default',
    titleBarOverlay: false,
    trafficLightPosition: process.platform === 'darwin' ? macTrafficLightPosition() : undefined,
    acceptFirstMouse: true,
    webPreferences: {
      additionalArguments,
      preload: resolvePreloadPath(),
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      sandbox: false,
    },
  };
  if (Number.isFinite(bounds?.x) && Number.isFinite(bounds?.y)) {
    options.x = bounds.x;
    options.y = bounds.y;
  }
  return options;
};

export const shouldUsePackagedUi = () => {
  if (process.env.OHPICHAMBER_ELECTRON_LOAD_SERVER_UI === '1') return false;
  if (process.env.OHPICHAMBER_ELECTRON_USE_BUNDLED_UI === '1') return true;
  return app.isPackaged;
};

const SPLASH_PATHNAME = '/__splash';
/** @type {((request: Request) => Response | Promise<Response>) | null} */
let packagedUiRequestHandler = null;
let packagedUiSchemeRegistered = false;

const registerPackagedUiScheme = () => {
  if (packagedUiSchemeRegistered) return;
  packagedUiSchemeRegistered = true;
  protocol.handle(UI_PROTOCOL, (request) => {
    if (new URL(request.url).pathname === SPLASH_PATHNAME) {
      return new Response(buildStartupSplashHtml(), {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    if (!packagedUiRequestHandler) return new Response('', { status: 503 });
    return packagedUiRequestHandler(request);
  });
};

export const installPackagedUiRequestHandler = (handler) => {
  packagedUiRequestHandler = handler;
  registerPackagedUiScheme();
};

export const buildStartupSplashUrl = () => (
  shouldUsePackagedUi()
    ? `${UI_PROTOCOL}://app${SPLASH_PATHNAME}`
    : `data:text/html;charset=utf-8,${encodeURIComponent(buildStartupSplashHtml())}`
);

export const isStartupSplashUrl = (url) => url.startsWith('data:') || url.endsWith(SPLASH_PATHNAME);

const EARLY_WINDOW_SHOW_WAIT_MS = 500;
/**
 * @typedef {object} EarlyWindow
 * @property {import('electron').BrowserWindow} browserWindow
 * @property {boolean} maximized
 * @property {Promise<void>} whenShown
 */
/** @type {EarlyWindow | null} */
let pendingEarlyWindow = null;
let earlyWindowClosed = false;

export const wasEarlyWindowClosed = () => earlyWindowClosed;

export const createEarlyWindow = () => {
  nativeTheme.themeSource = readThemeSource();
  if (shouldUsePackagedUi()) registerPackagedUiScheme();
  const { bounds, maximized } = resolveMainWindowBounds();
  const browserWindow = new BrowserWindow(buildMainWindowOptions({
    bounds,
    backgroundColor: resolveSplashBackgroundColor(),
    additionalArguments: buildRendererAdditionalArguments(),
  }));
  recordEarlyStartupMark('electron.window.created');
  if (maximized) browserWindow.maximize();
  browserWindow.show();
  browserWindow.focus();
  /** @type {() => void} */
  let markShown = () => { };
  const early = {
    browserWindow,
    maximized,
    whenShown: /** @type {Promise<void>} */ (new Promise((resolve) => {
      const timer = setTimeout(resolve, EARLY_WINDOW_SHOW_WAIT_MS);
      markShown = () => {
        clearTimeout(timer);
        resolve();
      };
    })),
  };
  browserWindow.once('ready-to-show', () => {
    recordEarlyStartupMark('electron.window.ready-to-show', { documentClass: 'splash' });
    markShown();
  });
  browserWindow.once('closed', () => {
    if (pendingEarlyWindow !== early) return;
    pendingEarlyWindow = null;
    earlyWindowClosed = true;
    app.quit();
  });
  recordEarlyStartupMark('electron.navigation.start', { documentClass: 'splash' });
  browserWindow.loadURL(buildStartupSplashUrl()).then(() => {
    recordEarlyStartupMark('electron.navigation.ready', { documentClass: 'splash' });
  }).catch(() => {
    // The main module navigates the window to the application as soon as the
    // backend resolves, which aborts a splash still loading.
  });
  pendingEarlyWindow = early;
  return early;
};

export const takeEarlyWindow = () => {
  const early = pendingEarlyWindow;
  pendingEarlyWindow = null;
  return early && !early.browserWindow.isDestroyed() ? early : null;
};

const deferredAppEvents = [];
const onEarlyOpenUrl = (event, url) => {
  event.preventDefault();
  deferredAppEvents.push({ type: 'open-url', url });
};
const onEarlySecondInstance = (_event, argv) => {
  deferredAppEvents.push({ type: 'second-instance', argv });
};

export const deferAppEventsUntilMainLoads = () => {
  app.on('open-url', onEarlyOpenUrl);
  app.on('second-instance', onEarlySecondInstance);
};

export const takeDeferredAppEvents = () => {
  app.off('open-url', onEarlyOpenUrl);
  app.off('second-instance', onEarlySecondInstance);
  return deferredAppEvents.splice(0);
};

const execFileAsync = promisify(execFile);

const readWindowsRegistryPath = async (key) => {
  const { command, args } = windowsRegistryPathQuery(key);
  try {
    const { stdout } = await execFileAsync(command, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10_000,
      signal: shellEnvironmentAbort.signal,
    });
    return parseWindowsRegistryPath(stdout).value;
  } catch {
    return '';
  }
};

const loadWindowsEnv = async () => {
  const registryPaths = await Promise.all(WINDOWS_REGISTRY_PATH_KEYS.map(readWindowsRegistryPath));
  const homeDir = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
  const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
  const commonPaths = [
    path.join(homeDir, '.bun', 'bin'),
    path.join(homeDir, '.local', 'bin'),
    path.join(localAppData, 'Programs', 'Microsoft VS Code', 'bin'),
    path.join(localAppData, 'Programs', 'Cursor', 'resources', 'app', 'bin'),
    path.join(appData, 'npm'),
  ];
  return {
    PATH: [...registryPaths, process.env.PATH, ...commonPaths]
      .filter(/** @returns {value is string} */(value) => Boolean(value))
      .map(expandWindowsEnvReferences)
      .join(path.delimiter),
  };
};

export const shellEnvironmentAbort = new AbortController();
const loadShellEnv = createShellEnvironmentLoader({ loadWindowsEnv, signal: shellEnvironmentAbort.signal });

export const shellEnvironmentProbeDelaysWindow = process.platform === 'win32';

// external: #2588 Clear AppImage ARGV0 before shell discovery because zsh applies it to child argv[0].
export const startShellEnvironmentProbe = () => {
  clearAppImageArgv0FromProcessEnv();
  return loadShellEnv();
};
