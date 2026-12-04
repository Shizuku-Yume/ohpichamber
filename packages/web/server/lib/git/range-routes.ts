import { z } from 'zod';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import type { Application, Response } from '../shared/http-contracts.js';
import type { createBindingService } from '../source-control/binding-service.js';
import type * as gitIndex from './index.js';
import type { createNetworkOperations } from './network-operations.js';
import type { RemoteBranchFetcher } from './refresh-remote-ref.js';
import { redactGitText } from './redaction.js';

type GitLibraries = typeof gitIndex;

export interface GitRangeRouteDependencies {
  networkOperations?: ReturnType<typeof createNetworkOperations> | undefined;
  getSourceControlBinding?: ReturnType<typeof createBindingService>['get'] | undefined;
}

const truthyQueryFlag = z.enum(['true', 'false', '1', '0']).transform((value) => value === 'true' || value === '1');

const rangeDiffQuerySchema = z.object({
  directory: z.string().trim().min(1),
  base: z.string().trim().min(1),
  head: z.string().trim().min(1),
  path: z.string().optional(),
  previousPath: z.string().optional(),
  context: z.coerce.number().int().min(0).optional(),
  includeWorkingTree: truthyQueryFlag.optional(),
});

const rangeFileVersionsQuerySchema = z.object({
  directory: z.string().trim().min(1),
  base: z.string().trim().min(1),
  head: z.string().trim().min(1),
  path: z.string().min(1),
  previousPath: z.string().optional(),
  includeWorkingTree: truthyQueryFlag.optional(),
});

const branchBaseQuerySchema = z.object({
  directory: z.string().trim().min(1),
  branch: z.string().trim().min(1),
});

const rangeFilesQuerySchema = z.object({
  directory: z.string().trim().min(1),
  base: z.string().trim().min(1),
  head: z.string().trim().min(1),
  includeWorkingTree: truthyQueryFlag.optional(),
});

const refreshRemoteRefBodySchema = z.object({
  ref: z.string().trim().min(1),
  force: z.boolean().optional(),
}).loose();

const refreshRemoteRefQuerySchema = z.object({
  directory: z.string().trim().min(1),
}).loose();

const createBoundRemoteBranchFetcher = ({
  networkOperations,
  getSourceControlBinding,
}: GitRangeRouteDependencies): RemoteBranchFetcher | undefined => {
  if (!networkOperations || !(getSourceControlBinding instanceof Function)) {
    return undefined;
  }
  return async (directory, { remote, branch, fullRef }) => {
    const bindingRead = await getSourceControlBinding(directory);
    const remoteEntry = bindingRead.repository.remotes.find((entry) => entry.name === remote);
    if (!remoteEntry?.fetch) return false;
    const boundRemote = bindingRead.binding?.remotes.find((entry) => entry.name === remote);
    const transportMode = boundRemote?.mode ?? (bindingRead.binding ? null : 'system');
    if (!transportMode) return false;
    const planned = await networkOperations.plan({
      operation: 'fetch',
      directory,
      repositoryId: bindingRead.repository.repositoryId,
      bindingRevision: bindingRead.revision,
      configRevision: bindingRead.repository.configRevision,
      remote: {
        name: remote,
        endpoint: {
          displayUrl: remoteEntry.fetch.displayUrl,
          fingerprint: remoteEntry.fetch.fingerprint,
        },
      },
      transportMode,
      sourceRef: `refs/heads/${branch}`,
      destinationRef: fullRef,
    });
    const transfer = await networkOperations.execute(planned.operationId);
    return transfer.state === 'succeeded';
  };
};

const failOperation = <Cause>(res: Response, logMessage: string, detail: string, error: Cause, directory?: string) => {
  const secrets = directory ? [directory] : [];
  console.error(`${logMessage}:`, redactGitText(error, { secrets }));
  problem(res, 500, 'OPERATION_FAILED', detail, { title: 'Host operation failed' });
};

export function registerGitRangeRoutes(
  app: Application,
  getGitLibraries: () => Promise<GitLibraries>,
  dependencies: GitRangeRouteDependencies = {},
): void {
  const fetchBranch = createBoundRemoteBranchFetcher(dependencies);

  app.get('/api/git/range-diff', async (req, res) => {
    const query = parseQuery(rangeDiffQuerySchema, req, res);
    if (!query) return;
    try {
      const { getRangeDiff } = await getGitLibraries();
      const diff = await getRangeDiff(query.directory, {
        base: query.base,
        head: query.head,
        includeWorkingTree: query.includeWorkingTree === true,
        path: query.path || undefined,
        previousPath: query.previousPath || undefined,
        contextLines: query.context ?? 3,
      });
      res.json({ diff });
    } catch (error) {
      failOperation(res, 'Failed to get git range diff', 'The git range diff could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/range-file-versions', async (req, res) => {
    const query = parseQuery(rangeFileVersionsQuerySchema, req, res);
    if (!query) return;
    try {
      const { getRangeFileVersions } = await getGitLibraries();
      res.json(await getRangeFileVersions(query.directory, {
        base: query.base,
        head: query.head,
        path: query.path,
        previousPath: query.previousPath || undefined,
        includeWorkingTree: query.includeWorkingTree === true,
      }));
    } catch (error) {
      failOperation(res, 'Failed to read file versions', 'The file versions could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/branch-base', async (req, res) => {
    const query = parseQuery(branchBaseQuerySchema, req, res);
    if (!query) return;
    try {
      const { getBranchBase } = await getGitLibraries();
      res.json(await getBranchBase(query.directory, query.branch));
    } catch (error) {
      failOperation(res, 'Failed to get branch base', 'The branch base could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/range-files', async (req, res) => {
    const query = parseQuery(rangeFilesQuerySchema, req, res);
    if (!query) return;
    try {
      const { getRangeFiles } = await getGitLibraries();
      const files = await getRangeFiles(query.directory, {
        base: query.base,
        head: query.head,
        includeWorkingTree: query.includeWorkingTree === true,
      });
      res.json({ files });
    } catch (error) {
      failOperation(res, 'Failed to get git range files', 'The git range files could not be read.', error, query.directory);
    }
  });

  app.post('/api/git/refresh-remote-ref', async (req, res) => {
    const query = parseQuery(refreshRemoteRefQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(refreshRemoteRefBodySchema, req, res);
    if (!body) return;
    try {
      const { refreshRemoteRef } = await getGitLibraries();
      const result = await refreshRemoteRef(query.directory, body.ref, { force: body.force === true, fetchBranch });
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to refresh remote git ref', 'The remote ref could not be refreshed.', error, query.directory);
    }
  });
}
