import { app, session } from 'electron';
import log from 'electron-log/main.js';

import { collectLocalFileDiagnostics, collectSshBufferDiagnostics } from 'ohpichamber/server/lib/diagnostics/local-files.js';

import { createBrowserPanelDriver } from './browser-panel-driver.mjs';
import { createBrowserUploadStaging } from './browser-uploads.mjs';

const BROWSER_PANEL_PARTITION = 'persist:ohpichamber-browser';

const MAX_FAVICON_BYTES = 512 * 1024;
const FAVICON_MIME_TYPES = new Set([
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
]);

const focusEmulatedPanelContents = new WeakSet();

/**
 * Handlers for the browser panel's driving IPC surface. The driver holds each
 * panel page's DevTools session; `setFiles` is restricted to the upload
 * staging root so a compromised renderer cannot attach arbitrary host files
 * to a page input. Diagnostics classification of SSH buffers stays in the
 * main process so host names and raw SSH output never cross to the renderer.
 * See DOCUMENTATION.md#browser-panel.
 *
 * @param {object} deps
 * @param {(rawId: number) => import('electron').WebContents} deps.resolveBrowserPanelContents
 * @param {{ diagnosticLogSnapshots: () => import('ohpichamber/server/lib/diagnostics/contracts.js').SshDiagnosticOptions }} deps.sshManager
 * @param {() => number} deps.getWebPort
 * @param {ReturnType<typeof import('./browser-panel-agent-actions.mjs').createBrowserPanelAgentActions> | null} [deps.agentActions]
 */
export const createBrowserDriveCommandHandlers = ({ resolveBrowserPanelContents, sshManager, getWebPort, agentActions = null }) => {
  const browserPanelDriver = createBrowserPanelDriver();
  const browserUploadStaging = createBrowserUploadStaging(app.getPath('temp'));
  return {
    /**
     * Forces prefers-color-scheme for one previewed page.
     *
     * nativeTheme.themeSource is app-wide and would drag OhPiChamber's own
     * appearance along with it, so this goes through the page's own emulation
     * instead. The debugger session has to stay attached: emulation is part of
     * that session and resets the moment it detaches.
    */
    'desktop_browser_set_color_scheme': async (_browserWindow, args) => {
      const scheme = args.scheme;
      const target = resolveBrowserPanelContents(args.webContentsId);

      if (!target.debugger.isAttached()) {
        try {
          target.debugger.attach('1.3');
        } catch {
          // DevTools owns the only debugger session a page can have.
          throw new Error('Close DevTools for this page before changing its appearance');
        }
      }

      await target.debugger.sendCommand('Emulation.setEmulatedMedia', scheme === 'system'
        ? { features: [] }
        : { features: [{ name: 'prefers-color-scheme', value: scheme }] });

      if (scheme === 'system' && !focusEmulatedPanelContents.has(target)) {
        // Nothing left to emulate; give the session back so DevTools can attach.
        try { target.debugger.detach(); } catch { /* already gone */ }
      }
      return { scheme };
    },
    /**
     * Keeps a page the agent works in believing it has focus.
     *
     * Keyboard focus stays with the user while the agent clicks and types, and
     * a page that sees itself blurred closes what the click opened (custom
     * selects shut on blur) and is refused the clipboard. With focus emulated
     * the page keeps its own focus while the user's keystrokes still go to the
     * app; the pane gives the page real focus only when this fails. Sent before every
     * focusing action, so a page that navigated since gets it again; emulation
     * lives in the debugger session, which therefore stays attached.
    */
    'desktop_browser_keep_page_focused': async (_browserWindow, args) => {
      const target = resolveBrowserPanelContents(args.webContentsId);
      if (!target.debugger.isAttached()) {
        try {
          target.debugger.attach('1.3');
        } catch {
          // DevTools holds the session; the page then behaves as it always did.
          return { focused: false };
        }
      }
      await target.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
      if (!focusEmulatedPanelContents.has(target)) {
        focusEmulatedPanelContents.add(target);
        // DevTools taking the session ends the emulation with it.
        target.debugger.once('detach', () => focusEmulatedPanelContents.delete(target));
      }
      return { focused: true };
    },
    /**
     * Fetches a page's favicon for the tab strip.
     *
     * Done here, in the panel's own session, rather than by the renderer: the
     * icon often sits behind the same login as the page, and letting the app's
     * own origin request it would both fail on those and quietly send traffic
     * to third-party hosts from OhPiChamber itself. The bytes come back as a
     * data URL so nothing else has to fetch anything.
    */
    'desktop_browser_fetch_favicon': async (_browserWindow, args) => {
      // Only the user's own panel session may have an icon fetched for it: the
      // fetch is the shell's own request and must reach nothing a page's agent-chosen URL points at.
      const view = resolveBrowserPanelContents(args.webContentsId);
      if (view.session !== session.fromPartition(BROWSER_PANEL_PARTITION)) {
        throw new Error('Only the browser panel session has a favicon to fetch');
      }
      const target = args.url.trim();
      let parsed;
      try {
        parsed = new URL(target);
      } catch {
        throw new Error('A favicon URL is required');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Unsupported favicon URL');
      }

      const response = await session.fromPartition(BROWSER_PANEL_PARTITION).fetch(parsed.toString());
      if (!response.ok) throw new Error(`Favicon request failed (${response.status})`);

      const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!FAVICON_MIME_TYPES.has(mime)) throw new Error('Favicon is not an image');

      const buffer = Buffer.from(await response.arrayBuffer());
      // A tab icon is a few kilobytes; anything of a different order is not one,
      // and is not worth holding in memory for every tab.
      if (buffer.length === 0 || buffer.length > MAX_FAVICON_BYTES) {
        throw new Error('Favicon is not a usable size');
      }
      return { dataUrl: `data:${mime};base64,${buffer.toString('base64')}` };
    },
    // Scoped to the browser panel's own partition, so clearing it can never
    // touch OhPiChamber's session or any other window's storage.
    'desktop_browser_clear_data': async (_browserWindow, args) => {
      // The exact name only: the panel's own partition, checked whole. A
      // prefix would also accept a partition that merely starts with it.
      const partition = args.partition.trim();
      if (partition !== BROWSER_PANEL_PARTITION) {
        throw new Error('Unsupported browser partition');
      }
      const storages = [];
      if (args.cookies) storages.push('cookies');
      if (args.cache) storages.push('localstorage', 'indexdb', 'websql', 'serviceworkers', 'cachestorage');
      if (storages.length === 0) return { cleared: false };

      const browserSession = session.fromPartition(partition);
      await browserSession.clearStorageData({ storages });
      if (args.cache) await browserSession.clearCache();
      return { cleared: true };
    },
    'desktop_browser_capture_page': async (_browserWindow, args) => {
      const wc = resolveBrowserPanelContents(args.webContentsId);
      const image = await wc.capturePage();
      const buffer = image.toJPEG(82);
      return {
        mime: 'image/jpeg',
        base64: buffer.toString('base64'),
        width: image.getSize().width,
        height: image.getSize().height,
      };
    },

    'desktop_browser_drive': async (_browserWindow, args) => {
      const target = resolveBrowserPanelContents(args.webContentsId);
      if (args.op === 'setFiles' && !(args.files ?? []).every((file) => browserUploadStaging.isStagedUpload(file))) {
        throw new Error('Only files staged for this upload can be attached');
      }
      return browserPanelDriver.run(target, args.op, args);
    },
    'desktop_browser_agent_action': async (_browserWindow, args) => {
      if (!agentActions) return { ok: true };
      const target = resolveBrowserPanelContents(args.webContentsId);
      if (args.active) agentActions.start(target, args.sessionId ?? null);
      else agentActions.end(target);
      return { ok: true };
    },
    'desktop_browser_stage_upload': async (_browserWindow, args) => {
      return { paths: await browserUploadStaging.stage(args.files) };
    },
    'desktop_collect_local_diagnostics': async () => {
      const ssh = collectSshBufferDiagnostics(sshManager.diagnosticLogSnapshots());
      const webPort = getWebPort();
      let files;
      try {
        files = await collectLocalFileDiagnostics(webPort > 0
          ? { electronLogPath: log.transports.file.getFile().path, webPort }
          : { electronLogPath: log.transports.file.getFile().path });
      } catch {
        files = { events: [], coverage: [{ source: 'local files', status: 'unavailable' }] };
      }
      return { events: [...files.events, ...ssh.events], coverage: [...files.coverage, ...ssh.coverage] };
    },
  };
};
