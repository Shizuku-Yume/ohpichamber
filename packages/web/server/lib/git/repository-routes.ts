import { z } from 'zod';
import { HostGitStatusSchema } from '@ohpichamber/agent-contract';
import { registerGitStatusBatchRoute } from './status-batch.js';
import { whileReachable } from '../directory-reachability/while-reachable.js';
import { DIRECTORY_UNREACHABLE } from '../directory-reachability/index.js';
import { readProjects } from './project-batch.js';
import { isString } from '../shared/guards.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import { redactGitText } from './redaction.js';
import { redactRemoteUrl } from '../source-control/url-redaction.js';
import type { Application, Response } from '../shared/http-contracts.js';
import type { GitRouteDependencies } from './routes.js';
import {
  directoryQuerySchema,
  errorFields,
  isInteger,
  userAction,
  extractGitErrorText,
  isNonRepoGitError,
  enrichWorktreeProvenance,
} from './route-support.js';
import type { GitRouteContext } from './route-support.js';
import { registerGitLocalIdentityRoutes } from './identity-routes.js';

const optionalModeQuerySchema = z.object({
  directory: z.string().trim().min(1),
  mode: z.enum(['light']).optional(),
}).loose();

const remoteUrlQuerySchema = z.object({
  directory: z.string().min(1),
  remote: z.string().optional(),
}).loose();

const projectsBatchBodySchema = z.object({
  directories: z.array(z.unknown()).min(1),
  fields: z.array(z.unknown()).optional(),
}).loose();

const PROJECT_BATCH_MAX_DIRECTORIES = 200;

export function registerGitRepositoryRoutes(app: Application, context: GitRouteContext, {
  contributorProvenance, errorRedactionSecrets,
}: {
  contributorProvenance: GitRouteDependencies['contributorProvenance'];
  errorRedactionSecrets: NonNullable<GitRouteDependencies['errorRedactionSecrets']>;
}) {
  const { lib, failOperation, logRedacted, sendValidatedJson } = context;
  const requestSecrets = (directory?: string) => directory
    ? [...errorRedactionSecrets, directory]
    : [...errorRedactionSecrets];

  const resolveDirectoryQuery = <Value>(value: Value, preserveWhitespace = false) => {
    const raw = Array.isArray(value) ? value[0] : value;
    if (!isString(raw)) {
      return null;
    }
    const normalized = preserveWhitespace ? raw : raw.trim();
    return normalized || null;
  };

  const isUnreadableRepositoryError = <Cause>(error: Cause) => ['GIT_REPOSITORY_UNREADABLE', DIRECTORY_UNREACHABLE].some((code) => errorFields(error)?.code === code);
  const probeOptions = { failOnGitError: true };
  const sendUnreadableRepository = <Cause>(res: Response, error: Cause, directory?: string) => {
    logRedacted('Git repository is unreadable', error, directory);
    return problem(res, 500, 'OPERATION_FAILED', 'The repository could not be read.', {
      title: 'Host operation failed',
      details: { reason: 'GIT_REPOSITORY_UNREADABLE' },
    });
  };

  const nonRepoStatusPayload = () => ({
    isGitRepository: false,
    files: [],
    branch: null,
    ahead: 0,
    behind: 0,
  });

  app.get('/api/git/check', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const isRepo = await lib.isGitRepository(query.directory, probeOptions);
      res.json({ isGitRepository: isRepo });
    } catch (error) {
      if (isUnreadableRepositoryError(error)) {
        return sendUnreadableRepository(res, error, query.directory);
      }
      if (isNonRepoGitError(error)) {
        console.warn('Git check treated non-repository path as not a git repo:', redactGitText(extractGitErrorText(error), { secrets: requestSecrets(query.directory) }));
        return res.json({ isGitRepository: false });
      }
      failOperation(res, 'Failed to check git repository', 'The repository could not be checked.', error, query.directory);
    }
  });

  const resolveBatchDirectories = (body: { directories: unknown[] }) => {
    const directories: string[] = [];
    const seen = new Set<string>();
    for (const value of body.directories) {
      const directory = resolveDirectoryQuery(value);
      if (!directory || seen.has(directory)) continue;
      seen.add(directory);
      directories.push(directory);
    }
    return directories;
  };

  const readProjectBatch = async <Entry>(
    res: Response,
    body: { directories: unknown[] },
    readDirectory: (directory: string) => Promise<Entry>,
    failedDirectory: (directory: string, message: string) => Entry,
  ) => {
    const directories = resolveBatchDirectories(body);
    if (directories.length === 0) {
      return problem(res, 400, 'INVALID_REQUEST', 'A non-empty directories array is required', { details: { path: 'directories' } });
    }
    if (directories.length > PROJECT_BATCH_MAX_DIRECTORIES) {
      return problem(res, 400, 'INVALID_REQUEST', `At most ${PROJECT_BATCH_MAX_DIRECTORIES} directories may be read at once`, { details: { path: 'directories' } });
    }
    return res.json({ projects: await readProjects(directories, readDirectory, failedDirectory) });
  };

  app.post('/api/git/projects', async (req, res) => {
    const body = parseBody(projectsBatchBodySchema, req, res);
    if (!body) return;
    const fields: unknown[] = Array.isArray(body.fields) ? body.fields : [];
    const wantsStatus = fields.includes('status');
    const wantsRoot = fields.includes('root');
    type ProjectEntry = { directory: string; isGitRepository?: boolean; status?: unknown; root?: string | null; errors?: string[]; error?: string; code?: string };
    const nonRepoEntry = (directory: string) => {
      const entry: ProjectEntry = { directory, isGitRepository: false };
      if (wantsStatus) entry.status = nonRepoStatusPayload();
      if (wantsRoot) entry.root = null;
      return entry;
    };
    return readProjectBatch(res, body, async (directory) => {
      try {
        const isRepo = await lib.isGitRepository(directory, probeOptions);
        if (!isRepo) return nonRepoEntry(directory);

        const entry: ProjectEntry = { directory, isGitRepository: true };
        const failures: string[] = [];
        const reads: Promise<void>[] = [];
        if (wantsStatus) {
          void lib.observeWorktreeTopology(directory);
          reads.push((async () => {
            try {
              entry.status = await lib.getStatus(directory);
            } catch (error) {
              logRedacted('Git project batch status failed', error, directory);
              entry.status = null;
              failures.push('status');
            }
          })());
        }
        if (wantsRoot) {
          reads.push((async () => {
            try {
              entry.root = (await lib.resolvePrimaryWorktreeRoot(directory))?.root ?? null;
            } catch (error) {
              logRedacted('Git project batch primary root failed', error, directory);
              entry.root = null;
              failures.push('root');
            }
          })());
        }
        await Promise.all(reads);
        if (failures.length > 0) entry.errors = failures;
        return entry;
      } catch (error) {
        if (isUnreadableRepositoryError(error)) {
          logRedacted('Git repository is unreadable', error, directory);
          return { directory, error: 'The repository could not be read.', code: 'GIT_REPOSITORY_UNREADABLE' };
        }
        throw error;
      }
    }, (directory, error) => ({ directory, error }));
  });

  app.post('/api/git/project-worktrees', async (req, res) => {
    const body = parseBody(projectsBatchBodySchema, req, res);
    if (!body) return;
    return readProjectBatch(res, body, async (directory) => {
      try {
        const worktrees = await enrichWorktreeProvenance(await lib.getWorktrees(directory), contributorProvenance);
        if (worktrees.length > 0) void lib.observeWorktreeTopology(directory);
        return { directory, worktrees };
      } catch (error) {
        logRedacted('Git project worktree batch failed', error, directory);
        return { directory, worktrees: null, errors: ['worktrees'] };
      }
    }, (directory) => ({ directory, worktrees: null, errors: ['worktrees'] }));
  });

  app.post('/api/git/init', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      await lib.initializeRepository(query.directory);
      return res.status(204).end();
    } catch (error) {
      const status = errorFields(error)?.statusCode;
      if (isInteger(status) && status >= 400 && status < 500) {
        logRedacted('Failed to initialize git repository', error, query.directory);
        return problem(res, status, 'INVALID_REQUEST', 'The repository could not be initialized in this directory.');
      }
      return failOperation(res, 'Failed to initialize git repository', 'The repository could not be initialized.', error, query.directory);
    }
  }));

  app.get('/api/git/remote-url', async (req, res) => {
    const query = parseQuery(remoteUrlQuerySchema, req, res);
    if (!query) return;
    try {
      const remote = query.remote?.trim() || 'origin';
      const url = await lib.getRemoteUrl(query.directory, remote);
      const displayUrl = url ? redactRemoteUrl(url) : '';
      res.json({ url: displayUrl || null });
    } catch (error) {
      failOperation(res, 'Failed to get remote url', 'The remote url could not be read.', error, query.directory);
    }
  });

  registerGitLocalIdentityRoutes(app, context);

  registerGitStatusBatchRoute(app, (directory, mode) => whileReachable(directory, async () => {
    const isRepo = await lib.isGitRepository(directory, probeOptions);
    if (!isRepo) return {
      isGitRepository: false,
      status: { current: '', tracking: null, unborn: false, ahead: 0, behind: 0, aheadBase: null, files: [], isClean: true },
    };
    void lib.observeWorktreeTopology(directory);
    return { isGitRepository: true, status: await lib.getStatus(directory, { mode }) };
  }));

  app.get('/api/git/status', async (req, res) => {
    const query = parseQuery(optionalModeQuerySchema, req, res);
    if (!query) return;
    try {
      const isRepo = await lib.isGitRepository(query.directory, probeOptions);
      if (!isRepo) {
        return res.json(nonRepoStatusPayload());
      }

      void lib.observeWorktreeTopology(query.directory);

      const status = await lib.getStatus(query.directory, { mode: query.mode });
      return sendValidatedJson(res, HostGitStatusSchema, status,
        'Git status violates the wire contract', 'The git status could not be read.', query.directory);
    } catch (error) {
      if (isUnreadableRepositoryError(error)) {
        return sendUnreadableRepository(res, error, query.directory);
      }
      if (isNonRepoGitError(error)) {
        console.warn('Git status skipped for non-repository path:', redactGitText(extractGitErrorText(error), { secrets: requestSecrets(query.directory) }));
        return res.json(nonRepoStatusPayload());
      }
      failOperation(res, 'Failed to get git status', 'The git status could not be read.', error, query.directory);
    }
  });
}
