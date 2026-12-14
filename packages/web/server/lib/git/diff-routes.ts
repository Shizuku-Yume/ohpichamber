import { z } from 'zod';
import { isString } from '../shared/guards.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import type { Application, Response } from '../shared/http-contracts.js';
import { directoryQuerySchema, errorFields, isNonRepoGitError } from './route-support.js';
import type { GitRouteContext } from './route-support.js';

const pathQuerySchema = z.object({
  directory: z.string().min(1),
  path: z.string().min(1),
  staged: z.enum(['true', 'false']).optional(),
  context: z.coerce.number().int().min(0).optional(),
  previousPath: z.string().optional(),
}).loose();

const fileDiffQuerySchema = z.object({
  directory: z.string().min(1),
  path: z.string().min(1),
  staged: z.enum(['true', 'false']).optional(),
  previousPath: z.string().optional(),
}).loose();

const GIT_DIFFS_MAX_PATHS = 1000;
const diffsBodySchema = z.object({
  paths: z.array(z.string().min(1)).min(1).max(GIT_DIFFS_MAX_PATHS),
  staged: z.boolean().optional(),
  context: z.number().int().min(0).optional(),
}).loose();

export function registerGitDiffRoutes(app: Application, { lib, failOperation }: GitRouteContext) {
  const sendNotRepository = (res: Response) => problem(res, 409, 'CONFLICT', 'This directory is not a Git repository.', {
    details: { reason: 'not_repository' },
  });

  const GIT_PATH_ERROR_STATUS = new Map<unknown, number>([['path_not_found', 404], ['nested_repository', 422], ['untracked_directory', 422]]);
  const GIT_PATH_ERROR_MESSAGES = new Map<string, string>([
    ['path_not_found', 'The path does not exist in the repository.'],
    ['nested_repository', 'The path is a nested repository.'],
    ['untracked_directory', 'The path is an untracked directory.'],
  ]);
  const sendGitPathError = <Cause>(res: Response, error: Cause) => {
    const code = errorFields(error)?.code;
    const status = GIT_PATH_ERROR_STATUS.get(code);
    if (!status || !isString(code)) return false;
    problem(res, status, status === 404 ? 'NOT_FOUND' : 'UNPROCESSABLE_CONTENT', GIT_PATH_ERROR_MESSAGES.get(code) ?? 'The path is unavailable.', {
      details: { reason: code },
    });
    return true;
  };

  app.get('/api/git/diff', async (req, res) => {
    const query = parseQuery(pathQuerySchema, req, res);
    if (!query) return;
    try {
      const { diff, submodule } = await lib.getPathDiff(query.directory, {
        path: query.path,
        staged: query.staged === 'true',
        previousPath: query.previousPath || undefined,
        contextLines: query.context ?? 3,
      });

      res.json({ diff, submodule });
    } catch (error) {
      if (sendGitPathError(res, error)) return;
      if (isNonRepoGitError(error)) {
        return sendNotRepository(res);
      }
      failOperation(res, 'Failed to get git diff', 'The git diff could not be read.', error, query.directory);
    }
  });

  app.post('/api/git/diffs', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(diffsBodySchema, req, res);
    if (!body) return;
    try {
      const diffs = await lib.getPathDiffs(query.directory, {
        paths: body.paths,
        staged: body.staged === true,
        contextLines: body.context ?? 3,
      });

      res.json({ diffs });
    } catch (error) {
      if (isNonRepoGitError(error)) {
        return sendNotRepository(res);
      }
      failOperation(res, 'Failed to get git diffs', 'The git diffs could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/file-diff', async (req, res) => {
    const query = parseQuery(fileDiffQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.getFileDiff(query.directory, {
        path: query.path,
        staged: query.staged === 'true',
        previousPath: query.previousPath || undefined,
      });

      res.json({
        original: result.original,
        modified: result.modified,
        path: result.path,
        isBinary: Boolean(result.isBinary),
        submodule: result.submodule ?? null,
      });
    } catch (error) {
      if (sendGitPathError(res, error)) return;
      if (isNonRepoGitError(error)) {
        return sendNotRepository(res);
      }
      failOperation(res, 'Failed to get git file diff', 'The file diff could not be read.', error, query.directory);
    }
  });
}
