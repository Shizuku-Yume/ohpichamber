import type { FileHandle } from 'node:fs/promises';
import { z } from 'zod';

import type { Application, Request } from '../shared/http-contracts.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import { canonicalDirectoryPath } from './canonical-path.js';
import { containedPathOrChatFolder, containedRenamePaths, isPathWithinRoot } from './workspace-target.js';
import type { FsRouteContext } from './route-context.js';
import { errorFields, isErrorObject, isOsPermissionError, logUnexpected, nonEmptyString, sendOsPermissionDenied } from './route-support.js';

const mkdirBodySchema = z.object({
  path: nonEmptyString,
  allowOutsideWorkspace: z.boolean().optional(),
}).loose();

const deleteBodySchema = z.object({
  path: nonEmptyString,
}).loose();

const renameBodySchema = z.object({
  oldPath: nonEmptyString,
  newPath: nonEmptyString,
}).loose();

const uploadQuerySchema = z.object({
  path: nonEmptyString,
  overwrite: z.string().optional(),
}).loose();

const createUploadMaxBytes = () => {
  const raw = Number(process.env.OHPICHAMBER_FS_UPLOAD_MAX_BYTES);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return 100 * 1024 * 1024;
};

const streamUploadBody = async (req: Request, handle: FileHandle, maxBytes: number) => {
  let received = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    received += buffer.length;
    if (received > maxBytes) {
      req.resume?.();
      throw Object.assign(new Error('Upload exceeds the maximum allowed size'), { uploadTooLarge: true });
    }

    let offset = 0;
    while (offset < buffer.length) {
      const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, null);
      if (!Number.isFinite(bytesWritten) || bytesWritten <= 0) {
        throw new Error('Failed to write upload');
      }
      offset += bytesWritten;
    }
  }
};

export const registerMutationRoutes = (app: Application, context: FsRouteContext) => {
  const { managedRoots, chatsRoots, resolveWorkspaceTarget } = context;
  const { os, path, fsPromises, crypto } = context.dependencies;

  app.post('/api/fs/mkdir', async (req, res) => {
    try {
      const body = parseBody(mkdirBodySchema, req, res);
      if (!body) return;

      let resolvedPath = '';
      if (body.allowOutsideWorkspace) {
        console.warn('Rejected outside-workspace mkdir without trusted directory grant');
        return problem(res, 403, 'FORBIDDEN', 'Outside workspace directory creation requires a grant.');
      } else {
        const resolved = await resolveWorkspaceTarget(req, body.path);
        if (!resolved.ok) {
          return problem(res, 400, 'INVALID_REQUEST', resolved.error);
        }
        const canonicalTarget = await canonicalDirectoryPath(resolved.resolved, fsPromises, path);
        let authorized = false;
        let resolutionError;
        for (const root of [resolved.base, ...managedRoots]) {
          try {
            const canonicalRoot = await canonicalDirectoryPath(root, fsPromises, path);
            if (isPathWithinRoot(canonicalTarget, canonicalRoot, path, os)) {
              authorized = true;
              break;
            }
          } catch (error) {
            resolutionError ??= error;
          }
        }
        if (!authorized) {
          if (resolutionError) throw resolutionError;
          return problem(res, 400, 'INVALID_REQUEST', 'Path is outside of active workspace');
        }
        resolvedPath = canonicalTarget;
      }

      await fsPromises.mkdir(resolvedPath, { recursive: true });
      return res.json({ success: true, path: resolvedPath });
    } catch (error) {
      if (isOsPermissionError(error)) {
        return sendOsPermissionDenied(res, 'Access denied');
      }
      logUnexpected('Failed to create directory:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to create directory.', { title: 'Host operation failed' });
    }
  });

  app.post('/api/fs/upload', async (req, res) => {
    const query = parseQuery(uploadQuerySchema, req, res);
    if (!query) return;
    const filePath = query.path.trim();
    const overwrite = query.overwrite === 'true';
    if (!String(req.headers?.['content-type'] || '').toLowerCase().startsWith('application/octet-stream')) {
      return problem(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/octet-stream');
    }

    const maxUploadBytes = createUploadMaxBytes();
    const declaredSize = Number(req.headers?.['content-length']);
    if (Number.isFinite(declaredSize) && declaredSize > maxUploadBytes) {
      req.resume?.();
      return problem(res, 413, 'PAYLOAD_TOO_LARGE', `File exceeds maximum size of ${maxUploadBytes} bytes`, {
        details: { reason: 'too-large', maxBytes: maxUploadBytes },
      });
    }

    try {
      const resolved = await resolveWorkspaceTarget(req, filePath);
      if (!resolved.ok) {
        return problem(res, 400, 'INVALID_REQUEST', resolved.error);
      }

      const canonicalBase = await fsPromises.realpath(resolved.base).catch(() => path.resolve(resolved.base));
      const requestedParent = path.dirname(resolved.resolved);
      const canonicalParent = await fsPromises.realpath(requestedParent);
      if (!isPathWithinRoot(canonicalParent, canonicalBase, path, os)) {
        return problem(res, 403, 'FORBIDDEN', 'Access denied', { details: { reason: 'outside-workspace' } });
      }

      const existingPath = await fsPromises.realpath(resolved.resolved).catch((error) => {
        if (isErrorObject(error) && error.code === 'ENOENT') {
          return null;
        }
        throw error;
      });
      const writePath = existingPath || path.join(canonicalParent, path.basename(resolved.resolved));
      if (!isPathWithinRoot(writePath, canonicalBase, path, os)) {
        return problem(res, 403, 'FORBIDDEN', 'Access denied', { details: { reason: 'outside-workspace' } });
      }

      if (existingPath) {
        const stats = await fsPromises.stat(existingPath);
        if (stats.isDirectory()) {
          return problem(res, 400, 'INVALID_REQUEST', 'Specified path is a directory');
        }
        if (!overwrite) {
          req.resume?.();
          return problem(res, 409, 'CONFLICT', 'File already exists', { details: { reason: 'already-exists' } });
        }
      }

      const tmp = `${writePath}.upload-${crypto.randomUUID()}`;
      let tempExists = false;
      try {
        const handle = await fsPromises.open(tmp, 'wx');
        tempExists = true;
        let streamError = null;
        try {
          await streamUploadBody(req, handle, maxUploadBytes);
        } catch (error) {
          streamError = error;
        }
        try {
          await handle.close();
        } catch (error) {
          if (!streamError) throw error;
        }
        if (streamError) throw streamError;

        if (overwrite) {
          await fsPromises.rename(tmp, writePath);
        } else {
          await fsPromises.link(tmp, writePath);
          await fsPromises.unlink(tmp).catch(() => { });
        }
        tempExists = false;
      } catch (error) {
        if (tempExists) {
          await fsPromises.unlink(tmp).catch(() => { });
        }
        throw error;
      }

      return res.json({ success: true, path: resolved.resolved });
    } catch (error) {
      const err = error;
      if (isErrorObject(err) && err.code === 'EEXIST') {
        return problem(res, 409, 'CONFLICT', 'File already exists', { details: { reason: 'already-exists' } });
      }
      if (isErrorObject(err) && err.code === 'ENOENT') {
        return problem(res, 404, 'NOT_FOUND', 'Destination directory not found', { details: { reason: 'not-found' } });
      }
      if (isErrorObject(err) && err.uploadTooLarge) {
        return problem(res, 413, 'PAYLOAD_TOO_LARGE', `File exceeds maximum size of ${maxUploadBytes} bytes`, {
          details: { reason: 'too-large', maxBytes: maxUploadBytes },
        });
      }
      if (isErrorObject(err) && (err.code === 'EISDIR' || err.code === 'ENOTDIR')) {
        return problem(res, 400, 'INVALID_REQUEST', 'Specified path is a directory');
      }
      if (isOsPermissionError(err)) {
        return sendOsPermissionDenied(res, 'Access denied');
      }
      logUnexpected('Failed to upload file:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to upload file.', { title: 'Host operation failed' });
    }
  });

  app.post('/api/fs/delete', async (req, res) => {
    const body = parseBody(deleteBodySchema, req, res);
    if (!body) return;
    const targetPath = body.path;

    try {
      const resolved = await resolveWorkspaceTarget(req, targetPath);
      if (!resolved.ok) {
        return problem(res, 400, 'INVALID_REQUEST', resolved.error);
      }

      const deletePath = await containedPathOrChatFolder(resolved, chatsRoots, { fsPromises, path, os });
      if (!deletePath) return problem(res, 403, 'FORBIDDEN', 'Access denied');
      await fsPromises.rm(deletePath, { recursive: true, force: true });
      return res.json({ success: true, path: resolved.resolved });
    } catch (error) {
      const err = error;
      if (isErrorObject(err) && err.code === 'ENOENT') {
        return problem(res, 404, 'NOT_FOUND', 'File or directory not found');
      }
      if (isOsPermissionError(err)) {
        return sendOsPermissionDenied(res, 'Access denied');
      }
      logUnexpected('Failed to delete path:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to delete path.', { title: 'Host operation failed' });
    }
  });

  app.post('/api/fs/rename', async (req, res) => {
    const body = parseBody(renameBodySchema, req, res);
    if (!body) return;
    const { oldPath, newPath } = body;

    try {
      const resolvedOld = await resolveWorkspaceTarget(req, oldPath);
      if (!resolvedOld.ok) {
        return problem(res, 400, 'INVALID_REQUEST', resolvedOld.error);
      }

      const resolvedNew = await resolveWorkspaceTarget(req, newPath);
      if (!resolvedNew.ok) {
        return problem(res, 400, 'INVALID_REQUEST', resolvedNew.error);
      }

      if (resolvedOld.base !== resolvedNew.base) {
        return problem(res, 400, 'INVALID_REQUEST', 'Source and destination must share the same workspace root');
      }

      const renamePaths = await containedRenamePaths(resolvedOld, resolvedNew, { fsPromises, path, os });
      if (!renamePaths) return problem(res, 403, 'FORBIDDEN', 'Access denied');

      if (
        resolvedOld.resolved !== resolvedNew.resolved
        && isPathWithinRoot(resolvedNew.resolved, resolvedOld.resolved, path, os)
      ) {
        return problem(res, 400, 'INVALID_REQUEST', 'Cannot move a folder into itself');
      }

      const [sourceStats, destinationStats] = await Promise.all([
        fsPromises.lstat(renamePaths.sourcePath),
        fsPromises.lstat(renamePaths.destinationPath).catch((error) => {
          if (errorFields(error)?.code === 'ENOENT') return null;
          throw error;
        }),
      ]);
      if (destinationStats && (destinationStats.dev !== sourceStats.dev || destinationStats.ino !== sourceStats.ino)) {
        return problem(res, 409, 'CONFLICT', 'Destination path already exists', { details: { reason: 'already-exists' } });
      }

      await fsPromises.rename(renamePaths.sourcePath, renamePaths.destinationPath);
      return res.json({ success: true, path: resolvedNew.resolved });
    } catch (error) {
      const err = error;
      if (isErrorObject(err) && err.code === 'ENOENT') {
        return problem(res, 404, 'NOT_FOUND', 'Source path not found', { details: { reason: 'not-found' } });
      }
      if (isOsPermissionError(err)) {
        return sendOsPermissionDenied(res, 'Access denied');
      }
      logUnexpected('Failed to rename path:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to rename path.', { title: 'Host operation failed' });
    }
  });
};
