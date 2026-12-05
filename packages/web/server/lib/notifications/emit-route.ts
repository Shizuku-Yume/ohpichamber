import { z } from 'zod';
import type { NotificationPayload } from './contracts.js';
import { hasErrorMessage } from './inputs.js';
import type { PluginNotice } from './plugin-push.js';
import type { Application, ExpressFactory, NextFunction, Request, RequestHandler, Response } from '../shared/http-contracts.js';
import { problem } from '../shared/http-problem.js';

export const NOTIFICATION_EMIT_PATH = '/api/notifications/emit';
const RATE_WINDOW_MS = 10_000;
const RATE_MAX_PER_WINDOW = 10;

const optionalText = (max: number) => z.string().trim().min(1).max(max).optional();

const emitBodySchema = z.object({
  title: optionalText(120),
  body: optionalText(500),
  tag: optionalText(128),
  sessionId: optionalText(128),
  directory: optionalText(4096),
  showWhenFocused: z.boolean().optional(),
}).refine((value) => value.title || value.body, { message: 'title or body required' });

export interface PluginNotificationSettings {
  nativeNotificationsEnabled?: boolean;
  notificationMode?: string;
}

export interface PluginNotificationEmitterDependencies {
  readSettingsFromDiskMigrated: () => Promise<PluginNotificationSettings>;
  emitDesktopNotification: (payload: NotificationPayload) => boolean;
  broadcastUiNotification: (payload: NotificationPayload, options: { desktopNotificationDelivered: boolean }) => void;
  pushPluginNotification: (notice: PluginNotice) => Promise<void>;
  now?: () => number;
}

export type NotificationEmitResponse =
  | { status: 400; retryAfter?: never; problem: { detail: string } }
  | { status: 429; retryAfter: number; problem: { detail: string } }
  | { status: 200; retryAfter?: never; body: { delivered: false; reason: 'notifications-disabled' } | { delivered: true } };

export interface PluginNotificationEmitter {
  emit: <Input>(input: Input) => Promise<NotificationEmitResponse>;
}

export interface NotificationEmitRouteDependencies {
  express: Pick<ExpressFactory, 'json'>;
  emitter: PluginNotificationEmitter;
}

export const createPluginNotificationEmitter = (dependencies: PluginNotificationEmitterDependencies): PluginNotificationEmitter => {
  const { readSettingsFromDiskMigrated, emitDesktopNotification, broadcastUiNotification, pushPluginNotification, now = Date.now } = dependencies;
  let windowStartedAt = 0; let windowCount = 0;
  const takeRateSlot = () => {
    const current = now();
    if (current - windowStartedAt >= RATE_WINDOW_MS) { windowStartedAt = current; windowCount = 0; }
    if (windowCount >= RATE_MAX_PER_WINDOW) return Math.ceil((windowStartedAt + RATE_WINDOW_MS - current) / 1000);
    windowCount += 1; return 0;
  };

  const emit = async <Input>(input: Input): Promise<NotificationEmitResponse> => {
    const parsed = emitBodySchema.safeParse(input);
    if (!parsed.success) return { status: 400, problem: { detail: parsed.error.issues[0]?.message ?? 'invalid notification' } };
    const retryAfter = takeRateSlot();
    if (retryAfter > 0) return { status: 429, retryAfter, problem: { detail: 'too many notifications' } };
    const settings = await readSettingsFromDiskMigrated();
    const payload: NotificationPayload & { title: string } = {
      title: parsed.data.title ?? 'OhPiChamber',
      body: parsed.data.body,
      tag: parsed.data.tag,
      kind: 'plugin',
      sessionId: parsed.data.sessionId,
      directory: parsed.data.directory,
      requireHidden: true,
      showWhenFocused: parsed.data.showWhenFocused === true || settings.notificationMode === 'always',
    };
    pushPluginNotification(payload).catch((error) => {
      console.warn('[Notification] plugin push failed:', hasErrorMessage(error) ? error.message : error);
    });
    if (settings.nativeNotificationsEnabled === false) {
      return { status: 200, body: { delivered: false, reason: 'notifications-disabled' } };
    }
    const desktopNotificationDelivered = emitDesktopNotification(payload) === true;
    broadcastUiNotification(payload, { desktopNotificationDelivered });
    return { status: 200, body: { delivered: true } };
  };
  return { emit };
};

export const registerNotificationEmitRoutes = (
  app: Pick<Application, 'post'>,
  dependencies: NotificationEmitRouteDependencies,
) => {
  const { express, emitter } = dependencies;
  const jsonBody = express.json({ limit: '16kb' });
  const respond = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await emitter.emit(req.body);
      if (result.status === 200) return res.status(200).json(result.body);
      if (result.status === 429) {
        res.setHeader('Retry-After', String(result.retryAfter));
        return problem(res, 429, 'OPERATION_FAILED', result.problem.detail, { details: { retryAfter: result.retryAfter } });
      }
      return problem(res, result.status, 'INVALID_REQUEST', result.problem.detail);
    }
    catch (error) { return next(error); }
  };
  return {
    registerApiRoute: (apiAuth: RequestHandler) => {
      if (!apiAuth) throw new TypeError('registerApiRoute needs the API auth middleware');
      app.post(NOTIFICATION_EMIT_PATH, jsonBody, apiAuth, respond);
    },
  };
};
