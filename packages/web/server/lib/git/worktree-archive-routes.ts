import { z } from 'zod';
import type { HostGitWorktreeArchiveSessionBinding } from '@ohpichamber/agent-contract';
import { isString, isNonNullObject } from '../shared/guards.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import type { Application, Response } from '../shared/http-contracts.js';
import type { JsonObject as ContractJsonObject } from '@ohpichamber/agent-contract';
import type { GitLibraries, GitRouteDependencies } from './routes.js';
import type { LogRedacted } from './network-operation-routes.js';
import { directoryQuerySchema, errorFields, isInteger, isJsonValue, userAction } from './route-support.js';

const archiveWorktreeBodySchema = z.object({
  directory: z.string().min(1),
  id: z.unknown().optional(),
  title: z.unknown().optional(),
  sessionIds: z.unknown().optional(),
}).loose();

const restoreArchiveBodySchema = z.object({
  id: z.unknown().optional(),
  recovery: z.unknown().optional(),
}).loose();

const deleteArchiveBodySchema = z.object({
  id: z.unknown().optional(),
  deleteBranch: z.boolean().optional(),
}).loose();

interface ArchiveRouteDependencies {
  lib: GitLibraries;
  logRedacted: LogRedacted;
  worktreeBootstrapStore: GitRouteDependencies['worktreeBootstrapStore'];
  worktreeLeaseControl: GitRouteDependencies['worktreeLeaseControl'];
  worktreeArchiveSessionService: GitRouteDependencies['worktreeArchiveSessionService'];
}

export function registerGitWorktreeArchiveRoutes(app: Application, {
  lib, logRedacted, worktreeBootstrapStore, worktreeLeaseControl, worktreeArchiveSessionService,
}: ArchiveRouteDependencies) {
  const ARCHIVE_ERROR_STATUS = new Map<unknown, number>([
    ['WORKTREE_ARCHIVE_NOT_FOUND', 404],
    ['WORKTREE_ARCHIVE_IN_PROGRESS', 409],
    ['WORKTREE_ARCHIVE_NOT_APPLIED', 409],
    ['WORKTREE_ARCHIVE_PARTIAL', 409],
    ['WORKTREE_BOOTSTRAP_FAILED', 409],
  ]);
  type ArchiveSessionBindingView = HostGitWorktreeArchiveSessionBinding;
  const sendArchiveError = <Cause>(res: Response, error: Cause, fallback: string, directory?: string) => {
    const fields = errorFields(error);
    const status = ARCHIVE_ERROR_STATUS.get(fields?.code)
      ?? (isInteger(fields?.status) ? fields.status : isInteger(fields?.statusCode) ? fields.statusCode : 500);
    const details: ContractJsonObject = {};
    if (isString(fields?.code)) details.reason = fields.code;
    if (fields?.details && isNonNullObject(fields.details) && isJsonValue(fields.details)) {
      Object.assign(details, fields.details);
    }
    if (status >= 500) {
      logRedacted(fallback, error, directory);
    }
    problem(res, status, status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : 'OPERATION_FAILED',
      `${fallback}.`, {
      title: status >= 500 ? 'Host operation failed' : 'Host request failed',
      details: Object.keys(details).length > 0 ? details : undefined,
    });
  };

  app.get('/api/git/worktrees/archives', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const archives = await lib.listWorktreeArchives(query.directory);
      const prepareWorktreeArchiveDelete = worktreeArchiveSessionService?.prepareWorktreeArchiveDelete;
      if (!prepareWorktreeArchiveDelete) return res.json({ archives });
      const joined = await Promise.all(archives.map(async (archive) => {
        const owner = await prepareWorktreeArchiveDelete({ projectDirectory: query.directory, archiveId: archive.id });
        const binding = owner?.binding;
        const status: ArchiveSessionBindingView['status'] = !binding ? 'unbound' : binding.archiveRef !== archive.ref || binding.snapshotCommit !== archive.commit
          ? 'ref-changed' : binding.sessions.length ? 'bound' : 'verified-empty';
        const sessionBinding: ArchiveSessionBindingView = { status };
        if (binding) {
          sessionBinding.phase = binding.phase;
          sessionBinding.revision = binding.revision;
          if (binding.phase === 'restoring' && binding.targetWorkspaceId && binding.applyAttempted
            && !binding.sessions.some((item) => !isString(item) && ['move_intent', 'restored'].includes(item.progress))
            && isString(binding.preapplyHead)) {
            sessionBinding.recoveryHead = binding.preapplyHead;
          }
        }
        return { ...archive, sessionIds: [], sessionBinding };
      }));
      res.json({ archives: joined });
    } catch (error) {
      sendArchiveError(res, error, 'The worktree archives could not be listed', query.directory);
    }
  });

  app.post('/api/git/worktrees/archives', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(archiveWorktreeBodySchema, req, res);
    if (!body) return;
    if (!(worktreeBootstrapStore?.remove instanceof Function)) {
      return problem(res, 501, 'OPERATION_FAILED', 'Worktree bootstrap storage is not available', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    if (worktreeLeaseControl && (!(worktreeLeaseControl?.acquire instanceof Function) || !(worktreeLeaseControl?.release instanceof Function))) {
      return problem(res, 501, 'OPERATION_FAILED', 'Worker lifecycle control is not available', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      res.json(await lib.archiveWorktree(query.directory, {
        directory: body.directory,
        id: body.id,
        title: body.title,
        sessionIds: Array.isArray(body.sessionIds) ? body.sessionIds : undefined,
      }, { bootstrapStore: worktreeBootstrapStore, worktreeWorkers: worktreeLeaseControl, archiveSessions: worktreeArchiveSessionService }));
    } catch (error) {
      sendArchiveError(res, error, 'The worktree could not be archived', query.directory);
    }
  }));

  app.post('/api/git/worktrees/archives/restore', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(restoreArchiveBodySchema, req, res);
    if (!body) return;
    try {
      res.json(await lib.restoreWorktreeArchive(query.directory, { id: body.id, recovery: body.recovery }, { archiveSessions: worktreeArchiveSessionService }));
    } catch (error) {
      sendArchiveError(res, error, 'The worktree archive could not be restored', query.directory);
    }
  }));

  app.delete('/api/git/worktrees/archives', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(deleteArchiveBodySchema, req, res);
    if (!body) return;
    try {
      res.json(await lib.deleteWorktreeArchive(query.directory, { id: body.id, deleteBranch: body.deleteBranch === true }, { archiveSessions: worktreeArchiveSessionService }));
    } catch (error) {
      sendArchiveError(res, error, 'The worktree archive could not be deleted', query.directory);
    }
  }));
}
