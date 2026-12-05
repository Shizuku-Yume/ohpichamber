import { z } from 'zod';
import { isString } from '../shared/guards.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import { WorktreeCreationError, hasClientContributorAuthority, worktreeCreationProblemDetail } from './worktree-creation.js';
import type { createWorktreeCreation } from './worktree-creation.js';
import type { Application, NextFunction, Request, Response } from '../shared/http-contracts.js';
import type { JsonObject as ContractJsonObject, JsonValue as ContractJsonValue } from '@ohpichamber/agent-contract';
import type { GitLibraries, GitRouteDependencies } from './routes.js';

type RouteHandler = (req: Request, res: Response, next: NextFunction) => Promise<void | Response>;
type ErrorFields = {
  readonly code?: unknown; readonly status?: unknown; readonly remoteName?: unknown;
};

const directoryQuerySchema = z.object({
  directory: z.string().trim().min(1),
}).loose();

const changeRequestSourceBodySchema = z.object({
  context: z.object({
    directory: z.string().min(1),
    repositoryId: z.string().min(1),
    provider: z.string().min(1),
    instance: z.string().min(1),
    accountId: z.string().min(1),
    bindingRevision: z.number().int(),
    primaryRemote: z.string().min(1),
  }).loose(),
  project: z.object({
    id: z.string().min(1),
    owner: z.string().min(1),
    name: z.string().min(1),
  }).loose(),
  number: z.number().int(),
  expectedHeadSha: z.string().min(1),
  requestedRemoteName: z.string().min(1),
}).loose();

const worktreeCreateBodySchema = z.object({
  mode: z.string().optional(),
  name: z.string().optional(),
  worktreeName: z.string().optional(),
  branchName: z.string().optional(),
  existingBranch: z.string().optional(),
  startRef: z.string().nullable().optional(),
  expectedRevision: z.string().optional(),
  setUpstream: z.boolean().optional(),
  upstreamRemote: z.string().optional(),
  upstreamBranch: z.string().optional(),
  ensureRemoteName: z.string().optional(),
  ensureRemoteUrl: z.string().optional(),
  contributorFork: z.boolean().optional(),
  contributorTransferComplete: z.boolean().optional(),
  changeRequestTransfer: z.boolean().optional(),
  returnAfterDirectoryCreated: z.boolean().optional(),
  createCommand: z.string().optional(),
  startCommand: z.string().optional(),
  changeRequestSource: changeRequestSourceBodySchema.nullish(),
  taskTitle: z.string().optional(),
  generatedBranchName: z.string().optional(),
  generatedBranchPrefix: z.string().optional(),
}).loose();

export interface WorktreeCreateRouteDependencies {
  worktreeCreation: ReturnType<typeof createWorktreeCreation>;
  lib: Pick<GitLibraries, 'validateWorktreeCreate' | 'previewWorktreeCreate'>;
  worktreeBootstrapStore: GitRouteDependencies['worktreeBootstrapStore'];
  failOperation: <Cause>(res: Response, logLabel: string, detail: string, error: Cause, directory?: string) => Response;
  logRedacted: <Cause>(label: string, error: Cause, directory?: string) => void;
  userAction: (handler: RouteHandler) => (req: Request, res: Response, next: NextFunction) => Promise<void | Response>;
  errorFields: <Value>(error: Value) => (Value & ErrorFields) | undefined;
  statusOf: <Value>(error: Value) => number | undefined;
  isJsonValue: (value: unknown) => value is ContractJsonValue;
}

export const registerGitWorktreeCreateRoutes = (app: Application, {
  worktreeCreation,
  lib,
  worktreeBootstrapStore,
  failOperation,
  logRedacted,
  userAction,
  errorFields,
  statusOf,
  isJsonValue,
}: WorktreeCreateRouteDependencies) => {
  const sendWorktreeCreationError = (res: Response, error: WorktreeCreationError, fallback: string, directory?: string) => {
    const fields = errorFields(error);
    const details: ContractJsonObject = {};
    const code = isString(fields?.code) ? fields.code : '';
    if (code) details.reason = code;
    if (fields?.remoteName !== undefined && isJsonValue(fields.remoteName)) details.remoteName = fields.remoteName;
    logRedacted(fallback, error, directory);
    const detail = error.status >= 500 ? 'The worktree could not be created.' : worktreeCreationProblemDetail(code);
    const problemCode = error.status >= 500 ? 'OPERATION_FAILED' : error.status === 409 ? 'CONFLICT' : error.status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST';
    const title = error.status >= 500 ? 'Host operation failed' : 'Host request failed';
    return problem(res, error.status, problemCode, detail, { title, details: Object.keys(details).length > 0 ? details : undefined });
  };

  app.post('/api/git/worktrees/validate', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(worktreeCreateBodySchema, req, res);
    if (!body) return;
    try {
      if (hasClientContributorAuthority(body)) {
        return problem(res, 400, 'INVALID_REQUEST', 'The contributor worktree request is invalid', { details: { reason: 'INVALID_CONTRIBUTOR_WORKTREE' } });
      }
      const input = await worktreeCreation.validationInput(query.directory, body);
      const result = await lib.validateWorktreeCreate(query.directory, input, { bootstrapStore: worktreeBootstrapStore });
      res.json(result);
    } catch (error) {
      if (error instanceof WorktreeCreationError) {
        return sendWorktreeCreationError(res, error, 'The worktree creation request is invalid', query.directory);
      }
      failOperation(res, 'Failed to validate worktree creation', 'The worktree creation could not be validated.', error, query.directory);
    }
  });

  app.post('/api/git/worktrees', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(worktreeCreateBodySchema, req, res);
    if (!body) return;
    try {
      res.json(await worktreeCreation.create(query.directory, body));
    } catch (error) {
      if (error instanceof WorktreeCreationError) {
        return sendWorktreeCreationError(res, error, 'The worktree could not be created', query.directory);
      }
      const status = statusOf(error);
      if (status !== undefined && status < 500) {
        logRedacted('Failed to create worktree', error, query.directory);
        const fields = errorFields(error);
        const details: ContractJsonObject = {};
        if (isString(fields?.code)) details.reason = fields.code;
        return problem(res, status, status === 409 ? 'CONFLICT' : status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST',
          'The worktree could not be created.', { details: Object.keys(details).length > 0 ? details : undefined });
      }
      failOperation(res, 'Failed to create worktree', 'The worktree could not be created.', error, query.directory);
    }
  }));

  app.post('/api/git/worktrees/preview', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(worktreeCreateBodySchema, req, res);
    if (!body) return;
    try {
      const preview = await lib.previewWorktreeCreate(query.directory, body);
      res.json(preview);
    } catch (error) {
      failOperation(res, 'Failed to preview worktree', 'The worktree could not be previewed.', error, query.directory);
    }
  });
};
