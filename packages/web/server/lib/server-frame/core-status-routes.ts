import { collectLocalFileDiagnostics } from '../diagnostics/local-files.js';
import type { Application, NextFunction, Request, Response } from '../shared/http-contracts.js';
import { problem, operationFailedProblem } from '../shared/http-problem.js';
import { isString } from '../shared/object-guards.js';
import { parseJsonObject } from '../shared/json-values.js';
import type { ServerStatusRouteDependencies, TunnelAuthControllerContract, UiAuthControllerContract } from './core-route-contracts.js';
import { registerHealthRoute } from './health-route.js';

export const isRequestAuthorized = async (
  req: Request,
  res: Response,
  {
    tunnelAuthController,
    uiAuthController,
  }: {
    tunnelAuthController?: Pick<TunnelAuthControllerContract, 'classifyRequestScope' | 'getTunnelSessionFromRequest'> | null;
    uiAuthController?: Pick<UiAuthControllerContract, 'resolveAuthContext'> | null;
  },
) => {
  const scope = tunnelAuthController?.classifyRequestScope?.(req);
  if (scope === 'tunnel' || scope === 'unknown-public') {
    return Boolean(tunnelAuthController?.getTunnelSessionFromRequest(req));
  }
  if (!uiAuthController?.resolveAuthContext) return false;
  return Boolean(await uiAuthController.resolveAuthContext(req, res, { allowUrlToken: false }));
};

export const registerServerStatusRoutes = (app: Application, dependencies: ServerStatusRouteDependencies) => {
  const {
    express,
    process,
    ohpichamberVersion,
    runtimeName,
    serverStartedAt,
    gracefulShutdown,
    getHealthSnapshot,
    getServerPort = () => null,
    getTunnelUrl = () => null,
    getOmpVersion = null,
    getServerId = async () => null,
    tunnelAuthController = null,
    uiAuthController = null,
  } = dependencies;

  let cachedServerId: string | null = null;
  const resolveServerId = async () => {
    if (cachedServerId) return cachedServerId;
    try {
      const value = await getServerId();
      cachedServerId = isString(value) && value.trim() ? value.trim() : null;
    } catch {
      cachedServerId = null;
    }
    return cachedServerId;
  };


  const compatibility = {
    apiVersion: 1,
    minClientApiVersion: 1,
    capabilities: [
      'api.health.v1',
      'api.runtime-url.v1',
      'api.raw-file.v1',
      'api.notifications.emit.v1',
      'realtime.sse.v1',
      'realtime.websocket.global-events.v1',
      'terminal.websocket.v1',
    ],
  };

  const isDevShutdownAllowed = () => process.env.OHPICHAMBER_DEV_SHUTDOWN === 'true';

  const isSameOriginRequest = (req: Request) => {
    const originHeader = req.get?.('origin');
    const hostHeader = req.get?.('host');
    const rawOrigin = isString(originHeader) ? originHeader : '';
    const rawHost = isString(hostHeader) ? hostHeader : '';
    if (!rawOrigin || !rawHost) {
      return false;
    }
    try {
      const origin = new URL(rawOrigin);
      return origin.host === rawHost;
    } catch {
      return false;
    }
  };

  const resolveProcessGroupId = async (pid: number) => {
    if (!Number.isFinite(pid) || pid <= 0) {
      return null;
    }
    if (process.platform === 'win32') {
      return null;
    }

    try {
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const execFileAsync = promisify(execFile);
      const result = await execFileAsync('ps', ['-o', 'pgid=', '-p', String(pid)]);
      const raw = String(result.stdout || '').trim();
      const pgid = Number.parseInt(raw, 10);
      return Number.isFinite(pgid) && pgid > 0 ? pgid : null;
    } catch {
      return null;
    }
  };

  const parseLoopbackPort = (rawUrl: string) => {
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
    const port = url.port ? Number.parseInt(url.port, 10) : (url.protocol === 'https:' ? 443 : 80);
    if (!Number.isFinite(port) || port <= 0 || port > 65535) {
      return null;
    }
    return port;
  };

  const killListenPort = async (port: number) => {
    if (!Number.isFinite(port) || port <= 0) {
      return;
    }
    if (process.platform === 'win32') {
      return;
    }

    try {
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const execFileAsync = promisify(execFile);
      const result = await execFileAsync('lsof', ['-nP', '-t', `-iTCP:${Math.trunc(port)}`, '-sTCP:LISTEN'], {
        timeout: 2500,
      });
      const pids = String(result.stdout || '')
        .split(/\s+/)
        .map((value) => Number.parseInt(value, 10))
        .filter((pid) => Number.isFinite(pid) && pid > 0 && pid !== process.pid);

      for (const pid of pids) {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          void 0;
        }
      }
      if (pids.length > 0) {
        setTimeout(() => {
          for (const pid of pids) {
            try {
              process.kill(pid, 'SIGKILL');
            } catch {
              void 0;
            }
          }
        }, 1200).unref?.();
      }
    } catch {
      void 0;
    }
  };

  const hasForwardingHeaders = (req: Request) => Object.entries(req.headers ?? {}).some(([name, value]) => {
    if (value === undefined) return false;
    const lower = name.toLowerCase();
    return lower === 'forwarded' || lower === 'x-real-ip' || lower.startsWith('x-forwarded-');
  });

  const isLocalPeer = (req: Request) => {
    const remoteAddress = req.socket?.remoteAddress;
    return Boolean(remoteAddress && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress))
      && !req.headers['x-ohpichamber-relay-connection']
      && !hasForwardingHeaders(req)
      && (!tunnelAuthController?.classifyRequestScope || tunnelAuthController.classifyRequestScope(req) === 'local');
  };

  registerHealthRoute({ app, getHealthSnapshot, resolveServerId, ohpichamberVersion, runtimeName, compatibility, isLocalPeer });

  const requireLocalDiagnostics = (req: Request, res: Response, next: NextFunction) => {
    if (!isLocalPeer(req)) {
      problem(res, 403, 'FORBIDDEN', 'Local diagnostics require a loopback connection');
      return;
    }
    if (uiAuthController?.requireAuth) return uiAuthController.requireAuth(req, res, next);
    next();
  };

  app.get('/api/diagnostics/local-files', requireLocalDiagnostics, async (_req, res) => {
    try {
      const webPort = getServerPort();
      res.json(await collectLocalFileDiagnostics(webPort !== null ? { webPort } : {}));
    } catch (error) {
      console.error('Failed to collect local file diagnostics:', error);
      operationFailedProblem(res, 'Diagnostics unavailable');
    }
  });

  app.get('/api/version', async (_req, res) => {
    const serverId = await resolveServerId();
    interface VersionResponse {
      status: string;
      ohpichamberVersion: string;
      runtime: string;
      startedAt: string;
      compatibility: typeof compatibility;
      serverId?: string;
    }
    const body: VersionResponse = {
      status: 'ok',
      ohpichamberVersion,
      runtime: runtimeName,
      startedAt: serverStartedAt,
      compatibility,
    };
    if (serverId) body.serverId = serverId;
    res.json(body);
  });

  const requireShutdownAuth = async (req: Request, res: Response, next: NextFunction) => {
    if (!uiAuthController?.requireAuth) {
      problem(res, 403, 'FORBIDDEN', 'Shutdown requires authentication');
      return;
    }
    const requestScope = tunnelAuthController?.classifyRequestScope
      ? tunnelAuthController.classifyRequestScope(req)
      : 'local';
    if (
      (requestScope === 'tunnel' || requestScope === 'unknown-public')
      && tunnelAuthController?.requireTunnelSession
    ) {
      return tunnelAuthController.requireTunnelSession(req, res, next);
    }
    return uiAuthController.requireAuth(req, res, next);
  };

  app.post('/api/system/shutdown', async (req, res, next) => {
    try {
      await requireShutdownAuth(req, res, () => {
        res.json({ ok: true });
        gracefulShutdown({ exitProcess: true }).catch((error) => {
          console.error('Shutdown request failed:', error instanceof Error ? error.message : error);
        });
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/system/dev-shutdown', express.json({ limit: '64kb' }), async (req, res, next) => {
    if (!isDevShutdownAllowed()) {
      return problem(res, 403, 'FORBIDDEN', 'Dev shutdown is disabled');
    }
    if (!isSameOriginRequest(req)) {
      return problem(res, 403, 'FORBIDDEN', 'Invalid origin');
    }

    try {
      await requireShutdownAuth(req, res, () => {
        void handleDevShutdownRequest(req, res);
      });
    } catch (error) {
      next(error);
    }
  });

  const handleDevShutdownRequest = async (req: Request, res: Response) => {
    res.json({ ok: true });

    try {
      const body = parseJsonObject(req.body) ?? {};
      const rawPreviewUrls = Array.isArray(body.previewUrls) ? body.previewUrls : [];
      const previewPorts = Array.from(new Set(
        rawPreviewUrls
          .map((value) => (isString(value) ? parseLoopbackPort(value) : null))
          .filter((port): port is number => port !== null),
      ));
      await Promise.all(previewPorts.map((port) => killListenPort(port)));

      const pgid = await resolveProcessGroupId(process.pid);
      const ppid = Number.isFinite(process.ppid) ? process.ppid : null;
      const parentPgid = ppid ? await resolveProcessGroupId(ppid) : null;

      void gracefulShutdown({ exitProcess: false });

      const pgidsToKill = Array.from(new Set([pgid, parentPgid].filter((id): id is number => id !== null)));
      for (const id of pgidsToKill) {
        try {
          process.kill(-id, 'SIGTERM');
        } catch {
          void 0;
        }
      }

      setTimeout(() => {
        for (const id of pgidsToKill) {
          try {
            process.kill(-id, 'SIGKILL');
          } catch {
            void 0;
          }
        }
      }, 1500).unref?.();

      setTimeout(() => {
        try {
          process.exit(0);
        } catch {
          void 0;
        }
      }, 2500).unref?.();
    } catch (error) {
      console.error('Dev shutdown request failed:', error instanceof Error ? error.message : error);
      try {
        process.exit(0);
      } catch {
        void 0;
      }
    }
  };
  app.get('/api/system/info', async (req, res) => {
    const readOmpVersion = (value: string | null | undefined) => (isString(value) && value.trim().length > 0 ? value.trim() : null);
    const resolveOmpVersion = () => {
      try {
        const direct = getOmpVersion?.();
        if (readOmpVersion(direct) !== null) return readOmpVersion(direct);
      } catch { void 0; }
      try {
        const snapshotValue = getHealthSnapshot()?.agentService?.ompVersion;
        if (readOmpVersion(snapshotValue) !== null) return readOmpVersion(snapshotValue);
      } catch { void 0; }
      return null;
    };
    interface SystemInfoResponse {
      ohpichamberVersion: string;
      ompVersion: string | null;
      runtime: string;
      pid: number;
      startedAt: string;
      port?: number | null;
      tunnelUrl?: string | null;
    }
    const info: SystemInfoResponse = {
      ohpichamberVersion,
      ompVersion: resolveOmpVersion(),
      runtime: runtimeName,
      pid: process.pid,
      startedAt: serverStartedAt,
    };
    if (await isRequestAuthorized(req, res, { tunnelAuthController, uiAuthController }).catch(() => false)) {
      info.port = getServerPort();
      info.tunnelUrl = getTunnelUrl();
    }
    res.json(info);
  });

};
