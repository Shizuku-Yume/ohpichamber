import { hasErrorMessage, isJsonObject } from './inputs.js';
import { z } from 'zod';
import type { JsonValue, SseWriter } from './contracts.js';
import type { UpdateSettingsFromDisk } from '../settings/settings-write-queue.js';
import type { createPushRuntime } from './push-runtime.js';
import type { createSessionRuntime } from '../host/session-runtime.js';
import type { Application, Request, Response } from '../shared/http-contracts.js';
import { isString } from '../shared/guards.js';
import { parseBody, problem } from '../shared/http-problem.js';

interface NativePushStatusResponse {
  available: boolean;
  reason: string | null;
  relaySetting: string;
  disabledSetting?: string;
}

type SessionRuntime = ReturnType<typeof createSessionRuntime>;
type PushRuntime = ReturnType<typeof createPushRuntime>;

export interface NotificationRouteDependencies extends Pick<PushRuntime,
  'ensurePushInitialized' | 'getOrCreateVapidKeys' | 'addOrUpdatePushSubscription' | 'removePushSubscription'
  | 'updateUiVisibility' | 'isUiVisible' | 'setPushInitialized'>, Pick<SessionRuntime,
    'getSessionActivitySnapshot' | 'getSessionStateSnapshot' | 'getSessionState'> {
  uiAuthController?: { ensureSessionToken?: (req: Request, res: Response) => string | null | Promise<string | null> } | null | undefined;
  ensureGlobalWatcherStarted?: (() => Promise<void>) | undefined;
  getUiSessionTokenFromRequest: (req: Request) => string | null;
  updateSettingsFromDisk: UpdateSettingsFromDisk;
  addOrUpdateApnsToken?: ((token: string, deviceToken: string, userAgent: string | undefined, platform: string, environment: string, pushKey: JsonValue | undefined) => Promise<void>) | undefined;
  removeApnsToken?: ((token: string, deviceToken: string) => Promise<void>) | undefined;
  resolveApnsStatus?: (() => Promise<{ available: boolean; reason: string | null }>) | undefined;
  clearPendingPushBadge?: (() => void) | undefined;
  clearSessionPushNotifications?: ((sessionId: string, options?: { viewed?: boolean }) => Promise<void>) | undefined;
  getUiNotificationClients: () => Set<Response>;
  writeSseEvent: (res: SseWriter, payload: { type: string; properties: { uiToken: string } }) => void;
  getPendingBlockingRequestsSnapshot?: SessionRuntime['getPendingBlockingRequestsSnapshot'] | undefined;
  getSessionContextSnapshot?: (() => JsonValue) | undefined;
  setAutoAcceptSession?: ((sessionId: string, enabled: boolean) => void) | undefined;
  isLocalOnlyPushRequest?: ((req: Request, uiToken: string) => boolean | Promise<boolean>) | undefined;
}

const isCallable = (value: unknown): value is () => Promise<{ available: boolean; reason: string | null }> => typeof value === 'function';

const pushSubscribeBodySchema = z.object({
  endpoint: z.string().trim().min(1),
  keys: z.object({
    p256dh: z.string().trim().min(1),
    auth: z.string().trim().min(1),
  }),
});

const pushUnsubscribeBodySchema = z.object({
  endpoint: z.string().trim().min(1),
});

export const NOTIFICATION_SSE_HEARTBEAT_INTERVAL_MS = 20_000;

const NATIVE_PUSH_RELAY_SETTING = 'OHPICHAMBER_PUSH_RELAY_URL';
const NATIVE_PUSH_RELAY_DISABLED_SETTING = 'OHPICHAMBER_PUSH_RELAY_DISABLED';

export const registerNotificationRoutes = (app: Pick<Application, 'get' | 'post' | 'delete'>, dependencies: NotificationRouteDependencies) => {
  const {
    uiAuthController,
    ensurePushInitialized,
    ensureGlobalWatcherStarted,
    getOrCreateVapidKeys,
    getUiSessionTokenFromRequest,
    updateSettingsFromDisk,
    addOrUpdatePushSubscription,
    removePushSubscription,
    addOrUpdateApnsToken,
    removeApnsToken,
    updateUiVisibility,
    clearPendingPushBadge,
    clearSessionPushNotifications,
    isUiVisible,
    getUiNotificationClients,
    writeSseEvent,
    getSessionActivitySnapshot,
    getSessionStateSnapshot,
    getPendingBlockingRequestsSnapshot,
    getSessionContextSnapshot,
    getSessionState,
    setPushInitialized,
    resolveApnsStatus,
    isLocalOnlyPushRequest = () => false,
  } = dependencies;

  const ensureSessionWatcher = async () => {
    if (!ensureGlobalWatcherStarted) {
      return;
    }
    try {
      await ensureGlobalWatcherStarted();
    } catch (error) {
      console.warn('[OpenCodeWatcher] lazy start failed:', hasErrorMessage(error) ? error.message ?? error : error);
    }
  };

  const rememberPublicOrigin = async (origin: string) => {
    try {
      let stored = false;
      await updateSettingsFromDisk((settings) => {
        if (isString(settings.publicOrigin) && settings.publicOrigin.trim().length > 0) {
          return settings;
        }
        stored = true;
        return { ...settings, publicOrigin: origin };
      });
      if (stored) {
        setPushInitialized(false);
      }
    } catch {
      return;
    }
  };

  app.get('/api/push/native-status', async (_req, res) => {
    if (!isCallable(resolveApnsStatus)) {
      return problem(res, 404, 'NOT_FOUND', 'Native push status is unavailable');
    }
    try {
      const status = await resolveApnsStatus();
      const payload: NativePushStatusResponse = {
        available: status.available === true,
        reason: status.reason ?? null,
        relaySetting: NATIVE_PUSH_RELAY_SETTING,
      };
      if (status.reason === 'direct-config-missing') {
        payload.disabledSetting = NATIVE_PUSH_RELAY_DISABLED_SETTING;
      }
      return res.json(payload);
    } catch (error) {
      console.warn('[Push] Failed to read native push status:', hasErrorMessage(error) ? error.message ?? error : error);
      return problem(res, 500, 'OPERATION_FAILED', 'Failed to read native push status', { title: 'Host operation failed' });
    }
  });

  app.get('/api/push/vapid-public-key', async (_req, res) => {
    try {
      await ensurePushInitialized();
      const keys = await getOrCreateVapidKeys();
      res.json({ publicKey: keys.publicKey });
    } catch (error) {
      console.warn('[Push] Failed to load VAPID key:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to load push key', { title: 'Host operation failed' });
    }
  });

  app.post('/api/push/subscribe', async (req, res) => {
    await ensurePushInitialized();
    await ensureSessionWatcher();

    const uiToken = uiAuthController?.ensureSessionToken
      ? await uiAuthController.ensureSessionToken(req, res)
      : getUiSessionTokenFromRequest(req);
    if (!uiToken) {
      return problem(res, 401, 'UNAUTHORIZED', 'UI session missing');
    }

    const parsed = parseBody(pushSubscribeBodySchema, req, res);
    if (!parsed) {
      return;
    }

    const { endpoint, keys } = parsed;

    const body = isJsonObject(req.body) ? req.body : {};
    const origin = isString(body.origin) ? body.origin.trim() : '';
    if (origin.startsWith('http://') || origin.startsWith('https://')) {
      await rememberPublicOrigin(origin);
    }

    const platform = isString(body.platform) ? body.platform : undefined;
    await addOrUpdatePushSubscription(
      uiToken,
      {
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
      },
      req.headers['user-agent'],
      platform
    );

    return res.json({ ok: true });
  });

  app.delete('/api/push/subscribe', async (req, res) => {
    await ensurePushInitialized();

    const uiToken = uiAuthController?.ensureSessionToken
      ? await uiAuthController.ensureSessionToken(req, res)
      : getUiSessionTokenFromRequest(req);
    if (!uiToken) {
      return problem(res, 401, 'UNAUTHORIZED', 'UI session missing');
    }

    const parsed = parseBody(pushUnsubscribeBodySchema, req, res);
    if (!parsed) {
      return;
    }

    await removePushSubscription(uiToken, parsed.endpoint);
    return res.json({ ok: true });
  });

  app.post('/api/push/apns-token', async (req, res) => {
    await ensureSessionWatcher();

    const uiToken = uiAuthController?.ensureSessionToken
      ? await uiAuthController.ensureSessionToken(req, res)
      : getUiSessionTokenFromRequest(req);
    if (!uiToken) {
      return problem(res, 401, 'UNAUTHORIZED', 'UI session missing');
    }

    const body = isJsonObject(req.body) ? req.body : {};
    const deviceToken = isString(body.token) ? body.token.trim() : '';
    if (!deviceToken) {
      return problem(res, 400, 'INVALID_REQUEST', 'Invalid body');
    }

    if (await isLocalOnlyPushRequest(req, uiToken)) {
      return res.json({ ok: true, localOnly: true });
    }

    const platform = body.platform === 'android' ? 'android' : 'ios';
    const environment = body.environment === 'sandbox' ? 'sandbox' : 'production';
    if (addOrUpdateApnsToken) {
      await addOrUpdateApnsToken(uiToken, deviceToken, req.headers['user-agent'], platform, environment, body.pushKey);
    }
    return res.json({ ok: true });
  });

  app.get('/api/push/delivery', async (req, res) => {
    const uiToken = uiAuthController?.ensureSessionToken
      ? await uiAuthController.ensureSessionToken(req, res)
      : getUiSessionTokenFromRequest(req);
    if (!uiToken) {
      return problem(res, 401, 'UNAUTHORIZED', 'UI session missing');
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ localOnly: await isLocalOnlyPushRequest(req, uiToken) });
  });

  app.delete('/api/push/apns-token', async (req, res) => {
    const uiToken = uiAuthController?.ensureSessionToken
      ? await uiAuthController.ensureSessionToken(req, res)
      : getUiSessionTokenFromRequest(req);
    if (!uiToken) {
      return problem(res, 401, 'UNAUTHORIZED', 'UI session missing');
    }

    const body = isJsonObject(req.body) ? req.body : {};
    const deviceToken = isString(body.token) ? body.token.trim() : '';
    if (!deviceToken) {
      return problem(res, 400, 'INVALID_REQUEST', 'Invalid body');
    }

    if (removeApnsToken) {
      await removeApnsToken(uiToken, deviceToken);
    }
    return res.json({ ok: true });
  });

  app.post('/api/push/visibility', async (req, res) => {
    const uiToken = uiAuthController?.ensureSessionToken
      ? await uiAuthController.ensureSessionToken(req, res)
      : getUiSessionTokenFromRequest(req);
    if (!uiToken) {
      return problem(res, 401, 'UNAUTHORIZED', 'UI session missing');
    }

    const body = isJsonObject(req.body) ? req.body : {};
    const platform = isString(body.platform) ? body.platform : undefined;
    const windowId = isString(body.windowId) ? body.windowId.trim() : '';
    updateUiVisibility(uiToken, body.visible === true, platform, windowId && windowId.length <= 128 ? windowId : undefined);
    return res.json({ ok: true });
  });

  app.get('/api/push/visibility', (req, res) => {
    const uiToken = getUiSessionTokenFromRequest(req);
    if (!uiToken) {
      return problem(res, 401, 'UNAUTHORIZED', 'UI session missing');
    }

    return res.json({
      ok: true,
      visible: isUiVisible(uiToken),
    });
  });

  app.get('/api/notifications/stream', async (req, res) => {
    await ensureSessionWatcher();

    const uiToken = uiAuthController?.ensureSessionToken
      ? await uiAuthController.ensureSessionToken(req, res)
      : getUiSessionTokenFromRequest(req);
    if (!uiToken) {
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const clients = getUiNotificationClients();
    clients.add(res);

    let closed = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (closed) {
        return;
      }
      closed = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      clients.delete(res);
    };

    req.on('close', cleanup);
    res.on('error', cleanup);

    const flushSse = () => {
      res.flush?.();
    };

    heartbeatTimer = setInterval(() => {
      if (closed || res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(':heartbeat\n\n');
        flushSse();
      } catch {
        cleanup();
      }
    }, NOTIFICATION_SSE_HEARTBEAT_INTERVAL_MS);

    try {
      writeSseEvent(res, {
        type: 'ohpichamber:notification-stream-ready',
        properties: { uiToken },
      });
      flushSse();
    } catch {
      cleanup();
    }
  });

  app.get('/api/session-activity', (_req, res) => {
    void ensureSessionWatcher();
    res.json(getSessionActivitySnapshot());
  });

  app.get('/api/sessions/snapshot', async (_req, res) => {
    await ensureSessionWatcher();
    res.json({
      statusSessions: getSessionStateSnapshot(),
      serverTime: Date.now(),
    });
  });

  app.get('/api/sessions/status', async (_req, res) => {
    await ensureSessionWatcher();
    const snapshot = getSessionStateSnapshot();
    res.json({
      sessions: snapshot,
      pending: getPendingBlockingRequestsSnapshot ? getPendingBlockingRequestsSnapshot() : {},
      context: getSessionContextSnapshot ? getSessionContextSnapshot() : {},
      serverTime: Date.now(),
    });
  });

  app.get('/api/sessions/:id/status', async (req, res) => {
    await ensureSessionWatcher();
    const sessionId = req.params.id ?? '';
    const state = getSessionState(sessionId);

    if (!state) {
      return problem(res, 404, 'NOT_FOUND', 'Session not found or no state available', {
        details: { sessionId },
      });
    }

    return res.json({
      sessionId,
      ...state,
    });
  });

  app.post('/api/sessions/:id/view', (req, res) => {
    const sessionId = req.params.id ?? '';
    if (clearPendingPushBadge) clearPendingPushBadge();
    void clearSessionPushNotifications?.(sessionId, { viewed: true });

    return res.json({
      success: true,
      sessionId,
      viewed: true,
    });
  });

  app.post('/api/sessions/:id/message-sent', (req, res) => {
    const sessionId = req.params.id ?? '';
    if (clearPendingPushBadge) clearPendingPushBadge();
    void clearSessionPushNotifications?.(sessionId);

    return res.json({
      success: true,
      sessionId,
      messageSent: true,
    });
  });

};
