import { z } from 'zod';
import { createWindowGeometryState } from './window-geometry-state.mjs';
import { showWindow } from './window-hide.mjs';

const PANEL_WINDOW_WIDTH = 980;
const PANEL_WINDOW_HEIGHT = 720;
const OWNER_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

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

const ownerIdsSchema = z.array(z.string().regex(OWNER_ID_PATTERN));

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
  let restoreTaken = false;

  const persistOwners = (ownerIds) => {
    void mutateSettingsRoot((root) => {
      root.desktopContextWindowOwners = [...new Set(ownerIds)];
    }).catch((error) => log.warn('[context-window] could not save the panel window owners', error));
  };

  const readSavedOwners = () => {
    try {
      const parsed = ownerIdsSchema.safeParse(readSettingsRoot()?.desktopContextWindowOwners);
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  };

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

  const livePanelOwnerIds = () => {
    const ownerIds = [];
    for (const panel of panelsByOwner.values()) {
      if (panel.isDestroyed()) continue;
      const parsed = z.string().regex(OWNER_ID_PATTERN).safeParse(panel.__ocContextWindowOwnerId);
      if (parsed.success) ownerIds.push(parsed.data);
    }
    return ownerIds;
  };

  const persistOpenOwners = () => {
    persistOwners(livePanelOwnerIds());
  };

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
        void 0;
      }
    }
  };

  /**
   * @param {import('electron').BrowserWindow} owner
   * @param {object} [options]
   * @param {{ x?: number, y?: number, width: number, height: number } | null} [options.bounds]
   * @param {string | null} [options.ownerId]
   */
  const openPanelWindow = (owner, { bounds: preferredBounds = null, ownerId: requestedOwnerId = null } = {}) => {
    const existing = panelsByOwner.get(owner.id);
    if (existing && !existing.isDestroyed()) return existing;
    const runtimeConfig = resolveRuntimeConfig(owner, {});
    const ownerId = requestedOwnerId && OWNER_ID_PATTERN.test(requestedOwnerId) ? requestedOwnerId : `owner-window-${owner.id}`;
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
    const ownerPath = ownerBase && ownerUrl ? ownerUrl.pathname || '/index.html' : '/index.html';
    const url = new URL(ownerPath, `${base}/`);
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
        void 0;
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
      if (!isQuitting()) persistOpenOwners();
      if (ownerIdNow) {
        emitToWindow(panel, 'ohpichamber:context-window-closed', { ownerId: ownerIdNow });
        if (!isQuitting()) notifyOwner(owner.id, { ownerId: ownerIdNow });
      }
    });
    panelsByOwner.set(owner.id, panel);
    persistOpenOwners();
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
        if (restoreTaken || !browserWindow || browserWindow.isDestroyed() || !isMainWindow(browserWindow)) return [];
        restoreTaken = true;
        return readSavedOwners();
      }
      default:
        return undefined;
    }
  };

  const handledCommands = new Set(['desktop_open_context_window', 'desktop_reveal_context_window', 'desktop_take_context_window_restore']);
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
    isPanelWindow: (browserWindow) => Boolean(browserWindow?.__ocContextWindowOwnerId),
    isBrowserPanelPopup,
  };
};
