import { z } from 'zod';
import { createWindowGeometryState } from './window-geometry-state.mjs';
import { createWindowRestoreChannel } from './context-window.mjs';
import { showWindow } from './window-hide.mjs';

const PANEL_WINDOW_WIDTH = 980;
const PANEL_WINDOW_HEIGHT = 720;

const eventDetails = (detail) => detail ?? null;

const boundsSchema = z.object({
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number(),
  height: z.number(),
});

const openArgsSchema = z.object({
  bounds: boundsSchema.nullish(),
  ownerId: z.string().optional(),
}).loose();

const takeArgsSchema = z.object({
  ownerId: z.string().min(1),
  timeoutMs: z.number().finite().optional(),
}).loose();

const saveArgsSchema = z.object({
  ownerId: z.string().min(1),
  version: z.number().optional(),
  state: z.unknown().optional(),
}).loose();

export const createContextWindowController = ({
  BrowserWindow,
  createBrowserWindow,
  nextWindowLabel,
  resolveRuntimeConfig,
  mutateSettingsRoot,
  readSettingsRoot,
  emitToWindow,
  isQuitting,
  isMainWindow,
  isBrowserPanelPopup,
  getWindowStateSnapshot,
  clampWindowBoundsToVisibleWorkArea,
  log,
}) => {
  const restoreChannel = createWindowRestoreChannel();
  const persistPanelGeometry = async (panel) => {
    if (!panel || panel.isDestroyed()) return;
    const windowState = getWindowStateSnapshot(panel, { minWidth: 400, minHeight: 300 });
    if (!windowState) return;
    await mutateSettingsRoot((root) => {
      if (panel.isDestroyed()) return root;
      root.desktopContextWindowState = windowState;
    });
  };
  const geometry = createWindowGeometryState({ persist: persistPanelGeometry });
  const readSavedPlacement = () => {
    try {
      const saved = readSettingsRoot()?.desktopContextWindowState;
      if (!saved || !(saved instanceof Object)) return null;
      const { x, y, width, height } = saved;
      if (![x, y, width, height].every((value) => Number.isFinite(value))) return null;
      return { x, y, width, height };
    } catch {
      return null;
    }
  };

  const panelsByOwner = new Map();

  const ownerOfPanel = (panel) => {
    for (const [ownerId, candidate] of panelsByOwner) {
      if (candidate === panel) return ownerId;
    }
    return null;
  };

  const notifyOwner = (ownerId, detail) => {
    const owner = BrowserWindow.fromId(ownerId);
    if (owner && !owner.isDestroyed()) emitToWindow(owner, 'ohpichamber:context-window-closed', detail);
  };

  const closePanelWindow = (panel, { destroyed = false } = {}) => {
    if (!destroyed && !panel.isDestroyed()) {
      try {
        panel.close();
      } catch {
      }
    }
  };

  const openPanelWindow = (owner, { bounds: preferredBounds = null, ownerId: requestedOwnerId = null } = {}) => {
    const existing = panelsByOwner.get(owner.id);
    if (existing && !existing.isDestroyed()) return existing;
    const runtimeConfig = resolveRuntimeConfig(owner, {});
    const ownerId = requestedOwnerId && /^[A-Za-z0-9-]{8,64}$/.test(requestedOwnerId) ? requestedOwnerId : `owner-window-${owner.id}`;
    const ownerUrl = (() => {
      try {
        return new URL(owner.webContents.getURL());
      } catch {
        return null;
      }
    })();
    const ownerBase = ownerUrl && ownerUrl.protocol !== 'about:'
      ? (ownerUrl.origin !== 'null' ? ownerUrl.origin : `${ownerUrl.protocol}//${ownerUrl.host}`)
      : '';
    const base = ownerBase || runtimeConfig.apiBaseUrl || '';
    if (!base) return null;
    const url = new URL(ownerBase ? ownerUrl.pathname || '/index.html' : '/index.html', `${base}/`);
    url.searchParams.set('contextWindow', ownerId);
    const saved = readSavedPlacement();
    const bounds = preferredBounds ?? (saved ? clampWindowBoundsToVisibleWorkArea(saved) : {
      x: undefined,
      y: undefined,
      width: PANEL_WINDOW_WIDTH,
      height: PANEL_WINDOW_HEIGHT,
    });
    const panel = createBrowserWindow({
      label: nextWindowLabel(),
      restoreGeometry: false,
      url: url.toString(),
      runtimeConfig,
    });
    panel.__ocContextWindowOwnerId = ownerId;
    if (bounds.width && bounds.height) {
      try {
        panel.setBounds({ x: bounds.x ?? panel.getBounds().x, y: bounds.y ?? panel.getBounds().y, width: bounds.width, height: bounds.height });
      } catch {
      }
    }
    const schedulePersist = () => geometry.schedule(panel);
    panel.on('resize', schedulePersist);
    panel.on('move', schedulePersist);
    panel.on('maximize', schedulePersist);
    panel.on('unmaximize', schedulePersist);
    panel.on('close', () => { geometry.schedule(panel, true); });
    panel.on('closed', () => {
      const ownerIdNow = ownerOfPanel(panel);
      panelsByOwner.delete(owner.id);
      if (ownerIdNow) {
        emitToWindow(panel, 'ohpichamber:context-window-closed', { ownerId: ownerIdNow });
        if (!isQuitting()) notifyOwner(owner.id, { ownerId: ownerIdNow });
      }
    });
    panelsByOwner.set(owner.id, panel);
    return panel;
  };

  const invoke = async (browserWindow, command, args = {}) => {
    switch (command) {
      case 'desktop_open_context_window': {
        if (!browserWindow || browserWindow.isDestroyed()) return { ok: false };
        const parsed = openArgsSchema.safeParse(args);
        const bounds = parsed.success ? parsed.data.bounds ?? null : null;
        const ownerId = parsed.success ? parsed.data.ownerId ?? null : null;
        const panel = openPanelWindow(browserWindow, { bounds, ownerId });
        if (!panel) return { ok: false };
        showWindow(panel);
        return { ok: true };
      }
      case 'desktop_reveal_context_window': {
        for (const panel of panelsByOwner.values()) {
          if (!panel.isDestroyed()) showWindow(panel);
        }
        return { ok: true };
      }
      case 'desktop_take_context_window_restore': {
        const parsed = takeArgsSchema.safeParse(args);
        if (!parsed.success) return null;
        return restoreChannel.take(parsed.data.ownerId, { timeoutMs: parsed.data.timeoutMs ?? 4000 });
      }
      case 'desktop_save_context_window_restore': {
        const parsed = saveArgsSchema.safeParse(args);
        if (!parsed.success) return { ok: false };
        const state = eventDetails(parsed.data.state);
        return { ok: restoreChannel.saveUnlessNewer(parsed.data.ownerId, parsed.data.version ?? 0, state) };
      }
      default:
        return undefined;
    }
  };

  const handledCommands = new Set(['desktop_open_context_window', 'desktop_reveal_context_window', 'desktop_take_context_window_restore', 'desktop_save_context_window_restore']);
  const handles = (command) => handledCommands.has(command);

  const detachPanelWindow = (owner) => {
    const panel = panelsByOwner.get(owner.id);
    if (!panel || panel.isDestroyed()) return null;
    return panel;
  };

  return {
    handles,
    invoke,
    panelsByOwner,
    closePanelWindow,
    notifyOwner,
    ownerOfPanel,
    detachPanelWindow,
    restoreChannel,
    isPanelWindow: (browserWindow) => Boolean(browserWindow?.__ocContextWindowOwnerId),
    isBrowserPanelPopup,
  };
};
