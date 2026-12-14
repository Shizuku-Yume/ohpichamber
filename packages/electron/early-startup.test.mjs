import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { installNativeElectron } from './test-support/native-electron.mjs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('./early-startup.mjs', import.meta.url), 'utf8');
const start = source.indexOf('export const resolveBrowserPanelPreloadPath =');
const resolver = source.slice(start, source.indexOf('\n);', start) + 3)
  .replace('export ', '');

for (const [platform, moduleUrl, expected] of [
  ['posix', 'file:///app%20dir/%E9%9B%AA%23/early-startup.mjs', '/app dir/雪#/browser-panel-preload.cjs'],
  ['win32', 'file:///C:/app%20dir/%E9%9B%AA%23/early-startup.mjs', 'C:\\app dir\\雪#\\browser-panel-preload.cjs'],
]) {
  test(`development resolves the preload from the module URL (${platform})`, () => {
    const resolve = runInNewContext(
      `${resolver.replaceAll('import.meta.url', JSON.stringify(moduleUrl))}; resolveBrowserPanelPreloadPath`,
      {
        isDev: true,
        URL,
        fileURLToPath: (url) => fileURLToPath(url, { windows: platform === 'win32' }),
        path: path[platform],
        app: { getAppPath: () => { throw new Error('development must use the module location'); } },
      },
    );
    assert.equal(resolve(), expected);
  });

  test(`packaged preload stays relative to the app (${platform})`, () => {
    const appPath = platform === 'win32' ? 'C:\\installed app\\app.asar' : '/installed app/app.asar';
    const resolve = runInNewContext(
      `${resolver.replaceAll('import.meta.url', JSON.stringify(moduleUrl))}; resolveBrowserPanelPreloadPath`,
      {
        isDev: false,
        path: path[platform],
        app: { getAppPath: () => appPath },
      },
    );
    assert.equal(resolve(), path[platform].join(appPath, 'browser-panel-preload.cjs'));
  });
}


// The locale helpers read the real settings files through module-local helpers;
// the tests extract them the way the preload resolver tests above do and run
// them against isolated temporary directories.
const localeSource = (() => {
  const start = source.indexOf('export const detectSystemLocale');
  const end = source.indexOf('export const getWindowIconPath');
  return source.slice(start, end).replaceAll('export const', 'const');
})();

const loadLocaleHelpers = (dataDir) => runInNewContext(
  `${localeSource}; ({ detectSystemLocale, readPreferredLocale })`,
  {
    app: {
      getPreferredSystemLanguages: () => [],
      getLocale: () => 'en-US',
    },
    readSettingsRoot: () => {
      try {
        return JSON.parse(readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
      } catch {
        return {};
      }
    },
    readPreferencesValues: () => ({}),
    path,
  },
);

const withDataDir = (t, locale) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'ohpichamber-locale-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ locale }));
  return dataDir;
};

test('a retired stored locale resolves through system-locale detection', (t) => {
  const { readPreferredLocale } = loadLocaleHelpers(withDataDir(t, 'de'));
  assert.equal(readPreferredLocale(['zh-Hant-TW']), 'zh-CN');
  assert.equal(readPreferredLocale(['zh-CN']), 'zh-CN');
  assert.equal(readPreferredLocale(['fr-FR', 'zh-HK']), 'zh-CN');
  assert.equal(readPreferredLocale(['en-US']), 'en');
  assert.equal(readPreferredLocale(['de-DE']), 'en');
  assert.equal(readPreferredLocale([]), 'en');
});

test('a live stored locale wins over the system languages', (t) => {
  assert.equal(loadLocaleHelpers(withDataDir(t, 'en')).readPreferredLocale(['zh-CN']), 'en');
  assert.equal(loadLocaleHelpers(withDataDir(t, 'zh-CN')).readPreferredLocale(['en-US']), 'zh-CN');
});

test('detectSystemLocale maps any zh* tag to zh-CN and everything else to en', (t) => {
  const { detectSystemLocale } = loadLocaleHelpers(withDataDir(t, 'en'));
  assert.equal(detectSystemLocale(['zh-HK']), 'zh-CN');
  assert.equal(detectSystemLocale(['zh']), 'zh-CN');
  assert.equal(detectSystemLocale(['zh-Hans-CN']), 'zh-CN');
  assert.equal(detectSystemLocale(['fr-FR', 'zh-TW']), 'zh-CN');
  assert.equal(detectSystemLocale(['en-GB']), 'en');
  assert.equal(detectSystemLocale(['de-DE']), 'en');
  assert.equal(detectSystemLocale([]), 'en');
});

test('restores marked normal bounds, not legacy maximized or fullscreen dimensions', async t => {
  const directory = withDataDir(t, 'en');
  const { electron, hooks } = installNativeElectron({ directory });
  const previous = process.env.OHPICHAMBER_DATA_DIR;
  process.env.OHPICHAMBER_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.OHPICHAMBER_DATA_DIR;
    else process.env.OHPICHAMBER_DATA_DIR = previous;
    hooks.deregister();
    delete globalThis.nativeElectronTestEdges;
  });
  const primary = { x: 0, y: 0, width: 1600, height: 1000 };
  const portrait = { x: -900, y: 0, width: 900, height: 1400 };
  electron.screen.getDisplayMatching = rect => ({ workArea: rect.x < -500 && rect.width <= 900 ? portrait : primary });
  const { resolveMainWindowBounds, readThemeSource } = await import('./early-startup.mjs');
  const restore = desktopWindowState => {
    writeFileSync(path.join(directory, 'settings.json'), '\uFEFF' + JSON.stringify({ desktopWindowState }));
    return resolveMainWindowBounds();
  };
  const normal = { x: 100, y: 130, width: 1100, height: 740 };
  assert.deepEqual(restore({ ...normal, maximized: true, boundsSource: 'normal' }), { bounds: normal, maximized: true });
  assert.deepEqual(restore(normal), { bounds: normal, maximized: false });
  assert.deepEqual(restore({ ...primary, fullscreen: true }), { bounds: { ...primary, width: 1280, height: 800 }, maximized: false });
  assert.deepEqual(restore({ ...portrait, maximized: true }), { bounds: { ...portrait, height: 800 }, maximized: true });
  writeFileSync(path.join(directory, 'preferences.json'), '\uFEFF{"version":1,"fields":{"themeMode":{"value":"dark"}}}');
  assert.equal(readThemeSource(), 'dark');
});
