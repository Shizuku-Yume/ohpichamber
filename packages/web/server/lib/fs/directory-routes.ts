import { z } from 'zod';

import { whileReachable } from '../directory-reachability/while-reachable.js';
import { GIT_LAUNCH_DIRECTORY, gitArgsIn } from '../git/git-launch.js';
import { isString } from '../shared/guards.js';
import type { Application } from '../shared/http-contracts.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import { canonicalDirectoryPath } from './canonical-path.js';
import { createGitCheckIgnoreTimeoutMs } from './search.js';
import type { FsRouteContext } from './route-context.js';
import { errorFields, isErrorObject, isOsPermissionError, logUnexpected, nonEmptyString, sendOsPermissionDenied } from './route-support.js';

interface DirectoryStatResult { path: string; isDirectory: boolean; realPath?: string }

const directoryStatsBodySchema = z.object({
  paths: z.array(z.unknown()).min(1).max(200),
}).loose();

const directoryStatQuerySchema = z.object({
  path: nonEmptyString,
}).loose();

const listQuerySchema = z.object({
  path: z.string().optional(),
  respectGitignore: z.string().optional(),
}).loose();

export const registerDirectoryRoutes = (app: Application, context: FsRouteContext) => {
  const { chatsRoot, realpathCache } = context;
  const {
    os,
    path,
    fsPromises,
    spawn,
    normalizeDirectoryPath,
    resolveGitBinaryForSpawn,
    projectRealpath = fsPromises.realpath.bind(fsPromises),
  } = context.dependencies;

  const gitCheckIgnoreTimeoutMs = createGitCheckIgnoreTimeoutMs();

  app.get('/api/fs/home', async (_req, res) => {
    try {
      const home = os.homedir();
      if (!home || !isString(home) || home.length === 0) {
        return problem(res, 500, 'INTERNAL_ERROR', 'Failed to resolve home directory.', { title: 'Host operation failed' });
      }
      const [canonicalChatsRoot, canonicalLegacyChatsRoot] = await Promise.all([
        canonicalDirectoryPath(chatsRoot, fsPromises, path),
        canonicalDirectoryPath(path.join(home, '.config', 'ohpichamber', 'chats'), fsPromises, path).catch((error) => {
          console.warn('Failed to resolve legacy chats root:', error);
          return undefined;
        }),
      ]);
      return res.json({ home, chatsRoot, canonicalChatsRoot, canonicalLegacyChatsRoot });
    } catch (error) {
      logUnexpected('Failed to resolve home directory:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to resolve home directory.', { title: 'Host operation failed' });
    }
  });

  app.get('/api/fs/directory-stat', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawPaths = new URL(String(req.url), 'http://ohpichamber.local').searchParams.getAll('path');
    const parsedQuery = directoryStatQuerySchema.safeParse({ path: rawPaths.length === 1 ? rawPaths[0] : undefined });
    if (!parsedQuery.success) {
      const issue = parsedQuery.error.issues[0];
      return problem(res, 400, 'INVALID_REQUEST', issue?.message ?? 'The request input is invalid', {
        details: { path: 'path' },
      });
    }
    const directoryPath = parsedQuery.data.path.trim();

    try {
      const resolvedPath = path.resolve(normalizeDirectoryPath(directoryPath));
      const stats = await whileReachable(resolvedPath, () => fsPromises.stat(resolvedPath));
      if (!stats.isDirectory()) {
        return problem(res, 400, 'INVALID_REQUEST', 'Specified path is not a directory', { details: { reason: 'not-directory' } });
      }
      return res.json({ isDirectory: true });
    } catch (error) {
      if (errorFields(error)?.code === 'ENOENT' || errorFields(error)?.code === 'ENOTDIR') {
        const missing = errorFields(error)?.code === 'ENOENT';
        return problem(res, missing ? 404 : 400, missing ? 'NOT_FOUND' : 'INVALID_REQUEST', missing ? 'Directory not found' : 'Specified path is not a directory', {
          details: { reason: missing ? 'not-found' : 'not-directory' },
        });
      }
      if (isOsPermissionError(error)) {
        return sendOsPermissionDenied(res, 'Access to directory denied');
      }
      logUnexpected('Failed to stat directory:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to stat directory.', { title: 'Host operation failed' });
    }
  });

  app.post('/api/fs/directory-stats', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = parseBody(directoryStatsBodySchema, req, res);
    if (!body) return;
    const directoryPaths = body.paths
      .filter((value) => value !== null && value !== undefined)
      .map((value) => String(value).trim())
      .filter((value) => value.length > 0);
    if (directoryPaths.length === 0) {
      return problem(res, 400, 'INVALID_REQUEST', 'paths array is required', { details: { path: 'paths' } });
    }

    const results = await Promise.all(directoryPaths.map(async (directoryPath) => {
      try {
        const resolvedPath = path.resolve(normalizeDirectoryPath(directoryPath));
        const stats = await whileReachable(resolvedPath, () => fsPromises.stat(resolvedPath));
        if (!stats.isDirectory()) {
          return { path: directoryPath, isDirectory: false, reason: 'not-directory' };
        }
        const realPath = await whileReachable(resolvedPath, () => projectRealpath(resolvedPath)).catch(() => null);
        const result: DirectoryStatResult = { path: directoryPath, isDirectory: true };
        if (realPath) result.realPath = realPath;
        return result;
      } catch (error) {
        if (errorFields(error)?.code === 'ENOENT' || errorFields(error)?.code === 'ENOTDIR') {
          return { path: directoryPath, isDirectory: false, reason: errorFields(error)?.code === 'ENOENT' ? 'not-found' : 'not-directory' };
        }
        if (isOsPermissionError(error)) {
          return { path: directoryPath, isDirectory: false, reason: 'denied' };
        }
        return { path: directoryPath, isDirectory: false, reason: 'unknown' };
      }
    }));

    return res.json({ results });
  });

  app.get('/api/fs/list', async (req, res) => {
    const query = parseQuery(listQuerySchema, req, res);
    if (!query) return;
    const rawPath = isString(query.path) && query.path.trim().length > 0
      ? query.path.trim()
      : os.homedir();
    const respectGitignore = query.respectGitignore === 'true';
    let requestedPath = '';
    let resolvedPath = '';

    try {
      requestedPath = path.resolve(normalizeDirectoryPath(rawPath));
      resolvedPath = await realpathCache.resolve(requestedPath);

      const stats = await fsPromises.stat(resolvedPath);
      if (!stats.isDirectory()) {
        return problem(res, 400, 'INVALID_REQUEST', 'Specified path is not a directory', { details: { reason: 'not-directory' } });
      }

      const dirents = await fsPromises.readdir(resolvedPath, { withFileTypes: true });
      const ignoredPaths = new Set<string>();
      if (respectGitignore) {
        try {
          const pathsToCheck = dirents.map((d) => d.name);
          if (pathsToCheck.length > 0) {
            try {
              const result = await new Promise<string>((resolve) => {
                const child = spawn(resolveGitBinaryForSpawn(), gitArgsIn(resolvedPath, ['check-ignore', '--', ...pathsToCheck]), {
                  cwd: GIT_LAUNCH_DIRECTORY,
                  windowsHide: true,
                  stdio: ['ignore', 'pipe', 'ignore'],
                });

                let stdout = '';
                let settled = false;
                let timeout: ReturnType<typeof setTimeout> | null = null;
                const finish = (value: string) => {
                  if (settled) return;
                  settled = true;
                  if (timeout) clearTimeout(timeout);
                  resolve(value);
                };

                if (gitCheckIgnoreTimeoutMs > 0) {
                  timeout = setTimeout(() => {
                    try {
                      child.kill('SIGKILL');
                    } catch {
                      void 0;
                    }
                    finish('');
                  }, gitCheckIgnoreTimeoutMs);
                }

                child.stdout.on('data', (data) => { stdout += data.toString(); });
                child.on('close', () => finish(stdout));
                child.on('error', () => finish(''));
              });

              result.split('\n').filter(Boolean).forEach((name) => {
                const fullPath = path.join(resolvedPath, name.trim());
                ignoredPaths.add(fullPath);
              });
            } catch {
              void 0;
            }
          }
        } catch {
          void 0;
        }
      }

      const entries = await Promise.all(
        dirents.map(async (dirent) => {
          const physicalEntryPath = path.join(resolvedPath, dirent.name);
          if (respectGitignore && ignoredPaths.has(physicalEntryPath)) {
            return null;
          }

          let isDirectory = dirent.isDirectory();
          const isSymbolicLink = dirent.isSymbolicLink();

          if (!isDirectory && isSymbolicLink) {
            try {
              const linkStats = await fsPromises.stat(physicalEntryPath);
              isDirectory = linkStats.isDirectory();
            } catch {
              isDirectory = false;
            }
          }

          return {
            name: dirent.name,
            path: path.join(requestedPath, dirent.name),
            isDirectory,
            isFile: dirent.isFile(),
            isSymbolicLink,
          };
        })
      );

      return res.json({
        path: requestedPath,
        entries: entries.filter(Boolean),
      });
    } catch (error) {
      const err = error;
      const code = isErrorObject(err) && 'code' in err ? err.code : undefined;
      if (code !== 'ENOENT') {
        logUnexpected('Failed to list directory:', error);
      }
      if (code === 'ENOENT') {
        return problem(res, 404, 'NOT_FOUND', 'Directory not found', { details: { reason: 'not-found' } });
      }
      if (isOsPermissionError(err)) {
        return sendOsPermissionDenied(res, 'Access to directory denied');
      }
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to list directory.', { title: 'Host operation failed' });
    }
  });
};
