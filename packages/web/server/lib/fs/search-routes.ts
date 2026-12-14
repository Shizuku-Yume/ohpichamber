import type nodeFsPromises from 'node:fs/promises';
import type nodePath from 'node:path';
import { z } from 'zod';

import { isString } from '../shared/guards.js';
import type { Application } from '../shared/http-contracts.js';
import { parseQuery, problem } from '../shared/http-problem.js';
import { isPathWithinRoot } from './workspace-target.js';
import { createWorkspaceFileNameIndex } from './workspace-file-names.js';
import { createFsSearchRuntime } from './search.js';
import {
  CONTENT_SEARCH_DEFAULT_LIMIT,
  CONTENT_SEARCH_MAX_LIMIT,
  CONTENT_SEARCH_MAX_QUERY_LENGTH,
  createContentSearchRuntime,
} from './content-search.js';
import type { FsRouteContext } from './route-context.js';
import { errorFields, isErrorObject, isOsPermissionError, logUnexpected, nonEmptyString, sendOsPermissionDenied } from './route-support.js';

const findByNameQuerySchema = z.object({
  name: z.string().trim().min(1).max(255).refine(
    (value) => value !== '.' && value !== '..' && !/[/\\*?[\]:]/.test(value),
    { message: 'A plain file name is required' },
  ),
}).loose();

const searchQuerySchema = z.object({
  directory: z.string().optional(),
  query: z.string().optional(),
  limit: z.string().optional(),
  type: z.string().optional(),
  includeHidden: z.string().optional(),
  respectGitignore: z.string().optional(),
}).loose();

const findInFilesQuerySchema = z.object({
  query: z.string().trim().min(1).max(CONTENT_SEARCH_MAX_QUERY_LENGTH),
  regex: z.string().optional(),
  limit: z.string().optional(),
  includeHidden: z.string().optional(),
  respectGitignore: z.string().optional(),
}).loose();

const gitDirsQuerySchema = z.object({
  path: nonEmptyString,
}).loose();

const GIT_DIRS_MAX_DEPTH = 3;

const GIT_DIRS_MAX_DIRS = 100;

const GIT_DIRS_SKIP_LIST = new Set(['node_modules', 'dist', 'build', '.venv', 'target', '.next']);

const findGitDirectories = async ({ rootPath, root, fsPromises, path, os }: {
  rootPath: string; root: string; fsPromises: typeof nodeFsPromises; path: typeof nodePath; os: FsRouteContext['dependencies']['os'];
}) => {
  const repositories: string[] = [];
  const walked = new Set<string>();
  let complete = true;

  const commonDirectory = async (checkout: string) => {
    const marker = await fsPromises.realpath(path.join(checkout, '.git'));
    if (!isPathWithinRoot(marker, root, path, os)) return marker;
    const stats = await fsPromises.stat(marker);
    if (stats.isDirectory()) return marker;
    if (!stats.isFile() || stats.size > 8192) return null;
    const pointer = /^gitdir:\s*(.+?)\s*$/.exec(await fsPromises.readFile(marker, 'utf8'))?.[1];
    if (!pointer) return null;
    const gitDir = path.resolve(checkout, pointer);
    const parent = path.dirname(gitDir);
    return path.basename(parent) === 'worktrees' ? path.dirname(parent) : gitDir;
  };

  type Folder = { dir: string; depth: number; ancestors: string[] };
  const queue: Folder[] = [{ dir: rootPath, depth: 0, ancestors: [] }];
  const nested: Folder[] = [];
  let visited = 0;
  const scan = async ({ dir, depth, ancestors }: Folder) => {
    const real = dir === rootPath ? root : await fsPromises.realpath(dir);
    if (walked.has(real)) return;
    if (ancestors.length && !isPathWithinRoot(real, root, path, os)) return;
    walked.add(real);
    const entries = await fsPromises.readdir(dir, { withFileTypes: true });
    const marker = entries.find((entry) => entry.name === '.git');
    if (marker) {
      const common = marker.isDirectory() ? path.join(real, '.git') : await commonDirectory(real);
      if (common && ancestors.includes(common)) return;
      if (dir !== rootPath) repositories.push(dir);
      if (!isPathWithinRoot(real, root, path, os)) return;
      ancestors = [...ancestors, common ?? path.join(real, '.git')];
    }
    if (depth >= GIT_DIRS_MAX_DEPTH) return;
    const names: string[] = [];
    for (const entry of entries) {
      if (entry === marker || GIT_DIRS_SKIP_LIST.has(entry.name)) continue;
      if (entry.isSymbolicLink()) {
        try {
          const target = await fsPromises.realpath(path.join(dir, entry.name));
          if (ancestors.length && !isPathWithinRoot(target, root, path, os)) continue;
          if (!(await fsPromises.stat(path.join(dir, entry.name))).isDirectory()) continue;
        } catch (error) {
          const code = errorFields(error)?.code;
          if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'ELOOP') complete = false;
          continue;
        }
      } else if (!entry.isDirectory()) continue;
      names.push(entry.name);
    }
    const next = ancestors.length > 0 && dir !== rootPath ? nested : queue;
    for (const name of names.sort()) {
      next.push({ dir: path.join(dir, name), depth: depth + 1, ancestors });
    }
  };

  for (const folders of [queue, nested]) {
    for (const folder of folders) {
      if (visited >= GIT_DIRS_MAX_DIRS) {
        complete = false;
        break;
      }
      visited += 1;
      try {
        await scan(folder);
      } catch (error) {
        if (folder.dir === rootPath) throw error;
        complete = false;
      }
    }
  }
  return { repositories, complete };
};

export const registerSearchRoutes = (app: Application, context: FsRouteContext) => {
  const { managedRoots, chatsRoots, realpathCache, resolveWorkspaceTarget } = context;
  const {
    os,
    path,
    fsPromises,
    spawn,
    normalizeDirectoryPath,
    resolveProjectDirectory,
    resolveGitBinaryForSpawn,
    resolveRipgrepBinary = async () => null,
  } = context.dependencies;

  const workspaceFileNames = createWorkspaceFileNameIndex({ spawn, resolveGitBinary: resolveGitBinaryForSpawn });

  app.get('/api/fs/find-by-name', async (req, res) => {
    const query = parseQuery(findByNameQuerySchema, req, res);
    if (!query) return;
    const project = await resolveProjectDirectory(req);
    if (!project.directory) {
      return problem(res, 400, 'INVALID_REQUEST', project.error || 'Active workspace is required');
    }
    return res.json({ paths: await workspaceFileNames.find(project.directory, query.name) });
  });

  const filesystemSearch = createFsSearchRuntime({ fsPromises, path, spawn, resolveGitBinaryForSpawn, workspaceSearch: true });

  app.get('/api/fs/search', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const queryInput = parseQuery(searchQuerySchema, req, res);
    if (!queryInput) return;
    const query = isString(queryInput.query) ? queryInput.query : '';
    const type = queryInput.type === 'directory' ? 'directory' : 'file';
    const requestedLimit = isString(queryInput.limit) ? Number.parseInt(queryInput.limit, 10) : Number.NaN;
    const limit = Number.isInteger(requestedLimit)
      ? Math.min(Math.max(1, requestedLimit), 500)
      : 60;
    const includeHidden = queryInput.includeHidden === 'true';
    const respectGitignore = queryInput.respectGitignore !== 'false';

    const project = await resolveProjectDirectory(req);
    const rawPath = isString(queryInput.directory) && queryInput.directory.trim().length > 0
      ? queryInput.directory.trim()
      : project.requestedDirectory || project.directory;
    if (!rawPath) {
      return problem(res, 400, 'INVALID_REQUEST', project.error || 'Active workspace is required');
    }

    const abort = new AbortController();
    res.on('close', () => abort.abort());
    if (res.destroyed) return undefined;

    try {
      const requestedPath = path.resolve(normalizeDirectoryPath(rawPath));
      const canonicalRoot = await realpathCache.resolve(requestedPath);
      const candidateBases = [project.directory, project.requestedDirectory, ...managedRoots, ...chatsRoots];
      try {
        const workspace = await resolveWorkspaceTarget(req, rawPath);
        if (workspace.ok) candidateBases.push(workspace.base);
      } catch {
        void 0;
      }
      let authorized = false;
      for (const base of candidateBases) {
        if (!base) continue;
        let canonicalBase;
        try {
          canonicalBase = await fsPromises.realpath(path.resolve(normalizeDirectoryPath(base)));
        } catch (error) {
          if (errorFields(error)?.code === 'ENOENT') continue;
          throw error;
        }
        if (isPathWithinRoot(canonicalRoot, canonicalBase, path, os)) {
          authorized = true;
          break;
        }
      }
      if (!authorized) return problem(res, 400, 'INVALID_REQUEST', 'Path is outside of active workspace');
      const stats = await fsPromises.stat(canonicalRoot);
      if (!stats.isDirectory()) {
        return problem(res, 400, 'INVALID_REQUEST', 'Specified path is not a directory', { details: { reason: 'not-directory' } });
      }
      if (abort.signal.aborted) return undefined;
      const hits = await filesystemSearch.searchFilesystemFiles(canonicalRoot, {
        query, limit, type, includeHidden, respectGitignore, signal: abort.signal, strict: true,
      });
      if (abort.signal.aborted) return undefined;
      return res.json(hits.map((hit) => ({ ...hit, path: path.join(requestedPath, hit.relativePath) })));
    } catch (error) {
      if (abort.signal.aborted) return undefined;
      if (isOsPermissionError(error)) return sendOsPermissionDenied(res, 'Access to directory denied');
      const errorCode = errorFields(error)?.code;
      if (errorCode === 'ENOENT' || errorCode === 'ENOTDIR') {
        return problem(res, 404, 'NOT_FOUND', 'Directory not found', { details: { reason: 'not-found' } });
      }
      logUnexpected('Failed to search files:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to search files.', { title: 'Host operation failed' });
    }
  });

  const contentSearch = createContentSearchRuntime({ spawn, path, resolveRipgrepBinary });

  app.get('/api/fs/find-in-files', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const queryInput = parseQuery(findInFilesQuerySchema, req, res);
    if (!queryInput) return;
    const query = queryInput.query;
    const requestedLimit = isString(queryInput.limit) ? Number.parseInt(queryInput.limit, 10) : Number.NaN;
    const limit = Number.isInteger(requestedLimit)
      ? Math.min(Math.max(1, requestedLimit), CONTENT_SEARCH_MAX_LIMIT)
      : CONTENT_SEARCH_DEFAULT_LIMIT;
    const project = await resolveProjectDirectory(req);
    if (!project.directory) {
      return problem(res, 400, 'INVALID_REQUEST', project.error || 'Active workspace is required');
    }

    const abort = new AbortController();
    res.on('close', () => abort.abort());
    const result = await contentSearch.searchFileContents(project.directory, {
      resultRoot: project.requestedDirectory,
      query,
      regex: queryInput.regex === 'true',
      limit,
      includeHidden: queryInput.includeHidden === 'true',
      respectGitignore: queryInput.respectGitignore !== 'false',
      signal: abort.signal,
    });
    switch (result.status) {
      case 'ok':
        return res.json({ matches: result.matches, stopped: result.stopped });
      case 'unavailable':
        return problem(res, 501, 'NOT_IMPLEMENTED', 'ripgrep is not available on this server', { details: { reason: 'search-unavailable' } });
      case 'invalid-pattern':
        return problem(res, 400, 'INVALID_REQUEST', result.message, { details: { reason: 'invalid-pattern' } });
      case 'aborted':
        return undefined;
      default:
        logUnexpected('Failed to search file contents:', result.message);
        return problem(res, 500, 'OPERATION_FAILED', 'File content search failed.', { title: 'Host operation failed', details: { reason: 'search-failed' } });
    }
  });

  app.get('/api/fs/git-dirs', async (req, res) => {
    const query = parseQuery(gitDirsQuerySchema, req, res);
    if (!query) return;
    const rawPath = query.path.trim();

    try {
      const resolved = await resolveWorkspaceTarget(req, rawPath);
      if (!resolved.ok) {
        return problem(res, 400, 'INVALID_REQUEST', resolved.error);
      }

      const stats = await fsPromises.stat(resolved.resolved);
      if (!stats.isDirectory()) {
        return problem(res, 400, 'INVALID_REQUEST', 'Specified path is not a directory', { details: { reason: 'not-directory' } });
      }

      const [root, base] = await Promise.all([fsPromises.realpath(resolved.resolved), fsPromises.realpath(resolved.base)]);
      if (!isPathWithinRoot(root, base, path, os)) return problem(res, 400, 'INVALID_REQUEST', 'Path is outside of active workspace');
      const { repositories, complete } = await findGitDirectories({ rootPath: resolved.resolved, root, fsPromises, path, os });

      return res.json({
        path: resolved.resolved,
        complete,
        repositories: repositories.map((repoPath) => ({
          path: repoPath,
          name: path.basename(repoPath),
        })),
      });
    } catch (error) {
      const err = error;
      const code = isErrorObject(err) && 'code' in err ? err.code : undefined;
      if (code === 'ENOENT') {
        return problem(res, 404, 'NOT_FOUND', 'Directory not found', { details: { reason: 'not-found' } });
      }
      if (isOsPermissionError(err)) {
        return sendOsPermissionDenied(res, 'Access to directory denied');
      }
      logUnexpected('Failed to find git directories:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to find git directories.', { title: 'Host operation failed' });
    }
  });
};
