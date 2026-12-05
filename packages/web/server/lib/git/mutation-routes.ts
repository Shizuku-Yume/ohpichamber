import { z } from 'zod';
import {
  HostGitBranchMutationResultSchema,
  HostGitCommitResultSchema,
  HostGitSequencerResultSchema,
  HostGitStashPushResultSchema,
  HostGitStashRefResultSchema,
  HostGitSuccessResultSchema,
} from '@ohpichamber/agent-contract';
import { isString } from '../shared/guards.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import type { Application, NextFunction, Request, Response } from '../shared/http-contracts.js';
import type { JsonObject as ContractJsonObject, JsonValue as ContractJsonValue } from '@ohpichamber/agent-contract';
import type { GitLibraries } from './routes.js';
import type { FailOperation, SendValidatedJson } from './network-operation-routes.js';

type RouteHandler = (req: Request, res: Response, next: NextFunction) => Promise<void | Response>;
type UserAction = (handler: RouteHandler) => (req: Request, res: Response, next: NextFunction) => void;
type ErrorFieldsOf = <Value>(error: Value) => {
  readonly message?: unknown; readonly code?: unknown; readonly status?: unknown; readonly statusCode?: unknown;
  readonly reason?: unknown; readonly stderr?: unknown; readonly stdout?: unknown; readonly remoteName?: unknown;
  readonly details?: unknown; readonly commit?: unknown; readonly branch?: unknown; readonly extras?: unknown;
} | undefined;

const isInteger = (value: unknown): value is number => Number.isInteger(value);

export interface MutationRouteDependencies {
  lib: GitLibraries;
  failOperation: FailOperation;
  sendValidatedJson: SendValidatedJson;
  userAction: UserAction;
  errorFields: ErrorFieldsOf;
  isJsonValue: (value: unknown) => value is ContractJsonValue;
}

const directoryQuerySchema = z.object({
  directory: z.string().trim().min(1),
}).loose();

const COMMIT_HASH = /^[0-9a-fA-F]{7,40}$/;

const stageBodySchema = z.object({
  path: z.string().optional(),
  paths: z.array(z.unknown()).optional(),
}).loose()
  .refine((body) => {
    const values = Array.isArray(body.paths) ? body.paths : (body.path === undefined ? [] : [body.path]);
    return values.some((value) => isString(value) && value.trim());
  }, { message: 'path parameter is required', path: ['path'] });

const applyHunkBodySchema = z.object({
  path: z.string().min(1),
  patch: z.string().trim().min(1),
  action: z.enum(['stage', 'unstage', 'discard']),
}).loose();

const commitBodySchema = z.object({
  message: z.string().min(1),
  changeId: z.boolean().optional(),
  notes: z.boolean().optional(),
  addAll: z.boolean().optional(),
  files: z.unknown().optional(),
  stageFiles: z.unknown().optional(),
}).loose();

const branchBodySchema = z.object({
  branch: z.string().min(1),
}).loose();

const createBranchBodySchema = z.object({
  name: z.string().min(1),
  startPoint: z.string().optional(),
}).loose();

const deleteBranchBodySchema = z.object({
  branch: z.string().min(1),
  force: z.unknown().optional(),
}).loose();

const renameBranchBodySchema = z.object({
  oldName: z.string().min(1),
  newName: z.string().min(1),
}).loose();

const hashBodySchema = z.object({
  hash: z.string().regex(COMMIT_HASH, 'hash must be a valid commit SHA'),
}).loose();

const resetBodySchema = z.object({
  hash: z.string().regex(COMMIT_HASH, 'hash must be a valid commit SHA'),
  mode: z.enum(['soft', 'mixed', 'hard']),
  force: z.unknown().optional(),
}).loose();

const readStagePaths = (body: { path?: string | undefined; paths?: unknown[] | undefined }) => {
  const filePaths = Array.isArray(body.paths) ? body.paths : (body.path === undefined ? [] : [body.path]);
  return filePaths.filter((value): value is string => typeof value === 'string');
};

export function registerGitMutationRoutes(app: Application, {
  lib,
  failOperation,
  sendValidatedJson,
  userAction,
  errorFields,
  isJsonValue,
}: MutationRouteDependencies) {
  app.post('/api/git/revert', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.object({ path: z.string().min(1), scope: z.enum(['working', 'all']).optional() }).loose(), req, res);
    if (!body) return;
    try {
      await lib.revertFile(query.directory, body.path, { scope: body.scope });
      sendValidatedJson(res, HostGitSuccessResultSchema, { success: true },
        'Git revert result violates the wire contract', 'The file could not be reverted.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to revert git file', 'The file could not be reverted.', error, query.directory);
    }
  });

  app.post('/api/git/stage', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(stageBodySchema, req, res);
    if (!body) return;
    try {
      await lib.stageFiles(query.directory, readStagePaths(body));
      sendValidatedJson(res, HostGitSuccessResultSchema, { success: true },
        'Git stage result violates the wire contract', 'The files could not be staged.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to stage git file', 'The files could not be staged.', error, query.directory);
    }
  });

  app.post('/api/git/unstage', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(stageBodySchema, req, res);
    if (!body) return;
    try {
      await lib.unstageFiles(query.directory, readStagePaths(body));
      sendValidatedJson(res, HostGitSuccessResultSchema, { success: true },
        'Git unstage result violates the wire contract', 'The files could not be unstaged.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to unstage git file', 'The files could not be unstaged.', error, query.directory);
    }
  });

  app.post('/api/git/apply-hunk', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(applyHunkBodySchema, req, res);
    if (!body) return;
    try {
      await lib.applyHunk(query.directory, body.path, { patch: body.patch, action: body.action });
      sendValidatedJson(res, HostGitSuccessResultSchema, { success: true },
        'Git apply-hunk result violates the wire contract', 'The hunk could not be applied.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to apply git hunk', 'The hunk could not be applied.', error, query.directory);
    }
  });

  app.post('/api/git/stash', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({}), req, res);
    if (!body) return;
    try {
      sendValidatedJson(res, HostGitStashPushResultSchema, await lib.stashPush(query.directory, body),
        'Git stash push result violates the wire contract', 'The changes could not be stashed.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to stash changes', 'The changes could not be stashed.', error, query.directory);
    }
  });

  app.post('/api/git/stash/apply', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({}), req, res);
    if (!body) return;
    try {
      sendValidatedJson(res, HostGitStashRefResultSchema, await lib.stashApply(query.directory, body),
        'Git stash apply result violates the wire contract', 'The stash could not be applied.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to apply stash', 'The stash could not be applied.', error, query.directory);
    }
  });

  app.post('/api/git/stash/pop', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({}), req, res);
    if (!body) return;
    try {
      sendValidatedJson(res, HostGitStashRefResultSchema, await lib.stashPop(query.directory, body),
        'Git stash pop result violates the wire contract', 'The stash could not be popped.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to pop stash', 'The stash could not be popped.', error, query.directory);
    }
  });

  app.post('/api/git/stash/drop', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({}), req, res);
    if (!body) return;
    try {
      sendValidatedJson(res, HostGitStashRefResultSchema, await lib.stashDrop(query.directory, body),
        'Git stash drop result violates the wire contract', 'The stash could not be dropped.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to drop stash', 'The stash could not be dropped.', error, query.directory);
    }
  });

  app.post('/api/git/rebase', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({ onto: z.string().optional() }), req, res);
    if (!body) return;
    try {
      const result = await lib.rebase(query.directory, body.onto === undefined ? {} : { onto: body.onto });
      sendValidatedJson(res, HostGitSequencerResultSchema, result,
        'Git rebase result violates the wire contract', 'The rebase could not be completed.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to rebase', 'The rebase could not be completed.', error, query.directory);
    }
  }));

  app.post('/api/git/rebase/abort', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.abortRebase(query.directory);
      sendValidatedJson(res, HostGitSuccessResultSchema, result,
        'Git rebase abort result violates the wire contract', 'The rebase could not be aborted.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to abort rebase', 'The rebase could not be aborted.', error, query.directory);
    }
  });

  app.post('/api/git/merge', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({ branch: z.string().optional() }), req, res);
    if (!body) return;
    try {
      const result = await lib.merge(query.directory, body.branch === undefined ? {} : { branch: body.branch });
      sendValidatedJson(res, HostGitSequencerResultSchema, result,
        'Git merge result violates the wire contract', 'The merge could not be completed.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to merge', 'The merge could not be completed.', error, query.directory);
    }
  }));

  app.post('/api/git/merge/abort', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.abortMerge(query.directory);
      sendValidatedJson(res, HostGitSuccessResultSchema, result,
        'Git merge abort result violates the wire contract', 'The merge could not be aborted.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to abort merge', 'The merge could not be aborted.', error, query.directory);
    }
  });

  app.post('/api/git/rebase/continue', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.continueRebase(query.directory);
      sendValidatedJson(res, HostGitSequencerResultSchema, result,
        'Git rebase continue result violates the wire contract', 'The rebase could not be continued.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to continue rebase', 'The rebase could not be continued.', error, query.directory);
    }
  }));

  app.post('/api/git/merge/continue', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.continueMerge(query.directory);
      sendValidatedJson(res, HostGitSequencerResultSchema, result,
        'Git merge continue result violates the wire contract', 'The merge could not be continued.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to continue merge', 'The merge could not be continued.', error, query.directory);
    }
  }));

  app.post('/api/git/commit', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(commitBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.commit(query.directory, body.message, {
        addAll: body.addAll === true,
        files: body.files,
        stageFiles: body.stageFiles,
        changeId: body.changeId,
        notes: body.notes,
        notesMessage: body.message,
      });
      sendValidatedJson(res, HostGitCommitResultSchema, result,
        'Git commit result violates the wire contract', 'The commit could not be created.', query.directory);
    } catch (error) {
      const errorInfo = errorFields(error);
      if (errorInfo?.code === 'COMMIT_EXTRAS_FAILED') {
        const details: ContractJsonObject = { reason: 'COMMIT_EXTRAS_FAILED' };
        if (isJsonValue(errorInfo.commit)) details.commit = errorInfo.commit;
        if (isJsonValue(errorInfo.branch)) details.branch = errorInfo.branch;
        if (isJsonValue(errorInfo.extras)) details.extras = errorInfo.extras;
        return problem(res, isInteger(errorInfo.status) ? errorInfo.status : 409, 'CONFLICT',
          'The commit was created but not every requested extra was applied.', { details });
      }
      failOperation(res, 'Failed to commit', 'The commit could not be created.', error, query.directory);
    }
  }));

  app.post('/api/git/branches', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(createBranchBodySchema, req, res);
    if (!body) return;
    const { createBranch } = lib;
    try {
      const result = await createBranch(query.directory, body.name, body.startPoint === undefined ? {} : { startPoint: body.startPoint });
      sendValidatedJson(res, HostGitBranchMutationResultSchema, result,
        'Git create branch result violates the wire contract', 'The branch could not be created.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to create branch', 'The branch could not be created.', error, query.directory);
    }
  }));

  app.delete('/api/git/branches', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(deleteBranchBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.deleteBranch(query.directory, body.branch, { force: body.force });
      sendValidatedJson(res, HostGitSuccessResultSchema, result,
        'Git delete branch result violates the wire contract', 'The branch could not be deleted.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to delete branch', 'The branch could not be deleted.', error, query.directory);
    }
  });

  app.put('/api/git/branches/rename', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(renameBranchBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.renameBranch(query.directory, body.oldName, body.newName);
      sendValidatedJson(res, HostGitBranchMutationResultSchema, result,
        'Git rename branch result violates the wire contract', 'The branch could not be renamed.', query.directory);
    } catch (error) {
      if (errorFields(error)?.statusCode === 409) {
        return problem(res, 409, 'CONFLICT', 'The branch could not be renamed.');
      }
      failOperation(res, 'Failed to rename branch', 'The branch could not be renamed.', error, query.directory);
    }
  });

  app.post('/api/git/checkout', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(branchBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.checkoutBranch(query.directory, body.branch);
      sendValidatedJson(res, HostGitBranchMutationResultSchema, result,
        'Git checkout branch result violates the wire contract', 'The branch could not be checked out.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to checkout branch', 'The branch could not be checked out.', error, query.directory);
    }
  }));

  app.post('/api/git/checkout-commit', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(hashBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.checkoutCommit(query.directory, body.hash);
      sendValidatedJson(res, HostGitSuccessResultSchema, result,
        'Git checkout commit result violates the wire contract', 'The commit could not be checked out.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to checkout commit', 'The commit could not be checked out.', error, query.directory);
    }
  }));

  app.post('/api/git/cherry-pick', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(hashBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.cherryPick(query.directory, body.hash);
      sendValidatedJson(res, HostGitSequencerResultSchema, result,
        'Git cherry-pick result violates the wire contract', 'The commit could not be cherry-picked.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to cherry-pick', 'The commit could not be cherry-picked.', error, query.directory);
    }
  }));

  app.post('/api/git/revert-commit', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(hashBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.revertCommit(query.directory, body.hash);
      sendValidatedJson(res, HostGitSequencerResultSchema, result,
        'Git revert commit result violates the wire contract', 'The commit could not be reverted.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to revert commit', 'The commit could not be reverted.', error, query.directory);
    }
  }));

  app.post('/api/git/reset-to-commit', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(resetBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.resetToCommit(query.directory, body.hash, body.mode, body.force === true);
      sendValidatedJson(res, HostGitSuccessResultSchema, result,
        'Git reset to commit result violates the wire contract', 'The reset could not be completed.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to reset to commit', 'The reset could not be completed.', error, query.directory);
    }
  });
}
