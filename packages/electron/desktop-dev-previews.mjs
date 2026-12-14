import { MessageChannelMain } from 'electron';
import log from 'electron-log/main.js';
import { createRelayDevTunnelBridge } from './relay-dev-tunnel.mjs';

export const createDesktopDevPreviews = () => {
  // The tunnel client lives in the web package (it already has a WebSocket
  // client) and is loaded only if the user actually previews a remote dev server.
  /** @type {Promise<import('./electron-types.d.ts').DevTunnelClient> | null} */
  let devTunnelClientPromise = null;
  const relayDevTunnelBridge = createRelayDevTunnelBridge({
    createMessageChannel: () => new MessageChannelMain(),
    logger: log,
  });
  const getDevTunnelClient = async () => {
    if (!devTunnelClientPromise) {
      devTunnelClientPromise = import('ohpichamber/server/lib/dev-tunnel/client.js')
        .then(({ createDevTunnelClient }) => /** @type {import('./electron-types.d.ts').DevTunnelClient} */(createDevTunnelClient({ logger: log })))
        .catch((error) => {
          devTunnelClientPromise = null;
          throw error;
        });
    }
    return devTunnelClientPromise;
  };

  const closeAllDevTunnels = () => {
    relayDevTunnelBridge.closeAll();
    if (!devTunnelClientPromise) return;
    const pending = devTunnelClientPromise;
    devTunnelClientPromise = null;
    pending.then((client) => client.closeAll()).catch(() => { });
  };

  const commands = {
    // Dev-server tunnels: bind a loopback port here and pipe it to a dev server
    // on the remote OhPiChamber host, so the browser panel loads a real origin
    // instead of a rewritten page. Deliberately absent from
    // the registry remoteSafe flag — a remote page must never open local listeners.
    'desktop_dev_tunnel_open': async (browserWindow, args) => {
      const baseUrl = args.baseUrl;
      const port = args.port;

      if (args.relay) {
        const targetKey = args.targetKey.trim();
        const opened = await relayDevTunnelBridge.open({ targetKey, remotePort: port, webContents: browserWindow?.webContents });
        return opened;
      }

      const headers = {};
      for (const [name, value] of Object.entries(args.requestHeaders ?? {})) {
        if (value) headers[name] = value;
      }
      if (args.clientToken) {
        headers.Authorization = `Bearer ${args.clientToken}`;
      }

      const client = await getDevTunnelClient();
      const result = await client.open({ baseUrl, port, headers });
      return { localPort: result.localPort, reused: result.reused, url: `http://ohpichamber-preview.localhost:${result.localPort}/` };
    },
    'desktop_dev_tunnel_close': async (_browserWindow, args) => {
      const baseUrl = args.baseUrl?.trim() ?? '';
      const port = args.port ?? 0;
      if (!baseUrl || !(port > 0)) return { closed: false };
      const client = await getDevTunnelClient();
      const closed = client.close({ baseUrl, port });
      return { closed };
    },
    'desktop_relay_dev_tunnel_close_all': async (browserWindow) => {
      return { closed: relayDevTunnelBridge.closeForWebContents(browserWindow?.webContents.id) };
    },
  };

  return { commands, closeAllDevTunnels };
};
