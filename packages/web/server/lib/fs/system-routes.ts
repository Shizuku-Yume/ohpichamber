import type { ChildProcess } from 'node:child_process';
import { z } from 'zod';

import { redactGitText } from '../git/redaction.js';
import { isRecord, isString } from '../shared/guards.js';
import type { Application } from '../shared/http-contracts.js';
import { parseBody, problem } from '../shared/http-problem.js';
import { openWindowsFolder, selectInWindowsExplorer } from './windows-shell-open.js';
import { runCommandInDirectory, type CommandOptions } from './exec-command.js';
import { createExecJobStore, type CommandResult } from './exec-jobs.js';
import { EXEC_JOB_MAX_OUTPUT_BYTES } from './exec-output.js';
import type { FsRouteContext } from './route-context.js';
import { errorFields, isErrorObject, isOsPermissionError, logUnexpected, nonEmptyString, sendOsPermissionDenied } from './route-support.js';

const cloneBodySchema = z.object({
  remoteUrl: nonEmptyString,
  destinationPath: nonEmptyString,
  gitIdentityId: z.string().optional(),
  unverifiedConfirmed: z.literal(true),
}).loose();

const revealBodySchema = z.object({
  path: nonEmptyString,
}).loose();

const execBodySchema = z.object({
  commands: z.array(z.unknown()).min(1),
  cwd: nonEmptyString,
  background: z.boolean().optional(),
}).loose();

const createCommandTimeoutMs = () => {
  const raw = Number(process.env.OHPICHAMBER_FS_EXEC_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return 5 * 60 * 1000;
};

const deriveCloneDirectoryName = (remoteUrl: string) => {
  const remote = remoteUrl.trim();
  if (!remote) return '';
  const withoutQuery = remote.split(/[?#]/, 1)[0] || remote;
  const match = withoutQuery.match(/([^/:]+?)(?:\.git)?\/?$/);
  return match?.[1]?.trim() || '';
};

export const registerSystemRoutes = (app: Application, context: FsRouteContext) => {
  const { resolveWorkspaceTarget } = context;
  const {
    path,
    fsPromises,
    spawn,
    platform = process.platform,
    crypto,
    normalizeDirectoryPath,
    buildAugmentedPath,
    cloneRepository,
    environmentRuntime = null,
  } = context.dependencies;

  const spawnDetached = (command: string, args: string[]) => new Promise<void>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(command, args, { windowsHide: true, stdio: 'ignore', detached: true });
    } catch (error) {
      reject(new Error('Failed to launch file browser', { cause: error }));
      return;
    }
    const onError = (error: Error) => {
      child.removeListener('spawn', onSpawn);
      reject(new Error('Failed to launch file browser', { cause: error }));
    };
    const onSpawn = () => {
      child.removeListener('error', onError);
      child.unref();
      resolve();
    };
    child.once('error', onError);
    child.once('spawn', onSpawn);
  });

  const execJobs = createExecJobStore();

  const commandTimeoutMs = createCommandTimeoutMs();

  const runUserCommand = async (options: CommandOptions) => runCommandInDirectory({
    ...options,
    spawn,
    execEnv: environmentRuntime
      ? await environmentRuntime.applyToDirectory(options.resolvedCwd, { ...process.env, PATH: buildAugmentedPath() }, { refresh: true })
      : { ...process.env, PATH: buildAugmentedPath() },
    commandTimeoutMs,
  });

  const runExecJob = async (commands: unknown[], options: Omit<CommandOptions, 'command' | 'maxOutputBytes'>) => {
    const results: CommandResult[] = [];
    let maxOutputBytes = EXEC_JOB_MAX_OUTPUT_BYTES;
    for (const command of commands) {
      if (!isString(command) || !command.trim()) {
        results.push({ command, success: false, error: 'Invalid command' });
        continue;
      }

      try {
        const { capturedBytes, ...result } = await runUserCommand({ ...options, command, maxOutputBytes });
        maxOutputBytes -= capturedBytes;
        results.push(result);
      } catch (error) {
        results.push({
          command,
          success: false,
          error: (error && errorFields(error)?.message) || 'Command execution failed',
        });
      }
    }
    return results;
  };

  app.post('/api/fs/clone', async (req, res) => {
    const isLegacy = !(
      isRecord(req.body)
      && 'unverifiedConfirmed' in req.body
      && req.body.unverifiedConfirmed === true
    );
    if (isLegacy) {
      return problem(res, 409, 'CONFLICT', 'Use a planned clone with explicit transport selection, or explicitly confirm unverified System Git.', {
        details: { reason: 'GIT_NETWORK_OPERATION_REQUIRED' },
      });
    }
    const body = parseBody(cloneBodySchema, req, res);
    if (!body) return;
    try {
      const remote = body.remoteUrl.trim();
      const destination = body.destinationPath.trim();
      const selectedGitIdentityId = isString(body.gitIdentityId)
        ? body.gitIdentityId.trim() || undefined
        : undefined;

      let resolvedDestination = path.resolve(normalizeDirectoryPath(destination));
      let parentPath = path.dirname(resolvedDestination);
      let directoryName = path.basename(resolvedDestination);

      const cloneIntoDestinationDirectory = destination.endsWith('/') || destination.endsWith('\\');
      if (cloneIntoDestinationDirectory) {
        const inferredName = deriveCloneDirectoryName(remote);
        if (!inferredName) {
          return problem(res, 400, 'INVALID_REQUEST', 'Could not infer repository directory name from URL');
        }
        parentPath = resolvedDestination;
        directoryName = inferredName;
        resolvedDestination = path.join(parentPath, directoryName);
      } else {
        try {
          const stat = await fsPromises.stat(resolvedDestination);
          if (stat.isDirectory()) {
            const inferredName = deriveCloneDirectoryName(remote);
            if (!inferredName) {
              return problem(res, 400, 'INVALID_REQUEST', 'Could not infer repository directory name from URL');
            }
            parentPath = resolvedDestination;
            directoryName = inferredName;
            resolvedDestination = path.join(parentPath, directoryName);
          }
        } catch (error) {
          if (!error || errorFields(error)?.code !== 'ENOENT') {
            throw error;
          }
        }
      }
      if (!directoryName || directoryName === '.' || directoryName === '..') {
        return problem(res, 400, 'INVALID_REQUEST', 'Destination path must include a directory name');
      }

      try {
        await fsPromises.access(resolvedDestination);
        return problem(res, 409, 'CONFLICT', 'Destination path already exists');
      } catch (error) {
        if (!error || errorFields(error)?.code !== 'ENOENT') {
          throw error;
        }
      }

      if (!(cloneRepository instanceof Function)) {
        return problem(res, 501, 'NOT_IMPLEMENTED', 'Repository cloning is unavailable');
      }
      const result = await cloneRepository({
        remoteUrl: remote,
        destinationPath: resolvedDestination,
        gitIdentityId: selectedGitIdentityId,
        unverifiedConfirmed: true,
      });
      if (result.state === 'partial' && result.completedSteps?.includes('checked-out')) {
        return res.status(200).json({
          success: false, state: 'partial', setupRequired: true,
          path: resolvedDestination, operationId: result.operationId,
          error: 'Checkout retained. Open Git setup to finish; do not clone again.'
        });
      }
      if (result.state !== 'succeeded') {
        const conflict = result.error?.code === 'CONFLICT';
        if (conflict) {
          return problem(res, 409, 'CONFLICT', 'Destination path already exists');
        }
        const redacted = redactGitText(result.error?.message || 'Failed to clone repository', {
          secrets: [remote, resolvedDestination],
        });
        logUnexpected('Failed to clone repository:', redacted);
        return problem(res, 500, 'OPERATION_FAILED', 'Failed to clone repository.', { title: 'Host operation failed' });
      }

      return res.json({
        success: true,
        path: resolvedDestination,
        output: redactGitText(result.output || '', { secrets: [remote, resolvedDestination] }),
      });
    } catch (error) {
      if (errorFields(error)?.code === 'INVALID_GIT_IDENTITY') {
        return problem(res, 400, 'INVALID_REQUEST', 'Selected Git identity is unavailable');
      }
      if (errorFields(error)?.status === 400 || errorFields(error)?.code === 'INVALID_GIT_NETWORK_OPERATION') {
        return problem(res, 400, 'INVALID_REQUEST', 'Repository URL is invalid');
      }
      if (errorFields(error)?.code === 'CONFLICT' || errorFields(error)?.status === 409) {
        return problem(res, 409, 'CONFLICT', 'Destination path already exists');
      }
      logUnexpected('Failed to clone repository:', error);
      return problem(res, 500, 'OPERATION_FAILED', 'Failed to clone repository.', { title: 'Host operation failed' });
    }
  });

  app.post('/api/fs/reveal', async (req, res) => {
    const body = parseBody(revealBodySchema, req, res);
    if (!body) return;
    const targetPath = body.path;

    try {
      const resolved = path.resolve(targetPath.trim());
      await fsPromises.access(resolved);

      if (platform === 'darwin') {
        const stat = await fsPromises.stat(resolved);
        if (stat.isDirectory()) {
          await spawnDetached('open', [resolved]);
        } else {
          await spawnDetached('open', ['-R', resolved]);
        }
      } else if (platform === 'win32') {
        const stat = await fsPromises.stat(resolved);
        if (stat.isDirectory()) {
          await openWindowsFolder(spawn, resolved);
        } else {
          await selectInWindowsExplorer(spawn, resolved);
        }
      } else {
        const stat = await fsPromises.stat(resolved);
        const dir = stat.isDirectory() ? resolved : path.dirname(resolved);
        await spawnDetached('xdg-open', [dir]);
      }

      return res.json({ success: true, path: resolved });
    } catch (error) {
      const err = error;
      if (isErrorObject(err) && err.code === 'ENOENT') {
        return problem(res, 404, 'NOT_FOUND', 'Path not found');
      }
      if (isOsPermissionError(err)) {
        return sendOsPermissionDenied(res, 'Access to path denied');
      }
      logUnexpected('Failed to reveal path:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to reveal path.', { title: 'Host operation failed' });
    }
  });

  app.post('/api/fs/exec', async (req, res) => {
    const body = parseBody(execBodySchema, req, res);
    if (!body) return;
    const { commands, cwd } = body;

    try {
      if (body.background === true) {
        console.warn('Rejected background /api/fs/exec request');
        return problem(res, 400, 'INVALID_REQUEST', 'Background command execution is not allowed');
      }
      const resolvedCwdCandidate = path.resolve(normalizeDirectoryPath(cwd));
      const resolvedForWorkspace = await resolveWorkspaceTarget(req, resolvedCwdCandidate);
      if (!resolvedForWorkspace.ok) {
        console.warn(`Rejected /api/fs/exec outside workspace: ${resolvedForWorkspace.error}`);
        return problem(res, 403, 'FORBIDDEN', resolvedForWorkspace.error);
      }
      const resolvedCwd = resolvedForWorkspace.resolved;
      const stats = await fsPromises.stat(resolvedCwd);
      if (!stats.isDirectory()) {
        return problem(res, 400, 'INVALID_REQUEST', 'Specified cwd is not a directory');
      }

      const shell = process.env.SHELL || (process.platform === 'win32' ? 'cmd.exe' : '/bin/sh');
      const shellFlag = process.platform === 'win32' ? '/c' : '-c';

      const jobId = crypto.randomUUID();
      const results = await runExecJob(commands, { shell, shellFlag, resolvedCwd });
      return res.type('application/json').send(execJobs.complete(jobId, results));
    } catch (error) {
      logUnexpected('Failed to execute commands:', error);
      return problem(res, 500, 'OPERATION_FAILED', 'Failed to execute commands.', { title: 'Host operation failed' });
    }
  });

  app.get('/api/fs/exec/:jobId', (req, res) => {
    const jobId = isString(req.params?.jobId) ? req.params.jobId : '';
    if (!jobId) {
      return problem(res, 400, 'INVALID_REQUEST', 'Job id is required');
    }

    const body = execJobs.get(jobId);
    if (!body) {
      return problem(res, 404, 'NOT_FOUND', 'Job not found');
    }

    return res.type('application/json').send(body);
  });
};
