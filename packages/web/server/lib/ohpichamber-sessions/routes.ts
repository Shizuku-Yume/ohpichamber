import express from 'express';
import { z } from 'zod';
import {
  EntityIdSchema,
  ProblemDetailsSchema,
  ProblemCodeSchema,
} from '@ohpichamber/agent-contract';
import { problem } from '../shared/http-problem.js';
import { asControlError } from '../ohpichamber-control/error.js';
import type { Query, QueryValue, Request, Response as HttpResponse, Application, Router } from '../shared/http-contracts.js';
import type { JsonValue } from '../shared/json-values.js';
import { createOhPiChamberSessionService } from './canonical-session-service.js';
import type { OhPiChamberSessionService } from './canonical-session-service.js';
import type { OhPiChamberSessionServiceDependencies } from './session-service-types.js';

const AGENT_NOT_READY = {
  status: 503,
  code: 'AGENT_UNREACHABLE' as const,
  detail: 'The Agent Service is not ready, so the command never reached the agent runtime.',
};
const promptAdmissionNotReady = (res: HttpResponse): HttpResponse =>
  res.status(AGENT_NOT_READY.status).type('application/problem+json').json(ProblemDetailsSchema.parse({
    type: `urn:ohpichamber:problem:${AGENT_NOT_READY.code}`,
    title: 'Agent Service unavailable',
    status: AGENT_NOT_READY.status,
    code: AGENT_NOT_READY.code,
    detail: AGENT_NOT_READY.detail,
    retryable: true,
  }));

const ErrorMetaSchema = z.object({
  code: ProblemCodeSchema.optional(),
  retryable: z.boolean().optional(),
});

const StatusCodeSchema = z.number().int().min(400).max(599);

const ArchivedWorktreeQuerySchema = z.object({
  projectDirectory: z.string(),
  archiveId: z.string(),
});

const serializeQuery = (query: Query): string => {
  const params = new URLSearchParams();
  const appendValue = (key: string, value: QueryValue | undefined): void => {
    if (value === undefined) return;
    if (Array.isArray(value)) {
      for (const entry of value) appendValue(key, entry);
      return;
    }
    const parsedString = z.string().safeParse(value);
    if (parsedString.success) {
      params.append(key, parsedString.data);
    }
  };
  for (const [key, value] of Object.entries(query)) {
    appendValue(key, value);
  }
  return params.toString();
};

const sendServiceError = (res: HttpResponse, cause: unknown, fallback: string): HttpResponse => {
  const controlError = asControlError(cause, fallback);
  const parsedStatus = StatusCodeSchema.safeParse(controlError.statusCode);
  const status = parsedStatus.success ? parsedStatus.data : 500;
  const meta = ErrorMetaSchema.safeParse(cause);
  const code = meta.success && meta.data.code
    ? meta.data.code
    : status === 404
      ? 'SESSION_NOT_FOUND'
      : status === 400
        ? 'INVALID_REQUEST'
        : status === 401 || status === 403
          ? 'UNAUTHORIZED'
          : status === 503
            ? 'SERVICE_UNAVAILABLE'
            : 'INTERNAL_ERROR';
  const problem = ProblemDetailsSchema.parse({
    type: `urn:ohpichamber:problem:${code}`,
    title: fallback,
    status,
    detail: controlError.message || fallback,
    code,
    retryable: meta.success && meta.data.retryable !== undefined ? meta.data.retryable : status >= 500,
  });
  return res.status(status).type('application/problem+json').json(problem);
};

export type OhPiChamberSessionRoutesDependencies =
  | {
    isRequestOriginAllowed: (req: Request) => boolean | Promise<boolean>;
    sessionService: OhPiChamberSessionService;
  }
  | (OhPiChamberSessionServiceDependencies & {
    isRequestOriginAllowed: (req: Request) => boolean | Promise<boolean>;
    sessionService?: undefined;
  });

const asBodyPayload = (body: JsonValue | undefined): JsonValue | undefined => body ?? {};

export const registerOhPiChamberSessionRoutes = (
  app: Application,
  dependencies: OhPiChamberSessionRoutesDependencies,
): void => {
  if (!dependencies.isRequestOriginAllowed) throw new Error('Session routes require isRequestOriginAllowed');
  const service = dependencies.sessionService ?? createOhPiChamberSessionService(dependencies);

  app.post<JsonValue>('/api/ohpichamber/sessions', express.json({ limit: '1mb' }), async (req, res) => {
    try {
      return res.json(await service.create(asBodyPayload(req.body)));
    } catch (error) {
      console.error('[OhPiChamberSessions] failed to create session:', error);
      return sendServiceError(res, error, 'Failed to create session');
    }
  });

  app.post<JsonValue>('/api/ohpichamber/sessions/archive', express.json({ limit: '1mb' }), async (req, res) => {
    try {
      return res.json(await service.archive(asBodyPayload(req.body)));
    } catch (error) {
      console.error('[OhPiChamberSessions] failed to archive sessions:', error);
      return sendServiceError(res, error, 'Failed to archive sessions');
    }
  });

  app.get('/api/ohpichamber/sessions/:sessionId/metadata', async (req, res) => {
    try {
      return res.json(await service.getMetadata(req.params.sessionId ?? ''));
    } catch (error) {
      console.error('[OhPiChamberSessions] failed to read session metadata:', error);
      return sendServiceError(res, error, 'Failed to read session metadata');
    }
  });

  app.patch<JsonValue>('/api/ohpichamber/sessions/:sessionId/metadata', express.json({ limit: '1mb' }), async (req, res) => {
    try {
      return res.json(await service.setMetadata(req.params.sessionId ?? '', asBodyPayload(req.body)));
    } catch (error) {
      console.error('[OhPiChamberSessions] failed to store session metadata:', error);
      return sendServiceError(res, error, 'Failed to store session metadata');
    }
  });

  app.patch<JsonValue>('/api/ohpichamber/sessions/:sessionId/title', express.json({ limit: '64kb' }), async (req, res) => {
    try {
      return res.json(await service.rename(req.params.sessionId ?? '', asBodyPayload(req.body)));
    } catch (error) {
      return sendServiceError(res, error, 'Failed to rename session');
    }
  });

  app.post<JsonValue>('/api/ohpichamber/sessions/:sessionId/links', express.json({ limit: '1mb' }), async (req, res) => {
    try {
      return res.json(await service.setSessionLinks(req.params.sessionId ?? '', asBodyPayload(req.body)));
    } catch (error) {
      console.error('[OhPiChamberSessions] failed to update session links:', error);
      return sendServiceError(res, error, 'Failed to update session links');
    }
  });

  app.post<JsonValue>('/api/ohpichamber/sessions/unarchive', express.json({ limit: '1mb' }), async (req, res) => {
    try {
      return res.json(await service.unarchive(asBodyPayload(req.body)));
    } catch (error) {
      console.error('[OhPiChamberSessions] failed to unarchive sessions:', error);
      return sendServiceError(res, error, 'Failed to unarchive sessions');
    }
  });

  app.post<JsonValue>('/api/ohpichamber/sessions/:sessionId/send', express.json({ limit: '1mb' }), async (req, res) => {
    try {
      const idempotencyKey = req.get('Idempotency-Key');
      return res.json(await service.send(
        req.params.sessionId ?? '',
        req.body,
        Array.isArray(idempotencyKey) ? idempotencyKey[0] : idempotencyKey,
      ));
    } catch (error) {
      console.error('[OhPiChamberSessions] failed to send session:', error);
      return sendServiceError(res, error, 'Failed to send session');
    }
  });

  app.post<JsonValue>('/api/ohpichamber/sessions/:sessionId/steer', express.json({ limit: '1mb' }), async (req, res) => {
    try {
      const idempotencyKey = req.get('Idempotency-Key');
      return res.json(await service.steer(
        req.params.sessionId ?? '',
        req.body || {},
        Array.isArray(idempotencyKey) ? idempotencyKey[0] : idempotencyKey,
      ));
    } catch (error) {
      return sendServiceError(res, error, 'Failed to steer session');
    }
  });

  app.post<JsonValue>('/api/ohpichamber/sessions/:sessionId/follow-up', express.json({ limit: '1mb' }), async (req, res) => {
    try {
      const idempotencyKey = req.get('Idempotency-Key');
      return res.json(await service.followUp(
        req.params.sessionId ?? '',
        req.body || {},
        Array.isArray(idempotencyKey) ? idempotencyKey[0] : idempotencyKey,
      ));
    } catch (error) {
      return sendServiceError(res, error, 'Failed to submit session follow-up');
    }
  });

  app.post<JsonValue>('/api/ohpichamber/sessions/:sessionId/fork', express.json({ limit: '1mb' }), async (req, res) => {
    try {
      return res.json(await service.fork(req.params.sessionId ?? '', req.body));
    } catch (error) {
      console.error('[OhPiChamberSessions] failed to fork session:', error);
      return sendServiceError(res, error, 'Failed to fork session');
    }
  });

  app.get('/api/ohpichamber/sessions/:sessionId', async (req, res) => {
    try {
      return res.json(await service.open(req.params.sessionId ?? ''));
    } catch (error) {
      return sendServiceError(res, error, 'Failed to open session');
    }
  });

  app.get('/api/ohpichamber/sessions/:sessionId/history', async (req, res) => {
    try {
      return res.json(await service.history(req.params.sessionId ?? '', serializeQuery(req.query)));
    } catch (error) {
      return sendServiceError(res, error, 'Failed to read session history');
    }
  });

  app.post<JsonValue>('/api/ohpichamber/sessions/:sessionId/control', express.json({ limit: '1mb' }), async (req, res) => {
    try {
      return res.json(await service.control(req.params.sessionId ?? '', req.body || {}));
    } catch (error) {
      return sendServiceError(res, error, 'Failed to control session');
    }
  });

  app.get('/api/ohpichamber/worktrees/archives/sessions', async (req, res) => {
    try {
      const parsed = ArchivedWorktreeQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return problem(res, 400, 'INVALID_REQUEST', 'projectDirectory and archiveId are required');
      }
      return res.json(await service.listArchivedWorktreeSessions(parsed.data));
    } catch (error) {
      return sendServiceError(res, error, 'Failed to list archived worktree sessions');
    }
  });
};

export const registerCanonicalSessionRoutes = (router: Router, service: OhPiChamberSessionService): void => {
  const call = async (res: HttpResponse, operation: () => Promise<JsonValue | object>, fallback: string): Promise<void> => {
    try {
      res.json(await operation());
    } catch (error) {
      sendServiceError(res, error, fallback);
    }
  };

  router.post<JsonValue>('/', express.json({ limit: '1mb' }), (req, res) =>
    call(res, () => service.create(req.body || {}), 'Failed to create session'));
  router.post<JsonValue>('/prepare', express.json({ limit: '1mb' }), (req, res) =>
    call(res, () => service.prepare(req.body || {}), 'Failed to prepare session'));
  router.delete<JsonValue>('/prepare', express.json({ limit: '1mb' }), (req, res) =>
    call(res, () => service.discardPrepared(req.body || {}), 'Failed to discard prepared session'));
  router.get('/', (req, res) => call(res, () => {
    const workspace = EntityIdSchema.safeParse(req.query.workspaceId);
    return service.list(workspace.success ? workspace.data : undefined);
  }, 'Failed to list sessions'));
  router.get('/:sessionId/snapshot', (req, res) =>
    call(res, () => service.open(req.params.sessionId ?? ''), 'Failed to open session snapshot'));
  router.get('/:sessionId', (req, res) =>
    call(res, () => service.open(req.params.sessionId ?? ''), 'Failed to open session'));
  router.get('/:sessionId/history', (req, res) =>
    call(res, () => service.history(req.params.sessionId ?? '', serializeQuery(req.query)), 'Failed to read session history'));
  router.get('/:sessionId/prompt-receipts/:correlationId', (req, res) =>
    call(res, () => service.promptReceipt(req.params.sessionId ?? '', req.params.correlationId ?? ''), 'Failed to read prompt receipt'));
  router.post<JsonValue>('/:sessionId/runs', express.json({ limit: '1mb' }), (req, res) => {
    if (service.getAgentServicePhase() !== 'ready') return promptAdmissionNotReady(res);
    const idempotencyKey = req.get('Idempotency-Key');
    return call(
      res,
      () => service.send(req.params.sessionId ?? '', req.body || {}, Array.isArray(idempotencyKey) ? idempotencyKey[0] : idempotencyKey),
      'Failed to submit session run',
    );
  });
  router.post<JsonValue>('/:sessionId/steer', express.json({ limit: '1mb' }), (req, res) => {
    if (service.getAgentServicePhase() !== 'ready') return promptAdmissionNotReady(res);
    const idempotencyKey = req.get('Idempotency-Key');
    return call(
      res,
      () => service.steer(req.params.sessionId ?? '', req.body || {}, Array.isArray(idempotencyKey) ? idempotencyKey[0] : idempotencyKey),
      'Failed to steer session',
    );
  });
  router.post<JsonValue>('/:sessionId/follow-up', express.json({ limit: '1mb' }), (req, res) => {
    if (service.getAgentServicePhase() !== 'ready') return promptAdmissionNotReady(res);
    const idempotencyKey = req.get('Idempotency-Key');
    return call(
      res,
      () => service.followUp(req.params.sessionId ?? '', req.body || {}, Array.isArray(idempotencyKey) ? idempotencyKey[0] : idempotencyKey),
      'Failed to submit session follow-up',
    );
  });
  router.post<JsonValue>('/:sessionId/fork', express.json({ limit: '1mb' }), (req, res) =>
    call(res, () => service.fork(req.params.sessionId ?? '', req.body || {}), 'Failed to fork session'));
  router.post<JsonValue>('/:sessionId/control', express.json({ limit: '1mb' }), (req, res) =>
    call(res, () => service.control(req.params.sessionId ?? '', req.body || {}), 'Failed to control session'));
  router.delete('/:sessionId', (req, res) =>
    call(res, () => service.delete(req.params.sessionId ?? ''), 'Failed to delete session'));
  router.get('/:sessionId/metadata', (req, res) =>
    call(res, () => service.getMetadata(req.params.sessionId ?? ''), 'Failed to read session metadata'));
  router.patch<JsonValue>('/:sessionId/metadata', express.json({ limit: '1mb' }), (req, res) =>
    call(res, () => service.setMetadata(req.params.sessionId ?? '', req.body || {}), 'Failed to write session metadata'));
  router.patch<JsonValue>('/:sessionId/title', express.json({ limit: '64kb' }), (req, res) =>
    call(res, () => service.rename(req.params.sessionId ?? '', req.body || {}), 'Failed to rename session'));
  router.post<JsonValue>('/:sessionId/branch', express.json({ limit: '256kb' }), (req, res) =>
    call(res, () => service.selectBranch(req.params.sessionId ?? '', req.body || {}), 'Failed to select session branch'));
  router.post<JsonValue>('/:sessionId/relocate', express.json({ limit: '256kb' }), (req, res) =>
    call(res, () => service.relocate(req.params.sessionId ?? '', req.body || {}), 'Failed to relocate session'));
  router.post<JsonValue>('/:sessionId/move-to-worktree', express.json({ limit: '256kb' }), (req, res) =>
    call(res, () => service.moveToWorktree(req.params.sessionId ?? '', req.body || {}), 'Failed to move session into a worktree'));
};
