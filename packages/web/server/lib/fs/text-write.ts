import { z } from 'zod';

import type { Application } from '../shared/http-contracts.js';
import { parseBody, problem } from '../shared/http-problem.js';
import type { FsRouteContext } from './route-context.js';
import { errorFields, isOsPermissionError, logUnexpected, nonEmptyString, sendOsPermissionDenied } from './route-support.js';
import { prepareTextWrite } from './text-encoding.js';
import { containedPathOrChatFolder, containedWritePath } from './workspace-target.js';

const createBodySchema = z.strictObject({ path: nonEmptyString });

const writeBodySchema = z.object({
  path: nonEmptyString,
  content: z.string(),
  mustExist: z.boolean().optional(),
  encoding: z.enum(['utf-8', 'windows-1252', 'unknown']).optional(),
}).loose();

const createWriteQueue = () => {
  const pending = new Map<string, Promise<void>>();
  return <T>(key: string, save: () => Promise<T>) => {
    const previous = pending.get(key) ?? Promise.resolve();
    const result = previous.then(save);
    const release = () => {
      if (pending.get(key) === settled) pending.delete(key);
    };
    const settled = result.then(release, release);
    pending.set(key, settled);
    return result;
  };
};

const missingOnly = (error: NodeJS.ErrnoException) => {
  if (errorFields(error)?.code === 'ENOENT') return null;
  throw error;
};

export const registerTextWriteRoute = (app: Application, context: FsRouteContext) => {
  const { resolveWorkspaceTarget } = context;
  const { path, os, fsPromises } = context.dependencies;
  const inArrivalOrder = createWriteQueue();
  const onTarget = createWriteQueue();

  const replaceText = async (writePath: string, bytes: Buffer, mustExist: boolean) => {
    await fsPromises.mkdir(path.dirname(writePath), { recursive: true });
    const tmp = `${writePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      await fsPromises.writeFile(tmp, bytes);
      if (mustExist && !await fsPromises.lstat(writePath).catch(missingOnly)) {
        await fsPromises.unlink(tmp);
        return false;
      }
      await fsPromises.rename(tmp, writePath);
      return true;
    } catch (error) {
      await fsPromises.unlink(tmp).catch((cleanupError) => {
        if (errorFields(cleanupError)?.code !== 'ENOENT') logUnexpected('Failed to remove temporary file:', cleanupError);
      });
      throw error;
    }
  };

  app.post('/api/fs/create', async (req, res) => {
    const body = parseBody(createBodySchema, req, res);
    if (!body) return;
    const filePath = body.path;

    return inArrivalOrder(path.resolve(filePath), async () => {
      try {
        const resolved = await resolveWorkspaceTarget(req, filePath);
        if (!resolved.ok) return problem(res, 400, 'INVALID_REQUEST', resolved.error);

        const target = await containedPathOrChatFolder(resolved, [], { fsPromises, path, os });
        if (!target) return problem(res, 403, 'FORBIDDEN', 'Access denied');

        return await onTarget(target, async () => {
          await fsPromises.mkdir(path.dirname(target), { recursive: true });
          await fsPromises.writeFile(target, '', { flag: 'wx' });
          return res.json({ success: true, path: resolved.resolved });
        });
      } catch (error) {
        const code = errorFields(error)?.code;
        if (code === 'EEXIST' || code === 'EISDIR') {
          return problem(res, 409, 'CONFLICT', 'File already exists', { details: { reason: 'already-exists' } });
        }
        if (isOsPermissionError(error)) return sendOsPermissionDenied(res, 'Access denied');
        logUnexpected('Failed to create file:', error);
        return problem(res, 500, 'INTERNAL_ERROR', 'Failed to create file.', { title: 'Host operation failed' });
      }
    });
  });

  app.post('/api/fs/write', async (req, res) => {
    const body = parseBody(writeBodySchema, req, res);
    if (!body) return;
    const { path: filePath, content, mustExist, encoding } = body;

    return inArrivalOrder(path.resolve(filePath), async () => {
      try {
        const resolved = await resolveWorkspaceTarget(req, filePath);
        if (!resolved.ok) return problem(res, 400, 'INVALID_REQUEST', resolved.error);

        const writePath = await containedWritePath(resolved, { fsPromises, path, os });
        if (!writePath) return problem(res, 403, 'FORBIDDEN', 'Access denied');

        return await onTarget(writePath, async () => {
          const missing = () => problem(res, 409, 'CONFLICT',
            `File no longer exists at ${filePath}. It may have been renamed or deleted outside the app.`,
          );
          if (mustExist && !await fsPromises.realpath(writePath).catch(missingOnly)) return missing();
          const existing = await fsPromises.readFile(writePath).catch(missingOnly);
          if (mustExist && existing === null) return missing();
          const prepared = prepareTextWrite(existing, content, encoding);
          switch (prepared.kind) {
            case 'unknown-encoding':
              return problem(res, 422, 'UNPROCESSABLE_CONTENT', 'The file encoding is not recognized.', {
                details: { reason: prepared.kind },
              });
            case 'unencodable':
              return problem(res, 422, 'UNPROCESSABLE_CONTENT', 'Windows-1252 cannot store a character in this edit.', {
                details: { reason: prepared.kind, encoding: 'windows-1252', character: prepared.character },
              });
            case 'encoding-changed':
              return problem(res, 409, 'CONFLICT', 'The file encoding changed since it was read.', {
                details: { reason: prepared.kind },
              });
            case 'write':
              if (!await replaceText(writePath, prepared.bytes, mustExist === true)) return missing();
              break;
          }
          return res.json({ success: true, path: resolved.resolved });
        });
      } catch (error) {
        if (isOsPermissionError(error)) return sendOsPermissionDenied(res, 'Access denied');
        logUnexpected('Failed to write file:', error);
        return problem(res, 500, 'INTERNAL_ERROR', 'Failed to write file.', { title: 'Host operation failed' });
      }
    });
  });
};
