import { app, BrowserWindow, Menu, Notification } from 'electron';
import log from 'electron-log/main.js';
import fs from 'node:fs';
import path from 'node:path';
import { getWindowIconPath, readPreferredLocale, readSettingsRoot } from './early-startup.mjs';
import { buildDockMenuTemplate, buildUnreadJumpList } from './dock-menu.mjs';
import { applyDockBadge } from './dev-dock-identity.mjs';
import { normalizeNotificationInput, readTrimmedString, resolveWindowHostId, stampForwardedNotification } from './notification-host-routing.mjs';
import { normalizeMenuLocale } from './menu-locales.mjs';
import { parseTrayLocale } from './remote-page-policy.mjs';
import { createTrayController, createTrayLocaleRouter } from './tray.mjs';
import { hideWindow, isWindowHidePending, showWindow } from './window-hide.mjs';
import { showNotificationAndWait } from './notification-delivery.mjs';

const isAnyWindowFocused = () =>
  BrowserWindow.getAllWindows().some(
    (window) => !window.isDestroyed() && window.isFocused(),
  );

// Icon assets: a calm outline (idle), a statically filled cube (a finished
// session left unread), and an eased sequence the busy state breathes through.
// Six frames of the original sixteen keep the breath at about two seconds
// while the icon changes five times a second instead of thirteen.
const TRAY_BREATH_FRAMES = [0, 3, 6, 9, 12, 15];

/**
 * Route actions from the native tray, dock and notifications to the right window.
 *
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {ReturnType<typeof import('./window-lifecycle.mjs').createWindowLifecycle>} deps.lifecycle
 * @param {ReturnType<typeof import('./window-lifecycle.mjs').createMainWindowHandoffs>} deps.handoffs
 * @param {() => BrowserWindow | null} deps.primaryEventWindow
 * @param {(event: string, detail?: unknown) => void} deps.emitToPrimaryWindow
 * @param {(window: BrowserWindow | null, event: string, detail?: unknown) => void} deps.emitToWindow
 * @param {() => { hosts: import('./electron-types.d.ts').DesktopHostEntry[], localUrl: string | null, localClientToken: string }} deps.hostRoutingContext
 * @param {() => string} deps.resourceRoot
 * @param {() => Promise<BrowserWindow | null>} deps.revealMainWindow
 * @param {(window: BrowserWindow, immediate: boolean) => void} deps.debounceWindowStatePersist
 * @param {() => BrowserWindow | null} deps.getMenuTargetWindow
 * @param {(window: BrowserWindow | null) => void} deps.dispatchOpenMiniChat
 */
export const createTrayNotifications = ({
  state, lifecycle, handoffs, primaryEventWindow, emitToPrimaryWindow, emitToWindow,
  hostRoutingContext, resourceRoot, revealMainWindow, debounceWindowStatePersist,
  getMenuTargetWindow, dispatchOpenMiniChat,
}) => {
  const focusForegroundWindow = () => {
    const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
    if (windows.length === 0) return;
    const target = state.mainWindow && !state.mainWindow.isDestroyed()
      ? state.mainWindow
      : windows.find((window) => window.isVisible()) || windows[0];
    // macOS: bring the app to foreground FIRST. When the window is minimized
    // to the Dock or hidden via Cmd+H, the app is in the background, and
    // subsequent window.show/restore/focus calls won't pull it forward
    // unless app.focus runs first.
    if (process.platform === 'darwin') app.focus({ steal: true });
    if (target.isMinimized()) target.restore();
    showWindow(target);
    target.focus();
    if (typeof target.moveTop === 'function') target.moveTop();
  };

  // Keep references to live notifications so they aren't garbage-collected
  // before the OS fires click/close. On macOS, losing the JS reference causes
  // click events to silently stop firing after ~1 min.
  // See https://blog.bloomca.me/2025/02/22/electron-mac-notifications
  const activeNotifications = new Set();
  const nativeNotificationClaims = new Map();
  const NATIVE_NOTIFICATION_DEDUPE_TTL_MS = 5000;
  // Ids of the notifications this run delivered on macOS, by session, so viewing
  // the session removes them from Notification Center. Only macOS can remove a
  // delivered notification.
  const deliveredNotificationIdsBySession = new Map();

  const clearSessionNotifications = (sessionId) => {
    const ids = deliveredNotificationIdsBySession.get(sessionId);
    if (!ids) return;
    deliveredNotificationIdsBySession.delete(sessionId);
    Notification.remove(ids);
  };

  const getNativeNotificationClaimKey = (payload) => {
    const tag = typeof payload?.tag === 'string' ? payload.tag.trim() : '';
    if (tag) return tag;
    return [payload?.sessionId, payload?.kind, payload?.title, payload?.body]
      .filter((value) => typeof value === 'string' && value.trim())
      .map((value) => value.trim())
      .join('|');
  };

  const claimNativeNotification = (payload) => {
    const key = getNativeNotificationClaimKey(payload);
    if (!key) return true;

    const now = Date.now();
    for (const [claimKey, claimedAt] of nativeNotificationClaims) {
      if (now - claimedAt > NATIVE_NOTIFICATION_DEDUPE_TTL_MS) {
        nativeNotificationClaims.delete(claimKey);
      }
    }

    const claimedAt = nativeNotificationClaims.get(key) ?? 0;
    if (now - claimedAt < NATIVE_NOTIFICATION_DEDUPE_TTL_MS) {
      return false;
    }

    nativeNotificationClaims.set(key, now);
    return true;
  };

  const maybeShowNativeNotification = (rawInput) => {
    const payload = normalizeNotificationInput(rawInput);
    const requireHidden = Boolean(payload.requireHidden ?? payload.require_hidden);

    if (requireHidden && isAnyWindowFocused()) {
      return;
    }

    if (!Notification.isSupported()) {
      return;
    }

    if (!claimNativeNotification(payload)) {
      return;
    }

    const title = typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim()
      : 'OhPiChamber';
    const body = typeof payload.body === 'string' ? payload.body : '';
    const sessionId = typeof payload.sessionId === 'string' && payload.sessionId.trim()
      ? payload.sessionId.trim()
      : null;
    const directory = typeof payload.directory === 'string' && payload.directory.trim()
      ? payload.directory.trim()
      : null;
    const runtimeKey = readTrimmedString(payload.runtimeKey) || null;

    const notificationId = globalThis.crypto.randomUUID();
    const notification = new Notification({
      id: notificationId,
      title,
      body,
      silent: false,
      ...(process.platform === 'darwin' ? { sound: 'Glass' } : {}),
    });
    if (process.platform === 'darwin' && sessionId) {
      const ids = deliveredNotificationIdsBySession.get(sessionId) ?? [];
      ids.push(notificationId);
      deliveredNotificationIdsBySession.set(sessionId, ids);
    }

    activeNotifications.add(notification);
    const release = () => { activeNotifications.delete(notification); };

    notification.on('click', () => {
      // The open-session route below hands a session owned by another runtime to
      // the window that shows that runtime, and focuses it there. Pull the
      // receiving window forward only when it is the window that will open the
      // session: when the click names no runtime, when the window has not
      // reported its runtime yet, or when both name the same instance. Otherwise
      // focusing first raises the window the user did not click for, so activate
      // the app instead: macOS needs that before the window the route raises can
      // come forward, whether the route reuses a window or creates one.
      const receivingKey = readTrimmedString(primaryEventWindow()?.__ocRuntimeKey);
      if (!runtimeKey || !receivingKey || runtimeKey === receivingKey) {
        focusForegroundWindow();
      } else if (process.platform === 'darwin') {
        app.focus({ steal: true });
      }
      if (sessionId) {
        // Name the runtime that owns the session so the receiving window can
        // tell a session of its own instance from one of another, and route
        // cross-instance clicks to the owning instance's window.
        const openSessionPayload = { sessionId, directory };
        if (runtimeKey) openSessionPayload.runtimeKey = runtimeKey;
        emitToPrimaryWindow('ohpichamber:open-session', openSessionPayload);
      }
      release();
    });
    notification.on('close', release);
    notification.on('failed', release);

    return showNotificationAndWait(notification).then((shown) => {
      if (!shown) release();
      return shown;
    });
  };

  // --- Native tray / menu bar ---------------------------------------------------
  // Tray lives on macOS, Windows, and Linux. The renderer streams a compact state
  // snapshot via the `desktop_tray_update` IPC command (see the command switch).
  // Tray clicks flow back through dispatchTrayAction → renderer (focus/respond) or
  // native handlers (show / hide / toggle / quit).

  let lastJumpListKey = '';

  const trayLocaleRouter = createTrayLocaleRouter((locale) => state.trayController?.setLocale(locale));

  // The window the user is "on" for tray routing: the focused one, else the last
  // focused that is still alive.
  const resolveTraySurface = () => {
    const focused = BrowserWindow.getFocusedWindow();
    if (focused && !focused.isDestroyed()) return focused;
    if (state.lastFocusedWindowId != null) {
      const remembered = BrowserWindow.fromId(state.lastFocusedWindowId);
      if (remembered && !remembered.isDestroyed()) return remembered;
    }
    return null;
  };

  const trayIconAssets = () => {
    const dir = path.join(resourceRoot(), 'icons', 'tray');
    const statusDir = path.join(dir, 'status');
    if (process.platform === 'win32' || process.platform === 'linux') {
      const iconPath = process.platform === 'linux'
        ? (getWindowIconPath() || path.join(resourceRoot(), 'icons', 'icon.png'))
        : (getWindowIconPath() || path.join(resourceRoot(), 'icons', 'icon.ico'));
      return {
        idleIconPath: iconPath,
        unseenIconPath: iconPath,
        breathIconPaths: [iconPath],
        statusIconPaths: {
          busy: path.join(statusDir, 'busy.png'),
          retry: path.join(statusDir, 'retry.png'),
          error: path.join(statusDir, 'error.png'),
          unseen: path.join(statusDir, 'unseen.png'),
          blank: path.join(statusDir, 'blank.png'),
        },
      };
    }
    return {
      idleIconPath: path.join(dir, 'trayTemplate-idle.png'),
      unseenIconPath: path.join(dir, 'trayTemplate-unseen.png'),
      breathIconPaths: TRAY_BREATH_FRAMES.map((i) =>
        path.join(dir, `trayTemplate-breath-${String(i).padStart(2, '0')}.png`)),
      // Per-session status icons shown in the menu rows (left, vertically centred
      // across the title + sublabel). 'blank' reserves the gutter for idle rows.
      statusIconPaths: {
        busy: path.join(statusDir, 'busy.png'),
        retry: path.join(statusDir, 'retry.png'),
        error: path.join(statusDir, 'error.png'),
        unseen: path.join(statusDir, 'unseen.png'),
        blank: path.join(statusDir, 'blank.png'),
      },
    };
  };

  const setupTray = () => {
    if (!['darwin', 'win32', 'linux'].includes(process.platform) || state.trayController) return;
    if (process.platform === 'darwin' && readSettingsRoot().desktopMacMenuBarEnabled === false) return;
    const assets = trayIconAssets();
    if (!fs.existsSync(assets.idleIconPath)) {
      log.warn('[electron] tray icon missing, skipping tray setup', { iconPath: assets.idleIconPath });
      return;
    }
    try {
      state.trayController = createTrayController({
        ...assets, locale: readPreferredLocale(),
        onAction: (action) => { void dispatchTrayAction(action); },
      });
      if (!state.trayFocusListener) {
        state.trayFocusListener = (_event, browserWindow) => {
          if (browserWindow && !browserWindow.isDestroyed()) {
            state.lastFocusedWindowId = browserWindow.id;
          }
        };
        app.on('browser-window-focus', state.trayFocusListener);
      }
    } catch (error) {
      log.warn('[electron] failed to set up tray', error);
      state.trayController = null;
    }
  };

  const focusMainWindowWithSession = async (action) => {
    const target = await revealMainWindow();
    handoffs.deliver(target, action);
    return target;
  };

  const dispatchTrayAction = async (action) => {
    if (!action || typeof action !== 'object') return;

    if (action.type === 'menu-opened') {
      const target = state.mainWindow;
      if (target && !target.isDestroyed()) emitToWindow(target, 'ohpichamber:tray-action', action);
      return;
    }

    if (action.type === 'quit') {
      app.quit();
      return;
    }

    if (action.type === 'hide-main-window') {
      const target = (state.mainWindow && !state.mainWindow.isDestroyed())
        ? state.mainWindow
        : BrowserWindow.getFocusedWindow();
      if (target && !target.isDestroyed() && target.isVisible()) {
        debounceWindowStatePersist(target, true);
        hideWindow(target);
      }
      return;
    }

    if (action.type === 'toggle-main-window') return lifecycle.toggleTray(async () => {
      const target = (state.mainWindow && !state.mainWindow.isDestroyed())
        ? state.mainWindow
        : null;
      if (target && target.isVisible() && !target.isMinimized() && !isWindowHidePending(target)) {
        debounceWindowStatePersist(target, true);
        hideWindow(target);
        return;
      }
      await revealMainWindow();
    });

    // Responding to a permission doesn't need to steal focus — just deliver it.
    if (action.type === 'respond-permission' || action.type === 'mark-all-read') {
      const target = (state.mainWindow && !state.mainWindow.isDestroyed())
        ? state.mainWindow
        : await revealMainWindow();
      emitToWindow(target, 'ohpichamber:tray-action', action);
      return;
    }

    // Mini chat opens its own small window; we only need a renderer with context,
    // not to surface the main window.
    if (action.type === 'new-mini-chat') {
      let target = getMenuTargetWindow();
      if (!target) target = await revealMainWindow();
      dispatchOpenMiniChat(target);
      return;
    }

    // Open a session on the surface the user was last on: if that's a mini-chat,
    // switch THAT window to the session in place (no new window); otherwise use
    // the main window.
    if (action.type === 'focus-session') {
      const surface = resolveTraySurface();
      if (surface && surface.__ocMiniChat === true && !lifecycle.isClosing(surface) && action.sessionId) {
        if (surface.isMinimized()) surface.restore();
        showWindow(surface);
        surface.focus();
        emitToWindow(surface, 'ohpichamber:open-session', {
          sessionId: action.sessionId,
          directory: action.directory || '',
        });
        return;
      }
      await focusMainWindowWithSession(action);
      return;
    }

    if (action.type === 'new-session') await focusMainWindowWithSession({ mode: 'draft' });
    else await revealMainWindow();
  };

  const commands = {
    'desktop_notify': async (browserWindow, args) => {
      // Stamp the forwarding window's own host identity: the renderer of a
      // direct host window cannot name its host (it sees only the API URL).
      return maybeShowNativeNotification(stampForwardedNotification(args, resolveWindowHostId(browserWindow, hostRoutingContext())));
    },
    'desktop_clear_session_notifications': async (_browserWindow, args) => {
      const sessionId = args.sessionId.trim();
      if (sessionId) clearSessionNotifications(sessionId);
      return null;
    },
    'desktop_tray_update': async (browserWindow, args) => {
      if (state.trayController) {
        try {
          trayLocaleRouter.publish(browserWindow);
          state.trayController.update(args);
        } catch (error) {
          log.warn('[electron] tray update failed', error);
        }
      }
      // Dock badge: count of chats with unseen activity (0 = cleared, also when
      // the user disabled the badge). A dev copy on a numbered branch shows
      // that number instead (dev-dock-identity.mjs).
      try {
        const badgeCount = Number.isFinite(args.dockBadgeCount) ? Math.max(0, Math.floor(args.dockBadgeCount)) : 0;
        applyDockBadge(app, badgeCount);
        if (process.platform === 'darwin' && app.dock) {
          const template = /** @type {import('electron').MenuItemConstructorOptions[]} */ (buildDockMenuTemplate(args, {
            locale: normalizeMenuLocale(readPreferredLocale()),
            onAction: (action) => { void dispatchTrayAction(action); },
          }));
          // An empty menu clears it; Electron 45 rejects null here.
          app.dock.setMenu(Menu.buildFromTemplate(template));
        }
        if (process.platform === 'win32' && app.isPackaged) {
          const jumpList = /** @type {import('electron').JumpListCategory[] | null} */ (/** @type {unknown} */ (buildUnreadJumpList(args, {
            execPath: process.execPath, locale: normalizeMenuLocale(readPreferredLocale()),
            removedItems: app.getJumpListSettings().removedItems,
          })));
          const key = JSON.stringify(jumpList);
          if (key !== lastJumpListKey) {
            const result = app.setJumpList(jumpList);
            if (result === 'ok') lastJumpListKey = key;
            else log.warn('[electron] unread jump list update failed', { result });
          }
        }
      } catch (error) {
        log.warn('[electron] dock badge update failed', error);
      }
      return null;
    },
    'desktop_set_tray_locale': async (browserWindow, args) => {
      trayLocaleRouter.setLocale(browserWindow, parseTrayLocale(args.locale));
      return null;
    },
  };

  return {
    commands, maybeShowNativeNotification, isAnyWindowFocused, focusForegroundWindow,
    setupTray, dispatchTrayAction, focusMainWindowWithSession, resolveTraySurface,
  };
};
