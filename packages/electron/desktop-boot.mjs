import { session } from 'electron';
import log from 'electron-log/main.js';
import { describeStartupEnvironmentOverrides, resolveStartupUrlProbePlan } from './startup-url-selection.mjs';
import { isStartupSplashUrl, isDev, readPreferredLocale, shouldUsePackagedUi } from './early-startup.mjs';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';
import { LOCAL_HOST_ID, normalizeHostUrl, sanitizeHostRelayForStorage } from './desktop-hosts-storage.mjs';
import { connectDefaultSshInstanceAtStartup, resolveDefaultSshInstanceId } from './startup-ssh.mjs';
import { menuLabel, normalizeMenuLocale } from './menu-locales.mjs';

/**
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {import('./ssh-manager.mjs').ElectronSshManager} deps.sshManager
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['readDesktopLocalClientToken']} deps.readDesktopLocalClientToken
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['readDesktopHostsConfig']} deps.readDesktopHostsConfig
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['probeHostWithTimeout']} deps.probeHostWithTimeout
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['waitForHealth']} deps.waitForHealth
 * @param {(pathname?: string) => string} deps.buildPackagedUiUrl
 * @param {ReturnType<typeof import('./local-server.mjs').createLocalServer>['shouldSkipLocalServer']} deps.shouldSkipLocalServer
 * @param {ReturnType<typeof import('./local-server.mjs').createLocalServer>['spawnLocalServer']} deps.spawnLocalServer
 */
export const createDesktopBoot = ({
  state, sshManager, readDesktopLocalClientToken, readDesktopHostsConfig, probeHostWithTimeout,
  waitForHealth, buildPackagedUiUrl, shouldSkipLocalServer, spawnLocalServer,
}) => {
  const ENV_OVERRIDE_HOST_ID = '__env';

  /**
   * @param {object} input
   * @param {string} [input.envTargetUrl]
   * @param {import('./electron-types.d.ts').HostProbeResult | null} [input.probe]
   * @param {import('./electron-types.d.ts').DesktopHostsConfig} input.config
   * @param {boolean} input.localAvailable
   * @returns {import('./electron-types.d.ts').BootOutcome}
   */
  const computeBootOutcome = ({ envTargetUrl, probe, config, localAvailable }) => {
    const availability = { localAvailable };
    if (envTargetUrl) {
      const status = probe?.status === 'unreachable'
        ? 'unreachable'
        : probe?.status === 'incompatible'
          ? 'incompatible'
          : probe?.status === 'wrong-service'
            ? 'wrong-service'
            : 'ok';
      return { target: 'remote', status, hostId: ENV_OVERRIDE_HOST_ID, url: envTargetUrl, ...availability };
    }

    const defaultId = config.defaultHostId || '';
    if (!defaultId) {
      return { target: null, status: 'not-configured', ...availability };
    }

    if (defaultId === LOCAL_HOST_ID) {
      return localAvailable
        ? { target: 'local', status: 'ok', ...availability }
        : { target: 'local', status: 'unreachable', ...availability };
    }

    const host = config.hosts.find((entry) => entry.id === defaultId);
    if (!host) {
      return { target: 'remote', status: 'missing', hostId: defaultId, ...availability };
    }

    const status = probe?.status === 'unreachable'
      ? 'unreachable'
      : probe?.status === 'incompatible'
        ? 'incompatible'
        : probe?.status === 'wrong-service'
          ? 'wrong-service'
          : 'ok';
    // A relay-capable host is not a recovery case just because its stored
    // direct URL failed the http probe — that URL is often the pairing
    // creator's own loopback (unreachable here, or worse, someone else's
    // service). The relay leg is activated in the renderer's relay restore,
    // which cannot run from a recovery screen: boot to main on the local
    // substrate and let it pick direct-or-relay.
    if (status !== 'ok' && sanitizeHostRelayForStorage(host.relay)) {
      return { target: 'remote', status: 'ok', hostId: host.id, url: host.apiUrl || host.url, ...availability };
    }
    return { target: 'remote', status, hostId: host.id, url: host.apiUrl || host.url, ...availability };
  };

  // A line of text under the splash logo, for a startup step the user waits
  // on (the default remote or SSH instance). The splash is a plain document
  // owned by main, so the text is added from here; the app replaces the page.
  const showSplashStatus = (text) => {
    const mainWindow = state.mainWindow;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!isStartupSplashUrl(mainWindow.webContents.getURL())) return;
    const script = `(() => {
      const show = () => {
      const stack = document.querySelector('.stack');
      if (!stack) return;
      let line = document.getElementById('oc-splash-status');
      if (!line) {
        line = document.createElement('div');
        line.id = 'oc-splash-status';
        line.style.cssText = 'margin-top:16px;font-size:13px;opacity:0.7;max-width:80vw;text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
        stack.appendChild(line);
      }
      line.textContent = ${JSON.stringify(text)};
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show, { once: true });
      else show();
    })();`;
    mainWindow.webContents.executeJavaScript(script).catch(() => { });
  };

  const showSplashConnecting = (hostLabel) => {
    showSplashStatus(menuLabel(normalizeMenuLocale(readPreferredLocale()), 'splash.connectingTo').replace('{host}', hostLabel));
  };

  // A launch that will open on the local server: no server URL from the
  // environment and no remote or SSH default instance. Those keep the splash
  // until resolved, because it reports the connection attempt.
  const isPlainLocalBoot = () => {
    if (normalizeHostUrl(process.env.OHPICHAMBER_SERVER_URL || '')) return false;
    const { defaultHostId } = readDesktopHostsConfig();
    return !defaultHostId || defaultHostId === LOCAL_HOST_ID;
  };

  /**
   * @param {object} [options]
   * @param {(url: string) => void} [options.onPlainLocalBoot]
   */
  const resolveInitialUrl = async ({ onPlainLocalBoot = undefined } = {}) => {
    const hmrApiPort = process.env.OHPICHAMBER_HMR_API_PORT || '3901';
    const hmrUiPort = process.env.OHPICHAMBER_HMR_UI_PORT || '5173';
    const hmrApiUrl = `http://127.0.0.1:${hmrApiPort}`;
    const hmrUiUrl = `http://127.0.0.1:${hmrUiPort}`;
    const usePackagedUi = shouldUsePackagedUi();
    const skipLocalServer = await shouldSkipLocalServer();
    for (const line of describeStartupEnvironmentOverrides({
      skipLocalServer,
      serverUrl: process.env.OHPICHAMBER_SERVER_URL,
    })) {
      log.warn(`[startup] ${line}`);
    }
    const startupProbePlan = resolveStartupUrlProbePlan({
      development: isDev,
      packagedUi: usePackagedUi,
      skipLocalServer,
    });
    if (onPlainLocalBoot && usePackagedUi && !skipLocalServer && isPlainLocalBoot()) {
      onPlainLocalBoot(buildPackagedUiUrl('/index.html'));
    }
    const localUrl = skipLocalServer
      ? null
      : startupProbePlan.probeHmrApi && await waitForHealth(hmrApiUrl, 5_000, 100)
        ? hmrApiUrl
        : await spawnLocalServer();

    const localUiUrl = usePackagedUi
      ? buildPackagedUiUrl('/index.html')
      : startupProbePlan.probeHmrUi && await waitForHealth(hmrUiUrl, 8_000, 100)
        ? hmrUiUrl
        : localUrl;

    if (localUiUrl === hmrUiUrl) {
      // The HMR dev script wipes Vite's dependency cache on every start, so the
      // regenerated dependency chunks get new names under the same `?v=` hash.
      // Vite serves those chunks as immutable and Chromium's disk cache survives
      // app restarts, so a stale chunk set keeps answering 504 "Outdated
      // Optimize Dep" and the splash never clears. Drop the cache before the
      // first navigation so the renderer fetches the current chunk set.
      await session.defaultSession.clearCache();
    }

    state.sidecarUrl = localUrl;
    state.localUiUrl = localUiUrl;
    const localAvailable = Boolean(localUrl);

    const localOrigin = localUrl ? new URL(localUrl).origin : null;
    let initialUrl = localUiUrl;
    let apiBaseUrl = localUrl || '';
    let clientToken = localUrl ? readDesktopLocalClientToken() : '';
    let requestHeaders = {};
    /** @type {import('./electron-types.d.ts').HostProbeResult | null} */
    let remoteProbe = null;

    const envTarget = normalizeHostUrl(process.env.OHPICHAMBER_SERVER_URL || '');
    let config = readDesktopHostsConfig();
    // A default SSH instance is reachable only through its tunnel: open it
    // before the probe, and boot Local when it cannot be opened.
    /** @type {string | null} */
    let sshStartupFallbackHostId = null;
    const defaultSshInstanceId = envTarget
      ? null
      : resolveDefaultSshInstanceId(config.defaultHostId, sshManager.readInstances().instances);
    if (defaultSshInstanceId) {
      const sshHostLabel = config.hosts.find((entry) => entry.id === defaultSshInstanceId)?.label
        || sshManager.readInstances().instances.find((entry) => entry?.id === defaultSshInstanceId)?.nickname
        || defaultSshInstanceId;
      showSplashConnecting(sshHostLabel);
      const connected = await connectDefaultSshInstanceAtStartup({ sshManager, instanceId: defaultSshInstanceId });
      if (connected.ok) {
        config = readDesktopHostsConfig();
      } else if (localAvailable) {
        console.warn(`[startup] default SSH instance did not connect (${connected.reason}); opening Local`);
        sshStartupFallbackHostId = defaultSshInstanceId;
      }
    }
    if (envTarget) {
      apiBaseUrl = envTarget;
      clientToken = '';
      requestHeaders = {};
      initialUrl = usePackagedUi ? localUiUrl : envTarget;
    } else if (config.defaultHostId && config.defaultHostId !== LOCAL_HOST_ID && !sshStartupFallbackHostId) {
      const host = config.hosts.find((entry) => entry.id === config.defaultHostId);
      if (host?.url) {
        apiBaseUrl = host.apiUrl || host.url;
        clientToken = host.clientToken || '';
        requestHeaders = sanitizeRuntimeRequestHeaders(host.requestHeaders || {});
        initialUrl = usePackagedUi ? localUiUrl : host.url;
      }
    }

    const defaultHostRelayCapable = Boolean(
      config.defaultHostId
      && config.defaultHostId !== LOCAL_HOST_ID
      && sanitizeHostRelayForStorage(config.hosts.find((entry) => entry.id === config.defaultHostId)?.relay),
    );
    if (apiBaseUrl && apiBaseUrl !== localUrl) {
      // The probe can take up to twelve seconds against a slow or absent host.
      const remoteLabel = envTarget
        ? null
        : config.hosts.find((entry) => entry.id === config.defaultHostId)?.label;
      let remoteHostName = '';
      try {
        remoteHostName = new URL(apiBaseUrl).host;
      } catch {
        // A malformed stored URL fails the probe below; the label is cosmetic.
      }
      showSplashConnecting(remoteLabel || remoteHostName || apiBaseUrl);
      /** @type {import('./electron-types.d.ts').HostProbeResult} */
      const firstProbe = await probeHostWithTimeout(apiBaseUrl, 2_000, clientToken, requestHeaders);
      /** @type {import('./electron-types.d.ts').HostProbeResult} */
      const probe = firstProbe.status === 'unreachable' && !defaultHostRelayCapable
        ? await probeHostWithTimeout(apiBaseUrl, 10_000, clientToken, requestHeaders)
        : firstProbe;
      remoteProbe = probe;
      // The renderer's relay restore owns transport selection for relay-capable
      // hosts; any failed direct probe falls back to the local substrate.
      if (probe.status !== 'ok' && defaultHostRelayCapable) {
        apiBaseUrl = localUrl || '';
        clientToken = localUrl ? readDesktopLocalClientToken() : '';
        requestHeaders = {};
        initialUrl = localUiUrl;
      } else if (probe.status === 'unreachable') {
        state.unreachableHosts.add(apiBaseUrl);
        apiBaseUrl = localUrl || '';
        clientToken = localUrl ? readDesktopLocalClientToken() : '';
        requestHeaders = {};
        initialUrl = localUiUrl;
      }
    }

    if (!initialUrl && apiBaseUrl && remoteProbe?.status !== 'unreachable') {
      initialUrl = apiBaseUrl;
    }
    if (!initialUrl) {
      throw new Error(
        'OHPICHAMBER_SKIP_LOCAL_SERVER=1 requires bundled UI, a running desktop HMR UI, or a reachable remote instance.',
      );
    }

    /** @type {import('./electron-types.d.ts').BootOutcome} */
    const bootOutcome = sshStartupFallbackHostId
      ? { target: 'local', status: 'ok', localAvailable, sshStartupFallbackHostId }
      : computeBootOutcome({
        envTargetUrl: envTarget || undefined,
        probe: remoteProbe,
        config,
        localAvailable,
      });

    return { initialUrl, localOrigin, localUiUrl, bootOutcome, apiBaseUrl, clientToken, requestHeaders };
  };

  return { computeBootOutcome, resolveInitialUrl };
};
