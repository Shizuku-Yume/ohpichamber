import { app } from 'electron';
import log from 'electron-log/main.js';
import os from 'node:os';
import path from 'node:path';
import { resolveAgentRuntime } from './agent-runtime.mjs';
import { startOmpCommandInstall } from './omp-command-install.mjs';
import { stopEmbeddedServer } from './server-shutdown.mjs';
import { readSettingsRoot, startShellEnvironmentProbe } from './early-startup.mjs';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';
import { setDesktopKeepAwakeActive } from './keep-awake.mjs';
import { assignInjectedEnv } from 'ohpichamber/server/lib/injected-env.js';
import { pathLooksUserConfigured, mergePathValues } from 'ohpichamber/server/lib/host/path-utils.js';
import { provideLoginShellEnvSnapshot } from 'ohpichamber/server/lib/host/login-shell-env.js';

/**
 * @param {object} deps
 * @param {(phase: string, details?: {durationMs?: number}) => void} deps.recordElectronStartupPerformance
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['mutateSettingsRoot']} deps.mutateSettingsRoot
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['pickUnusedPort']} deps.pickUnusedPort
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['isPortFree']} deps.isPortFree
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['buildLocalUrl']} deps.buildLocalUrl
 * @param {() => string} deps.resolveWebDistDir
 * @param {(payload: import('./electron-types.d.ts').NativeNotificationPayload) => Promise<boolean> | undefined} deps.maybeShowNativeNotification
 * @param {() => boolean} deps.isAnyWindowFocused
 */
export const createLocalServer = ({
  recordElectronStartupPerformance, state, mutateSettingsRoot, pickUnusedPort, isPortFree,
  buildLocalUrl, resolveWebDistDir, maybeShowNativeNotification, isAnyWindowFocused,
}) => {
  const DEFAULT_DESKTOP_PORT = 57123;
  const LOOPBACK_BIND_HOST = '127.0.0.1';
  const LAN_BIND_HOST = '0.0.0.0';

  // Merge the user's login-shell env (PATH, etc.) into this process before we
  // import/start the server in-process. The server and its children (Agent Service,
  // git, etc.) inherit process.env directly now — there is no sidecar
  // subprocess to hand a custom env to.
  const inheritUserShellEnv = async () => {
    const shellEnv = await startShellEnvironmentProbe();
    // The server would otherwise snapshot the same shell again, synchronously,
    // on this thread. Windows keeps the server's own registry-based snapshot:
    // the desktop loader only knows PATH there.
    if (process.platform !== 'win32') provideLoginShellEnvSnapshot(shellEnv);
    if (!shellEnv) return;

    const homeDir = os.homedir();
    const currentPath = process.env.PATH || '';
    const delimiter = process.platform === 'win32' ? ';' : ':';
    const currentPathLooksUserConfigured = pathLooksUserConfigured(currentPath, homeDir, delimiter);

    for (const [key, value] of Object.entries(shellEnv)) {
      if (key === 'PATH' || key === 'ARGV0') continue;
      if (typeof process.env[key] === 'undefined') {
        process.env[key] = value;
      }
    }

    const shellPath = typeof shellEnv.PATH === 'string' ? shellEnv.PATH : '';
    if ((process.platform === 'win32' || !currentPathLooksUserConfigured) && shellPath) {
      process.env.PATH = mergePathValues(shellPath, currentPath, delimiter);
    }
  };

  const shouldSkipLocalServer = async () => {
    await inheritUserShellEnv();
    return process.env.OHPICHAMBER_SKIP_LOCAL_SERVER === '1';
  };

  const spawnLocalServer = async () => {
    const serverStartedAt = performance.now();
    recordElectronStartupPerformance('electron.server.start');
    await inheritUserShellEnv();

    const settings = readSettingsRoot();
    const storedPort = Number.isFinite(settings.desktopLocalPort) ? settings.desktopLocalPort : null;
    // When the user enables "Desktop Network Access" we bind on all interfaces
    // so phones/tablets on the same Wi-Fi can reach the app. UI shows a clear
    // warning and persists the flag via /api/config/settings.
    const lanAccessEnabled = settings.desktopLanAccessEnabled === true;
    setDesktopKeepAwakeActive(state, settings.desktopKeepAwakeEnabled === true);
    const desktopUiPassword = typeof settings.desktopUiPassword === 'string' ? settings.desktopUiPassword.trim() : '';
    const effectiveLanAccessEnabled = lanAccessEnabled;
    const bindHost = effectiveLanAccessEnabled ? LAN_BIND_HOST : LOOPBACK_BIND_HOST;
    if (effectiveLanAccessEnabled && !desktopUiPassword) {
      log.info('[desktop] LAN access enabled without a desktop UI password.');
    }

    // Probe before starting the server — main() in the server module sets up a
    // lot of global state before binding, and calling it twice after a listen
    // failure would double-wire runtimes. Pick a known-free port in one shot.
    const candidates = [storedPort, DEFAULT_DESKTOP_PORT].filter((v) => Number.isFinite(v) && v > 0);
    let chosenPort = 0;
    for (const candidate of candidates) {
      if (await isPortFree(candidate, bindHost)) {
        chosenPort = candidate;
        break;
      }
    }
    if (chosenPort === 0) {
      chosenPort = await pickUnusedPort(bindHost);
    }

    // The server module reads ENV_DESKTOP_NOTIFY / OHPICHAMBER_DIST_DIR /
    // OHPICHAMBER_RUNTIME at import time (top-level const), so these must be
    // set before the first import. After this point, the same env is used by
    // both the Electron main and the server running inside it.
    // They are recorded as injected, so a shell opened from this app (the
    // integrated terminal, an agent) can tell them from the user's own exports.
    delete process.env.OHPICHAMBER_DESKTOP_LAN_ACCESS_BLOCKED_REASON;
    if (!desktopUiPassword) {
      delete process.env.OHPICHAMBER_UI_PASSWORD;
    }
    assignInjectedEnv(process.env, {
      OHPICHAMBER_HOST: bindHost,
      OHPICHAMBER_DESKTOP_LAN_ACCESS_ACTIVE: effectiveLanAccessEnabled ? 'true' : 'false',
      OHPICHAMBER_DESKTOP_LAN_ACCESS_BLOCKED_REASON: undefined,
      OHPICHAMBER_DIST_DIR: resolveWebDistDir(),
      OHPICHAMBER_RUNTIME: 'desktop',
      OHPICHAMBER_DESKTOP_NOTIFY: 'true',
      OHPICHAMBER_UI_PASSWORD: desktopUiPassword || undefined,
      OHPICHAMBER_SKIP_API_COMPRESSION: process.env.OHPICHAMBER_SKIP_API_COMPRESSION || 'true',
      NO_PROXY: process.env.NO_PROXY || 'localhost,127.0.0.1',
      no_proxy: process.env.no_proxy || 'localhost,127.0.0.1',
    });

    const agentRuntime = resolveAgentRuntime(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'));
    state.agentRuntime = agentRuntime;
    if (!agentRuntime.env?.BUN_BE_BUN) delete process.env.BUN_BE_BUN;
    assignInjectedEnv(process.env, {
      OHPICHAMBER_BUN: agentRuntime.bunPath,
      OHPICHAMBER_AGENT_SERVICE_ENTRYPOINT: agentRuntime.entrypoint,
      BUN_BE_BUN: agentRuntime.env?.BUN_BE_BUN,
    });
    if (app.isPackaged && agentRuntime.root) {
      const { registerStandaloneLoader } = await import('ohpichamber/scripts/standalone-loader.mjs');
      registerStandaloneLoader({ runtimeRoot: agentRuntime.root });
    }

    startOmpCommandInstall({ getAgentRuntime: () => state.agentRuntime, log });

    const { startWebUiServer } = await import('ohpichamber/server/index.js');

    const handle = await startWebUiServer({
      port: chosenPort,
      host: bindHost,
      uiPassword: desktopUiPassword || null,
      attachSignals: false,
      exitOnShutdown: false,
      apiOnly: false,
      // The in-process server's notifications belong to the local instance.
      onDesktopNotification: (payload) => maybeShowNativeNotification({ ...payload, runtimeKey: 'local' }),
      getIsWindowFocused: isAnyWindowFocused,
      getDesktopRuntimeConfig: () => ({
        apiBaseUrl: state.apiBaseUrl || '',
        requestHeaders: sanitizeRuntimeRequestHeaders(state.requestHeaders || {}),
      }),
    });

    const port = handle.getPort();
    const url = buildLocalUrl(port);

    state.serverHandle = handle;
    state.sidecarUrl = url;
    recordElectronStartupPerformance('electron.server.ready', {
      durationMs: performance.now() - serverStartedAt,
    });

    await mutateSettingsRoot((root) => {
      root.desktopLocalPort = port;
    }).catch((error) => log.warn('[electron] could not save the local server port:', error));

    return url;
  };

  const killSidecar = async () => {
    const handle = state.serverHandle;
    state.serverHandle = null;
    state.sidecarUrl = null;
    if (!handle) return;

    await stopEmbeddedServer(handle, {
      warn: (error) => log.warn('[electron] embedded server shutdown failed:', error),
    });
  };

  return { shouldSkipLocalServer, spawnLocalServer, killSidecar };
};
