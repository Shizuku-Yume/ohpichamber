import { z } from 'zod';
import { hasLegacyOpenCodeData } from '../host/legacy-data.js';
import type { Application, Request, RequestHandler } from '../shared/http-contracts.js';
import { problem, operationFailedProblem, reasonProblem } from '../shared/http-problem.js';
import { isString } from '../shared/object-guards.js';
import { isRouteGatedApiRequest } from './api-auth-gate.js';
import { registerClientAuthRoutes } from './core-client-routes.js';
import { errorDetailsSchema, type AuthAndAccessRouteDependencies, type CommonRequestMiddlewareDependencies } from './core-route-contracts.js';

export type {
  AuthAndAccessRouteDependencies,
  CandidateEntry,
  CommonRequestMiddlewareDependencies,
  HealthSnapshot,
  RequestScope,
  ServerStatusRouteDependencies,
  TunnelAuthControllerContract,
  UiAuthControllerContract,
} from './core-route-contracts.js';
export { isRequestAuthorized, registerServerStatusRoutes } from './core-status-routes.js';

const probeUrlBodySchema = z.object({
  url: z.string(),
});

const formatErrorDetail = (parsed: { message?: string | undefined; statusCode?: number | undefined } | undefined, fallback: string) =>
  parsed?.message || fallback;

const parseLoopbackUrl = (rawUrl: string) => {
  if (!isString(rawUrl)) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }

  const host = url.hostname;
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '0.0.0.0') {
    return null;
  }

  return url;
};

export const registerAuthAndAccessRoutes = (app: Application, dependencies: AuthAndAccessRouteDependencies) => {
  const {
    express,
    tunnelAuthController,
    uiAuthController,
    readSettingsFromDiskMigrated,
    normalizeTunnelSessionTtlMs,
    getLegacyDataPresence = hasLegacyOpenCodeData,
  } = dependencies;
  const selfAuthenticatedApiPaths = new Set(['/api/git/repository-credential']);
  const isMcpOauthCallback = (req: Request) => req.method === 'GET' && /^\/mcp\/oauth\/[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?\/callback$/.test(req.path || '');
  const isFilePreviewRead = (req: Request) => req.method === 'GET' && /^\/fs\/preview\/[^/]+\/./.test(req.path || '');
  const requireApiAuth: RequestHandler = async (req, res, next) => {
    const pathname = (req.originalUrl || '').split('?', 1).join('');
    if (selfAuthenticatedApiPaths.has(pathname))
      return next();
    if (isMcpOauthCallback(req) || isFilePreviewRead(req)) {
      return next();
    }
    const requestScope = tunnelAuthController.classifyRequestScope?.(req);
    if (requestScope === 'tunnel' || requestScope === 'unknown-public') {
      return tunnelAuthController.requireTunnelSession?.(req, res, next);
    }
    return uiAuthController.requireAuth?.(req, res, next);
  };
  app.get("/auth/session", async (req, res) => {
    const requestScope = tunnelAuthController.classifyRequestScope?.(req);
    if (requestScope === "tunnel" || requestScope === "unknown-public") {
      const tunnelSession = tunnelAuthController.getTunnelSessionFromRequest(req);
      if (tunnelSession) {
        return res.json({ authenticated: true, scope: "tunnel" });
      }
      tunnelAuthController.clearTunnelSessionCookie(req, res);
      return res.status(401).json({ authenticated: false, locked: true, tunnelLocked: true, reason: "tunnel_locked" });
    }
    try {
      await uiAuthController.handleSessionStatus(req, res);
    } catch (error) {
      console.error('Failed to load the session status:', error);
      operationFailedProblem(res, 'The session status could not be loaded');
    }
  });
  app.post("/auth/session", (req, res) => {
    const requestScope = tunnelAuthController.classifyRequestScope?.(req);
    if (requestScope === "tunnel" || requestScope === "unknown-public") {
      return reasonProblem(res, 403, "Password login is disabled for tunnel scope", 'tunnel_locked');
    }
    return uiAuthController.handleSessionCreate(req, res);
  });
  app.post("/auth/url-token", async (req, res, next) => {
    try {
      await uiAuthController.handleUrlAuthToken(req, res);
    } catch (error) {
      next(error);
    }
  });
  app.get("/auth/passkey/status", (req, res) => {
    const requestScope = tunnelAuthController.classifyRequestScope?.(req);
    if (requestScope === "tunnel" || requestScope === "unknown-public") {
      return res.json({ enabled: false, hasPasskeys: false, passkeyCount: 0, rpID: null, tunnelLocked: true, reason: "tunnel_locked" });
    }
    return uiAuthController.handlePasskeyStatus(req, res);
  });
  app.post("/auth/passkey/authenticate/options", (req, res) => {
    const requestScope = tunnelAuthController.classifyRequestScope?.(req);
    if (requestScope === "tunnel" || requestScope === "unknown-public") {
      return reasonProblem(res, 403, "Passkey login is disabled for tunnel scope", 'tunnel_locked');
    }
    return uiAuthController.handlePasskeyAuthenticationOptions(req, res);
  });
  app.post("/auth/passkey/authenticate/verify", (req, res) => {
    const requestScope = tunnelAuthController.classifyRequestScope?.(req);
    if (requestScope === "tunnel" || requestScope === "unknown-public") {
      return reasonProblem(res, 403, "Passkey login is disabled for tunnel scope", 'tunnel_locked');
    }
    return uiAuthController.handlePasskeyAuthenticationVerify(req, res);
  });
  app.post("/auth/passkey/register/options", async (req, res, next) => {
    const requestScope = tunnelAuthController.classifyRequestScope?.(req);
    if (requestScope === "tunnel" || requestScope === "unknown-public") {
      return reasonProblem(res, 403, "Passkey setup is disabled for tunnel scope", 'tunnel_locked');
    }
    try {
      await uiAuthController.requireSessionAuth?.(req, res, async () => {
        await uiAuthController.handlePasskeyRegistrationOptions(req, res);
      });
    } catch (error) {
      next(error);
    }
  });
  app.post("/auth/passkey/register/verify", async (req, res, next) => {
    const requestScope = tunnelAuthController.classifyRequestScope?.(req);
    if (requestScope === "tunnel" || requestScope === "unknown-public") {
      return reasonProblem(res, 403, "Passkey setup is disabled for tunnel scope", 'tunnel_locked');
    }
    try {
      await uiAuthController.requireSessionAuth?.(req, res, async () => {
        await uiAuthController.handlePasskeyRegistrationVerify(req, res);
      });
    } catch (error) {
      next(error);
    }
  });
  app.get("/api/passkeys", async (req, res, next) => {
    const requestScope = tunnelAuthController.classifyRequestScope?.(req);
    if (requestScope === "tunnel" || requestScope === "unknown-public") {
      return reasonProblem(res, 403, "Passkey management is disabled for tunnel scope", 'tunnel_locked');
    }
    try {
      await uiAuthController.requireSessionAuth?.(req, res, async () => {
        await uiAuthController.handlePasskeyList(req, res);
      });
    } catch (error) {
      next(error);
    }
  });
  app.delete("/api/passkeys/:id", async (req, res, next) => {
    const requestScope = tunnelAuthController.classifyRequestScope?.(req);
    if (requestScope === "tunnel" || requestScope === "unknown-public") {
      return reasonProblem(res, 403, "Passkey management is disabled for tunnel scope", 'tunnel_locked');
    }
    try {
      await uiAuthController.requireSessionAuth?.(req, res, async () => {
        await uiAuthController.handlePasskeyRevoke(req, res);
      });
    } catch (error) {
      next(error);
    }
  });
  app.patch("/api/passkeys/:id", express.json({ limit: "8kb" }), async (req, res, next) => {
    const requestScope = tunnelAuthController.classifyRequestScope?.(req);
    if (requestScope === "tunnel" || requestScope === "unknown-public") {
      return reasonProblem(res, 403, "Passkey management is disabled for tunnel scope", 'tunnel_locked');
    }
    try {
      await uiAuthController.requireSessionAuth?.(req, res, async () => {
        if (!uiAuthController.handlePasskeyRename) {
          throw new TypeError("uiAuthController.handlePasskeyRename is not a function");
        }
        await uiAuthController.handlePasskeyRename(req, res);
      });
    } catch (error) {
      next(error);
    }
  });
  app.post("/api/auth/reset", async (req, res, next) => {
    const requestScope = tunnelAuthController.classifyRequestScope?.(req);
    if (requestScope === "tunnel" || requestScope === "unknown-public") {
      return reasonProblem(res, 403, "Global sign-out is disabled for tunnel scope", 'tunnel_locked');
    }
    try {
      await uiAuthController.requireSessionAuth?.(req, res, async () => {
        await uiAuthController.handleResetAuth(req, res);
      });
    } catch (error) {
      next(error);
    }
  });

  registerClientAuthRoutes(app, dependencies);

  app.get("/connect", async (req, res) => {
    try {
      const token = isString(req.query?.t) ? req.query.t : "";
      const settings = await readSettingsFromDiskMigrated();
      const tunnelSessionTtlMs = normalizeTunnelSessionTtlMs(settings?.tunnelSessionTtlMs);
      const exchange = tunnelAuthController.exchangeBootstrapToken({
        req,
        res,
        token,
        sessionTtlMs: tunnelSessionTtlMs
      });
      res.setHeader("Cache-Control", "no-store");
      if (!exchange.ok) {
        if (exchange.reason === "rate-limited") {
          res.setHeader("Retry-After", String(exchange.retryAfter || 60));
          return res.status(429).type("text/plain").send("Too many attempts. Please try again later.");
        }
        return res.status(401).type("text/plain").send("Connection link is invalid or expired.");
      }
      return res.redirect(302, "/");
    } catch {
      return res.status(500).type("text/plain").send("Failed to process connect request.");
    }
  });
  app.post("/api/system/probe-url", express.json({ limit: "16kb" }), async (req, res, next) => {
    try {
      await requireApiAuth(req, res, async () => {
        const parsedBody = probeUrlBodySchema.safeParse(req.body);
        const url = parsedBody.success ? parseLoopbackUrl(parsedBody.data.url) : null;
        if (!url) {
          return problem(res, 400, 'INVALID_REQUEST', 'Invalid loopback URL');
        }
        try {
          const response = await fetch(url.toString(), {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(1500),
          });
          return res.json({ ok: response.status >= 200 && response.status < 600, status: response.status });
        } catch (error) {
          const message = formatErrorDetail(errorDetailsSchema.safeParse(error).data, error instanceof Error ? error.message : 'Probe failed');
          return res.json({ ok: false, error: message });
        }
      });
    } catch (error) {
      next(error);
    }
  });
  app.get('/api/host/legacy-data', async (req, res, next) => {
    try {
      await requireApiAuth(req, res, async () => {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ present: Boolean(await getLegacyDataPresence()) });
      });
    } catch (error) {
      next(error);
    }
  });

  app.use("/api", async (req, res, next) => {
    if (isRouteGatedApiRequest(req)) return next();
    try {
      await requireApiAuth(req, res, next);
    } catch (err) {
      next(err);
    }
  });
  return { requireApiAuth };
};

export const registerCommonRequestMiddleware = (app: Application, dependencies: CommonRequestMiddlewareDependencies) => {
  const { express, verboseRequestLogs = false, skipBodyParsing = () => false } = dependencies;

  app.use((req, res, next) => {
    if (skipBodyParsing(req)) {
      next();
    } else if (req.path === '/api/config/themes' || req.path.startsWith('/api/config/themes/')) {
      express.json({ limit: '1mb' })(req, res, next);
    } else if (req.path.startsWith('/api/behavior')) {
      const contentLength = parseInt(req.headers['content-length'] || '0', 10);
      if (contentLength > 1024 * 1024) {
        return problem(res, 413, 'PAYLOAD_TOO_LARGE', 'Content exceeds maximum size of 1048576 bytes');
      }
      express.json({ limit: '1mb' })(req, res, next);
    } else if (req.path.startsWith('/api/source-control')) {
      express.json({ limit: '256kb' })(req, res, next);
    } else if (req.path === '/api/tts/speak' || req.path === '/api/tts/voices') {
      express.json({ limit: '16kb' })(req, res, next);
    } else if (
      req.path.startsWith('/api/config/agents') ||
      req.path.startsWith('/api/config/settings') ||
      req.path.startsWith('/api/projects') ||
      req.path.startsWith('/api/fs') ||
      req.path.startsWith('/api/git') ||
      req.path.startsWith('/api/magic-prompts') ||
      req.path.startsWith('/api/prompts') ||
      req.path.startsWith('/api/terminal') ||
      req.path.startsWith('/api/opencode') ||
      req.path === '/api/ohpichamber/directory' ||
      req.path.startsWith('/api/push') ||
      req.path.startsWith('/api/notifications') ||
      req.path.startsWith('/api/message-queue') ||
      req.path.startsWith('/api/provider') ||
      req.path.startsWith('/api/session-folders') ||
      req.path.startsWith('/api/walkthrough') ||
      req.path.startsWith('/api/text') ||
      req.path.startsWith('/api/voice') ||
      req.path.startsWith('/api/environment') ||
      req.path.startsWith('/api/tts') ||
      req.path.startsWith('/api/ohpichamber/tunnel')
    ) {
      express.json({ limit: '50mb' })(req, res, next);
    } else if (req.path.startsWith('/api')) {
      next();
    } else {
      express.json({ limit: '50mb' })(req, res, next);
    }
  });

  const urlencoded = express.urlencoded({ extended: true, limit: '50mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/agent/v1' || req.path.startsWith('/api/agent/v1/') || skipBodyParsing(req)) {
      next();
      return;
    }
    urlencoded(req, res, next);
  });

  app.use((req, _res, next) => {
    if (verboseRequestLogs) {
      console.log(`${new Date().toISOString()} - ${req.method} ${req.path}`);
    }
    next();
  });
};
