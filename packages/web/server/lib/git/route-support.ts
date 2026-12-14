import { z } from 'zod';
import { isString, isNonNullObject } from '../shared/guards.js';
import { runAsUserAction } from '../environment/refresh-scope.js';
import type { NextFunction, Request, Response } from '../shared/http-contracts.js';
import type { JsonValue as ContractJsonValue } from '@ohpichamber/agent-contract';
import type { GitLibraries, GitRouteDependencies } from './routes.js';
import type { LogRedacted, FailOperation, SendValidatedJson } from './network-operation-routes.js';

export interface GitRouteContext {
  lib: GitLibraries;
  logRedacted: LogRedacted;
  failOperation: FailOperation;
  sendValidatedJson: SendValidatedJson;
}

type ErrorFields = {
  readonly message?: unknown; readonly code?: unknown; readonly status?: unknown; readonly statusCode?: unknown;
  readonly reason?: unknown; readonly stderr?: unknown; readonly stdout?: unknown; readonly remoteName?: unknown;
  readonly details?: unknown; readonly commit?: unknown; readonly branch?: unknown; readonly extras?: unknown;
};
type RouteHandler = (req: Request, res: Response, next: NextFunction) => Promise<void | Response>;

const hasErrorFields = (value: unknown): value is ErrorFields => value !== null && value !== undefined;
export const errorFields = <Value>(error: Value) => (hasErrorFields(error) ? error : undefined);
export const statusOf = <Value>(error: Value) => {
  const status = errorFields(error)?.status;
  return isInteger(status) ? status : undefined;
};
export const isInteger = (value: unknown): value is number => Number.isInteger(value);
const isJsonScalar = (value: unknown): value is null | string | number | boolean => value === null
  || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
export const isJsonValue = (value: unknown): value is ContractJsonValue => {
  const pending: unknown[] = [value];
  while (pending.length) {
    const current = pending.pop();
    if (isJsonScalar(current)) continue;
    if (!isNonNullObject(current)) return false;
    for (const item of Array.isArray(current) ? current : Object.values(current)) pending.push(item);
  }
  return true;
};

export const directoryQuerySchema = z.object({
  directory: z.string().trim().min(1),
}).loose();

export const userAction = (handler: RouteHandler) => (req: Request, res: Response, next: NextFunction) => runAsUserAction(() => handler(req, res, next));

export const extractGitErrorText = <Cause>(error: Cause) => {
  const fields = errorFields(error);
  const message = isString(fields?.message) ? fields.message : '';
  const stderr = isString(fields?.stderr) ? fields.stderr : '';
  const stdout = isString(fields?.stdout) ? fields.stdout : '';
  const fallback = !message && error != null ? String(error) : '';
  return [message, stderr, stdout, fallback]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join('\n');
};

export const isNonRepoGitError = <Cause>(error: Cause) => /not a git repository/i.test(extractGitErrorText(error));

type ListedWorktree = { path: string; provenance?: { kind: 'contributor-fork'; revision: number; trust: 'untrusted'; push: 'destination-selection-required' } };
export const enrichWorktreeProvenance = async <Worktree extends ListedWorktree>(
  worktrees: Worktree[],
  contributorProvenance: GitRouteDependencies['contributorProvenance'],
) => {
  if (contributorProvenance?.readMany instanceof Function) {
    const records = await contributorProvenance.readMany(worktrees.map((worktree) => worktree.path));
    for (let index = 0; index < worktrees.length; index += 1) {
      const worktree = worktrees[index];
      const record = records[index];
      if (worktree && record?.provenance?.kind === 'contributor-fork') {
        worktree.provenance = {
          kind: 'contributor-fork', revision: record.revision,
          trust: 'untrusted', push: 'destination-selection-required',
        };
      }
    }
  }
  return worktrees;
};
