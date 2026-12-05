import { z } from 'zod';
import { parseQuery, problem } from '../shared/http-problem.js';
import type { Application, Response } from '../shared/http-contracts.js';
import type { GitLibraries } from './routes.js';

const directoryQuerySchema = z.object({
  directory: z.string().trim().min(1),
}).loose();

export interface RepositoryRootsRouteDependencies {
  lib: Pick<GitLibraries, 'resolvePrimaryWorktreeRoot' | 'resolveWorktreeTopLevel'>;
  failOperation: <Cause>(res: Response, logLabel: string, detail: string, error: Cause, directory?: string) => Response;
}

export const registerGitRepositoryRootsRoutes = (app: Application, {
  lib,
  failOperation,
}: RepositoryRootsRouteDependencies) => {
  app.get('/api/git/primary-root', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.resolvePrimaryWorktreeRoot(query.directory);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to resolve git primary root', 'The primary worktree root could not be resolved.', error, query.directory);
    }
  });

  app.get('/api/git/toplevel', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.resolveWorktreeTopLevel(query.directory);
      if (!result.isRepository) {
        return problem(res, 404, 'NOT_FOUND', 'The directory is not inside a git repository.', { details: { reason: 'not-a-git-repository' } });
      }
      res.json({ root: result.root, prefix: result.prefix });
    } catch (error) {
      failOperation(res, 'Failed to resolve git worktree toplevel', 'The worktree toplevel could not be resolved.', error, query.directory);
    }
  });
};
