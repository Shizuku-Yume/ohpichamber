import { z } from 'zod';
import { HostGitWorktreeListSchema } from '@ohpichamber/agent-contract';
import { isString } from '../shared/guards.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import { createWorktreeCreation } from './worktree-creation.js';
import { registerGitWorktreeCreateRoutes } from './worktree-create-routes.js';
import type { Application, Response } from '../shared/http-contracts.js';
import type { JsonObject as ContractJsonObject } from '@ohpichamber/agent-contract';
import type { GitRouteDependencies } from './routes.js';
import { directoryQuerySchema, errorFields, statusOf, isJsonValue, userAction, enrichWorktreeProvenance } from './route-support.js';
import type { GitRouteContext } from './route-support.js';
import { registerGitWorktreeArchiveRoutes } from './worktree-archive-routes.js';

const removeWorktreeBodySchema = z.object({
  directory: z.string().min(1),
  deleteLocalBranch: z.boolean().optional(),
  teardownCommand: z.string().optional(),
}).loose();

const validateDirectoryBodySchema = z.object({
  directory: z.string().min(1),
  worktreeRoot: z.string().min(1),
}).loose();

const canonicalizeBodySchema = z.object({
  directory: z.string().min(1),
}).loose();

const worktreeTitleBodySchema = z.object({ title: z.string(), by: z.enum(['user', 'agent']).default('user') }).loose();
const worktreePinBodySchema = z.object({ pinned: z.boolean(), list: z.string().nullable().optional() }).loose();

interface WorktreeRouteDependencies extends GitRouteContext {
  worktreeCreation: ReturnType<typeof createWorktreeCreation>;
  worktreeBootstrapStore: GitRouteDependencies['worktreeBootstrapStore'];
  worktreeLeaseControl: GitRouteDependencies['worktreeLeaseControl'];
  worktreeArchiveSessionService: GitRouteDependencies['worktreeArchiveSessionService'];
  contributorProvenance: GitRouteDependencies['contributorProvenance'];
  isContributorCheckout: ((directory: string) => Promise<boolean>) | undefined;
}

export function registerGitWorktreeRoutes(app: Application, {
  lib, logRedacted, failOperation, sendValidatedJson, worktreeCreation, worktreeBootstrapStore,
  worktreeLeaseControl, worktreeArchiveSessionService, contributorProvenance, isContributorCheckout,
}: WorktreeRouteDependencies) {
  const worktreeTeardownCodeOf = <Cause>(error: Cause) => (errorFields(error)?.code === 'WORKTREE_TEARDOWN_FAILED' ? 'WORKTREE_TEARDOWN_FAILED' : undefined);

  app.get('/api/git/worktrees', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const worktrees = await enrichWorktreeProvenance(await lib.getWorktrees(query.directory), contributorProvenance);
      if (worktrees.length > 0) {
        void lib.observeWorktreeTopology(query.directory);
      }
      return sendValidatedJson(res, HostGitWorktreeListSchema, worktrees,
        'Git worktrees violate the wire contract', 'The worktrees could not be read.', query.directory);
    } catch (error) {
      if (errorFields(error)?.code === 'CONTRIBUTOR_PROVENANCE_STORE_INVALID') {
        return failOperation(res, 'Failed to verify contributor worktree provenance', 'The contributor worktree provenance could not be verified.', error, query.directory);
      }
      failOperation(res, 'Failed to get worktrees', 'The worktrees could not be read.', error, query.directory);
    }
  });

  app.put('/api/git/worktrees/title', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(worktreeTitleBodySchema, req, res);
    if (!body) return;
    try {
      res.json(await lib.setWorktreeTaskTitle(query.directory, body));
    } catch (error) {
      const status = statusOf(error);
      if (status !== undefined && status < 500) {
        logRedacted('Failed to set the worktree task title', error, query.directory);
        problem(res, status, status === 409 ? 'CONFLICT' : status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST', 'The task title could not be set.');
        return;
      }
      failOperation(res, 'Failed to set the worktree task title', 'The task title could not be set.', error, query.directory);
    }
  }));

  app.put('/api/git/worktrees/pin', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(worktreePinBodySchema, req, res);
    if (!body) return;
    try {
      res.json(await lib.setWorktreePinned(query.directory, body.pinned, body.list ?? null));
    } catch (error) {
      const status = statusOf(error);
      if (status !== undefined && status < 500) {
        logRedacted('Failed to pin the worktree', error, query.directory);
        problem(res, status, status === 409 ? 'CONFLICT' : status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST', 'The worktree could not be pinned.');
        return;
      }
      failOperation(res, 'Failed to pin the worktree', 'The worktree could not be pinned.', error, query.directory);
    }
  }));

  registerGitWorktreeCreateRoutes(app, {
    worktreeCreation, lib, worktreeBootstrapStore, failOperation, logRedacted, userAction, errorFields, statusOf, isJsonValue,
  });

  app.get('/api/git/worktrees/bootstrap-status', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      if (!(worktreeBootstrapStore?.read instanceof Function)
        || !(worktreeBootstrapStore?.write instanceof Function)) {
        return problem(res, 501, 'OPERATION_FAILED', 'Worktree bootstrap storage is not available', {
          title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
        });
      }

      const status = await lib.getWorktreeBootstrapStatus(query.directory, { bootstrapStore: worktreeBootstrapStore });
      res.json(status);
    } catch (error) {
      failOperation(res, 'Failed to get worktree bootstrap status', 'The worktree bootstrap status could not be read.', error, query.directory);
    }
  });

  app.delete('/api/git/worktrees', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(removeWorktreeBodySchema, req, res);
    if (!body) return;
    try {
      if (!(worktreeBootstrapStore?.remove instanceof Function)) {
        return problem(res, 501, 'OPERATION_FAILED', 'Worktree bootstrap storage is not available', {
          title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
        });
      }

      const removeOptions: Parameters<typeof lib.removeWorktree>[2] = { bootstrapStore: worktreeBootstrapStore };
      if (worktreeLeaseControl) removeOptions.removalWorkers = worktreeLeaseControl;
      const result = await lib.removeWorktree(query.directory, {
        directory: body.directory,
        deleteLocalBranch: body.deleteLocalBranch === true,
        teardownCommand: body.teardownCommand,
        isContributorCheckout,
      }, removeOptions);
      res.json({ success: Boolean(result) });
    } catch (error) {
      const status = statusOf(error);
      const errorCode = errorFields(error)?.code;
      const reason = status !== undefined || errorCode === 'WORKTREE_UNREGISTERED'
        ? (isString(errorCode) ? errorCode : undefined)
        : worktreeTeardownCodeOf(error);
      const details: ContractJsonObject = {};
      if (reason) details.reason = reason;
      if (status !== undefined && status < 500) {
        logRedacted('Failed to remove worktree', error, query.directory);
        return problem(res, status, status === 409 ? 'CONFLICT' : status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST',
          'The worktree could not be removed.', { details: Object.keys(details).length > 0 ? details : undefined });
      }
      return failOperationWithDetails(res, 'Failed to remove worktree', 'The worktree could not be removed.', error, query.directory, details);
    }
  }));

  const failOperationWithDetails = <Cause>(res: Response, logLabel: string, detail: string, error: Cause, directory: string | undefined, details: ContractJsonObject) => {
    logRedacted(logLabel, error, directory);
    return problem(res, 500, 'OPERATION_FAILED', detail, {
      title: 'Host operation failed',
      details: Object.keys(details).length > 0 ? details : undefined,
    });
  };

  app.post('/api/git/worktrees/teardown', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(removeWorktreeBodySchema, req, res);
    if (!body) return;
    try {
      await lib.teardownWorktree(query.directory, {
        directory: body.directory,
        teardownCommand: body.teardownCommand,
        isContributorCheckout,
      });
      res.json({ success: true });
    } catch (error) {
      const details: ContractJsonObject = {};
      const teardownCode = worktreeTeardownCodeOf(error);
      if (teardownCode) details.reason = teardownCode;
      failOperationWithDetails(res, 'Failed to tear down worktree', 'The worktree teardown command failed, so the worktree was kept.', error, query.directory, details);
    }
  }));

  app.post('/api/git/worktrees/snapshot', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({}), req, res);
    if (!body) return;
    try {
      res.json(await lib.snapshotWorktree(query.directory, { ref: body.ref }));
    } catch (error) {
      failOperation(res, 'Failed to snapshot worktree', 'The worktree snapshot could not be created.', error, query.directory);
    }
  });

  registerGitWorktreeArchiveRoutes(app, {
    lib, logRedacted, worktreeBootstrapStore, worktreeLeaseControl, worktreeArchiveSessionService,
  });

  app.get('/api/git/worktree-type', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const linked = await lib.isLinkedWorktree(query.directory);
      res.json({ linked });
    } catch (error) {
      failOperation(res, 'Failed to determine worktree type', 'The worktree type could not be determined.', error, query.directory);
    }
  });

  app.post('/api/git/validate-directory', async (req, res) => {
    const body = parseBody(validateDirectoryBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.validateWorktreeDirectory(body.directory, body.worktreeRoot);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to validate worktree directory', 'The worktree directory could not be validated.', error, body.directory);
    }
  });

  app.post('/api/git/canonicalize-worktree-state', async (req, res) => {
    const body = parseBody(canonicalizeBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.canonicalizeWorktreeState(body.directory);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to canonicalize worktree state', 'The worktree state could not be canonicalized.', error, body.directory);
    }
  });
}
