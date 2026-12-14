import { z } from 'zod';

import { isString } from '../shared/guards.js';
import type { Application } from '../shared/http-contracts.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import { resolveByteRange } from './byte-range.js';
import { injectPreviewBridge } from './preview-bridge.js';
import { decodeFileText } from './text-encoding.js';
import { isPathWithinRoot } from './workspace-target.js';
import type { FsRouteContext } from './route-context.js';
import { errorFields, isErrorObject, isOsPermissionError, logUnexpected, nonEmptyString, sendOsPermissionDenied } from './route-support.js';

interface PreviewRoot { base: string; readRoot: string }

const isOptionalFileMiss = (value: unknown): value is { code: string } => {
  const code = errorFields(value)?.code;
  return isString(code) && ['ENOENT', 'ENOTDIR', 'EINVAL', 'ENAMETOOLONG'].includes(code);
};

const previewBodySchema = z.object({
  path: z.string().optional(),
}).loose();

const filePathQuerySchema = z.object({
  path: nonEmptyString,
  optional: z.string().optional(),
  allowOutsideWorkspace: z.string().optional(),
  download: z.string().optional(),
}).loose();

const PREVIEW_GRANT_IDLE_TTL_MS = 10 * 60 * 1000;

const PREVIEW_GRANT_MAX_ENTRIES = 256;

const PREVIEW_SANDBOX_POLICY = 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads';

const createPreviewGrants = ({ crypto = globalThis.crypto, now = () => Date.now() }: {
  crypto?: Pick<Crypto, 'randomUUID'>; now?: () => number;
} = {}) => {
  const grants = new Map<string, PreviewRoot & { expiresAt: number }>();

  const prune = () => {
    const at = now();
    for (const [id, grant] of grants.entries()) {
      if (grant.expiresAt <= at) grants.delete(id);
    }
    while (grants.size >= PREVIEW_GRANT_MAX_ENTRIES) {
      for (const key of grants.keys()) {
        grants.delete(key);
        break;
      }
    }
  };

  return {
    mint: ({ base, readRoot }: PreviewRoot) => {
      prune();
      const grant = crypto.randomUUID();
      const expiresAt = now() + PREVIEW_GRANT_IDLE_TTL_MS;
      grants.set(grant, { base, readRoot, expiresAt });
      return { grant, expiresAt };
    },
    use: (id: string) => {
      const grant = grants.get(id);
      if (!grant) return null;
      if (grant.expiresAt <= now()) {
        grants.delete(id);
        return null;
      }
      grant.expiresAt = now() + PREVIEW_GRANT_IDLE_TTL_MS;
      return grant;
    },
  };
};

const FILE_MIME_MAP: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.xml': 'application/xml',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.mmd': 'text/plain',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.weba': 'audio/webm',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.mkv': 'video/x-matroska',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
});

const MAX_SERVE_BYTES = 100 * 1024 * 1024;

export const registerReadRoutes = (app: Application, context: FsRouteContext) => {
  const { managedRoots, resolveReadTarget, resolvePreviewTarget } = context;
  const { os, path, fsPromises, crypto } = context.dependencies;

  const previewGrants = createPreviewGrants({ crypto });

  app.get('/api/fs/stat', async (req, res) => {
    const query = parseQuery(filePathQuerySchema, req, res);
    if (!query) return;
    const filePath = query.path;
    const optional = query.optional === 'true';

    try {
      const resolved = await resolveReadTarget(req, filePath);
      if (!resolved.ok) {
        if (query.allowOutsideWorkspace === 'true') {
          console.warn(`Rejected outside-workspace stat: ${resolved.error}`);
        }
        return problem(res, 400, 'INVALID_REQUEST', resolved.error);
      }

      let canonicalPath;
      let stats;
      try {
        canonicalPath = await fsPromises.realpath(resolved.resolved);
        stats = await fsPromises.stat(canonicalPath);
      } catch (error) {
        if (optional && isOptionalFileMiss(error)) {
          return res.json({ path: filePath, exists: false });
        }
        throw error;
      }
      if (!stats.isFile()) {
        return problem(res, 400, 'INVALID_REQUEST', 'Specified path is not a file');
      }

      return res.json({ path: canonicalPath, isFile: true, size: stats.size, mtimeMs: stats.mtimeMs });
    } catch (error) {
      const err = error;
      if (isErrorObject(err) && err.code === 'ENOENT') {
        if (optional) {
          return res.json({ path: filePath, exists: false });
        }
        return problem(res, 404, 'NOT_FOUND', 'File not found');
      }
      if (isOsPermissionError(err)) {
        return sendOsPermissionDenied(res, 'Access to file denied');
      }
      logUnexpected('Failed to stat file:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to stat file.', { title: 'Host operation failed' });
    }
  });

  app.get('/api/fs/read', async (req, res) => {
    const query = parseQuery(filePathQuerySchema, req, res);
    if (!query) return;
    const filePath = query.path;
    const optional = query.optional === 'true';

    try {
      const resolved = await resolveReadTarget(req, filePath);
      if (!resolved.ok) {
        if (query.allowOutsideWorkspace === 'true') {
          console.warn(`Rejected outside-workspace read: ${resolved.error}`);
        }
        return problem(res, 400, 'INVALID_REQUEST', resolved.error);
      }

      const canonicalPath = await fsPromises.realpath(resolved.resolved);

      const stats = await fsPromises.stat(canonicalPath);
      if (!stats.isFile()) {
        return problem(res, 400, 'INVALID_REQUEST', 'Specified path is not a file');
      }

      let bytes = await fsPromises.readFile(canonicalPath);
      if (bytes.length === 0 && stats.size > 0) {
        for (let attempt = 0; attempt < 3; attempt++) {
          await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
          bytes = await fsPromises.readFile(canonicalPath);
          if (bytes.length > 0) break;
        }
        if (bytes.length === 0) {
          console.warn(`Read retry exhausted for ${canonicalPath}: stat reported ${stats.size} bytes but content is empty`);
        }
      }
      const { text, encoding } = decodeFileText(bytes);
      res.setHeader('X-File-Encoding', encoding);
      return res.type('text/plain').send(text);
    } catch (error) {
      const err = error;
      if (isErrorObject(err) && err.code === 'ENOENT') {
        if (optional) {
          return res.type('text/plain').send('');
        }
        return problem(res, 404, 'NOT_FOUND', 'File not found');
      }
      if (isOsPermissionError(err)) {
        return sendOsPermissionDenied(res, 'Access to file denied');
      }
      logUnexpected('Failed to read file:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to read file.', { title: 'Host operation failed' });
    }
  });

  app.get('/api/fs/raw', async (req, res) => {
    const query = parseQuery(filePathQuerySchema, req, res);
    if (!query) return;
    const filePath = query.path;

    try {
      const resolved = await resolveReadTarget(req, filePath);
      if (!resolved.ok) {
        if (query.allowOutsideWorkspace === 'true') {
          console.warn(`Rejected outside-workspace raw read: ${resolved.error}`);
        }
        return problem(res, 400, 'INVALID_REQUEST', resolved.error);
      }

      const canonicalPath = await fsPromises.realpath(resolved.resolved);

      const stats = await fsPromises.stat(canonicalPath);
      if (!stats.isFile()) {
        return problem(res, 400, 'INVALID_REQUEST', 'Specified path is not a file');
      }

      const ext = path.extname(canonicalPath).toLowerCase();
      const mimeType = FILE_MIME_MAP[ext] || 'application/octet-stream';

      const download = query.download === 'true';
      if (download) {
        const fileName = path.basename(canonicalPath);
        const asciiOnly = fileName.replace(/[^\p{ASCII}]/gu, '');
        const fallback = asciiOnly || 'file';
        const encoded = encodeURIComponent(fileName);
        res.setHeader('Content-Disposition', `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`);
      }

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Accept-Ranges', 'bytes');

      const range = resolveByteRange(req.headers?.range, stats.size);
      if (range.kind === 'unsatisfiable') {
        res.setHeader('Content-Range', `bytes */${stats.size}`);
        return res.status(416).end();
      }
      res.type(mimeType);
      if (stats.size === 0) {
        res.setHeader('Content-Length', '0');
        return res.end();
      }
      const handle = await fsPromises.open(canonicalPath, 'r');
      let handleOpen = true;
      const closeHandle = () => {
        if (!handleOpen) return;
        handleOpen = false;
        void handle.close().catch(() => { });
      };
      const span = range.kind === 'range' ? range : { start: 0, end: stats.size - 1 };
      if (range.kind === 'range') {
        res.status(206);
        res.setHeader('Content-Range', `bytes ${span.start}-${span.end}/${stats.size}`);
      }
      res.setHeader('Content-Length', String(span.end - span.start + 1));
      try {
        const stream = handle.createReadStream({ start: span.start, end: span.end });
        stream.once('close', closeHandle);
        const onResponseClose = () => stream.destroy();
        res.once('close', onResponseClose);
        stream.once('close', () => res.removeListener('close', onResponseClose));
        stream.on('error', (error) => {
          logUnexpected('Failed to stream raw file:', error);
          res.destroy(error);
        });
        if (res.destroyed) {
          stream.destroy();
        } else {
          stream.pipe(res);
        }
      } catch (error) {
        closeHandle();
        throw error;
      }
      return undefined;
    } catch (error) {
      const err = error;
      if (isErrorObject(err) && err.code === 'ENOENT') {
        return problem(res, 404, 'NOT_FOUND', 'File not found');
      }
      if (isOsPermissionError(err)) {
        return sendOsPermissionDenied(res, 'Access to file denied');
      }
      logUnexpected('Failed to read raw file:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to read file.', { title: 'Host operation failed' });
    }
  });

  app.post('/api/fs/preview', async (req, res) => {
    try {
      const body = parseBody(previewBodySchema, req, res);
      if (!body) return;
      const resolved = await resolveReadTarget(req, body.path);
      if (!resolved.ok) {
        return problem(res, 400, 'INVALID_REQUEST', resolved.error);
      }
      const canonicalPage = await fsPromises.realpath(resolved.resolved);
      const stats = await fsPromises.stat(canonicalPage);
      if (!stats.isFile()) {
        return problem(res, 400, 'INVALID_REQUEST', 'Specified path is not a file');
      }
      const isManagedBase = managedRoots.some((root) => path.resolve(root) === resolved.base);
      const readRoot = isManagedBase
        ? path.dirname(canonicalPage)
        : await fsPromises.realpath(resolved.base);
      return res.json(previewGrants.mint({ base: resolved.base, readRoot }));
    } catch (error) {
      if (error instanceof Error && errorFields(error)?.code === 'ENOENT') {
        return problem(res, 404, 'NOT_FOUND', 'File not found');
      }
      if (isOsPermissionError(error)) {
        return sendOsPermissionDenied(res, 'Access to file denied');
      }
      logUnexpected('Failed to grant file preview:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to grant file preview.', { title: 'Host operation failed' });
    }
  });

  app.get<unknown, { 0: string; 1: string }>(/^\/api\/fs\/preview\/([^/]+)\/(.+)$/, async (req, res) => {
    const grant = previewGrants.use(req.params[0]);
    if (!grant) {
      return problem(res, 403, 'FORBIDDEN', 'Preview grant is invalid or expired');
    }

    try {
      const resolved = resolvePreviewTarget(grant.base, path.resolve('/', req.params[1]));
      if (!resolved.ok) {
        return problem(res, 400, 'INVALID_REQUEST', resolved.error);
      }

      const canonicalPath = await fsPromises.realpath(resolved.resolved);

      const stats = await fsPromises.stat(canonicalPath);
      if (!stats.isFile()) {
        return problem(res, 400, 'INVALID_REQUEST', 'Specified path is not a file');
      }
      if (stats.size > MAX_SERVE_BYTES) {
        return problem(res, 413, 'PAYLOAD_TOO_LARGE', 'File too large to serve');
      }

      const ext = path.extname(canonicalPath).toLowerCase();
      const mimeType = FILE_MIME_MAP[ext] || 'application/octet-stream';
      const bytes = await fsPromises.readFile(canonicalPath);
      const content = mimeType === 'text/html' ? injectPreviewBridge(bytes) : bytes;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', PREVIEW_SANDBOX_POLICY);
      if (isPathWithinRoot(canonicalPath, grant.readRoot, path, os) && !res.getHeader('Access-Control-Allow-Origin')) {
        res.setHeader('Access-Control-Allow-Origin', 'null');
      }
      return res.type(mimeType).send(content);
    } catch (error) {
      const err = error;
      if (isErrorObject(err) && err.code === 'ENOENT') {
        return problem(res, 404, 'NOT_FOUND', 'File not found');
      }
      if (isOsPermissionError(err)) {
        return sendOsPermissionDenied(res, 'Access to file denied');
      }
      logUnexpected('Failed to serve file:', error);
      return problem(res, 500, 'INTERNAL_ERROR', 'Failed to serve file.', { title: 'Host operation failed' });
    }
  });
};
