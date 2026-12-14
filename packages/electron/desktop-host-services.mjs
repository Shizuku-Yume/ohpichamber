import { app, net as electronNet } from 'electron';
import dgram from 'node:dgram';
import os from 'node:os';
import { mutateDesktopSettings } from './windows-file-replace.mjs';
import { isDev, readSettingsRoot, settingsFilePath, shouldUsePackagedUi } from './early-startup.mjs';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';
import { buildStoredHostEntry, normalizeHostUrl, sanitizeClientTokenForStorage } from './desktop-hosts-storage.mjs';
import { probeElectronHostWithDeadline } from './electron-host-probe.mjs';

/**
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 */
export const createDesktopHostServices = ({ state }) => {
  const LOCAL_DESKTOP_CLIENT_KIND = 'desktop-local';
  const LOCAL_DESKTOP_CLIENT_DEDUPE_KEY = 'desktop-local';
  // Remote hosts get a regular 'desktop' client (NOT 'desktop-local' — that kind
  // grants whole-server device management and must never be issued to a desktop
  // connecting to someone else's server).
  const REMOTE_DESKTOP_CLIENT_KIND = 'desktop';

  const mutateSettingsRoot = (mutator) => mutateDesktopSettings(settingsFilePath(), mutator);

  // Stable per-install identifier for this desktop, persisted in settings. Used as
  // the client dedupe key on remote hosts so re-authenticating (e.g. after a login
  // session expires) reuses the same "OhPiChamber Desktop" record instead of
  // piling up a new one each time. Different desktops get different ids.
  // Display-only device metadata shown in a server's device list ("macOS",
  // app version). Never used for auth decisions.
  const desktopDeviceMetadata = () => {
    const platformMap = { darwin: 'macos', win32: 'windows', linux: 'linux' };
    const devicePlatform = platformMap[process.platform];
    let appVersion;
    try {
      appVersion = app.getVersion();
    } catch {
      appVersion = undefined;
    }
    return {
      ...(devicePlatform ? { devicePlatform } : {}),
      ...(appVersion ? { appVersion } : {}),
    };
  };

  const getOrCreateDesktopInstallId = async () => {
    const existing = readSettingsRoot().desktopInstallId;
    if (typeof existing === 'string' && existing.trim()) return existing.trim();
    const generated = globalThis.crypto.randomUUID();
    await mutateSettingsRoot((root) => {
      // Race guard: keep an id another writer may have already persisted.
      if (typeof root.desktopInstallId === 'string' && root.desktopInstallId.trim()) return root;
      root.desktopInstallId = generated;
      return root;
    });
    const after = readSettingsRoot().desktopInstallId;
    return typeof after === 'string' && after.trim() ? after.trim() : generated;
  };

  const sameOrigin = (left, right) => {
    if (!left || !right) return false;
    try {
      return new URL(left).origin === new URL(right).origin;
    } catch {
      return false;
    }
  };

  const shouldUseSameOriginDevProxy = (uiUrl, apiBaseUrl) => (
    isDev
    && uiUrl
    && apiBaseUrl
    && !shouldUsePackagedUi()
    && !sameOrigin(uiUrl, apiBaseUrl)
    && isLocalRuntimeUrl(apiBaseUrl)
  );

  const buildRendererRuntimeConfig = (uiUrl, runtimeConfig = {}) => {
    const apiBaseUrl = typeof runtimeConfig.apiBaseUrl === 'string' ? runtimeConfig.apiBaseUrl : (state.apiBaseUrl || '');
    const clientToken = typeof runtimeConfig.clientToken === 'string' ? runtimeConfig.clientToken : (state.clientToken || '');
    const requestHeaders = sanitizeRuntimeRequestHeaders(runtimeConfig.requestHeaders || state.requestHeaders || {});
    // Relay-capable hosts have no injectable HTTP base: the renderer reads this
    // host id, probes the direct leg, and falls back to the E2EE tunnel itself.
    const relayHostId = typeof runtimeConfig.relayHostId === 'string' ? runtimeConfig.relayHostId : '';
    if (shouldUseSameOriginDevProxy(uiUrl, apiBaseUrl)) {
      return { apiBaseUrl: '', clientToken: '', requestHeaders: {}, relayHostId };
    }
    return { apiBaseUrl, clientToken, requestHeaders, relayHostId };
  };

  const readDesktopLocalClientToken = () => {
    return sanitizeClientTokenForStorage(readSettingsRoot().desktopLocalClientToken) || '';
  };

  const isMachineLocalHostname = (hostname) => {
    const clean = String(hostname || '').replace(/^\[|\]$/g, '');
    if (!clean) return false;
    if (clean === 'localhost' || clean === '127.0.0.1' || clean === '::1' || clean === '0.0.0.0' || clean === '::') {
      return true;
    }
    try {
      return Object.values(os.networkInterfaces()).some((entries) =>
        (entries || []).some((entry) => entry?.address === clean));
    } catch {
      return false;
    }
  };

  const isLocalRuntimeUrl = (targetUrl) => {
    const localUrl = state.sidecarUrl || state.localOrigin || '';
    if (!localUrl) return false;
    if (sameOrigin(targetUrl, localUrl)) return true;
    // The embedded server bound to 0.0.0.0 for LAN access is still THIS
    // machine's server when addressed via any of its own interfaces on the same
    // port — the minted client token must carry the desktop-local kind, or the
    // server's client-create gate rejects it (the "Local — Auth required" +
    // unreachable-screen regression).
    try {
      const target = new URL(targetUrl);
      const local = new URL(localUrl);
      const portOf = (url) => url.port || (url.protocol === 'https:' ? '443' : '80');
      return portOf(target) === portOf(local) && isMachineLocalHostname(target.hostname);
    } catch {
      return false;
    }
  };

  const readDesktopHostsConfig = () => {
    const root = readSettingsRoot();
    const hostsRaw = Array.isArray(root.desktopHosts) ? root.desktopHosts : [];
    const hosts = hostsRaw
      .map(buildStoredHostEntry)
      .filter(Boolean);

    return {
      hosts,
      defaultHostId: typeof root.desktopDefaultHostId === 'string' && root.desktopDefaultHostId.trim()
        ? root.desktopDefaultHostId.trim()
        : null,
      initialHostChoiceCompleted: root.desktopInitialHostChoiceCompleted === true,
    };
  };

  const writeDesktopHostsConfig = async (config) => {
    await mutateSettingsRoot((root) => {
      root.desktopHosts = Array.isArray(config?.hosts)
        ? config.hosts
          .map(buildStoredHostEntry)
          .filter(Boolean)
        : [];
      root.desktopDefaultHostId = typeof config?.defaultHostId === 'string' && config.defaultHostId.trim()
        ? config.defaultHostId.trim()
        : null;
      if (typeof config?.initialHostChoiceCompleted === 'boolean') {
        root.desktopInitialHostChoiceCompleted = config.initialHostChoiceCompleted;
      }
      if (Object.prototype.hasOwnProperty.call(config || {}, 'localClientToken')) {
        const localClientToken = sanitizeClientTokenForStorage(config.localClientToken);
        if (localClientToken) {
          root.desktopLocalClientToken = localClientToken;
        } else {
          delete root.desktopLocalClientToken;
        }
      }
    });
  };

  const buildHealthUrl = (url) => {
    try {
      const parsed = new URL(url);
      parsed.pathname = `${parsed.pathname.replace(/\/$/, '') || ''}/health`;
      return parsed.toString();
    } catch {
      return null;
    }
  };

  /**
   * @param {string} url
   * @param {number} timeoutMs
   * @param {string} [clientToken]
   * @param {Record<string, string>} [requestHeaders]
   * @param {string} [expectedServerId]
   * @returns {Promise<import('./electron-types.d.ts').HostProbeResult>}
   */
  const probeHostWithTimeout = async (url, timeoutMs, clientToken = '', requestHeaders = {}, expectedServerId = '') => {
    return probeElectronHostWithDeadline({
      url,
      timeoutMs,
      clientToken,
      requestHeaders,
      expectedServerId,
      chromiumFetch: (requestUrl, options) => electronNet.fetch(requestUrl, options),
      isReady: () => app.isReady(),
    });
  };

  const resolveStoredClientTokenForUrl = (targetUrl, config = readDesktopHostsConfig()) => {
    const normalizedTarget = normalizeHostUrl(targetUrl);
    if (!normalizedTarget) return '';
    if (isLocalRuntimeUrl(normalizedTarget)) {
      return readDesktopLocalClientToken();
    }
    for (const host of config.hosts || []) {
      const hostUrl = normalizeHostUrl(host?.url || '');
      const apiUrl = normalizeHostUrl(host?.apiUrl || host?.url || '');
      if (normalizedTarget === hostUrl || normalizedTarget === apiUrl) {
        return sanitizeClientTokenForStorage(host?.clientToken);
      }
    }
    return '';
  };

  const waitForHealth = async (url, timeoutMs = 20_000, initialPollMs = 250, maxPollMs = 2000) => {
    const deadline = Date.now() + timeoutMs;
    let pollMs = initialPollMs;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(buildHealthUrl(url) || url, { signal: AbortSignal.timeout(Math.min(pollMs * 4, 1500)) });
        if (response.ok) {
          return true;
        }
      } catch {
        void 0;
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      pollMs = Math.min(pollMs * 2, maxPollMs);
    }
    return false;
  };

  const pickUnusedPort = async (host = '127.0.0.1') => {
    const net = await import('node:net');
    return await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.listen(0, host, () => {
        const address = server.address();
        const port = typeof address === 'object' && address ? address.port : 0;
        server.close(() => resolve(port));
      });
      server.on('error', reject);
    });
  };

  const isPortFree = async (port, host = '127.0.0.1') => {
    if (!Number.isFinite(port) || port <= 0) return false;
    const net = await import('node:net');
    return await new Promise((resolve) => {
      const test = net.createServer();
      const done = (value) => {
        try { test.close(); } catch { void 0; }
        resolve(value);
      };
      test.once('error', () => done(false));
      test.listen(port, host, () => done(true));
    });
  };

  // Return the LAN IPv4 of the interface that routes to the public internet.
  // UDP "connect" is a kernel-side route lookup — no packet actually goes out —
  // and it picks the same interface as a real outbound connection, which is what
  // a phone on the same Wi-Fi needs to reach us. Falls back to scanning
  // os.networkInterfaces() if the socket trick fails (e.g. no default route).
  const detectLanIPv4Address = async () => {
    const ip = await new Promise((resolve) => {
      const socket = dgram.createSocket('udp4');
      const finish = (value) => {
        try { socket.close(); } catch { void 0; }
        resolve(value);
      };
      socket.once('error', () => finish(null));
      try {
        socket.connect(80, '8.8.8.8', () => {
          try {
            const addr = socket.address();
            finish(addr && typeof addr.address === 'string' ? addr.address : null);
          } catch {
            finish(null);
          }
        });
      } catch {
        finish(null);
      }
    });
    if (ip && ip !== '0.0.0.0' && !ip.startsWith('127.')) return ip;

    for (const entries of Object.values(os.networkInterfaces() || {})) {
      for (const entry of entries || []) {
        if (entry.family === 'IPv4' && !entry.internal && entry.address) {
          return entry.address;
        }
      }
    }
    return null;
  };

  const buildLocalUrl = (port) => `http://127.0.0.1:${port}`;

  const extractCookieHeader = (response) => {
    const getSetCookie = typeof response.headers?.getSetCookie === 'function'
      ? response.headers.getSetCookie.bind(response.headers)
      : null;
    const cookies = getSetCookie ? getSetCookie() : [];
    const rawCookies = cookies.length > 0
      ? cookies
      : String(response.headers?.get?.('set-cookie') || '').split(/,(?=\s*[^;,=]+=[^;,]+)/);
    return rawCookies
      .map((cookie) => String(cookie || '').split(';')[0].trim())
      .filter(Boolean)
      .join('; ');
  };

  const loginRemoteAndIssueClientToken = async ({ url, password, trustDevice, requestHeaders }) => {
    const baseUrl = normalizeHostUrl(String(url || ''));
    const candidatePassword = typeof password === 'string' ? password : '';
    const safeRequestHeaders = sanitizeRuntimeRequestHeaders(requestHeaders || {});
    if (!baseUrl) throw new Error('Invalid URL');
    if (!candidatePassword) throw new Error('Password is required');

    // Stable client identity so re-login reuses the same device record. Local
    // uses the fixed desktop-local identity; remote uses this install's id with a
    // regular 'desktop' kind.
    const clientIdentity = isLocalRuntimeUrl(baseUrl)
      ? { clientKind: LOCAL_DESKTOP_CLIENT_KIND, dedupeKey: LOCAL_DESKTOP_CLIENT_DEDUPE_KEY, ...desktopDeviceMetadata() }
      : { clientKind: REMOTE_DESKTOP_CLIENT_KIND, dedupeKey: `desktop:${await getOrCreateDesktopInstallId()}`, ...desktopDeviceMetadata() };

    // Keep a sub-path prefix (https://host/ohpichamber); new URL('/auth/session', base) would drop it.
    const loginUrl = new URL(baseUrl);
    loginUrl.pathname = `${loginUrl.pathname.replace(/\/+$/, '')}/auth/session`;
    loginUrl.search = '';
    const loginResponse = await fetch(loginUrl.toString(), {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        ...safeRequestHeaders,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        password: candidatePassword,
        trustDevice: trustDevice === true,
        issueClientToken: true,
        clientLabel: 'OhPiChamber Desktop',
        ...clientIdentity,
      }),
    });
    if (!loginResponse.ok) {
      return { ok: false, status: loginResponse.status };
    }

    const loginPayload = await loginResponse.json().catch(() => null);
    if (typeof loginPayload?.clientToken === 'string' && loginPayload.clientToken.trim()) {
      return { ok: true, token: loginPayload.clientToken.trim() };
    }

    const cookie = extractCookieHeader(loginResponse);
    if (!cookie) {
      return { ok: false, status: 401 };
    }

    const tokenResponse = await fetch(new URL('/api/client-auth/clients', `${baseUrl}/`).toString(), {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        ...safeRequestHeaders,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Cookie: cookie,
      },
      body: JSON.stringify({
        label: 'OhPiChamber Desktop',
        ...clientIdentity,
      }),
    });
    if (!tokenResponse.ok) {
      return { ok: false, status: tokenResponse.status };
    }
    const tokenPayload = await tokenResponse.json().catch(() => null);
    const token = typeof tokenPayload?.token === 'string' ? tokenPayload.token.trim() : '';
    return token ? { ok: true, token } : { ok: false, status: 500 };
  };

  return {
    mutateSettingsRoot, getOrCreateDesktopInstallId, sameOrigin, buildRendererRuntimeConfig,
    readDesktopLocalClientToken, isLocalRuntimeUrl, readDesktopHostsConfig, writeDesktopHostsConfig,
    probeHostWithTimeout, resolveStoredClientTokenForUrl, waitForHealth, pickUnusedPort, isPortFree,
    detectLanIPv4Address, buildLocalUrl, loginRemoteAndIssueClientToken,
  };
};
