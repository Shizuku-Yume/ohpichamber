import { contextBridge, ipcRenderer, webUtils } from 'electron';

const eventListeners = new Map();

const readArgValue = (name) => {
  const prefix = `${name}=`;
  const entry = process.argv.find((value) => typeof value === 'string' && value.startsWith(prefix));
  if (!entry) {
    return '';
  }
  return entry.slice(prefix.length);
};

const localOrigin = readArgValue('--ohpichamber-local-origin');
const devUiOrigin = readArgValue('--ohpichamber-dev-ui-origin');
const apiBaseUrl = readArgValue('--ohpichamber-api-base-url');
const clientToken = readArgValue('--ohpichamber-client-token');
const runtimeHeadersRaw = readArgValue('--ohpichamber-runtime-headers');
const homeDirectory = readArgValue('--ohpichamber-home');
const macosMajorRaw = readArgValue('--ohpichamber-macos-major');
const macosMajor = Number.parseInt(macosMajorRaw, 10);
const trayEnabled = process.platform !== 'darwin' || readArgValue('--ohpichamber-tray-enabled') !== '0';
const nativeFrame = readArgValue('--ohpichamber-native-frame') === '1';

const currentOrigin = (() => {
  try {
    return typeof location !== 'undefined' ? location.origin : '';
  } catch {
    return '';
  }
})();
const isLocalPage = currentOrigin !== 'null'
  && (currentOrigin === 'ohpichamber-ui://app'
    || (localOrigin && currentOrigin === localOrigin)
    || (devUiOrigin && currentOrigin === devUiOrigin));

if (localOrigin) {
  contextBridge.exposeInMainWorld('__OHPICHAMBER_LOCAL_ORIGIN__', localOrigin);
}

if (apiBaseUrl) {
  contextBridge.exposeInMainWorld('__OHPICHAMBER_API_BASE_URL__', apiBaseUrl);
}

if (clientToken && isLocalPage) {
  contextBridge.exposeInMainWorld('__OHPICHAMBER_CLIENT_TOKEN__', clientToken);
}

if (currentOrigin === 'ohpichamber-ui://app') {
  contextBridge.exposeInMainWorld('__OHPICHAMBER_READ_RUNTIME_CONFIG__', () => ipcRenderer.sendSync('ohpichamber:read-runtime-config'));
}

const relayHostId = readArgValue('--ohpichamber-relay-host-id');
if (relayHostId && isLocalPage) {
  contextBridge.exposeInMainWorld('__OHPICHAMBER_RELAY_HOST_ID__', relayHostId);
}

if (readArgValue('--ohpichamber-explicit-runtime') === '1') {
  contextBridge.exposeInMainWorld('__OHPICHAMBER_EXPLICIT_RUNTIME__', true);
}

if (runtimeHeadersRaw && isLocalPage) {
  try {
    const runtimeHeaders = JSON.parse(runtimeHeadersRaw);
    if (runtimeHeaders && typeof runtimeHeaders === 'object' && Object.keys(runtimeHeaders).length > 0) {
      contextBridge.exposeInMainWorld('__OHPICHAMBER_RUNTIME_HEADERS__', runtimeHeaders);
    }
  } catch {
    void 0;
  }
}

if (isLocalPage && homeDirectory) {
  contextBridge.exposeInMainWorld('__OHPICHAMBER_HOME__', homeDirectory);
}

if (Number.isFinite(macosMajor) && macosMajor > 0) {
  contextBridge.exposeInMainWorld('__OHPICHAMBER_MACOS_MAJOR__', macosMajor);
}

contextBridge.exposeInMainWorld('__OHPICHAMBER_ELECTRON__', {
  runtime: 'electron',
  arch: process.arch,
  trayEnabled,
  nativeFrame,
});

contextBridge.exposeInMainWorld('__OHPICHAMBER_PLATFORM__', process.platform);

const isStartupSplash = (() => {
  try {
    return location.protocol === 'data:' || location.pathname === '/__splash';
  } catch {
    return false;
  }
})();
if (!isStartupSplash && ipcRenderer.sendSync('ohpichamber:take-safe-start') === true) {
  contextBridge.exposeInMainWorld('__OHPICHAMBER_SAFE_START__', true);
}


const trackerEvent = 'ohpichamber:open-tracker-item';
/** @type {{ detail: unknown, at: number } | null} */
let pendingTracker = null;

const addListener = (event, handler) => {
  const listeners = eventListeners.get(event) || new Set();
  listeners.add(handler);
  eventListeners.set(event, listeners);
  if (event === trackerEvent && pendingTracker) {
    const { detail, at } = pendingTracker;
    pendingTracker = null;
    if (Date.now() - at < 60_000) handler({ payload: detail });
  }

  return () => {
    const current = eventListeners.get(event);
    if (!current) {
      return;
    }
    current.delete(handler);
    if (current.size === 0) {
      eventListeners.delete(event);
    }
  };
};

const dispatchNativeEvent = (event, detail) => {
  const listeners = eventListeners.get(event);
  if (listeners) {
    for (const listener of listeners) {
      try {
        listener({ payload: detail });
      } catch (error) {
        console.error(`[electron:preload] listener failed for ${event}:`, error);
      }
    }
  }

  try {
    const domEvent = detail === undefined
      ? new Event(event)
      : new CustomEvent(event, { detail });
    window.dispatchEvent(domEvent);
  } catch (error) {
    console.error(`[electron:preload] failed to dispatch DOM event ${event}:`, error);
  }
};

ipcRenderer.on('ohpichamber:emit', (_evt, payload) => {
  if (!payload || typeof payload !== 'object') {
    return;
  }

  const event = typeof payload.event === 'string' ? payload.event : '';
  if (!event) {
    return;
  }

  if (event === trackerEvent) {
    if (!isLocalPage || !process.isMainFrame) return;
    if (!eventListeners.has(event)) {
      pendingTracker = { detail: payload.detail, at: Date.now() };
      return;
    }
  }
  dispatchNativeEvent(event, payload.detail);
});

const relayDevTunnelPorts = new Map();
/** @type {((message: { connectionId: string, remotePort: unknown, message: unknown }) => void) | null} */
let relayDevTunnelHandler = null;
ipcRenderer.on('ohpichamber:relay-dev-tunnel-connect', (event, payload) => {
  if (!isLocalPage || !payload || typeof payload.connectionId !== 'string' || !event.ports?.[0]) return;
  const port = event.ports[0];
  relayDevTunnelPorts.set(payload.connectionId, port);
  port.onmessage = (messageEvent) => relayDevTunnelHandler?.({
    connectionId: payload.connectionId,
    remotePort: payload.remotePort,
    message: messageEvent.data,
  });
  port.start();
  relayDevTunnelHandler?.({ connectionId: payload.connectionId, remotePort: payload.remotePort, message: { type: 'connect' } });
});

const desktopBridge = {
  invoke: (cmd, args) => ipcRenderer.invoke('ohpichamber:invoke', cmd, args || {}),
  openDialog: (options) => ipcRenderer.invoke('ohpichamber:dialog:open', options || {}),
  grantFileAccess: (filePath) => ipcRenderer.invoke('ohpichamber:file:grant-existing', filePath),
  listen: async (event, handler) => addListener(event, handler),
  pathForFile: (file) => webUtils.getPathForFile(file),
};

if (isLocalPage) {
  if (process.isMainFrame) {
    // Keep these single-use challenges off the generic DOM event bus. No
    // renderer IPC object, credentials or reply command is exposed to a guest.
    const authListeners = new Set();
    ipcRenderer.on('ohpichamber:browser-panel-auth', (_event, message) => {
      for (const listener of authListeners) listener(message);
    });
    desktopBridge.browserAuth = {
      listen: (listener) => {
        authListeners.add(listener);
        return () => { authListeners.delete(listener); };
      },
      answer: async (webContentsId, requestId, credentials) => {
        // Dismissals also run on unmount, without a gesture.
        const allowed = credentials === null || (!document.hidden && document.hasFocus() && navigator.userActivation?.isActive === true);
        const answered = await ipcRenderer.invoke('ohpichamber:browser-panel-auth-answer', webContentsId, requestId, allowed ? credentials : null);
        return allowed && answered === true;
      },
    };
    desktopBridge.fileDownload = {
      open: (name) => ipcRenderer.invoke('ohpichamber:file:download', { op: 'open', name }),
      write: (id, chunk) => ipcRenderer.invoke('ohpichamber:file:download', { op: 'write', id, chunk }),
      finish: (id, bytes) => ipcRenderer.invoke('ohpichamber:file:download', { op: 'finish', id, bytes }),
      abort: (id) => ipcRenderer.invoke('ohpichamber:file:download', { op: 'abort', id }),
    };
  }
  desktopBridge.openExternal = (url) => ipcRenderer.invoke('ohpichamber:invoke', 'desktop_open_external_url', { url });
  desktopBridge.pickThemeFile = () => ipcRenderer.invoke('ohpichamber:invoke', 'desktop_pick_theme_file', {});
  if (process.platform === 'linux') {
    desktopBridge.clipboard = {
      readSelection: () => ipcRenderer.invoke('ohpichamber:invoke', 'desktop_clipboard_read_selection', {}),
      writeSelection: (text) => ipcRenderer.invoke('ohpichamber:invoke', 'desktop_clipboard_write_selection', { text }),
    };
  }
  desktopBridge.relayDevTunnelListen = (handler) => {
    relayDevTunnelHandler = typeof handler === 'function' ? handler : null;
  };
  desktopBridge.relayDevTunnelPost = (connectionId, message) => {
    relayDevTunnelPorts.get(connectionId)?.postMessage(message);
    if (message?.type === 'close') relayDevTunnelPorts.delete(connectionId);
  };
}

contextBridge.exposeInMainWorld('__OHPICHAMBER_DESKTOP__', desktopBridge);
