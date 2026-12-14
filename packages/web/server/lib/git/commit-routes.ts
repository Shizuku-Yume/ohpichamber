import { z } from 'zod';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import type { Application } from '../shared/http-contracts.js';
import { directoryQuerySchema, errorFields } from './route-support.js';
import type { GitRouteContext } from './route-support.js';

const COMMIT_HASH = /^[0-9a-fA-F]{7,40}$/;

const commitSummariesBodySchema = z.object({
  shas: z.unknown().optional(),
}).loose();

const logQuerySchema = z.object({
  directory: z.string().min(1),
  maxCount: z.coerce.number().int().positive().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  file: z.string().optional(),
  all: z.enum(['true', 'false']).optional(),
}).loose();

const commitFilesQuerySchema = z.object({
  directory: z.string().min(1),
  hash: z.string().min(1),
}).loose();

const commitDiffQuerySchema = z.object({
  directory: z.string().trim().min(1),
  hash: z.string().trim().min(1),
  path: z.string().optional(),
  previousPath: z.string().optional(),
  context: z.coerce.number().int().min(0).optional(),
}).loose();

const commitFileDiffQuerySchema = z.object({
  directory: z.string().min(1),
  hash: z.string().regex(COMMIT_HASH, 'hash must be a valid commit SHA'),
  path: z.string().min(1),
  binary: z.enum(['true', 'false']).optional(),
  previousPath: z.string().optional(),
}).loose();

export function registerGitCommitSummaryRoute(app: Application, { lib, logRedacted }: GitRouteContext) {
  app.post('/api/git/commit-summaries', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(commitSummariesBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.getCommitSummaries(query.directory, body.shas);
      res.json(result);
    } catch (error) {
      logRedacted('Failed to get git commit summaries', error, query.directory);
      problem(res, 400, 'INVALID_REQUEST', 'The commit summaries could not be read.');
    }
  });
}

export function registerGitCommitHistoryRoutes(app: Application, { lib, failOperation }: GitRouteContext) {
  app.get('/api/git/log', async (req, res) => {
    const query = parseQuery(logQuerySchema, req, res);
    if (!query) return;
    try {
      const log = await lib.getLog(query.directory, {
        maxCount: query.maxCount,
        from: query.from,
        to: query.to,
        file: query.file,
        all: query.all === 'true'
      });
      res.json(log);
    } catch (error) {
      if (errorFields(error)?.code === 'revision_not_found') {
        return problem(res, 404, 'NOT_FOUND', 'The revision was not found.', { details: { reason: 'revision_not_found' } });
      }
      failOperation(res, 'Failed to get log', 'The commit log could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/commit-files', async (req, res) => {
    const query = parseQuery(commitFilesQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.getCommitFiles(query.directory, query.hash);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to get commit files', 'The commit files could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/commit-diff', async (req, res) => {
    const query = parseQuery(commitDiffQuerySchema, req, res);
    if (!query) return;
    try {
      const diff = await lib.getCommitDiff(query.directory, {
        hash: query.hash,
        path: query.path ?? undefined,
        previousPath: query.previousPath ?? undefined,
        contextLines: query.context ?? 3,
      });
      res.json({ diff });
    } catch (error) {
      failOperation(res, 'Failed to get commit diff', 'The commit diff could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/commit-file-diff', async (req, res) => {
    const query = parseQuery(commitFileDiffQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.getCommitFileDiff(query.directory, query.hash, query.path, query.binary === 'true', query.previousPath || undefined);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to get commit file diff', 'The commit file diff could not be read.', error, query.directory);
    }
  });
}
