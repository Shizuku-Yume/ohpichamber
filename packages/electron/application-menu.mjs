import { app, BrowserWindow, globalShortcut, Menu, screen, shell, webContents } from 'electron';
import log from 'electron-log/main.js';
import { captureQuakeRestoreState } from './window-state.mjs';
import { readSettingsRoot } from './early-startup.mjs';
import { hideWindow, isWindowHidePending, showWindow } from './window-hide.mjs';
import { convertShortcutComboToAccelerator, MINI_CHAT_GLOBAL_SHORTCUT_SETTING_KEY, normalizeStoredShortcutCombo, selectMiniChatGlobalShortcutAction } from './mini-chat-global-shortcut.mjs';
import {
  computeQuakeBounds,
  getQuakeDisplayBounds,
  parseQuakeHeightFraction,
  QUAKE_MODE_ENABLED_KEY,
  QUAKE_MODE_HEIGHT_KEY,
  QUAKE_MODE_SHORTCUT_KEY,
  QUAKE_MODE_UNASSIGNED,
  readQuakeModeSettings,
  selectQuakeToggleAction,
} from './quake-mode.mjs';
import { menuLabel, normalizeMenuLocale, roleMenuItem } from './menu-locales.mjs';
import { menuAccelerator, normalizeMenuShortcuts } from './menu-shortcuts.mjs';
import { createCopyMenuAction } from './menu-copy-action.mjs';
import { createHistoryMenuAction, createHistoryMenuItems } from './menu-history-action.mjs';

const GITHUB_BUG_REPORT_URL = 'https://github.com/Shizuku-Yume/ohpichamber/issues/new?template=bug_report.yml';
const GITHUB_FEATURE_REQUEST_URL = 'https://github.com/Shizuku-Yume/ohpichamber/issues/new?template=feature_request.yml';

const dispatchDomEventToWindow = (browserWindow, event, detail) => {
  if (!browserWindow || browserWindow.isDestroyed()) return;

  const eventLiteral = JSON.stringify(event);
  const script = detail === undefined
    ? `window.dispatchEvent(new Event(${eventLiteral}));`
    : `window.dispatchEvent(new CustomEvent(${eventLiteral}, { detail: ${JSON.stringify(detail)} }));`;

  void browserWindow.webContents.executeJavaScript(script, true).catch(() => { });
};

/**
 * Keep menu accelerators, global shortcuts and their IPC setters in one place.
 *
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {ReturnType<typeof import('./window-lifecycle.mjs').createWindowLifecycle>} deps.lifecycle
 * @param {(window: BrowserWindow | null, event: string, detail?: unknown) => void} deps.emitToWindow
 * @param {(event: string, detail?: unknown) => void} deps.emitToAllWindows
 * @param {() => Promise<BrowserWindow | null>} deps.revealMainWindow
 * @param {() => Promise<BrowserWindow | null | undefined>} deps.openMainWindow
 * @param {(window: BrowserWindow, immediate: boolean) => void} deps.debounceWindowStatePersist
 * @param {(options: { relaunch?: boolean, applyAutomaticUpdate?: boolean }) => Promise<void>} deps.performConfirmedQuit
 * @param {(mutate: (settings: Record<string, unknown>) => void) => Promise<void>} deps.mutateSettingsRoot
 * @param {(label: string) => import('electron').MenuItemConstructorOptions} deps.automaticDesktopUpdateMenuItem
 * @param {(window: BrowserWindow) => boolean} deps.isBrowserPanelPopup
 * @param {(locale: string) => void} deps.setContextMenuLocale
 * @param {(window: BrowserWindow | null, command: string) => Promise<unknown>} deps.handleInvoke
 */
export const createApplicationMenu = ({
  state, lifecycle, emitToWindow, emitToAllWindows, revealMainWindow, openMainWindow,
  debounceWindowStatePersist, performConfirmedQuit, mutateSettingsRoot, automaticDesktopUpdateMenuItem,
  isBrowserPanelPopup, setContextMenuLocale, handleInvoke,
}) => {
  const closeTabTargets = new WeakSet();
  const closeTabWatched = new WeakSet();

  /** Cmd/Ctrl+W: the page's own tab when it has one open, else the window. */
  const closeTabOrWindow = () => {
    // Only the focused window: with an About panel or nothing of ours in front,
    // falling back to the main window would close the wrong thing.
    const target = BrowserWindow.getFocusedWindow();
    if (!target || target.isDestroyed()) return;
    if (closeTabTargets.has(target.webContents)) {
      dispatchDomEventToWindow(target, 'ohpichamber:close-tab');
      return;
    }
    target.close();
  };

  // The combos the renderer sends for menu items Settings can rebind. Until the
  // first update the menus use their built-in keys.
  let menuShortcuts = {};
  let appMenuLocale = 'en';
  const menuKey = (id, fallback) => menuAccelerator(menuShortcuts, id, fallback);

  const applyApplicationMenu = () => {
    Menu.setApplicationMenu(process.platform === 'darwin' ? buildMacMenu(appMenuLocale) : buildAutoHiddenMenu());
  };

  const getMenuTargetWindow = () => {
    const focused = BrowserWindow.getFocusedWindow();
    if (focused && !focused.isDestroyed()) return focused;
    if (state.mainWindow && !state.mainWindow.isDestroyed()) return state.mainWindow;
    const [firstWindow] = BrowserWindow.getAllWindows();
    return firstWindow && !firstWindow.isDestroyed() ? firstWindow : null;
  };

  const dispatchMenuAction = (action) => {
    const target = getMenuTargetWindow();
    if (action === 'zoom-in' || action === 'zoom-out' || action === 'zoom-reset') {
      dispatchDomEventToWindow(target, 'ohpichamber:zoom', action);
      return;
    }
    // Preload already fans IPC events into both its listeners and the DOM.
    // Deliver menu actions through one path so a shortcut runs only once.
    dispatchDomEventToWindow(target, 'ohpichamber:menu-action', action);
  };

  const dispatchAddSelectionToChat = () => dispatchMenuAction('add-selection-to-chat');

  // Copy is not a plain role because the app's own copy action still runs for
  // app pages; the shared handler routes the clipboard write to whatever
  // webContents has focus, DevTools windows and guest pages included (#6012).
  const handleCopyAction = createCopyMenuAction({
    getFocusedWebContents: () => webContents.getFocusedWebContents(),
    getAppWindows: () => BrowserWindow.getAllWindows().filter(
      (window) => !window.isDestroyed() && !isBrowserPanelPopup(window),
    ),
    dispatchAppCopy: (window) => dispatchDomEventToWindow(window, 'ohpichamber:menu-action', 'copy'),
  });

  const handleHistoryAction = createHistoryMenuAction({
    getFocusedWebContents: () => webContents.getFocusedWebContents(),
    getAppWindows: () => BrowserWindow.getAllWindows().filter(
      (window) => !window.isDestroyed() && !isBrowserPanelPopup(window),
    ),
  });

  // Mini-chat draft windows are not deduplicated, so this must reach the renderer
  // exactly once — emitToWindow alone (no DOM-event double dispatch). The renderer
  // resolves the active directory/project and opens the window.
  const dispatchOpenMiniChat = (browserWindow) => {
    const target = browserWindow && !browserWindow.isDestroyed() ? browserWindow : getMenuTargetWindow();
    if (target) emitToWindow(target, 'ohpichamber:open-mini-chat');
  };

  // Mini Chat global shortcut. The combo is stored in settings.json under
  // desktopMiniChatGlobalShortcut using the in-app shortcut syntax. Electron
  // globalShortcut accepts a single accelerator, so the combo must convert; a
  // stored combo that fails to convert (or is taken by another app) stays
  // configured but inactive, and the settings row surfaces that state.
  /** @type {string | null} */
  let registeredMiniChatGlobalShortcutAccelerator = null;

  const readDesktopMiniChatGlobalShortcutStatus = () => {
    const combo = normalizeStoredShortcutCombo(readSettingsRoot()[MINI_CHAT_GLOBAL_SHORTCUT_SETTING_KEY]);
    return { supported: true, combo, active: registeredMiniChatGlobalShortcutAccelerator !== null };
  };

  const ensureMiniChatFocusStampListener = () => {
    if (state.miniChatFocusListener) return;
    state.miniChatFocusListener = (_event, browserWindow) => {
      if (browserWindow && !browserWindow.isDestroyed() && browserWindow.__ocMiniChat === true) {
        browserWindow.__ocMiniChatFocusedAt = Date.now();
      }
    };
    app.on('browser-window-focus', state.miniChatFocusListener);
  };

  const handleMiniChatGlobalShortcut = async () => {
    await lifecycle.waitForClose();
    if (state.quitRequested || state.quitInProgress) return;
    const action = selectMiniChatGlobalShortcutAction(
      BrowserWindow.getAllWindows().map((browserWindow) => ({
        id: browserWindow.id,
        isMiniChat: browserWindow.__ocMiniChat === true,
        isFocused: browserWindow.isFocused(),
        focusedAt: browserWindow.__ocMiniChatFocusedAt ?? 0,
      })),
      { hasRendererWindow: getMenuTargetWindow() !== null },
    );
    if (action.type === 'hide' || action.type === 'focus') {
      const target = BrowserWindow.fromId(action.windowId);
      if (!target || target.isDestroyed()) return;
      if (action.type === 'hide' && !isWindowHidePending(target)) {
        hideWindow(target);
      } else {
        showWindow(target);
        target.focus();
      }
      return;
    }
    if (action.type === 'reveal-main') {
      // No renderer window is alive (windowless tray mode): the renderer owns
      // draft-mini-chat creation, so surface the main window and let the next
      // press open one.
      void revealMainWindow();
      return;
    }
    dispatchOpenMiniChat();
  };

  const applyDesktopMiniChatGlobalShortcut = () => {
    if (registeredMiniChatGlobalShortcutAccelerator !== null) {
      try {
        globalShortcut.unregister(registeredMiniChatGlobalShortcutAccelerator);
      } catch {
        void 0;
      }
      registeredMiniChatGlobalShortcutAccelerator = null;
    }
    const { combo } = readDesktopMiniChatGlobalShortcutStatus();
    if (!combo) return;
    const accelerator = convertShortcutComboToAccelerator(combo);
    if (!accelerator) {
      log.warn('[electron] mini chat global shortcut: unsupported combo', { combo });
      return;
    }
    if (registeredQuakeModeAccelerator !== null && accelerator === registeredQuakeModeAccelerator) {
      log.warn('[electron] mini chat global shortcut: combo collides with Quake Mode', { combo, accelerator });
      return;
    }
    try {
      globalShortcut.register(accelerator, handleMiniChatGlobalShortcut);
      if (globalShortcut.isRegistered(accelerator)) {
        registeredMiniChatGlobalShortcutAccelerator = accelerator;
        ensureMiniChatFocusStampListener();
      } else {
        log.warn('[electron] mini chat global shortcut: combo is taken by another app', { combo, accelerator });
      }
    } catch (error) {
      log.warn('[electron] mini chat global shortcut: registration failed', error);
    }
  };

  // Quake Mode: one global hotkey toggles the existing main window between
  // hidden (process keeps running, renderer untouched) and a top-attached
  // dropdown. The combo is stored in settings.json under
  // desktopQuakeModeShortcut using the in-app shortcut syntax; when Quake is
  // enabled but nothing was stored, the default applies (Ctrl+`, deliberately
  // without the Win key so it never fires Windows Terminal's own dropdown), and
  // an explicitly unassigned one registers nothing. A stored combo that fails to
  // convert, is taken by another app, or collides with the Mini Chat shortcut
  // stays configured but inactive, and the settings row surfaces that state.
  /** @type {string | null} */
  let registeredQuakeModeAccelerator = null;

  const readDesktopQuakeModeStatus = () => {
    const { enabled, storedCombo, combo, heightFraction } = readQuakeModeSettings(readSettingsRoot());
    return {
      supported: true,
      enabled,
      combo,
      storedCombo,
      active: registeredQuakeModeAccelerator !== null,
      heightFraction,
    };
  };

  // Close-to-quake gate. Quake Mode is itself a background lifecycle (like the
  // tray): closing the window hides it so the hotkey can bring it back, instead
  // of quitting the app out from under the user. Without a registered hotkey
  // (unassigned, taken by another app, unsupported on Wayland) nothing could
  // bring the window back, so close behaves as if Quake were off.
  const shouldHideMainWindowToQuake = (browserWindow) => {
    if (!browserWindow || browserWindow.isDestroyed()) return false;
    if (browserWindow.__ocMiniChat === true || browserWindow.__ocContextWindowOwnerId) return false;
    if (registeredQuakeModeAccelerator === null) return false;
    return readSettingsRoot()[QUAKE_MODE_ENABLED_KEY] === true;
  };

  const showQuakeWindow = (browserWindow, heightFraction) => {
    if (!browserWindow || browserWindow.isDestroyed()) return false;
    if (!state.quakeActive) {
      const restoreState = captureQuakeRestoreState(browserWindow);
      if (!restoreState) {
        log.warn('[electron] quake mode: could not read the windowed bounds; leaving the window as it is');
        return false;
      }
      state.quakeNormalBounds = restoreState.bounds;
      state.quakeNormalMaximized = restoreState.maximized;
    }
    try {
      // macOS: a hotkey pressed from another app leaves OhPiChamber in the
      // background, where show/focus alone do not bring it forward.
      if (process.platform === 'darwin') app.focus({ steal: true });
      if (browserWindow.isMinimized()) browserWindow.restore();
      if (state.quakeNormalMaximized) browserWindow.unmaximize();
      const displayBounds = getQuakeDisplayBounds(screen);
      if (displayBounds) {
        browserWindow.setBounds(computeQuakeBounds(displayBounds, heightFraction));
      }
      showWindow(browserWindow);
      browserWindow.focus();
      browserWindow.moveTop();
      state.quakeActive = true;
      return true;
    } catch (error) {
      log.warn('[electron] quake mode: show failed', error);
      return false;
    }
  };

  const persistAndHideWindow = (browserWindow, { restoreFullScreen = true } = {}) => {
    if (!browserWindow || browserWindow.isDestroyed()) return;
    try {
      debounceWindowStatePersist(browserWindow, true);
    } catch {
      // Persist is best-effort; hiding must not fail because of it.
    }
    hideWindow(browserWindow, process.platform, { restoreFullScreen });
  };

  // Leaves the dropdown and puts the normal window back: the bounds and the
  // maximized state captured before Quake reshaped the window.
  const restoreNormalWindowFromQuake = () => {
    const target = state.mainWindow;
    if (!state.quakeActive) return target;
    state.quakeActive = false;
    if (!target || target.isDestroyed()) return target;
    try {
      if (state.quakeNormalBounds) {
        target.setBounds(state.quakeNormalBounds);
      }
      if (state.quakeNormalMaximized) target.maximize();
    } catch (error) {
      log.warn('[electron] quake mode: restore failed', error);
    }
    state.quakeNormalBounds = null;
    state.quakeNormalMaximized = false;
    return target;
  };

  const handleQuakeModeGlobalShortcut = async () => {
    await lifecycle.waitForClose();
    if (state.quitRequested || state.quitInProgress) return;
    const { heightFraction } = readQuakeModeSettings(readSettingsRoot());
    const mainWindow = state.mainWindow && !state.mainWindow.isDestroyed() ? state.mainWindow : null;
    const action = selectQuakeToggleAction({
      windowExists: mainWindow !== null,
      isVisible: mainWindow?.isVisible() === true && !isWindowHidePending(mainWindow),
      isMinimized: mainWindow?.isMinimized() === true,
      isFocused: mainWindow?.isFocused() === true,
    });
    if (action === 'hide' && mainWindow) {
      persistAndHideWindow(mainWindow);
      return;
    }
    if (mainWindow) {
      showQuakeWindow(mainWindow, heightFraction);
      return;
    }
    // Windowless background start (or a truly closed window): create the main
    // window, then shape it into the dropdown once it exists.
    void openMainWindow().then((created) => {
      const target = created && !created.isDestroyed() ? created : state.mainWindow;
      if (target && !target.isDestroyed()) showQuakeWindow(target, heightFraction);
    }).catch((error) => {
      log.warn('[electron] quake mode: open failed', error);
    });
  };

  const applyDesktopQuakeModeShortcut = () => {
    if (registeredQuakeModeAccelerator !== null) {
      try {
        globalShortcut.unregister(registeredQuakeModeAccelerator);
      } catch {
        void 0;
      }
      registeredQuakeModeAccelerator = null;
    }
    const { enabled, combo } = readDesktopQuakeModeStatus();
    if (!enabled || !combo) return;
    const accelerator = convertShortcutComboToAccelerator(combo);
    if (!accelerator) {
      log.warn('[electron] quake mode: unsupported combo', { combo });
      return;
    }
    if (accelerator === registeredMiniChatGlobalShortcutAccelerator) {
      log.warn('[electron] quake mode: combo collides with the Mini Chat shortcut', { combo, accelerator });
      return;
    }
    try {
      globalShortcut.register(accelerator, handleQuakeModeGlobalShortcut);
      if (globalShortcut.isRegistered(accelerator)) {
        registeredQuakeModeAccelerator = accelerator;
      } else {
        log.warn('[electron] quake mode: combo is taken by another app', { combo, accelerator });
      }
    } catch (error) {
      log.warn('[electron] quake mode: registration failed', error);
    }
  };

  const dispatchCheckForUpdates = () => {
    // Preload dispatches this IPC notification as a DOM event.
    emitToAllWindows('ohpichamber:check-for-updates');
  };

  const reloadMenuTargetWindow = () => {
    const target = getMenuTargetWindow();
    if (!target || target.isDestroyed()) return;
    target.webContents.reload();
  };

  const openDevToolsForMenuTarget = () => {
    const target = getMenuTargetWindow();
    if (!target || target.isDestroyed()) return;
    target.webContents.toggleDevTools();
  };

  const relaunchFromMenu = () => {
    void performConfirmedQuit({ relaunch: true });
  };


  const buildMacMenu = (locale = 'en') => {
    const dispatchAction = (action) => dispatchMenuAction(action);
    const t = (key) => menuLabel(locale, key);
    const roleItem = (role, key) => roleMenuItem(locale, role, key);

    return Menu.buildFromTemplate([
      {
        label: t('app.name'),
        submenu: [
          { label: t('about'), click: () => dispatchAction('about') },
          {
            label: t('checkForUpdates'),
            click: () => dispatchCheckForUpdates(),
          },
          automaticDesktopUpdateMenuItem(t('automaticUpdates')),
          { type: 'separator' },
          { label: t('settings'), accelerator: 'Cmd+,', click: () => dispatchAction('settings') },
          { label: t('reloadWebview'), click: () => reloadMenuTargetWindow() },
          { label: t('restart'), click: () => relaunchFromMenu() },
          { label: t('commandPalette'), accelerator: 'Cmd+P', click: () => dispatchAction('command-palette') },
          { type: 'separator' },
          roleItem('services', 'services'),
          { type: 'separator' },
          roleItem('hide', 'hide'),
          roleItem('hideOthers', 'hideOthers'),
          { type: 'separator' },
          roleItem('quit', 'quit'),
        ],
      },
      {
        label: t('file'),
        submenu: [
          { label: t('newWindow'), accelerator: menuKey('new_window', 'Cmd+Shift+Alt+N'), click: () => void handleInvoke(null, 'desktop_new_window') },
          { type: 'separator' },
          { label: t('newSession'), accelerator: 'Cmd+N', click: () => dispatchAction('new-session') },
          { label: t('newWorktree'), accelerator: 'Cmd+Shift+N', click: () => dispatchAction('new-worktree-session') },
          // registerAccelerator:false → show the shortcut hint but let the
          // renderer own the (customizable) key binding, avoiding a double open.
          { label: t('newMiniChat'), accelerator: 'Cmd+Alt+N', registerAccelerator: false, click: () => dispatchOpenMiniChat() },
          { type: 'separator' },
          { label: t('addWorkspace'), click: () => dispatchAction('change-workspace') },
          { type: 'separator' },
          { label: t('close'), accelerator: 'CmdOrCtrl+W', click: closeTabOrWindow },
        ],
      },
      {
        label: t('edit'),
        submenu: [
          ...createHistoryMenuItems(locale, 'darwin', handleHistoryAction),
          { type: 'separator' },
          roleItem('cut', 'cut'),
          { label: t('copy'), accelerator: 'Cmd+C', click: () => handleCopyAction() },
          { label: t('addSelectionToChat'), accelerator: 'Cmd+L', registerAccelerator: false, click: () => dispatchAddSelectionToChat() },
          roleItem('paste', 'paste'),
          roleItem('selectAll', 'selectAll'),
        ],
      },
      {
        label: t('view'),
        submenu: [
          { label: t('toggleRightSidebar'), accelerator: 'Cmd+B', click: () => dispatchAction('toggle-right-sidebar') },
          { label: t('openGitSidebar'), accelerator: menuKey('open_git_panel', 'Cmd+Shift+G'), click: () => dispatchAction('open-right-sidebar-git') },
          { label: t('openFilesSidebar'), click: () => dispatchAction('open-right-sidebar-files') },
          { type: 'separator' },
          { label: t('toggleTerminalDock'), accelerator: 'Cmd+J', click: () => dispatchAction('toggle-terminal') },
          { label: t('toggleContextPanelExpanded'), accelerator: 'Cmd+Shift+F', click: () => dispatchAction('toggle-context-panel-expanded') },
          { type: 'separator' },
          { label: t('lightTheme'), click: () => dispatchAction('theme-light') },
          { label: t('darkTheme'), click: () => dispatchAction('theme-dark') },
          { label: t('systemTheme'), click: () => dispatchAction('theme-system') },
          { type: 'separator' },
          { label: t('toggleSessionSidebar'), accelerator: 'Cmd+Alt+L', click: () => dispatchAction('toggle-sidebar') },
          { label: t('toggleMemoryDebug'), accelerator: menuKey('toggle_memory_debug', 'Cmd+Shift+D'), click: () => dispatchAction('toggle-memory-debug') },
          { type: 'separator' },
          roleItem('togglefullscreen', 'toggleFullScreen'),
        ],
      },
      {
        ...roleItem('windowMenu', 'window'),
        submenu: [
          roleItem('minimize', 'minimize'),
          roleItem('zoom', 'zoom'),
          { type: 'separator' },
          { label: t('zoomIn'), accelerator: menuKey('zoom_in', 'CmdOrCtrl+='), click: () => dispatchAction('zoom-in') },
          { label: t('zoomOut'), accelerator: menuKey('zoom_out', 'CmdOrCtrl+-'), click: () => dispatchAction('zoom-out') },
          { label: t('resetZoom'), accelerator: menuKey('zoom_reset', 'CmdOrCtrl+0'), click: () => dispatchAction('zoom-reset') },
          { type: 'separator' },
          { label: t('close'), accelerator: 'CmdOrCtrl+W', click: closeTabOrWindow },
        ],
      },
      {
        label: t('help'),
        submenu: [
          { label: t('keyboardShortcuts'), accelerator: 'Cmd+.', click: () => dispatchAction('help-dialog') },
          { label: t('showDiagnostics'), accelerator: menuKey('show_diagnostics', 'Cmd+Shift+L'), click: () => dispatchAction('download-logs') },
          { label: t('toggleDeveloperTools'), accelerator: menuKey('toggle_developer_tools', 'Cmd+Alt+I'), click: () => openDevToolsForMenuTarget() },
          { type: 'separator' },
          { label: t('clearCache'), click: () => void handleInvoke(null, 'desktop_clear_cache') },
          { type: 'separator' },
          { label: t('reportABug'), click: () => shell.openExternal(GITHUB_BUG_REPORT_URL) },
          { label: t('suggestFeature'), click: () => shell.openExternal(GITHUB_FEATURE_REQUEST_URL) },
        ],
      },
    ]);
  };

  const buildAutoHiddenMenu = (locale = 'en') => {
    const dispatchAction = (action) => dispatchMenuAction(action);
    const t = (key) => menuLabel(locale, key);
    const roleItem = (role, key) => roleMenuItem(locale, role, key);

    return Menu.buildFromTemplate([
      {
        label: t('app.name'),
        submenu: [
          { label: t('about'), click: () => dispatchAction('about') },
          {
            label: t('checkForUpdates'),
            click: () => dispatchCheckForUpdates(),
          },
          automaticDesktopUpdateMenuItem(t('automaticUpdates')),
          { type: 'separator' },
          { label: t('settings'), accelerator: 'Ctrl+,', click: () => dispatchAction('settings') },
          { label: t('reloadWebview'), click: () => reloadMenuTargetWindow() },
          { label: t('restart'), click: () => relaunchFromMenu() },
          { label: t('commandPalette'), accelerator: 'Ctrl+P', click: () => dispatchAction('command-palette') },
          { type: 'separator' },
          roleItem('quit', 'quit'),
        ],
      },
      {
        label: t('file'),
        submenu: [
          { label: t('newWindow'), accelerator: menuKey('new_window', 'Ctrl+Shift+Alt+N'), click: () => void handleInvoke(null, 'desktop_new_window') },
          { type: 'separator' },
          { label: t('newSession'), accelerator: 'Ctrl+N', click: () => dispatchAction('new-session') },
          { label: t('newWorktree'), accelerator: 'Ctrl+Shift+N', click: () => dispatchAction('new-worktree-session') },
          { type: 'separator' },
          { label: t('addWorkspace'), click: () => dispatchAction('change-workspace') },
          { type: 'separator' },
          roleItem('quit', 'quit'),
        ],
      },
      {
        label: t('edit'),
        submenu: [
          ...createHistoryMenuItems(locale, process.platform, handleHistoryAction),
          { type: 'separator' },
          roleItem('cut', 'cut'),
          { label: t('copy'), accelerator: 'Ctrl+C', click: () => handleCopyAction() },
          { label: t('addSelectionToChat'), accelerator: 'Ctrl+L', registerAccelerator: false, click: () => dispatchAddSelectionToChat() },
          roleItem('paste', 'paste'),
          roleItem('selectAll', 'selectAll'),
        ],
      },
      {
        label: t('view'),
        submenu: [
          roleItem('reload', 'reload'),
          roleItem('forceReload', 'forceReload'),
          { label: t('toggleDeveloperTools'), accelerator: menuKey('toggle_developer_tools', 'Ctrl+Alt+I'), click: () => openDevToolsForMenuTarget() },
          { type: 'separator' },
          { label: t('toggleRightSidebar'), accelerator: 'Ctrl+B', click: () => dispatchAction('toggle-right-sidebar') },
          { label: t('openGitSidebar'), accelerator: menuKey('open_git_panel', 'Ctrl+Shift+G'), click: () => dispatchAction('open-right-sidebar-git') },
          { label: t('openFilesSidebar'), click: () => dispatchAction('open-right-sidebar-files') },
          { type: 'separator' },
          { label: t('toggleTerminalDock'), accelerator: 'Ctrl+J', click: () => dispatchAction('toggle-terminal') },
          { label: t('toggleContextPanelExpanded'), accelerator: 'Ctrl+Shift+F', click: () => dispatchAction('toggle-context-panel-expanded') },
          { type: 'separator' },
          { label: t('lightTheme'), click: () => dispatchAction('theme-light') },
          { label: t('darkTheme'), click: () => dispatchAction('theme-dark') },
          { label: t('systemTheme'), click: () => dispatchAction('theme-system') },
          { type: 'separator' },
          { label: t('toggleSessionSidebar'), accelerator: 'Ctrl+Alt+L', click: () => dispatchAction('toggle-sidebar') },
          { label: t('toggleMemoryDebug'), accelerator: menuKey('toggle_memory_debug', 'Ctrl+Shift+D'), click: () => dispatchAction('toggle-memory-debug') },
          { type: 'separator' },
          roleItem('togglefullscreen', 'toggleFullScreen'),
        ],
      },
      {
        label: t('go'),
        submenu: [
          { label: t('back'), accelerator: 'Ctrl+[', click: () => dispatchAction('go-back') },
          { label: t('forward'), accelerator: 'Ctrl+]', click: () => dispatchAction('go-forward') },
          { type: 'separator' },
          // No accelerator: Alt+Up/Down duplicated the customizable Ctrl+Alt+Left/Right
          // session shortcuts and leaked out of views that use Alt+arrows themselves.
          { label: t('previousSession'), click: () => dispatchAction('previous-session') },
          { label: t('nextSession'), click: () => dispatchAction('next-session') },
          { type: 'separator' },
          { label: t('previousProject'), accelerator: menuKey('previous_project', 'Ctrl+Alt+Up'), click: () => dispatchAction('previous-project') },
          { label: t('nextProject'), accelerator: menuKey('next_project', 'Ctrl+Alt+Down'), click: () => dispatchAction('next-project') },
        ],
      },
      {
        label: t('window'),
        submenu: [
          roleItem('minimize', 'minimize'),
          { label: t('zoomIn'), accelerator: menuKey('zoom_in', 'Ctrl+='), click: () => dispatchAction('zoom-in') },
          { label: t('zoomOut'), accelerator: menuKey('zoom_out', 'Ctrl+-'), click: () => dispatchAction('zoom-out') },
          { label: t('resetZoom'), accelerator: menuKey('zoom_reset', 'Ctrl+0'), click: () => dispatchAction('zoom-reset') },
          roleItem('togglefullscreen', 'toggleFullScreen'),
          { type: 'separator' },
          { label: t('close'), accelerator: 'CmdOrCtrl+W', click: closeTabOrWindow },
        ],
      },
      {
        label: t('help'),
        submenu: [
          { label: t('keyboardShortcuts'), accelerator: 'Ctrl+.', click: () => dispatchAction('help-dialog') },
          { label: t('showDiagnostics'), accelerator: menuKey('show_diagnostics', 'Ctrl+Shift+L'), click: () => dispatchAction('download-logs') },
          { type: 'separator' },
          { label: t('clearCache'), click: () => void handleInvoke(null, 'desktop_clear_cache') },
          { type: 'separator' },
          { label: t('reportABug'), click: () => shell.openExternal(GITHUB_BUG_REPORT_URL) },
          { label: t('suggestFeature'), click: () => shell.openExternal(GITHUB_FEATURE_REQUEST_URL) },
        ],
      },
    ]);
  };

  const commands = {
    // The page says whether Cmd/Ctrl+W has a tab of its own to close (a file
    // open in Files). The menu decides in this process, so a page that never
    // reports one, older or remote, keeps closing the window as before.
    'desktop_set_close_tab_target': async (browserWindow, args) => {
      const contents = browserWindow && !browserWindow.isDestroyed() ? browserWindow.webContents : null;
      if (!contents) return null;
      if (args.active) {
        closeTabTargets.add(contents);
        // A reload or navigation drops the page that registered; until the
        // new page reports again, the shortcut closes the window.
        if (!closeTabWatched.has(contents)) {
          closeTabWatched.add(contents);
          const forget = () => closeTabTargets.delete(contents);
          contents.on('did-navigate', forget);
          contents.on('render-process-gone', forget);
        }
      } else {
        closeTabTargets.delete(contents);
      }
      return null;
    },
    'desktop_get_mini_chat_global_shortcut': async () => readDesktopMiniChatGlobalShortcutStatus(),
    'desktop_set_mini_chat_global_shortcut': async (_browserWindow, args) => {
      const combo = normalizeStoredShortcutCombo(args.combo);
      // A combo the OS cannot grab leaves the stored setting untouched and
      // says why, so the settings row can explain instead of failing generically.
      if (combo !== null && convertShortcutComboToAccelerator(combo) === null) {
        return { ...readDesktopMiniChatGlobalShortcutStatus(), error: 'unsupported-combo' };
      }
      await mutateSettingsRoot((root) => {
        if (combo === null) delete root[MINI_CHAT_GLOBAL_SHORTCUT_SETTING_KEY];
        else root[MINI_CHAT_GLOBAL_SHORTCUT_SETTING_KEY] = combo;
      });
      applyDesktopMiniChatGlobalShortcut();
      // A combo Mini Chat just released may be the one Quake was waiting for.
      applyDesktopQuakeModeShortcut();
      return readDesktopMiniChatGlobalShortcutStatus();
    },
    'desktop_get_quake_mode': async () => readDesktopQuakeModeStatus(),
    'desktop_set_quake_mode_enabled': async (_browserWindow, args) => {
      const enabled = args.enabled;
      await mutateSettingsRoot((root) => {
        root[QUAKE_MODE_ENABLED_KEY] = enabled;
      });
      if (!enabled) restoreNormalWindowFromQuake();
      applyDesktopQuakeModeShortcut();
      applyDesktopMiniChatGlobalShortcut();
      return readDesktopQuakeModeStatus();
    },
    'desktop_set_quake_mode_shortcut': async (_browserWindow, args) => {
      // Unassigned is stored as such, so the default does not come back and
      // collide with whatever the combo was given to.
      if (args.combo === QUAKE_MODE_UNASSIGNED) {
        await mutateSettingsRoot((root) => {
          root[QUAKE_MODE_SHORTCUT_KEY] = QUAKE_MODE_UNASSIGNED;
        });
        applyDesktopQuakeModeShortcut();
        applyDesktopMiniChatGlobalShortcut();
        return readDesktopQuakeModeStatus();
      }
      const combo = normalizeStoredShortcutCombo(args.combo);
      // A combo the OS cannot grab leaves the stored setting untouched and
      // says why, so the settings row can explain instead of failing generically.
      if (combo !== null && convertShortcutComboToAccelerator(combo) === null) {
        return { ...readDesktopQuakeModeStatus(), error: 'unsupported-combo' };
      }
      await mutateSettingsRoot((root) => {
        if (combo === null) delete root[QUAKE_MODE_SHORTCUT_KEY];
        else root[QUAKE_MODE_SHORTCUT_KEY] = combo;
      });
      // Quake first, so a combo it releases is free when Mini Chat re-applies.
      applyDesktopQuakeModeShortcut();
      applyDesktopMiniChatGlobalShortcut();
      return readDesktopQuakeModeStatus();
    },
    'desktop_set_quake_mode_height': async (_browserWindow, args) => {
      const heightFraction = parseQuakeHeightFraction(args.heightFraction);
      await mutateSettingsRoot((root) => {
        root[QUAKE_MODE_HEIGHT_KEY] = heightFraction;
      });
      return readDesktopQuakeModeStatus();
    },
    'desktop_set_locale': async (_browserWindow, args) => {
      appMenuLocale = normalizeMenuLocale(args.locale);
      setContextMenuLocale(appMenuLocale);
      if (process.platform === 'darwin') {
        applyApplicationMenu();
      }
      return null;
    },
    'desktop_set_menu_shortcuts': async (_browserWindow, args) => {
      const next = normalizeMenuShortcuts(args.shortcuts);
      if (JSON.stringify(next) !== JSON.stringify(menuShortcuts)) {
        menuShortcuts = next;
        applyApplicationMenu();
      }
      return null;
    },
    'desktop_show_app_menu': async (browserWindow, args) => {
      if (!browserWindow || browserWindow.isDestroyed()) {
        return null;
      }

      const menu = buildAutoHiddenMenu(args.locale);
      const x = Math.max(0, Math.round(args.x));
      const y = Math.max(0, Math.round(args.y));
      menu.popup({ window: browserWindow, x, y });
      return null;
    },
  };

  return {
    commands, getLocale: () => appMenuLocale, shouldHideMainWindowToQuake, persistAndHideWindow,
    handleHistoryAction, getMenuTargetWindow, dispatchOpenMiniChat, applyApplicationMenu,
    applyDesktopMiniChatGlobalShortcut, applyDesktopQuakeModeShortcut,
  };
};
