import type { AuthContext } from '../ui-auth/ui-auth.js';
import { getBearerTokenFromRequest } from '../ui-auth/ui-auth.js';
import { candidateUrlType, isLocalOnlyCandidateSet, isLoopbackCandidateUrl, normalizeCandidateUrl } from '../client-auth/pairing-candidates.js';
import type { Application, NextFunction, Request, Response } from '../shared/http-contracts.js';
import { problem } from '../shared/http-problem.js';
import { isBoolean, isRecord, isString } from '../shared/object-guards.js';
import { parseJsonObject } from '../shared/json-values.js';
import type { JsonValue } from '../shared/json-values.js';
import { errorDetailsSchema, type AuthAndAccessRouteDependencies, type CandidateEntry } from './core-route-contracts.js';

export const registerClientAuthRoutes = (app: Application, dependencies: AuthAndAccessRouteDependencies) => {
  const {
    express,
    uiAuthController,
    remoteClientAuthRuntime,
    clientPairingRuntime,
    getRelayPairingCandidate = async () => null,
    reconcileRelay = async () => { },
    removeClientPushDevices = async () => { },
    getPairingTransports = () => ({ local: null, lan: null, relayAvailable: true }),
    getDirectCandidateUrls = () => [],
    getServerId = async () => null,
    getServerLabel = () => 'OhPiChamber'
  } = dependencies;
  const PAIRING_REDEEM_RATE_LIMIT_WINDOW_MS = 300000;
  const PAIRING_REDEEM_RATE_LIMIT_MAX_ATTEMPTS = 10;
  const pairingRedeemAttempts = new Map<string, { count: number; firstAttemptAt: number }>();
  const runWithUiAuth = async (
    req: Request,
    res: Response,
    next: NextFunction,
    handler: () => Promise<void> | void,
    options: { sessionOnly?: boolean } = {},
  ) => {
    try {
      const requireAuth = options.sessionOnly === true && uiAuthController.requireSessionAuth
        ? uiAuthController.requireSessionAuth
        : uiAuthController.requireAuth;
      if (!requireAuth) {
        await handler();
        return;
      }
      await requireAuth(req, res, async () => {
        await handler();
      });
    } catch (error) {
      next(error);
    }
  };
  const runWithClientManagementAuth = async (
    req: Request,
    res: Response,
    next: NextFunction,
    handler: (context: AuthContext) => Promise<void | Response> | void | Response,
  ) => {
    try {
      if (uiAuthController.resolveAuthContext) {
        const context = await uiAuthController.resolveAuthContext(req, res, {
          allowClientAuth: true,
          allowUrlToken: false,
        });
        if (context?.type === 'session' || context?.type === 'client') {
          await handler(context);
          return;
        }
      }
      await runWithUiAuth(req, res, next, async () => {
        await handler({ type: 'session', token: null });
      }, { sessionOnly: true });
    } catch (error) {
      next(error);
    }
  };
  const runWithClientCreateAuth = async (
    req: Request,
    res: Response,
    next: NextFunction,
    handler: (context: AuthContext) => Promise<void | Response> | void | Response,
  ) => {
    try {
      if (uiAuthController.resolveAuthContext) {
        const context = await uiAuthController.resolveAuthContext(req, res, {
          allowClientAuth: true,
          allowUrlToken: false,
        });
        if (context?.type === "session") {
          await handler(context);
          return;
        }
        if (context?.type === "client") {
          const client = await clientRecordFromAuthContext(context);
          if (client?.clientKind === "desktop-local") {
            await handler({ ...context, client });
            return;
          }
          return problem(res, 403, 'FORBIDDEN', "Client tokens cannot create remote clients");
        }
      }
      await runWithUiAuth(req, res, next, async () => {
        await handler({ type: 'session', token: null });
      }, { sessionOnly: true });
    } catch (error) {
      next(error);
    }
  };
  const clientIdFromAuthContext = (context: AuthContext) => {
    const raw = context?.client?.id || context?.clientId;
    return raw && raw.length > 0 ? raw : null;
  };
  const clientRecordFromAuthContext = async (context: AuthContext) => {
    if (context?.client) {
      return context.client;
    }
    const clientId = clientIdFromAuthContext(context);
    if (!clientId)
      return null;
    const clients = await remoteClientAuthRuntime.listClients();
    return clients.find((client) => client.id === clientId) || null;
  };
  const requestOrigin = (req: Request) => {
    const forwardedProto = isString(req.headers?.['x-forwarded-proto']) ? req.headers['x-forwarded-proto'].split(',')[0]?.trim() : '';
    const protocol = forwardedProto || (req.socket && 'encrypted' in req.socket && req.socket.encrypted ? 'https' : 'http');
    const host = isString(req.headers?.host) ? req.headers.host.trim() : '';
    if (!host)
      return null;
    return `${protocol}://${host}`;
  };
  const requestIp = (req: Request) => req.socket?.remoteAddress || 'unknown';
  const pairingIdFromRequest = (req: Request) => {
    const pairingId = isRecord(req.body) ? req.body.pairingId : undefined;
    const raw = isString(pairingId) ? pairingId.trim() : '';
    return raw || 'missing';
  };
  const checkPairingRedeemRateLimit = (req: Request) => {
    const now = Date.now();
    const key = `${requestIp(req)}:${pairingIdFromRequest(req)}`;
    for (const [entryKey, entry] of pairingRedeemAttempts.entries()) {
      if (!entry || now - entry.firstAttemptAt >= PAIRING_REDEEM_RATE_LIMIT_WINDOW_MS) {
        pairingRedeemAttempts.delete(entryKey);
      }
    }
    const entry = pairingRedeemAttempts.get(key);
    if (!entry) {
      pairingRedeemAttempts.set(key, { count: 1, firstAttemptAt: now });
      return { allowed: true, remaining: PAIRING_REDEEM_RATE_LIMIT_MAX_ATTEMPTS - 1, reset: Math.ceil((now + PAIRING_REDEEM_RATE_LIMIT_WINDOW_MS) / 1000) };
    }
    const reset = Math.ceil((entry.firstAttemptAt + PAIRING_REDEEM_RATE_LIMIT_WINDOW_MS) / 1000);
    if (entry.count >= PAIRING_REDEEM_RATE_LIMIT_MAX_ATTEMPTS) {
      return {
        allowed: false,
        remaining: 0,
        reset,
        retryAfter: Math.max(1, Math.ceil((entry.firstAttemptAt + PAIRING_REDEEM_RATE_LIMIT_WINDOW_MS - now) / 1000))
      };
    }
    entry.count += 1;
    return { allowed: true, remaining: PAIRING_REDEEM_RATE_LIMIT_MAX_ATTEMPTS - entry.count, reset };
  };
  const clearPairingRedeemRateLimit = (req: Request) => {
    pairingRedeemAttempts.delete(`${requestIp(req)}:${pairingIdFromRequest(req)}`);
  };
  const pairingServerCandidates = async (
    req: Request,
    { preferredServerUrl, includeRelay, includeDirect = true }: { preferredServerUrl?: JsonValue | undefined; includeRelay?: boolean | undefined; includeDirect?: boolean } = {},
  ) => {
    const candidates: CandidateEntry[] = [];
    if (includeDirect) {
      const preferred = normalizeCandidateUrl(preferredServerUrl);
      const origin = normalizeCandidateUrl(requestOrigin(req));
      const direct = preferred || origin;
      if (direct) {
        candidates.push({ type: candidateUrlType(direct), url: direct, priority: 10 });
      }
      if (origin && direct && origin !== direct && !isLoopbackCandidateUrl(origin)) {
        candidates.push({ type: candidateUrlType(origin), url: origin, priority: 20 });
      }
    }
    if (includeRelay !== false) {
      try {
        const relayCandidate = await getRelayPairingCandidate({ ensureEnabled: includeRelay === true });
        if (relayCandidate)
          candidates.push(relayCandidate);
      } catch { void 0; }
    }
    return candidates;
  };
  const sendPairingRedeemError = (res: Response, statusCode: number) => {
    problem(res, statusCode, statusCode === 429 ? 'OPERATION_FAILED' : 'INVALID_REQUEST', 'Invalid or expired pairing session');
  };

  app.get("/api/client-auth/clients", async (req, res, next) => {
    await runWithClientManagementAuth(req, res, next, async (authContext) => {
      if (authContext.type === "client") {
        const client = await clientRecordFromAuthContext(authContext);
        if (client?.clientKind !== "desktop-local") {
          return res.json({ clients: client ? [client] : [] });
        }
      }
      const clients = await remoteClientAuthRuntime.listClients();
      res.json({ clients });
    });
  });
  app.post("/api/client-auth/clients", express.json({ limit: "64kb" }), async (req, res, next) => {
    await runWithClientCreateAuth(req, res, next, async () => {
      const body = parseJsonObject(req.body) ?? {};
      const result = await remoteClientAuthRuntime.createClient({
        label: body.label,
        clientKind: body.clientKind,
        dedupeKey: body.dedupeKey,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json(result);
    });
  });
  app.delete('/api/client-auth/clients/:id', async (req, res, next) => {
    await runWithClientManagementAuth(req, res, next, async (authContext) => {
      const targetClientId = req.params?.id ?? '';
      if (authContext.type === 'client') {
        const actingClient = await clientRecordFromAuthContext(authContext);
        if (actingClient?.clientKind !== 'desktop-local') {
          const clientId = clientIdFromAuthContext(authContext);
          if (!clientId || clientId !== targetClientId) {
            return problem(res, 403, 'FORBIDDEN', 'Client tokens can only revoke themselves');
          }
        }
      }
      const result = await remoteClientAuthRuntime.revokeClient(targetClientId);
      if (!result.revoked) {
        return problem(res, 404, 'NOT_FOUND', 'Client not found');
      }
      await removeClientPushDevices([targetClientId]).catch((error) => {
        console.warn('Failed to remove push registrations of a revoked client:', error instanceof Error ? error.message : error);
      });
      reconcileRelay();
      res.json(result);
    });
  });
  app.delete("/api/client-auth/clients", async (req, res, next) => {
    await runWithClientManagementAuth(req, res, next, async (authContext) => {
      if (authContext.type === "client") {
        const actingClient = await clientRecordFromAuthContext(authContext);
        if (actingClient?.clientKind !== "desktop-local") {
          return problem(res, 403, 'FORBIDDEN', "Client tokens cannot purge revoked devices");
        }
      }
      const clients = await remoteClientAuthRuntime.listClients();
      await removeClientPushDevices(clients.filter((client) => client.revokedAt).map((client) => client.id));
      const result = await remoteClientAuthRuntime.purgeRevokedClients();
      reconcileRelay();
      res.json(result);
    });
  });
  app.post("/api/client-auth/pairing/sessions", express.json({ limit: "64kb" }), async (req, res, next) => {
    await runWithClientCreateAuth(req, res, next, async (authContext) => {
      const body = parseJsonObject(req.body) ?? {};
      const candidates = await pairingServerCandidates(req, {
        preferredServerUrl: body.serverUrl,
        includeRelay: isBoolean(body.includeRelay) ? body.includeRelay : undefined,
        includeDirect: body.includeDirect !== false,
      });
      const usesRelay = candidates.some((candidate) => candidate.type === 'relay');
      const result = await clientPairingRuntime.createPairingSession({
        label: body.label,
        allowedClientKinds: body.allowedClientKinds,
        createdByClientId: clientIdFromAuthContext(authContext),
        usesRelay,
        localOnly: isLocalOnlyCandidateSet(candidates),
      });
      reconcileRelay();
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json({
        ...result,
        server: { label: getServerLabel(), candidates },
      });
    });
  });
  app.get('/api/client-auth/connection/candidates', async (req, res, next) => {
    await runWithClientManagementAuth(req, res, next, async (authContext) => {
      const candidates: CandidateEntry[] = [];
      const directUrls = (() => {
        try {
          const urls = getDirectCandidateUrls(req);
          return Array.isArray(urls) ? urls : [];
        } catch {
          return [];
        }
      })();
      for (const url of directUrls) {
        const normalized = normalizeCandidateUrl(url);
        if (normalized)
          candidates.push({ type: "lan", url: normalized, priority: 10 });
      }
      const bearerToken = getBearerTokenFromRequest(req);
      const bearerClient = bearerToken ? await remoteClientAuthRuntime.authenticateBearerToken(bearerToken, req) : null;
      const actingClient = bearerClient?.client ?? (authContext.type === "client" ? await clientRecordFromAuthContext(authContext) : null);
      if (actingClient?.localOnly !== true) {
        try {
          const relayCandidate = await getRelayPairingCandidate({ ensureEnabled: false });
          if (relayCandidate)
            candidates.push(relayCandidate);
        } catch { void 0; }
      }
      let serverId = null;
      try {
        const value = await getServerId();
        serverId = value && value.trim() ? value.trim() : null;
      } catch {
        serverId = null;
      }
      res.setHeader("Cache-Control", "no-store");
      interface ConnectionCandidatesResponse {
        label: string;
        serverId?: string;
        candidates: CandidateEntry[];
      }
      const responsePayload: ConnectionCandidatesResponse = {
        label: getServerLabel(),
        candidates,
      };
      if (serverId)
        responsePayload.serverId = serverId;
      res.json(responsePayload);
    });
  });
  app.get("/api/client-auth/pairing/transports", async (req, res, next) => {
    await runWithClientCreateAuth(req, res, next, async () => {
      res.setHeader("Cache-Control", "no-store");
      res.json(await getPairingTransports(req));
    });
  });
  app.get("/api/client-auth/pairing/sessions", async (req, res, next) => {
    await runWithClientCreateAuth(req, res, next, async () => {
      const pending = await clientPairingRuntime.listPendingSessions();
      res.setHeader("Cache-Control", "no-store");
      res.json({ pending });
    });
  });
  app.delete("/api/client-auth/pairing/sessions/:id", async (req, res, next) => {
    await runWithClientCreateAuth(req, res, next, async () => {
      const result = await clientPairingRuntime.cancelPairingSession(req.params?.id ?? '');
      if (!result.cancelled) {
        return problem(res, 404, 'NOT_FOUND', "Pairing session not found");
      }
      reconcileRelay();
      res.json(result);
    });
  });
  app.post("/api/client-auth/pairing/redeem", express.json({ limit: "64kb" }), async (req, res, next) => {
    try {
      const rateLimit = checkPairingRedeemRateLimit(req);
      res.setHeader("X-RateLimit-Limit", PAIRING_REDEEM_RATE_LIMIT_MAX_ATTEMPTS);
      res.setHeader("X-RateLimit-Remaining", rateLimit.remaining);
      res.setHeader("X-RateLimit-Reset", rateLimit.reset);
      if (!rateLimit.allowed) {
        if (rateLimit.retryAfter !== undefined) res.setHeader('Retry-After', rateLimit.retryAfter);
        return problem(res, 429, 'OPERATION_FAILED', 'Invalid or expired pairing session', rateLimit.retryAfter === undefined ? undefined : { details: { retryAfter: rateLimit.retryAfter } });
      }
      const body = parseJsonObject(req.body) ?? {};
      const result = await clientPairingRuntime.redeemPairingSession({
        pairingId: body.pairingId,
        secret: body.secret,
        clientLabel: body.clientLabel,
        clientKind: body.clientKind,
        deviceName: body.deviceName,
        devicePlatform: body.devicePlatform,
        deviceModel: body.deviceModel,
        appVersion: body.appVersion,
        dedupeKey: body.dedupeKey,
      });
      clearPairingRedeemRateLimit(req);
      if (result.replacedClientIds?.length) {
        await removeClientPushDevices(result.replacedClientIds).catch((error) => {
          console.warn('Failed to remove push registrations of a replaced client:', error instanceof Error ? error.message : error);
        });
      }
      reconcileRelay();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        server: {
          label: getServerLabel(),
          url: requestOrigin(req),
          fingerprint: result.pairing?.fingerprint || null,
        },
        client: result.client,
        clientToken: result.token,
      });
    } catch (error) {
      const parsedError = errorDetailsSchema.safeParse(error).data;
      if (parsedError?.message === 'Invalid or expired pairing session') {
        sendPairingRedeemError(res, parsedError.statusCode ?? 400);
        return;
      }
      next(error);
    }
  });
};
