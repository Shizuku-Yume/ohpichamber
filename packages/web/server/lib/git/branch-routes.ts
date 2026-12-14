import { z } from 'zod';
import { HostGitBranchListSchema } from '@ohpichamber/agent-contract';
import { isString } from '../shared/guards.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import { isDiskPathRemoteUrl, redactRemoteUrl } from '../source-control/url-redaction.js';
import type { Application } from '../shared/http-contracts.js';
import type { JsonObject as ContractJsonObject } from '@ohpichamber/agent-contract';
import type { GitRouteDependencies } from './routes.js';
import { directoryQuerySchema, errorFields, statusOf, userAction } from './route-support.js';
import type { GitRouteContext } from './route-support.js';

const toGitRemoteSummary = (remote: { name?: unknown; fetchUrl?: string | null; pushUrl?: string | null } | null | undefined) => ({
  name: String(remote?.name || ''),
  fetchUrl: redactRemoteUrl(remote?.fetchUrl),
  pushUrl: redactRemoteUrl(remote?.pushUrl),
});

const removeRemoteBodySchema = z.object({
  remote: z.string().trim().min(1),
}).loose();

const branchPushStatusBodySchema = z.object({
  branches: z.array(z.string()),
}).loose();

const branchesQuerySchema = z.object({
  directory: z.string().min(1),
  remote: z.enum(['live', 'local']).optional(),
}).loose();

export function registerGitBranchRoutes(app: Application, { lib, failOperation, logRedacted, sendValidatedJson }: GitRouteContext,
  onBranchRewritten: GitRouteDependencies['onBranchRewritten'],
) {
  app.get('/api/git/stashes', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      res.json({ stashes: await lib.listStashes(query.directory) });
    } catch (error) {
      failOperation(res, 'Failed to list stashes', 'The stashes could not be listed.', error, query.directory);
    }
  });

  app.post('/api/git/stashes/file-counts', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({}), req, res);
    if (!body) return;
    try {
      res.json({ counts: await lib.countStashFiles(query.directory, body.refs) });
    } catch (error) {
      failOperation(res, 'Failed to count stash files', 'The stash files could not be counted.', error, query.directory);
    }
  });

  app.get('/api/git/remotes', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const [remotes, addresses] = await Promise.all([lib.getRemotes(query.directory), lib.getRepositoryRemoteUrls(query.directory)]);
      const onDisk = new Set(addresses
        .filter((remote) => isDiskPathRemoteUrl(remote.fetchUrl) || isDiskPathRemoteUrl(remote.pushUrl))
        .map((remote) => remote.name));
      res.json(remotes.filter((remote) => !onDisk.has(remote.name)).map(toGitRemoteSummary));
    } catch (error) {
      failOperation(res, 'Failed to get remotes', 'The remotes could not be read.', error, query.directory);
    }
  });

  app.delete('/api/git/remotes', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(removeRemoteBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.removeRemote(query.directory, { remote: body.remote });
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to remove remote', 'The remote could not be removed.', error, query.directory);
    }
  });

  app.post('/api/git/change-id', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({ expectedHead: z.string().optional() }), req, res);
    if (!body) return;
    try {
      const { addChangeIdToHead } = await import('../source-control/change-id.js');
      const { sha, changeId, branch } = await addChangeIdToHead(query.directory, body.expectedHead ?? '');
      onBranchRewritten?.({ directory: query.directory, branch });
      return res.json({ sha, changeId });
    } catch (error) {
      const status = statusOf(error);
      const fields = errorFields(error);
      if (status !== undefined && status < 500) {
        const details: ContractJsonObject = {};
        if (isString(fields?.code)) details.reason = fields.code;
        return problem(res, status, status === 409 ? 'CONFLICT' : status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST',
          'The Change-Id could not be added.', { details: Object.keys(details).length > 0 ? details : undefined });
      }
      logRedacted('Failed to add a Change-Id', error, query.directory);
      return problem(res, 500, 'OPERATION_FAILED', 'The Change-Id could not be added.', {
        title: 'Host operation failed',
        details: { reason: isString(fields?.code) ? fields.code : 'CHANGE_ID_FAILED' },
      });
    }
  }));

  app.get('/api/git/conflict-details', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.getConflictDetails(query.directory);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to get conflict details', 'The conflict details could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/branches', async (req, res) => {
    const query = parseQuery(branchesQuerySchema, req, res);
    if (!query) return;
    try {
      const branches = await lib.getBranches(query.directory, { remote: query.remote === 'live' ? 'live' : 'local' });
      return sendValidatedJson(res, HostGitBranchListSchema, branches,
        'Git branches violate the wire contract', 'The branches could not be read.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to get branches', 'The branches could not be read.', error, query.directory);
    }
  });

  app.post('/api/git/branch-push-status', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(branchPushStatusBodySchema, req, res);
    if (!body) return;
    try {
      res.json(await lib.getUnpushedBranchCounts(query.directory, body.branches));
    } catch (error) {
      failOperation(res, 'Failed to get branch push status', 'The branch push status could not be read.', error, query.directory);
    }
  });
}
