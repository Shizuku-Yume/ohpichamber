import { z } from 'zod';
import type { MessageSearchRouteRuntime } from './contracts.js';
import type { Response } from '../shared/http-contracts.js';
import { problem } from '../shared/http-problem.js';

type MessageResult = NonNullable<Awaited<ReturnType<MessageSearchRouteRuntime['search']>>>;
type SessionResult = NonNullable<Awaited<ReturnType<MessageSearchRouteRuntime['searchSessions']>>>;
type RouteBody = Awaited<ReturnType<MessageSearchRouteRuntime['status']>>
  | MessageResult
  | SessionResult
  | (Omit<Extract<MessageResult, { status: 'ok' }>, 'next'> & { next: string | null })
  | (Omit<Extract<SessionResult, { status: 'ok' }>, 'next'> & { next: string | null });

type RouteResponse = Response<RouteBody>;

type RouteHandler = (req: { query: Partial<z.input<typeof querySchema>> }, res: RouteResponse) => RouteResponse | Promise<RouteResponse>;

interface MessageSearchApp {
  get: (path: string, handler: RouteHandler) => void;
  delete: (path: string, handler: RouteHandler) => void;
}

const hasMessage = (value: unknown): value is { message: unknown } =>
  value !== null && value !== undefined && 'message' in Object(value);

const text = z.string().trim().catch('');
const querySchema = z.object({
  q: text,
  session: text,
  role: z.enum(['user', 'assistant', 'reasoning']).nullable().catch(null),
  reasoning: z.enum(['0', '1']).catch('1'),
  order: z.enum(['asc', 'desc']).catch('desc'),
  before: text,
  limit: z.coerce.number().int().catch(20),
  directory: z.union([z.string(), z.array(z.string())]).catch([]),
  lifecycle: z.enum(['active', 'archived', 'all']).catch('all'),
});

const groupedQuerySchema = z.object({
  q: text,
  role: z.enum(['user', 'assistant', 'reasoning']).optional(),
  reasoning: z.enum(['0', '1']).optional(),
  lifecycle: z.enum(['active', 'archived', 'all']).optional(),
  before: text.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  directory: z.union([z.string(), z.array(z.string())]).optional(),
  exclude: z.union([z.string(), z.array(z.string())]).optional(),
});

const parseBefore = (raw: string) => {
  const separator = raw.indexOf(':');
  if (separator <= 0) return null;
  const createdAt = Number(raw.slice(0, separator));
  const id = raw.slice(separator + 1);
  return Number.isFinite(createdAt) && id ? { createdAt, id } : null;
};

const parseSessionBefore = (raw: string) => {
  const separator = raw.indexOf(':');
  if (separator <= 0) return null;
  const createdAt = Number(raw.slice(0, separator));
  const sessionId = raw.slice(separator + 1);
  return Number.isFinite(createdAt) && sessionId ? { createdAt, sessionId } : null;
};

const directoriesFrom = (directory: string | string[] | undefined) => (Array.isArray(directory) ? directory : [directory ?? ''])
  .map((value) => value.trim())
  .filter(Boolean);

export const registerMessageSearchRoutes = (app: MessageSearchApp, { messageSearchRuntime }: { messageSearchRuntime: MessageSearchRouteRuntime }) => {
  app.get('/api/ohpichamber/message-search/status', async (_req, res) => {
    try {
      return res.json(await messageSearchRuntime.status());
    } catch (error) {
      return problem(res, 500, 'OPERATION_FAILED', String((hasMessage(error) && error.message) || 'Could not read the search index status'), { title: 'Host operation failed' });
    }
  });

  app.delete('/api/ohpichamber/message-search/index', async (_req, res) => {
    try {
      await messageSearchRuntime.deleteIndex();
      return res.json(await messageSearchRuntime.status());
    } catch (error) {
      return problem(res, 500, 'OPERATION_FAILED', String((hasMessage(error) && error.message) || 'Could not delete the search index'), { title: 'Host operation failed' });
    }
  });

  app.get('/api/ohpichamber/message-search', async (req, res) => {
    const query = querySchema.parse({ role: null, ...req.query });
    const directories = directoriesFrom(query.directory);
    try {
      const result = await messageSearchRuntime.search({
        query: query.q,
        sessionId: query.session || null,
        directories,
        role: query.role,
        includeReasoning: query.reasoning === '1',
        lifecycle: query.lifecycle,
        before: parseBefore(query.before),
        limit: query.limit,
        order: query.order,
      });
      if (!result) return problem(res, 503, 'OPERATION_FAILED', 'Message search is off on this server', { title: 'Host operation failed' });
      if (result.status === 'query-too-short') return res.json(result);
      return res.json({
        ...result,
        next: result.next ? `${result.next.createdAt}:${result.next.id}` : null,
      });
    } catch (error) {
      return problem(res, 500, 'OPERATION_FAILED', String((hasMessage(error) && error.message) || 'Search failed'), { title: 'Host operation failed' });
    }
  });

  app.get('/api/ohpichamber/message-search/sessions', async (req, res) => {
    const parsed = groupedQuerySchema.safeParse(req.query);
    if (!parsed.success || !Object.prototype.hasOwnProperty.call(req.query, 'q')) {
      return problem(res, 400, 'INVALID_REQUEST', 'Invalid message search parameters');
    }
    const query = parsed.data;
    const excluded = directoriesFrom(query.exclude);
    if (excluded.length > 200) return problem(res, 400, 'INVALID_REQUEST', 'Too many excluded sessions');
    const before = query.before ? parseSessionBefore(query.before) : null;
    if (query.before && !before) return problem(res, 400, 'INVALID_REQUEST', 'Invalid message search cursor');
    try {
      const result = await messageSearchRuntime.searchSessions({
        query: query.q,
        directories: directoriesFrom(query.directory),
        role: query.role ?? null,
        includeReasoning: query.reasoning !== '0',
        lifecycle: query.lifecycle ?? 'all',
        before,
        limit: query.limit ?? 20,
        exclude: excluded,
      });
      if (!result) return problem(res, 503, 'OPERATION_FAILED', 'Message search is off on this server', { title: 'Host operation failed' });
      if (result.status === 'query-too-short') return res.json(result);
      return res.json({ ...result, next: result.next ? `${result.next.createdAt}:${result.next.sessionId}` : null });
    } catch (error) {
      return problem(res, 500, 'OPERATION_FAILED', String((hasMessage(error) && error.message) || 'Search failed'), { title: 'Host operation failed' });
    }
  });
};
