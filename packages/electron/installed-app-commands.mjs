import { app, shell } from 'electron';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { settingsFilePath } from './early-startup.mjs';
import {
  buildLinuxInstalledApps,
  buildLinuxOpenSpecs,
  runLinuxSpecChain,
  fetchLinuxAppIcons,
  filterLinuxInstalledApps,
  readLinuxDesktopEntries,
} from './linux-app-discovery.mjs';
import { createWindowsAppDiscovery } from './windows-app-discovery.mjs';
import { unsupportedAppSpecificOpenError, validateLocalPath } from './path-open-utils.mjs';
import { openWindowsFolder } from 'ohpichamber/server/lib/fs/windows-shell-open.js';

const execFileAsync = promisify(execFile);
const INSTALLED_APPS_CACHE_TTL_SECS = 60 * 60 * 24;
const INSTALLED_APPS_CACHE_FILE = 'discovered-apps.json';
// Bump when discovery results change shape or matching semantics change, so cached
// entries written by an older build are treated as stale and refresh immediately.
const INSTALLED_APPS_CACHE_VERSION = 3;
const LINUX_DESKTOP_ENTRIES_CACHE_TTL_MS = 30_000;

const buildInstalledAppsCachePath = () => path.join(path.dirname(settingsFilePath()), INSTALLED_APPS_CACHE_FILE);

// The renderer asks again while a first scan is still running (it retries an
// empty answer), so later requests share the scan in flight.
/** @type {Promise<void> | null} */
let installedAppsRefresh = null;

// Async variants. sips + mdfind via spawnSync blocked the Electron main event
// loop for 2-3s on boot (22 OPEN_IN_APPS × ~200 ms each). Use execFile promises
// so each child-process wait yields to the loop and the UI stays responsive.
const pathExists = async (candidate) => {
  try {
    await fsp.access(candidate);
    return true;
  } catch {
    return false;
  }
};

const resolveAppBundlePath = async (appName) => {
  if (process.platform !== 'darwin') return null;
  const bundleName = appName.endsWith('.app') ? appName : `${appName}.app`;
  const candidates = [
    `/Applications/${bundleName}`,
    `/System/Applications/${bundleName}`,
    `/System/Applications/Utilities/${bundleName}`,
    path.join(os.homedir(), 'Applications', bundleName),
  ];
  for (const candidate of candidates) {
    if (await pathExists(candidate)) return candidate;
  }
  try {
    const { stdout } = await execFileAsync('mdfind', ['-name', bundleName], { encoding: 'utf8' });
    const first = (stdout || '').split('\n').map((line) => line.trim()).find(Boolean);
    return first || null;
  } catch {
    return null;
  }
};

const isAppBundleInstalled = async (appName) => Boolean(await resolveAppBundlePath(appName));

const iconToDataUrl = async (iconPath, appName) => {
  if (!iconPath || !(await pathExists(iconPath))) return null;
  const safeName = String(appName || 'app').replace(/[^a-z0-9]/gi, '_');
  const tempPath = path.join(os.tmpdir(), `ohpichamber-icon-${safeName}-${Date.now()}.png`);
  try {
    await execFileAsync('sips', ['-s', 'format', 'png', '-Z', '32', iconPath, '--out', tempPath]);
  } catch {
    return null;
  }
  if (!(await pathExists(tempPath))) return null;
  try {
    const bytes = await fsp.readFile(tempPath);
    return `data:image/png;base64,${bytes.toString('base64')}`;
  } finally {
    await fsp.rm(tempPath, { force: true }).catch(() => { });
  }
};

const resolveAppIconPath = async (appPath) => {
  if (!appPath || !(await pathExists(appPath))) return null;
  const resourcesPath = path.join(appPath, 'Contents', 'Resources');
  if (!(await pathExists(resourcesPath))) return null;
  let entries;
  try {
    entries = await fsp.readdir(resourcesPath);
  } catch {
    return null;
  }
  const icon = entries.find((entry) => entry.toLowerCase().endsWith('.icns'));
  return icon ? path.join(resourcesPath, icon) : null;
};

const buildInstalledApps = async (apps) => {
  const seen = new Set();
  const names = apps
    .map((raw) => String(raw || '').trim())
    .filter((raw) => raw && !seen.has(raw) && seen.add(raw));
  const results = [];
  for (const name of names) {
    const appPath = await resolveAppBundlePath(name);
    if (!appPath) continue;
    const iconDataUrl = await iconToDataUrl(await resolveAppIconPath(appPath), name);
    results.push({ name, iconDataUrl });
  }
  return results;
};

/** @type {{ expiresAt: number, entries: import('./linux-app-discovery.mjs').LinuxDesktopEntry[] | null }} */
let linuxDesktopEntriesCache = { expiresAt: 0, entries: null };

const getLinuxDesktopEntries = async () => {
  const now = Date.now();
  if (linuxDesktopEntriesCache.entries && linuxDesktopEntriesCache.expiresAt > now) {
    return linuxDesktopEntriesCache.entries;
  }
  const entries = await readLinuxDesktopEntries();
  linuxDesktopEntriesCache = { entries, expiresAt: now + LINUX_DESKTOP_ENTRIES_CACHE_TTL_MS };
  return entries;
};

const buildPlatformInstalledApps = async (apps) => {
  if (process.platform === 'linux') {
    return buildLinuxInstalledApps(apps);
  }
  if (process.platform === 'win32') {
    return buildWindowsInstalledApps(apps);
  }
  return buildInstalledApps(apps);
};

const JETBRAINS_APP_IDS = new Set([
  'pycharm',
  'intellij',
  'webstorm',
  'phpstorm',
  'rider',
  'rustrover',
  'android-studio',
]);

const CLI_BY_APP_ID = {
  vscode: 'code',
  cursor: 'cursor',
  vscodium: 'codium',
  windsurf: 'windsurf',
  zed: 'zed',
};

const {
  runWhere,
  buildWindowsInstalledApps,
  fetchWindowsAppIcons,
  buildWindowsOpenProjectSpecs,
  buildWindowsOpenFileSpecs,
} = createWindowsAppDiscovery({ getFileIcon: (filePath, options) => app.getFileIcon(filePath, options) });

const buildOpenProjectSpecs = ({ projectPath, appId, appName }) => {
  if (appId === 'finder') {
    return [{ program: 'open', args: [projectPath] }];
  }

  if (appId === 'terminal' || appId === 'iterm2' || appId === 'ghostty') {
    return [{ program: 'open', args: ['-a', appName, projectPath] }];
  }

  const specs = [];

  const cli = CLI_BY_APP_ID[appId];
  if (cli) {
    specs.push({ program: cli, args: ['-n', projectPath] });
  }

  if (JETBRAINS_APP_IDS.has(appId)) {
    specs.push({ program: 'open', args: ['-na', appName, '--args', projectPath] });
  }

  specs.push({ program: 'open', args: ['-a', appName, projectPath] });
  return specs;
};

const buildOpenFileSpecs = ({ filePath, appId, appName }) => {
  if (appId === 'finder') {
    return [{ program: 'open', args: ['-R', filePath] }];
  }

  const parentDir = path.dirname(filePath);
  if (appId === 'terminal' || appId === 'iterm2' || appId === 'ghostty') {
    return [{ program: 'open', args: ['-a', appName, parentDir] }];
  }

  const specs = [];

  const cli = CLI_BY_APP_ID[appId];
  if (cli) {
    specs.push({ program: cli, args: [filePath] });
  }

  specs.push({ program: 'open', args: ['-a', appName, filePath] });
  return specs;
};

const quoteWindowsCommandArg = (value) => `"${String(value).replace(/"/g, '""')}"`;

const resolveWindowsLaunchProgram = async (program) => {
  if (path.isAbsolute(program)) {
    return fs.existsSync(program) ? program : null;
  }
  return runWhere(program);
};

const launchWindowsCommandScript = (spec, program) => {
  const commandLine = ['call', quoteWindowsCommandArg(program), ...spec.args.map(quoteWindowsCommandArg)].join(' ');
  const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', commandLine], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    windowsVerbatimArguments: true,
  });
  child.unref();
};

const launchWindowsSpec = async (spec) => {
  const program = await resolveWindowsLaunchProgram(spec.program);
  if (!program) {
    throw new Error('program not found');
  }

  if (spec.shellStart) {
    const commandLine = ['start', '""', quoteWindowsCommandArg(program), ...spec.args.map(quoteWindowsCommandArg)].join(' ');
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', commandLine], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      windowsVerbatimArguments: true,
    });
    child.unref();
    return;
  }

  if (/\.(cmd|bat)$/i.test(program)) {
    launchWindowsCommandScript(spec, program);
    return;
  }

  const child = spawn(program, spec.args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
};

const runSpecChain = async (specs, appName) => {
  if (!Array.isArray(specs) || specs.length === 0) {
    throw new Error(`Failed to open in ${appName}: no launch candidates`);
  }

  if (process.platform === 'win32') {
    const failures = [];
    for (const spec of specs) {
      try {
        await launchWindowsSpec(spec);
        return;
      } catch (error) {
        failures.push(`${spec.program}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    throw new Error(`Failed to open in ${appName}: ${failures.join('; ')}`);
  }

  const failures = [];
  for (const spec of specs) {
    const result = spawnSync(spec.program, spec.args, { stdio: 'ignore', windowsHide: true });
    if (result.error) {
      failures.push(`${spec.program}: ${result.error.message}`);
      continue;
    }
    if (result.status === 0) {
      return;
    }
    failures.push(`${spec.program} exited ${result.status}`);
  }
  throw new Error(`Failed to open in ${appName}: ${failures.join('; ')}`);
};

/**
 * Discover installed applications and launch platform-specific open commands.
 *
 * @param {object} deps
 * @param {(event: string, detail?: unknown) => void} deps.emitToAllWindows
 */
export const createInstalledAppCommands = ({ emitToAllWindows }) => ({
  'desktop_open_in_app': async (_browserWindow, args) => {
    const projectPath = args.projectPath;
    const appId = args.appId.trim().toLowerCase();
    const appName = args.appName;
    const validated = await validateLocalPath(projectPath, 'Project path');
    if (process.platform === 'win32') {
      if (appId === 'finder') {
        await openWindowsFolder(spawn, validated.path);
        return null;
      }
      await runSpecChain(await buildWindowsOpenProjectSpecs({ projectPath: validated.path, appId, appName }), appName);
      return null;
    }
    if (process.platform === 'linux') {
      const entries = await getLinuxDesktopEntries();
      await runLinuxSpecChain(buildLinuxOpenSpecs({
        targetPath: validated.path,
        appId,
        appName,
        targetKind: 'project',
        entries,
      }), appName, { shell });
      return null;
    }
    if (process.platform !== 'darwin') {
      throw new Error(unsupportedAppSpecificOpenError('projects'));
    }
    await runSpecChain(buildOpenProjectSpecs({ projectPath: validated.path, appId, appName }), appName);
    return null;
  },
  'desktop_open_file_in_app': async (_browserWindow, args) => {
    const filePath = args.filePath;
    const appId = args.appId.trim().toLowerCase();
    const appName = args.appName;
    const validated = await validateLocalPath(filePath, 'File path');
    if (process.platform === 'win32') {
      // The shell's own reveal, so a replacement file manager handles it too.
      if (appId === 'finder') {
        shell.showItemInFolder(validated.path);
        return null;
      }
      await runSpecChain(await buildWindowsOpenFileSpecs({ filePath: validated.path, appId, appName }), appName);
      return null;
    }
    if (process.platform === 'linux') {
      const entries = await getLinuxDesktopEntries();
      await runLinuxSpecChain(buildLinuxOpenSpecs({
        targetPath: validated.path,
        appId,
        appName,
        targetKind: 'file',
        entries,
      }), appName, { shell });
      return null;
    }
    if (process.platform !== 'darwin') {
      throw new Error(unsupportedAppSpecificOpenError('files'));
    }
    await runSpecChain(buildOpenFileSpecs({ filePath: validated.path, appId, appName }), appName);
    return null;
  },
  'desktop_filter_installed_apps': async (_browserWindow, args) => {
    if (process.platform === 'win32') {
      return (await buildWindowsInstalledApps(args.apps)).map((app) => app.name);
    }
    if (process.platform === 'linux') {
      return filterLinuxInstalledApps(args.apps);
    }
    if (process.platform !== 'darwin') {
      throw new Error('desktop_filter_installed_apps is only supported on macOS, Windows, and Linux');
    }
    const results = await Promise.all(
      (args.apps ?? []).map(async (appName) => (await isAppBundleInstalled(appName)) ? appName : null)
    );
    return results.filter(Boolean);
  },
  'desktop_fetch_app_icons': async (_browserWindow, args) => {
    if (process.platform === 'win32') {
      return fetchWindowsAppIcons(args.apps);
    }
    if (process.platform === 'linux') {
      return fetchLinuxAppIcons(args.apps ?? []);
    }
    if (process.platform !== 'darwin') {
      throw new Error('desktop_fetch_app_icons is only supported on macOS, Windows, and Linux');
    }
    const names = args.apps ?? [];
    const results = [];
    for (const name of names) {
      const appPath = await resolveAppBundlePath(name);
      if (!appPath) continue;
      const dataUrl = await iconToDataUrl(await resolveAppIconPath(appPath), name);
      if (dataUrl) results.push({ app: name, dataUrl });
    }
    return results;
  },
  'desktop_get_installed_apps': async (_browserWindow, args) => {
    const cachePath = buildInstalledAppsCachePath();
    const now = Math.floor(Date.now() / 1000);
    /** @type {{ version?: number, updatedAt?: number, apps?: unknown[] } | null} */
    let cache = null;
    try {
      cache = JSON.parse(await fsp.readFile(cachePath, 'utf8'));
    } catch {
      void 0;
    }
    const cachedApps = Array.isArray(cache?.apps) ? cache.apps : [];
    const hasCache = Boolean(cache);
    const isCacheStale = !cache
      || cache.version !== INSTALLED_APPS_CACHE_VERSION
      || (now - Number(cache.updatedAt || 0)) > INSTALLED_APPS_CACHE_TTL_SECS;
    const refresh = async () => {
      const apps = await buildPlatformInstalledApps(args.apps);
      await fsp.mkdir(path.dirname(cachePath), { recursive: true });
      await fsp.writeFile(cachePath, JSON.stringify({ version: INSTALLED_APPS_CACHE_VERSION, updatedAt: now, apps }, null, 2));
      emitToAllWindows('ohpichamber:installed-apps-updated', apps);
    };
    if (process.platform !== 'darwin' && process.platform !== 'win32' && process.platform !== 'linux') {
      return { apps: [], hasCache: false, isCacheStale: false, supported: false };
    }
    if (!hasCache || isCacheStale || args.force === true) {
      installedAppsRefresh ??= refresh().finally(() => {
        installedAppsRefresh = null;
      });
    }
    return { apps: cachedApps, hasCache, isCacheStale };
  },
});
