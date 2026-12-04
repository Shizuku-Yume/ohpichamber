import express from 'express';
import type { Application, Response } from '../shared/http-contracts.js';
import type { createExtensionNotificationChannels } from './extension-channels.js';
import { hasErrorProperties, isNumber } from './inputs.js';
import { isNonNullObject, isString } from '../shared/guards.js';
import type { NotificationFailure } from './inputs.js';
import { problem, problemCodeForStatus } from '../shared/http-problem.js';

export const registerNotificationChannelRoutes = (app: Application, { channels }: {
  channels: Pick<ReturnType<typeof createExtensionNotificationChannels>, 'list' | 'connect' | 'disconnect'>;
}) => {
  const json16 = express.json({ limit: '16kb' });

  const answerFailure = (res: Response, error: NotificationFailure | undefined) => {
    const candidate = error?.status;
    const status = isNumber(candidate) && Number.isInteger(candidate) && candidate >= 400 && candidate <= 599 ? candidate : 500;
    const detail = isString(error?.message) && error.message.length > 0 ? error.message : 'The channel request failed';
    const reason = isString(error?.code) && error.code.length > 0 ? error.code : undefined;
    const code = problemCodeForStatus(status);
    const details = reason !== undefined ? { reason } : undefined;
    if (status >= 500) {
      return problem(res, status, code, detail, { title: 'Host operation failed', details });
    }
    return problem(res, status, code, detail, details !== undefined ? { details } : undefined);
  };

  app.get('/api/notifications/channels', async (_req, res) => {
    try {
      res.json({ channels: await channels.list() });
    } catch (error) {
      answerFailure(res, hasErrorProperties(error) ? error : undefined);
    }
  });

  app.put<unknown, { providerId: string }>('/api/notifications/channels/:providerId/account', json16, async (req, res) => {
    const body = isNonNullObject(req.body) ? req.body : {};
    try {
      const channel = await channels.connect({
        providerId: req.params.providerId,
        instance: body.instance,
        token: body.token,
        username: body.username,
      });
      res.json({ channel });
    } catch (error) {
      answerFailure(res, hasErrorProperties(error) ? error : undefined);
    }
  });

  app.delete<unknown, { providerId: string }>('/api/notifications/channels/:providerId/account', async (req, res) => {
    try {
      res.json(await channels.disconnect({ providerId: req.params.providerId }));
    } catch (error) {
      answerFailure(res, hasErrorProperties(error) ? error : undefined);
    }
  });
};
