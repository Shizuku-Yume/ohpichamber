import { EventEmitter, once } from 'events';
import { Readable, Writable } from 'node:stream';
import path from 'path';
import { copyFile, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import * as nativeFs from 'node:fs/promises';
import fsSync from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync, spawn as nodeSpawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mintOutsideFileGrant, registerFsRoutes } from './routes.js';
import { runCommandInDirectory } from './exec-command.js';
import { killProcessTree } from '../shared/kill-process-tree.js';
import { createRipgrepResolver } from './ripgrep.js';
import { isString } from '../shared/guards.js';
import { createProjectDirectoryRuntime } from '../projects/project-directory-runtime.js';

const createRouteRegistry = () => {
  const routes = new Map();
  return {
    app: {
      get(routePath, handler) {
        routes.set(`GET ${routePath}`, handler);
      },
      post(routePath, handler) {
        routes.set(`POST ${routePath}`, handler);
      },
    },
    getRoute(method, routePath) {
      return routes.get(`${method} ${routePath}`);
    },
  };
};

const createMockResponse = () => {
  const response = new EventEmitter();
  let statusCode = 200;
  let body = null;
  const headers = new Map();
  return {
    on: response.on.bind(response),
    off: response.off.bind(response),
    emit: response.emit.bind(response),
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
    type() {
      return this;
    },
    send(payload) {
      body = payload;
      return this;
    },
    setHeader(name, value) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
    header(name, value) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
    getHeader(name) {
      return headers.get(name.toLowerCase());
    },
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
  };
};

// Fake child process: emits the configured output then closes with the given code.
const createSpawn = ({ stdoutByCommand = {}, chunksByCommand = {}, exitCode = 0, scheduleClose = queueMicrotask } = {}) => {
  const calls = [];
  const spawn = vi.fn((_shell, args) => {
    const command = args[args.length - 1];
    calls.push(command);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => { };
    scheduleClose(() => {
      const out = stdoutByCommand[command];
      if (out) child.stdout.emit('data', Buffer.from(out));
      for (const [stream, chunk] of chunksByCommand[command] ?? []) child[stream].emit('data', chunk);
      child.emit('close', exitCode, null);
    }, command);
    return child;
  });
  return { spawn, calls };
};

const registerExec = ({ spawn, register = registerFsRoutes }) => {
  const { app, getRoute } = createRouteRegistry();
  register(app, {
    os: { homedir: () => '/home/user' },
    path,
    fsPromises: {
      realpath: async (targetPath) => targetPath,
      stat: async () => ({ isDirectory: () => true }),
    },
    spawn,
    crypto: { randomUUID: (() => { let n = 0; return () => `job-${n++}`; })() },
    normalizeDirectoryPath: (p) => p,
    resolveProjectDirectory: async () => ({ directory: '/repo' }),
    buildAugmentedPath: () => '/usr/bin',
    resolveGitBinaryForSpawn: () => 'git',
    ohpichamberUserConfigRoot: '/home/user/.config',
  });
  return {
    post: getRoute('POST', '/api/fs/exec'),
    read(jobId) {
      const res = createMockResponse();
      getRoute('GET', '/api/fs/exec/:jobId')({ params: { jobId } }, res);
      return parseExecResponse(res);
    },
  };
};

const registerWrite = (fsPromises, directory = '/repo', paths = path.posix, resolveProjectDirectory = async () => ({ directory })) => {
  const { app, getRoute } = createRouteRegistry();
  registerFsRoutes(app, {
    os: { homedir: () => '/home/user' },
    path: paths,
    fsPromises: {
      realpath: async (targetPath) => targetPath,
      ...fsPromises,
    },
    spawn: vi.fn(),
    crypto: { randomUUID: () => 'job-0' },
    normalizeDirectoryPath: (p) => p,
    resolveProjectDirectory,
    buildAugmentedPath: () => '/usr/bin',
    resolveGitBinaryForSpawn: () => 'git',
    ohpichamberUserConfigRoot: '/home/user/.config',
  });
  return getRoute('POST', '/api/fs/write');
};

const registerUpload = (fsPromises) => {
  const { app, getRoute } = createRouteRegistry();
  registerFsRoutes(app, {
    os: { homedir: () => '/home/user' },
    path: path.posix,
    fsPromises: {
      realpath: async (targetPath) => {
        if (targetPath === '/repo') return targetPath;
        throw Object.assign(new Error('not found'), { code: 'ENOENT' });
      },
      stat: async () => ({ isDirectory: () => false }),
      ...fsPromises,
    },
    spawn: vi.fn(),
    crypto: { randomUUID: () => 'job-0' },
    normalizeDirectoryPath: (p) => p,
    resolveProjectDirectory: async () => ({ directory: '/repo' }),
    buildAugmentedPath: () => '/usr/bin',
    resolveGitBinaryForSpawn: () => 'git',
    ohpichamberUserConfigRoot: '/home/user/.config',
  });
  return getRoute('POST', '/api/fs/upload');
};

const registerRead = (fsPromises, resolveProjectDirectory = async () => ({ directory: '/repo' }), paths = path.posix) => {
  const { app, getRoute } = createRouteRegistry();
  registerFsRoutes(app, {
    os: { homedir: () => '/home/user' },
    path: paths,
    fsPromises: {
      realpath: async (targetPath) => targetPath,
      ...fsPromises,
    },
    spawn: vi.fn(),
    crypto: { randomUUID: () => 'job-0' },
    normalizeDirectoryPath: (p) => p,
    resolveProjectDirectory,
    buildAugmentedPath: () => '/usr/bin',
    resolveGitBinaryForSpawn: () => 'git',
    ohpichamberUserConfigRoot: '/home/user/.config',
  });
  return getRoute('GET', '/api/fs/read');
};

const registerStat = (fsPromises, resolveProjectDirectory = async () => ({ directory: '/repo' })) => {
  const { app, getRoute } = createRouteRegistry();
  registerFsRoutes(app, {
    os: { homedir: () => '/home/user' },
    path: path.posix,
    fsPromises: {
      realpath: async (targetPath) => targetPath,
      ...fsPromises,
    },
    spawn: vi.fn(),
    crypto: { randomUUID: () => 'job-0' },
    normalizeDirectoryPath: (p) => p,
    resolveProjectDirectory,
    buildAugmentedPath: () => '/usr/bin',
    resolveGitBinaryForSpawn: () => 'git',
    ohpichamberUserConfigRoot: '/home/user/.config',
  });
  return getRoute('GET', '/api/fs/stat');
};

const registerRaw = (fsPromises) => {
  const { app, getRoute } = createRouteRegistry();
  registerFsRoutes(app, {
    os: { homedir: () => '/home/user' },
    path: path.posix,
    fsPromises: {
      realpath: async (targetPath) => targetPath,
      ...fsPromises,
    },
    spawn: vi.fn(),
    crypto: { randomUUID: () => 'job-0' },
    normalizeDirectoryPath: (p) => p,
    resolveProjectDirectory: async () => ({ directory: '/repo' }),
    buildAugmentedPath: () => '/usr/bin',
    resolveGitBinaryForSpawn: () => 'git',
    ohpichamberUserConfigRoot: '/home/user/.config',
  });
  return getRoute('GET', '/api/fs/raw');
};

const registerMkdir = (fsPromises) => {
  const { app, getRoute } = createRouteRegistry();
  registerFsRoutes(app, {
    os: { homedir: () => '/home/user' },
    path: path.posix,
    fsPromises: {
      realpath: async (targetPath) => targetPath,
      ...fsPromises,
    },
    spawn: vi.fn(),
    crypto: { randomUUID: () => 'job-0' },
    normalizeDirectoryPath: (p) => p,
    resolveProjectDirectory: async () => ({ directory: '/repo' }),
    buildAugmentedPath: () => '/usr/bin',
    resolveGitBinaryForSpawn: () => 'git',
    ohpichamberUserConfigRoot: '/home/user/.config',
  });
  return getRoute('POST', '/api/fs/mkdir');
};

const registerClone = ({ fsPromises = {}, cloneRepository = vi.fn(), spawn = vi.fn() } = {}) => {
  const missing = Object.assign(new Error('not found'), { code: 'ENOENT' });
  const { app, getRoute } = createRouteRegistry();
  registerFsRoutes(app, {
    os: { homedir: () => '/home/user' },
    path: path.posix,
    fsPromises: {
      realpath: async (targetPath) => targetPath,
      stat: vi.fn(async () => { throw missing; }),
      access: vi.fn(async () => { throw missing; }),
      ...fsPromises,
    },
    spawn,
    crypto: { randomUUID: () => 'job-0' },
    normalizeDirectoryPath: (p) => p,
    resolveProjectDirectory: async () => ({ directory: '/repo' }),
    buildAugmentedPath: () => '/usr/bin',
    resolveGitBinaryForSpawn: () => 'git',
    ohpichamberUserConfigRoot: '/home/user/.config',
    cloneRepository,
  });
  return { handler: getRoute('POST', '/api/fs/clone'), cloneRepository, spawn };
};

const registerReveal = ({ fsPromises, spawn, platform = 'linux' }) => {
  const { app, getRoute } = createRouteRegistry();
  registerFsRoutes(app, {
    os: { homedir: () => '/home/user' },
    path: path.posix,
    fsPromises: {
      realpath: async (targetPath) => targetPath,
      ...fsPromises,
    },
    spawn,
    platform,
    crypto: { randomUUID: () => 'job-0' },
    normalizeDirectoryPath: (p) => p,
    resolveProjectDirectory: async () => ({ directory: '/repo' }),
    buildAugmentedPath: () => '/usr/bin',
    resolveGitBinaryForSpawn: () => 'git',
    ohpichamberUserConfigRoot: '/home/user/.config',
  });
  return getRoute('POST', '/api/fs/reveal');
};

const parseExecResponse = (res) => {
  const raw = isString(res.body) ? res.body : undefined;
  return {
    statusCode: res.statusCode,
    raw,
    body: raw !== undefined ? JSON.parse(raw) : res.body,
  };
};

const callExec = async ({ post }, body) => {
  const res = createMockResponse();
  await post({ body }, res);
  return parseExecResponse(res);
};

const callWrite = async (handler, body) => {
  const res = createMockResponse();
  await handler({ body }, res);
  return res;
};

const callUpload = async (handler, {
  body = Buffer.from('upload'),
  chunks,
  includeContentLength = true,
  path: filePath = '/repo/file.bin',
  overwrite = false,
} = {}) => {
  const res = createMockResponse();
  const uploadChunks = chunks ?? [body];
  const headers = { 'content-type': 'application/octet-stream' };
  if (includeContentLength) headers['content-length'] = String(body.length);
  const req = {
    headers,
    query: { path: filePath, overwrite: overwrite ? 'true' : undefined },
    async *[Symbol.asyncIterator]() {
      yield* uploadChunks;
    },
  };
  await handler(req, res);
  return res;
};

const callRead = async (handler, query) => {
  const res = createMockResponse();
  await handler({ query }, res);
  return res;
};

const createStreamingResponse = () => {
  const chunks = [];
  const headers = new Map();
  let statusCode = 200;
  const res = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  Object.assign(res, {
    status(code) { statusCode = code; return res; },
    json(payload) { chunks.push(Buffer.from(JSON.stringify(payload))); return res; },
    type() { return res; },
    send(payload) { chunks.push(Buffer.from(payload)); return res; },
    setHeader(name, value) { headers.set(name.toLowerCase(), value); return res; },
    getHeader(name) { return headers.get(name.toLowerCase()); },
  });
  return {
    res,
    finished: new Promise((resolve) => res.on('finish', resolve)),
    get statusCode() { return statusCode; },
    get body() { return Buffer.concat(chunks).toString('utf8'); },
  };
};

// File bytes as `fs/promises` hands them to the raw route: an open handle that streams a span.
const openBytes = (bytes) => vi.fn(async () => ({
  createReadStream: ({ start, end }) => Readable.from([bytes.subarray(start, end + 1)]),
  close: async () => { },
}));

const callRaw = async (handler, query) => {
  const response = createStreamingResponse();
  await handler({ query }, response.res);
  await response.finished;
  return response;
};

const callMkdir = async (handler, body) => {
  const res = createMockResponse();
  await handler({ body }, res);
  return res;
};

const callClone = async (handler, body) => {
  const res = createMockResponse();
  await handler({ body: { unverifiedConfirmed: true, ...body } }, res);
  return res;
};

const callReveal = async (handler, body) => {
  const res = createMockResponse();
  await handler({ body }, res);
  return res;
};

describe('fs clone', () => {
  it('rejects legacy clients without explicit confirmation before filesystem or Git work', async () => {
    const stat = vi.fn();
    const { handler, cloneRepository } = registerClone({ fsPromises: { stat } });
    for (const unverifiedConfirmed of [undefined, false, 'true']) {
      const res = await callClone(handler, { remoteUrl: 'https://example.com/repo.git', destinationPath: '/new/repo', unverifiedConfirmed });
      expect(res.statusCode).toBe(409);
      expect(res.body.details.reason).toBe('GIT_NETWORK_OPERATION_REQUIRED');
    }
    expect(stat).not.toHaveBeenCalled();
    expect(cloneRepository).not.toHaveBeenCalled();
  });

  it('returns a retained-checkout setup response rather than a clone error after binding failure', async () => {
    const { handler } = registerClone({ cloneRepository: async () => ({ state: 'partial', operationId: 'clone-one', completedSteps: ['checked-out'] }) });
    const res = await callClone(handler, { remoteUrl: 'https://example.com/repo.git', destinationPath: '/new/repo' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: false, state: 'partial', setupRequired: true, path: '/new/repo', operationId: 'clone-one' });
  });
  it('delegates the exact resolved destination and selected identity without spawning Git', async () => {
    const cloneRepository = vi.fn(async () => ({ state: 'succeeded', output: 'cloned' }));
    const registered = registerClone({ cloneRepository });

    const res = await callClone(registered.handler, {
      remoteUrl: 'https://example.com/team/repository.git',
      destinationPath: '/workspace/repos/repository',
      gitIdentityId: 'identity-one',
    });

    expect(cloneRepository).toHaveBeenCalledWith({
      unverifiedConfirmed: true,
      remoteUrl: 'https://example.com/team/repository.git',
      destinationPath: '/workspace/repos/repository',
      gitIdentityId: 'identity-one',
    });
    expect(res.body).toEqual({ success: true, path: '/workspace/repos/repository', output: 'cloned' });
    expect(registered.spawn).not.toHaveBeenCalled();
  });

  it('infers the repository name for a trailing separator', async () => {
    const cloneRepository = vi.fn(async () => ({ state: 'succeeded' }));
    const { handler } = registerClone({ cloneRepository });

    const res = await callClone(handler, {
      remoteUrl: 'git@example.com:team/repository.git',
      destinationPath: '/workspace/clones/',
    });

    expect(cloneRepository).toHaveBeenCalledWith({
      unverifiedConfirmed: true,
      remoteUrl: 'git@example.com:team/repository.git',
      destinationPath: '/workspace/clones/repository',
      gitIdentityId: undefined,
    });
    expect(res.body).toEqual({ success: true, path: '/workspace/clones/repository', output: '' });
  });

  it('infers the repository name when destinationPath names an existing directory', async () => {
    const cloneRepository = vi.fn(async () => ({ state: 'succeeded' }));
    const { handler } = registerClone({
      cloneRepository,
      fsPromises: {
        stat: vi.fn(async (targetPath) => {
          if (targetPath === '/workspace/clones') return { isDirectory: () => true };
          throw Object.assign(new Error('not found'), { code: 'ENOENT' });
        }),
      },
    });

    await callClone(handler, {
      remoteUrl: 'https://example.com/team/repository.git',
      destinationPath: '/workspace/clones',
    });

    expect(cloneRepository).toHaveBeenCalledWith(expect.objectContaining({
      destinationPath: '/workspace/clones/repository',
    }));
  });

  it('treats a blank legacy identity selection as no identity', async () => {
    const cloneRepository = vi.fn(async () => ({ state: 'succeeded' }));
    const { handler } = registerClone({ cloneRepository });

    await callClone(handler, {
      remoteUrl: 'https://example.com/team/repository.git',
      destinationPath: '/workspace/repository',
      gitIdentityId: '   ',
    });

    expect(cloneRepository).toHaveBeenCalledWith(expect.objectContaining({ gitIdentityId: undefined }));
  });

  it('returns 409 without delegating when the exact clone target exists', async () => {
    const cloneRepository = vi.fn();
    const { handler, spawn } = registerClone({
      cloneRepository,
      fsPromises: {
        stat: vi.fn(async () => ({ isDirectory: () => false })),
        access: vi.fn(async () => undefined),
      },
    });

    const res = await callClone(handler, {
      remoteUrl: 'https://example.com/team/repository.git',
      destinationPath: '/workspace/repository',
    });

    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: 'CONFLICT', detail: 'Destination path already exists' });
    expect(cloneRepository).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('redacts clone failures in the response and server log, and does not spawn from the route', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => { });
    const remoteUrl = 'https://user:secret@example.com/team/repository.git';
    const destinationPath = '/private/work/repository';
    const cloneRepository = vi.fn(async () => ({
      state: 'failed',
      error: { code: 'TRANSPORT_FAILED', message: `failed ${remoteUrl} at ${destinationPath}` },
    }));
    const { handler, spawn } = registerClone({ cloneRepository });

    const res = await callClone(handler, { remoteUrl, destinationPath });

    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ code: 'OPERATION_FAILED', detail: 'Failed to clone repository.' });
    expect(JSON.stringify(res.body)).not.toContain('secret');
    expect(JSON.stringify(res.body)).not.toContain(destinationPath);
    expect(error).toHaveBeenCalled();
    const logged = error.mock.calls.map((call) => String(call[1])).join('\n');
    expect(logged).not.toContain('secret');
    expect(logged).not.toContain(destinationPath);
    expect(spawn).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('maps invalid clone endpoints to a safe 400', async () => {
    const cloneRepository = vi.fn(async () => {
      throw Object.assign(new Error('private parser detail'), {
        code: 'INVALID_GIT_NETWORK_OPERATION',
        status: 400,
      });
    });
    const { handler } = registerClone({ cloneRepository });

    const res = await callClone(handler, {
      remoteUrl: 'ext::run-command',
      destinationPath: '/workspace/repository',
    });

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST', detail: 'Repository URL is invalid' });
  });
});

describe('fs write', () => {
  it.each(['new', ''])('conditionally saves an existing file with content %j', async (content) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'conditional-write-'));
    try {
      const file = path.join(directory, 'file.txt');
      await nativeFs.writeFile(file, 'old');
      const handler = registerWrite(nativeFs, directory, path);
      const res = await callWrite(handler, { path: file, content, mustExist: true });
      expect(res.statusCode).toBe(200);
      expect(await nativeFs.readFile(file, 'utf8')).toBe(content);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([false, true])('refuses a file renamed externally (during write: %s)', async (duringWrite) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'conditional-rename-'));
    try {
      const file = path.join(directory, 'file.txt');
      const moved = path.join(directory, 'renamed.txt');
      await nativeFs.writeFile(file, 'original');
      if (!duringWrite) await nativeFs.rename(file, moved);
      const handler = registerWrite({
        ...nativeFs,
        writeFile: async (...args) => {
          await nativeFs.writeFile(...args);
          if (duringWrite) await nativeFs.rename(file, moved);
        },
      }, directory, path);
      const res = await callWrite(handler, { path: file, content: 'edited', mustExist: true });
      expect(res.statusCode).toBe(409);
      expect(res.body.detail).toBe(`File no longer exists at ${file}. It may have been renamed or deleted outside the app.`);
      await expect(nativeFs.lstat(file)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await nativeFs.readFile(moved, 'utf8')).toBe('original');
      expect(await nativeFs.readdir(directory)).toEqual(['renamed.txt']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('creates a missing file when no condition is supplied', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'ordinary-write-'));
    try {
      const file = path.join(directory, 'new.txt');
      const handler = registerWrite(nativeFs, directory, path);
      const res = await callWrite(handler, { path: file, content: 'created' });
      expect(res.statusCode).toBe(200);
      expect(await nativeFs.readFile(file, 'utf8')).toBe('created');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('does not rewrite a file when content is unchanged', async () => {
    const fsPromises = {
      readFile: vi.fn(async () => Buffer.from('same')),
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
    };
    const handler = registerWrite(fsPromises);

    const res = await callWrite(handler, { path: '/repo/file.txt', content: 'same' });

    expect(res.body).toEqual({ success: true, path: '/repo/file.txt' });
    expect(fsPromises.writeFile).not.toHaveBeenCalled();
  });

  it('writes a file when content changed', async () => {
    const fsPromises = {
      readFile: vi.fn(async () => Buffer.from('old')),
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      rename: vi.fn(async () => undefined),
      unlink: vi.fn(async () => undefined),
    };
    const handler = registerWrite(fsPromises);

    const res = await callWrite(handler, { path: '/repo/file.txt', content: 'new' });

    expect(res.body).toEqual({ success: true, path: '/repo/file.txt' });
    expect(fsPromises.mkdir).toHaveBeenCalledWith('/repo', { recursive: true });
    const tmp = fsPromises.writeFile.mock.calls[0][0];
    expect(tmp).toMatch(/^\/repo\/file\.txt\.tmp-/);
    expect(fsPromises.writeFile).toHaveBeenCalledWith(tmp, Buffer.from('new'));
    expect(fsPromises.rename).toHaveBeenCalledWith(tmp, '/repo/file.txt');
    expect(fsPromises.unlink).not.toHaveBeenCalled();
  });

  it('writes through existing symlinks without replacing the link', async () => {
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => {
        if (targetPath === '/repo/link.txt') return '/repo/target.txt';
        return targetPath;
      }),
      readFile: vi.fn(async () => Buffer.from('old')),
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      rename: vi.fn(async () => undefined),
      unlink: vi.fn(async () => undefined),
    };
    const handler = registerWrite(fsPromises);

    const res = await callWrite(handler, { path: '/repo/link.txt', content: 'new' });

    expect(res.body).toEqual({ success: true, path: '/repo/link.txt' });
    expect(fsPromises.readFile).toHaveBeenCalledWith('/repo/target.txt');
    const tmp = fsPromises.writeFile.mock.calls[0][0];
    expect(tmp).toMatch(/^\/repo\/target\.txt\.tmp-/);
    expect(fsPromises.rename).toHaveBeenCalledWith(tmp, '/repo/target.txt');
    expect(fsPromises.rename).not.toHaveBeenCalledWith(expect.any(String), '/repo/link.txt');
  });

  it('rejects existing symlinks that resolve outside the workspace', async () => {
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => {
        if (targetPath === '/repo/link.txt') return '/outside/target.txt';
        return targetPath;
      }),
      readFile: vi.fn(async () => Buffer.from('old')),
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      rename: vi.fn(async () => undefined),
      unlink: vi.fn(async () => undefined),
    };
    const handler = registerWrite(fsPromises);

    const res = await callWrite(handler, { path: '/repo/link.txt', content: 'new' });

    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ code: 'FORBIDDEN', detail: 'Access denied' });
    expect(fsPromises.writeFile).not.toHaveBeenCalled();
    expect(fsPromises.rename).not.toHaveBeenCalled();
  });
});

describe('fs text saves', () => {
  let directory;
  let file;
  let read;
  let save;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'ohpichamber-text-'));
    file = path.join(directory, 'notes.txt');
    const resolveProject = async () => ({ directory });
    const readRoute = registerRead(nativeFs, resolveProject, path);
    const writeRoute = registerWrite(nativeFs, directory, path);
    read = () => callRead(readRoute, { path: file });
    save = (content, options = {}) => callWrite(writeRoute, { path: file, content, mustExist: true, ...options });
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('keeps one UTF-8 BOM through browser decoding, an explicit mark and an empty edit', async () => {
    await nativeFs.writeFile(file, '\uFEFF雪\r\n');
    const opened = await read();
    const editorText = await new Response(opened.body).text();
    expect(editorText).toBe('雪\r\n');
    expect((await save(editorText + '€')).statusCode).toBe(200);
    expect(await nativeFs.readFile(file, 'utf8')).toBe('\uFEFF雪\r\n€');
    expect((await save('\uFEFFedited')).statusCode).toBe(200);
    expect(await nativeFs.readFile(file, 'utf8')).toBe('\uFEFFedited');
    expect((await save('')).statusCode).toBe(200);
    expect(await nativeFs.readFile(file)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(opened.getHeader('x-file-encoding')).toBe('utf-8');
  });

  it('skips a browser save which differs only by the dropped mark', async () => {
    await nativeFs.writeFile(file, '\uFEFFsame');
    const writeFile = vi.fn(nativeFs.writeFile);
    const handler = registerWrite({ ...nativeFs, writeFile }, directory, path);
    const res = await callWrite(handler, { path: file, content: 'same', mustExist: true });
    expect(res.body).toEqual({ success: true, path: file });
    expect(writeFile).not.toHaveBeenCalled();
    expect(await nativeFs.readFile(file, 'utf8')).toBe('\uFEFFsame');
  });

  it('keeps plain UTF-8 text unmarked, including non-Latin edits', async () => {
    await nativeFs.writeFile(file, 'Café');
    expect((await save('Café ☕')).statusCode).toBe(200);
    expect(await nativeFs.readFile(file)).toEqual(Buffer.from('Café ☕'));
    expect((await read()).getHeader('x-file-encoding')).toBe('utf-8');
  });

  it('round-trips legacy accents, punctuation and line endings without a client hint', async () => {
    const bytes = Buffer.from('Caf\xe9 \x80\r\n\x93Z\xfcrich\x94\r\n', 'latin1');
    await nativeFs.writeFile(file, bytes);
    const opened = await read();
    expect(opened.body).toBe('Café €\r\n“Zürich”\r\n');
    expect(opened.getHeader('x-file-encoding')).toBe('windows-1252');
    expect((await save(opened.body + 'Té')).statusCode).toBe(200);
    expect(await nativeFs.readFile(file)).toEqual(Buffer.concat([bytes, Buffer.from('T\xe9', 'latin1')]));
  });

  it.each([
    ['unencodable', 'Caf\xe9 \x80', 'Café € ☕', undefined, 422],
    ['unknown-encoding', '\xff\xfe\x2d\x4e', 'edited', undefined, 422],
    ['unknown-encoding', '\xfe\xff\x4e\x2d', 'edited', undefined, 422],
    ['unknown-encoding', 'za\xbf\xf3\xb3\xe6', 'edited', undefined, 422],
    ['unknown-encoding', '\xef\xbb\xbf\xff', 'edited', undefined, 422],
    ['unknown-encoding', 'x\x81', 'edited', undefined, 422],
    ['encoding-changed', 'Caf\xe9 \x80', 'edited', 'utf-8', 409],
  ])('refuses %s without altering existing bytes (%j)', async (reason, source, content, encoding, status) => {
    const bytes = Buffer.from(source, 'latin1');
    await nativeFs.writeFile(file, bytes);
    const res = await save(content, { encoding });
    expect(res.statusCode).toBe(status);
    expect(res.body).toMatchObject({
      code: status === 409 ? 'CONFLICT' : 'UNPROCESSABLE_CONTENT',
      details: { reason },
    });
    expect(await nativeFs.readFile(file)).toEqual(bytes);
    expect(await nativeFs.readdir(directory)).toEqual(['notes.txt']);
    if (reason === 'unknown-encoding') expect((await read()).getHeader('x-file-encoding')).toBe('unknown');
  });

  it('accepts the encoding returned on read when only ASCII remains on disk', async () => {
    await nativeFs.writeFile(file, Buffer.from('Caf\xe9', 'latin1'));
    const encoding = (await read()).getHeader('x-file-encoding');
    await nativeFs.writeFile(file, 'Cafe');
    expect((await save('Café €', { encoding })).statusCode).toBe(200);
    expect(await nativeFs.readFile(file)).toEqual(Buffer.from('Caf\xe9 \x80', 'latin1'));
  });

  it('orders saves before path checks without blocking another file', async () => {
    await nativeFs.writeFile(file, 'original');
    const other = path.join(directory, 'independent.txt');
    const firstCheck = Promise.withResolvers();
    const release = Promise.withResolvers();
    const checks = [];
    const handler = registerWrite(nativeFs, directory, path, async (req) => {
      checks.push(req.body.content);
      if (req.body.content === 'first') {
        firstCheck.resolve();
        await release.promise;
      }
      return { directory };
    });
    const first = callWrite(handler, { path: file, content: 'first' });
    await firstCheck.promise;
    const second = callWrite(handler, { path: file, content: 'original' });
    const independent = await callWrite(handler, { path: other, content: 'independent' });
    const beforeRelease = [...checks];
    release.resolve();
    const responses = await Promise.all([first, second, independent]);
    expect(responses.map((res) => res.statusCode)).toEqual([200, 200, 200]);
    expect(beforeRelease).toEqual(['first', 'independent']);
    expect(checks).toEqual(['first', 'independent', 'original']);
    expect(await nativeFs.readFile(file, 'utf8')).toBe('original');
    expect(await nativeFs.readFile(other, 'utf8')).toBe('independent');
  });

  it('keeps the original visible through a partial write, cleans up, and retries with its BOM', async () => {
    const original = Buffer.from('\uFEFF雪 and the old tail');
    await nativeFs.writeFile(file, original);
    let duringWrite;
    const writeFile = vi.fn(nativeFs.writeFile).mockImplementationOnce(async (staging, bytes) => {
      await nativeFs.writeFile(staging, bytes.subarray(0, 4));
      duringWrite = await nativeFs.readFile(file);
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    });
    const handler = registerWrite({ ...nativeFs, writeFile }, directory, path);
    const body = { path: file, content: '雨', mustExist: true, encoding: 'utf-8' };
    const log = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      const failed = await callWrite(handler, body);
      expect(failed.statusCode).toBe(500);
      expect(failed.body.code).toBe('INTERNAL_ERROR');
      expect(duringWrite).toEqual(original);
      expect(await nativeFs.readFile(file)).toEqual(original);
      expect(await nativeFs.readdir(directory)).toEqual(['notes.txt']);
    } finally {
      log.mockRestore();
    }
    expect((await callWrite(handler, body)).statusCode).toBe(200);
    expect(await nativeFs.readFile(file)).toEqual(Buffer.from('\uFEFF雨'));
  });

  it('leaves the destination intact and removes staging when publication is denied', async () => {
    await nativeFs.writeFile(file, 'original');
    const rename = vi.fn(nativeFs.rename).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }));
    const handler = registerWrite({ ...nativeFs, rename }, directory, path);
    const failed = await callWrite(handler, { path: file, content: 'edited', mustExist: true });
    expect(failed.statusCode).toBe(403);
    expect(failed.body.details.reason).toBe('os-permission');
    expect(await nativeFs.readFile(file, 'utf8')).toBe('original');
    expect(await nativeFs.readdir(directory)).toEqual(['notes.txt']);
  });

  it('does not overwrite an unreadable file and lets the next queued save proceed', async () => {
    await nativeFs.writeFile(file, '\uFEFForiginal');
    const readFile = vi.fn(nativeFs.readFile).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }));
    const handler = registerWrite({ ...nativeFs, readFile }, directory, path);
    const [failed, next] = await Promise.all(['first', 'second'].map((content) => callWrite(handler, { path: file, content })));
    expect(failed.statusCode).toBe(403);
    expect(failed.body.details.reason).toBe('os-permission');
    expect(next.statusCode).toBe(200);
    expect(await nativeFs.readFile(file, 'utf8')).toBe('\uFEFFsecond');
  });
});

describe('fs write, delete, rename and mkdir stay inside the workspace through a directory link', () => {
  const registerReal = (workspace) => {
    const { app, getRoute } = createRouteRegistry();
    registerFsRoutes(app, {
      os: { homedir: () => workspace },
      path,
      fsPromises: nativeFs,
      spawn: vi.fn(),
      crypto: { randomUUID: () => 'job-0' },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: workspace }),
      buildAugmentedPath: () => '/usr/bin',
      resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: path.join(workspace, '.config'),
    });
    return getRoute;
  };

  let root;
  let workspace;
  let outside;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'oc-fs-link-'));
    workspace = path.join(root, 'workspace');
    outside = path.join(root, 'outside');
    await mkdir(workspace, { recursive: true });
    await mkdir(outside, { recursive: true });
    await nativeFs.writeFile(path.join(outside, 'keep.txt'), 'outside');
    // A junction needs no elevated rights on Windows; the escape is identical.
    await nativeFs.symlink(outside, path.join(workspace, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('allows only one exclusive create across independent queues, including nested parents', async () => {
    const file = path.join(workspace, 'src', 'deep', 'race.txt');
    const responses = await Promise.all([1, 2].map(() => callWrite(registerReal(workspace)('POST', '/api/fs/create'), { path: file })));
    expect(responses.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect(await nativeFs.readFile(file, 'utf8')).toBe('');

    const create = registerReal(workspace)('POST', '/api/fs/create');
    const bytes = Buffer.from([0, 255, 127]);
    await nativeFs.writeFile(file, bytes);
    for (const target of [file, path.dirname(file), path.join(workspace, 'link')]) {
      const refused = await callWrite(create, { path: target });
      expect(refused.statusCode).toBe(409);
      expect(refused.body.details.reason).toBe('already-exists');
    }
    expect(await nativeFs.readFile(file)).toEqual(bytes);
    expect((await nativeFs.lstat(path.join(workspace, 'link'))).isSymbolicLink()).toBe(true);
  });

  it('does not follow a link out of the workspace to create files', async () => {
    const create = registerReal(workspace)('POST', '/api/fs/create');
    const res = await callWrite(create, { path: path.join(workspace, 'link', 'sub', 'new.txt') });
    expect(res.statusCode).toBe(403);
    await expect(nativeFs.lstat(path.join(outside, 'sub'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await callWrite(create, { path: '' })).statusCode).toBe(400);
  });

  it.skipIf(process.platform === 'win32')('does not create a missing target of a dangling file link', async () => {
    const link = path.join(workspace, 'dangling');
    const target = path.join(workspace, 'absent');
    await symlink(target, link);
    const res = await callWrite(registerReal(workspace)('POST', '/api/fs/create'), { path: link });
    expect(res.statusCode).toBe(409);
    expect(await nativeFs.readlink(link)).toBe(target);
    await expect(nativeFs.lstat(target)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a write whose parent leaves the workspace through a link', async () => {
    const getRoute = registerReal(workspace);
    const res = createMockResponse();
    await getRoute('POST', '/api/fs/write')({
      body: { path: path.join(workspace, 'link', 'created.txt'), content: 'escaped' },
    }, res);

    expect(res.statusCode).toBe(403);
    await expect(nativeFs.readFile(path.join(outside, 'created.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a delete whose parent leaves the workspace through a link', async () => {
    const getRoute = registerReal(workspace);
    const res = createMockResponse();
    await getRoute('POST', '/api/fs/delete')({
      body: { path: path.join(workspace, 'link', 'keep.txt') },
    }, res);

    expect(res.statusCode).toBe(403);
    expect(await nativeFs.readFile(path.join(outside, 'keep.txt'), 'utf8')).toBe('outside');
  });

  it('refuses a rename whose source leaves the workspace through a link', async () => {
    const getRoute = registerReal(workspace);
    const res = createMockResponse();
    await getRoute('POST', '/api/fs/rename')({
      body: {
        oldPath: path.join(workspace, 'link', 'keep.txt'),
        newPath: path.join(workspace, 'moved.txt'),
      },
    }, res);

    expect(res.statusCode).toBe(403);
    expect(await nativeFs.readFile(path.join(outside, 'keep.txt'), 'utf8')).toBe('outside');
    await expect(nativeFs.lstat(path.join(workspace, 'moved.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a rename whose destination leaves the workspace through a link', async () => {
    const getRoute = registerReal(workspace);
    await nativeFs.writeFile(path.join(workspace, 'inside.txt'), 'inside');
    const res = createMockResponse();
    await getRoute('POST', '/api/fs/rename')({
      body: {
        oldPath: path.join(workspace, 'inside.txt'),
        newPath: path.join(workspace, 'link', 'moved.txt'),
      },
    }, res);

    expect(res.statusCode).toBe(403);
    expect(await nativeFs.readFile(path.join(workspace, 'inside.txt'), 'utf8')).toBe('inside');
    await expect(nativeFs.lstat(path.join(outside, 'moved.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a mkdir whose parent leaves the workspace through a link', async () => {
    const getRoute = registerReal(workspace);
    const res = createMockResponse();
    await getRoute('POST', '/api/fs/mkdir')({
      body: { path: path.join(workspace, 'link', 'newdir') },
    }, res);

    expect(res.statusCode).toBe(400);
    await expect(nativeFs.lstat(path.join(outside, 'newdir'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('creates inside a link to a workspace folder whose name starts with two dots', async () => {
    const getRoute = registerReal(workspace);
    await mkdir(path.join(workspace, '..notes'));
    await nativeFs.symlink(path.join(workspace, '..notes'), path.join(workspace, 'notes'), process.platform === 'win32' ? 'junction' : 'dir');

    const writeRes = createMockResponse();
    await getRoute('POST', '/api/fs/write')({ body: { path: path.join(workspace, 'notes', 'a.txt'), content: 'note' } }, writeRes);
    expect(writeRes.statusCode).toBe(200);
    expect(await nativeFs.readFile(path.join(workspace, '..notes', 'a.txt'), 'utf8')).toBe('note');

    const mkdirRes = createMockResponse();
    await getRoute('POST', '/api/fs/mkdir')({ body: { path: path.join(workspace, 'notes', 'sub') } }, mkdirRes);
    expect(mkdirRes.statusCode).toBe(200);
    expect((await nativeFs.stat(path.join(workspace, '..notes', 'sub'))).isDirectory()).toBe(true);
  });

  it('accepts mkdir of the workspace root when the root is reached through a link', async () => {
    const alias = path.join(root, 'alias');
    await nativeFs.symlink(workspace, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const getRoute = registerReal(alias);
    const res = createMockResponse();
    await getRoute('POST', '/api/fs/mkdir')({ body: { path: alias } }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.path).toBe(workspace);
  });

  it('still writes a nested file, deletes it, and removes only a symlink leaf', async () => {
    const getRoute = registerReal(workspace);
    const nested = path.join(workspace, 'src', 'deep', 'file.txt');

    const writeRes = createMockResponse();
    await getRoute('POST', '/api/fs/write')({ body: { path: nested, content: 'inside' } }, writeRes);
    expect(writeRes.statusCode).toBe(200);
    expect(await nativeFs.readFile(nested, 'utf8')).toBe('inside');

    const deleteRes = createMockResponse();
    await getRoute('POST', '/api/fs/delete')({ body: { path: nested } }, deleteRes);
    expect(deleteRes.statusCode).toBe(200);

    const leafLink = path.join(workspace, 'linked-folder');
    await nativeFs.symlink(outside, leafLink, process.platform === 'win32' ? 'junction' : 'dir');
    const linkRes = createMockResponse();
    await getRoute('POST', '/api/fs/delete')({ body: { path: leafLink } }, linkRes);
    expect(linkRes.statusCode).toBe(200);
    await expect(nativeFs.lstat(leafLink)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await nativeFs.readFile(path.join(outside, 'keep.txt'), 'utf8')).toBe('outside');
  });
});

describe('fs rename', () => {
  const registerRename = (fsPromises) => {
    const { app, getRoute } = createRouteRegistry();
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' },
      path: path.posix,
      fsPromises: {
        realpath: async (targetPath) => targetPath,
        ...fsPromises,
      },
      spawn: vi.fn(),
      crypto: { randomUUID: () => 'job-0' },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: '/repo' }),
      buildAugmentedPath: () => '/usr/bin',
      resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: '/home/user/.config',
    });
    return getRoute('POST', '/api/fs/rename');
  };
  const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' });

  it('renames when the destination is free', async () => {
    const fsPromises = {
      lstat: vi.fn(async (targetPath) => {
        if (targetPath === '/repo/a.txt') return { dev: 1, ino: 10 };
        throw missing();
      }),
      rename: vi.fn(async () => undefined),
    };
    const res = createMockResponse();
    await registerRename(fsPromises)({ body: { oldPath: '/repo/a.txt', newPath: '/repo/b.txt' } }, res);

    expect(res.body).toEqual({ success: true, path: '/repo/b.txt' });
    expect(fsPromises.rename).toHaveBeenCalledWith('/repo/a.txt', '/repo/b.txt');
  });

  it('returns a conflict instead of replacing an existing destination', async () => {
    const fsPromises = {
      lstat: vi.fn(async (targetPath) => (targetPath === '/repo/a.txt' ? { dev: 1, ino: 10 } : { dev: 1, ino: 20 })),
      rename: vi.fn(async () => undefined),
    };
    const res = createMockResponse();
    await registerRename(fsPromises)({ body: { oldPath: '/repo/a.txt', newPath: '/repo/b.txt' } }, res);

    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: 'CONFLICT', detail: 'Destination path already exists', details: { reason: 'already-exists' } });
    expect(fsPromises.rename).not.toHaveBeenCalled();
  });

  it('allows a case-only rename that resolves to the source itself', async () => {
    const fsPromises = {
      lstat: vi.fn(async () => ({ dev: 1, ino: 10 })),
      rename: vi.fn(async () => undefined),
    };
    const res = createMockResponse();
    await registerRename(fsPromises)({ body: { oldPath: '/repo/Readme.md', newPath: '/repo/README.md' } }, res);

    expect(res.body).toEqual({ success: true, path: '/repo/README.md' });
    expect(fsPromises.rename).toHaveBeenCalledWith('/repo/Readme.md', '/repo/README.md');
  });

  it('reports a missing source as not found', async () => {
    const fsPromises = {
      lstat: vi.fn(async () => { throw missing(); }),
      rename: vi.fn(async () => undefined),
    };
    const res = createMockResponse();
    await registerRename(fsPromises)({ body: { oldPath: '/repo/a.txt', newPath: '/repo/b.txt' } }, res);

    expect(res.statusCode).toBe(404);
    expect(res.body.details.reason).toBe('not-found');
    expect(fsPromises.rename).not.toHaveBeenCalled();
  });
});

describe('fs upload', () => {
  it('streams a binary file to temp storage before committing it without overwrite', async () => {
    const write = vi.fn(async (_buffer, _offset, length) => ({ bytesWritten: length }));
    const close = vi.fn(async () => undefined);
    const fsPromises = {
      open: vi.fn(async () => ({ write, close })),
      link: vi.fn(async () => undefined),
      rename: vi.fn(async () => undefined),
      unlink: vi.fn(async () => undefined),
    };
    const handler = registerUpload(fsPromises);

    const body = Buffer.from([0, 1, 2, 255]);
    const res = await callUpload(handler, {
      body,
      chunks: [body.subarray(0, 2), body.subarray(2)],
    });

    expect(res.body).toEqual({ success: true, path: '/repo/file.bin' });
    const tmp = fsPromises.open.mock.calls[0][0];
    expect(tmp).toMatch(/^\/repo\/file\.bin\.upload-/);
    expect(fsPromises.open).toHaveBeenCalledWith(tmp, 'wx');
    expect(write).toHaveBeenNthCalledWith(1, Buffer.from([0, 1]), 0, 2, null);
    expect(write).toHaveBeenNthCalledWith(2, Buffer.from([2, 255]), 0, 2, null);
    expect(close).toHaveBeenCalledTimes(1);
    expect(fsPromises.link).toHaveBeenCalledWith(tmp, '/repo/file.bin');
    expect(fsPromises.unlink).toHaveBeenCalledWith(tmp);
    expect(fsPromises.rename).not.toHaveBeenCalled();
  });

  it('returns a conflict instead of silently replacing an existing file', async () => {
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => targetPath),
      stat: vi.fn(async () => ({ isDirectory: () => false })),
      open: vi.fn(async () => ({ write: vi.fn(), close: vi.fn() })),
    };
    const handler = registerUpload(fsPromises);

    const res = await callUpload(handler);

    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: 'CONFLICT', detail: 'File already exists', details: { reason: 'already-exists' } });
    expect(fsPromises.open).not.toHaveBeenCalled();
  });

  it('atomically replaces a file only when overwrite is explicit', async () => {
    const write = vi.fn(async (_buffer, _offset, length) => ({ bytesWritten: length }));
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => targetPath),
      stat: vi.fn(async () => ({ isDirectory: () => false })),
      open: vi.fn(async () => ({ write, close: vi.fn(async () => undefined) })),
      rename: vi.fn(async () => undefined),
      unlink: vi.fn(async () => undefined),
    };
    const handler = registerUpload(fsPromises);

    const res = await callUpload(handler, { overwrite: true });

    expect(res.body).toEqual({ success: true, path: '/repo/file.bin' });
    const tmp = fsPromises.open.mock.calls[0][0];
    expect(tmp).toMatch(/^\/repo\/file\.bin\.upload-/);
    expect(write).toHaveBeenCalledWith(Buffer.from('upload'), 0, 6, null);
    expect(fsPromises.rename).toHaveBeenCalledWith(tmp, '/repo/file.bin');
  });

  it('rejects an existing directory before reading the upload body', async () => {
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => targetPath),
      stat: vi.fn(async () => ({ isDirectory: () => true })),
      open: vi.fn(async () => ({ write: vi.fn(), close: vi.fn() })),
    };
    const handler = registerUpload(fsPromises);

    const res = await callUpload(handler);

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST', detail: 'Specified path is a directory' });
    expect(fsPromises.open).not.toHaveBeenCalled();
  });

  it('rejects a destination parent that resolves outside the workspace', async () => {
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => targetPath === '/repo/link' ? '/outside' : targetPath),
      open: vi.fn(async () => ({ write: vi.fn(), close: vi.fn() })),
    };
    const handler = registerUpload(fsPromises);

    const res = await callUpload(handler, { path: '/repo/link/file.bin' });

    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ code: 'FORBIDDEN', detail: 'Access denied', details: { reason: 'outside-workspace' } });
    expect(fsPromises.open).not.toHaveBeenCalled();
  });

  it('rejects an existing target that resolves outside the workspace', async () => {
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => targetPath === '/repo/file.bin' ? '/outside/file.bin' : targetPath),
      open: vi.fn(async () => ({ write: vi.fn(), close: vi.fn() })),
    };
    const handler = registerUpload(fsPromises);

    const res = await callUpload(handler);

    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ code: 'FORBIDDEN', detail: 'Access denied', details: { reason: 'outside-workspace' } });
    expect(fsPromises.open).not.toHaveBeenCalled();
  });

  it('cleans up a partial temp file when the configured streaming limit is exceeded', async () => {
    const previous = process.env.OHPICHAMBER_FS_UPLOAD_MAX_BYTES;
    process.env.OHPICHAMBER_FS_UPLOAD_MAX_BYTES = '5';
    const write = vi.fn(async (_buffer, _offset, length) => ({ bytesWritten: length }));
    const fsPromises = {
      open: vi.fn(async () => ({ write, close: vi.fn(async () => undefined) })),
      link: vi.fn(async () => undefined),
      unlink: vi.fn(async () => undefined),
    };
    try {
      const handler = registerUpload(fsPromises);
      const res = await callUpload(handler, {
        body: Buffer.from('123456'),
        chunks: [Buffer.from('123'), Buffer.from('456')],
        includeContentLength: false,
      });

      expect(res.statusCode).toBe(413);
      expect(res.body).toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        detail: 'File exceeds maximum size of 5 bytes',
        details: { reason: 'too-large', maxBytes: 5 },
      });
      expect(write).toHaveBeenCalledWith(Buffer.from('123'), 0, 3, null);
      expect(fsPromises.link).not.toHaveBeenCalled();
      expect(fsPromises.unlink).toHaveBeenCalledWith(expect.stringMatching(/^\/repo\/file\.bin\.upload-/));
    } finally {
      if (previous === undefined) delete process.env.OHPICHAMBER_FS_UPLOAD_MAX_BYTES;
      else process.env.OHPICHAMBER_FS_UPLOAD_MAX_BYTES = previous;
    }
  });

  it('rejects a declared oversized upload before opening a temp file', async () => {
    const previous = process.env.OHPICHAMBER_FS_UPLOAD_MAX_BYTES;
    process.env.OHPICHAMBER_FS_UPLOAD_MAX_BYTES = '5';
    const fsPromises = {
      open: vi.fn(async () => ({ write: vi.fn(), close: vi.fn() })),
    };
    try {
      const handler = registerUpload(fsPromises);
      const res = await callUpload(handler, { body: Buffer.from('123456') });

      expect(res.statusCode).toBe(413);
      expect(res.body).toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        detail: 'File exceeds maximum size of 5 bytes',
        details: { reason: 'too-large', maxBytes: 5 },
      });
      expect(fsPromises.open).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.OHPICHAMBER_FS_UPLOAD_MAX_BYTES;
      else process.env.OHPICHAMBER_FS_UPLOAD_MAX_BYTES = previous;
    }
  });

  it('keeps the existing file when a target appears before the atomic commit', async () => {
    const error = Object.assign(new Error('exists'), { code: 'EEXIST' });
    const fsPromises = {
      open: vi.fn(async () => ({
        write: vi.fn(async (_buffer, _offset, length) => ({ bytesWritten: length })),
        close: vi.fn(async () => undefined),
      })),
      link: vi.fn(async () => { throw error; }),
      unlink: vi.fn(async () => undefined),
    };
    const handler = registerUpload(fsPromises);

    const res = await callUpload(handler);

    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: 'CONFLICT', detail: 'File already exists', details: { reason: 'already-exists' } });
    expect(fsPromises.unlink).toHaveBeenCalledWith(expect.stringMatching(/^\/repo\/file\.bin\.upload-/));
  });
});

describe('fs rename on a real disk', () => {
  let repo;
  let rename;
  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'oc-fs-rename-'));
    await mkdir(path.join(repo, 'src', 'nested'), { recursive: true });
    await mkdir(path.join(repo, 'lib'), { recursive: true });
    await nativeFs.writeFile(path.join(repo, 'src', 'a.ts'), 'source');
    await nativeFs.writeFile(path.join(repo, 'lib', 'a.ts'), 'keep me');

    const { app, getRoute } = createRouteRegistry();
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' },
      path,
      fsPromises: nativeFs,
      spawn: vi.fn(),
      crypto: { randomUUID: () => 'job-0' },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: repo }),
      buildAugmentedPath: () => '/usr/bin',
      resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: '/home/user/.config',
    });
    const route = getRoute('POST', '/api/fs/rename');
    rename = async (oldPath, newPath) => {
      const res = createMockResponse();
      await route({ body: { oldPath: path.join(repo, oldPath), newPath: path.join(repo, newPath) } }, res);
      return res;
    };
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('moves a file into another folder', async () => {
    const res = await rename('src/a.ts', 'src/nested/a.ts');

    expect(res.body).toEqual({ success: true, path: path.join(repo, 'src/nested/a.ts') });
    expect(await nativeFs.readFile(path.join(repo, 'src/nested/a.ts'), 'utf8')).toBe('source');
    await expect(nativeFs.access(path.join(repo, 'src/a.ts'))).rejects.toThrow();
  });

  it('refuses to replace an existing file and leaves both files untouched', async () => {
    const res = await rename('src/a.ts', 'lib/a.ts');

    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: 'CONFLICT', detail: 'Destination path already exists', details: { reason: 'already-exists' } });
    expect(await nativeFs.readFile(path.join(repo, 'lib/a.ts'), 'utf8')).toBe('keep me');
    expect(await nativeFs.readFile(path.join(repo, 'src/a.ts'), 'utf8')).toBe('source');
  });

  it('refuses to replace an existing empty folder', async () => {
    await mkdir(path.join(repo, 'lib', 'nested'));

    const res = await rename('src/nested', 'lib/nested');

    expect(res.statusCode).toBe(409);
    expect(res.body.details.reason).toBe('already-exists');
    expect((await nativeFs.stat(path.join(repo, 'src/nested'))).isDirectory()).toBe(true);
  });

  it('refuses to move a folder into its own subfolder', async () => {
    const res = await rename('src', 'src/nested/src');

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST', detail: 'Cannot move a folder into itself' });
    expect(await nativeFs.readFile(path.join(repo, 'src/a.ts'), 'utf8')).toBe('source');
  });
});

describe('fs read', () => {
  it('preserves edge-space filenames through read normalization', async () => {
    for (const filePath of ['/repo/  report.md', '/repo/report.md  ']) {
      for (const allowOutsideWorkspace of [undefined, 'true']) {
        const { app, getRoute } = createRouteRegistry();
        const readFile = vi.fn(async () => Buffer.from('edge-space file'));
        const open = openBytes(Buffer.from('edge-space file'));
        registerFsRoutes(app, {
          os: { homedir: () => '/home/user' },
          path: path.posix,
          fsPromises: {
            realpath: async (targetPath) => targetPath,
            stat: async () => ({ isFile: () => true, size: 15 }),
            readFile,
            open,
          },
          normalizeDirectoryPath: (value) => value.trim(),
          resolveProjectDirectory: async () => ({ directory: '/repo' }),
          ohpichamberUserConfigRoot: '/home/user/.config',
        });
        const res = createMockResponse();
        await getRoute('GET', '/api/fs/read')({ query: { path: filePath, allowOutsideWorkspace } }, res);
        expect(res.statusCode).toBe(200);
        expect(readFile).toHaveBeenCalledWith(filePath);
        const statRes = createMockResponse();
        await getRoute('GET', '/api/fs/stat')({ query: { path: filePath, allowOutsideWorkspace } }, statRes);
        expect(statRes.body.path).toBe(filePath);
        const rawRes = await callRaw(getRoute('GET', '/api/fs/raw'), { path: filePath, allowOutsideWorkspace });
        expect(rawRes.statusCode).toBe(200);
        expect(open).toHaveBeenCalledWith(filePath, 'r');
      }
    }
  });

  it('reads workspace files through symlinks that resolve outside the workspace', async () => {
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => {
        if (targetPath === '/repo/link.txt') return '/shared/target.txt';
        return targetPath;
      }),
      stat: vi.fn(async () => ({ isFile: () => true, size: 6 })),
      readFile: vi.fn(async () => Buffer.from('shared')),
    };
    const handler = registerRead(fsPromises);

    const res = await callRead(handler, { path: '/repo/link.txt' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('shared');
    expect(fsPromises.readFile).toHaveBeenCalledWith('/shared/target.txt');
  });

  it('reads outside workspace files without a grant', async () => {
    const fsPromises = {
      stat: vi.fn(async () => ({ isFile: () => true, size: 3 })),
      readFile: vi.fn(async () => Buffer.from('secret')),
    };
    const handler = registerRead(fsPromises);

    const res = await callRead(handler, { path: '/etc/passwd', allowOutsideWorkspace: 'true' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('secret');
    expect(fsPromises.readFile).toHaveBeenCalledWith('/etc/passwd');
  });

  it('allows outside workspace reads with an exact-path grant', async () => {
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => targetPath),
      stat: vi.fn(async () => ({ isFile: () => true, size: 6 })),
      readFile: vi.fn(async () => Buffer.from('secret')),
    };
    const grant = await mintOutsideFileGrant('/outside/plan.txt', {
      fsPromises,
      path: path.posix,
      crypto: { randomUUID: () => 'grant-read' },
    });
    const handler = registerRead(fsPromises);

    const res = await callRead(handler, {
      path: '/outside/plan.txt',
      allowOutsideWorkspace: 'true',
      outsideFileGrant: grant.outsideFileGrant,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('secret');
  });

  it('ignores legacy grants when reading another outside file', async () => {
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => targetPath),
      stat: vi.fn(async () => ({ isFile: () => true, size: 6 })),
      readFile: vi.fn(async () => Buffer.from('secret')),
    };
    const grant = await mintOutsideFileGrant('/outside/a.txt', {
      fsPromises,
      path: path.posix,
      crypto: { randomUUID: () => 'grant-mismatch' },
    });
    const handler = registerRead(fsPromises);

    const res = await callRead(handler, {
      path: '/outside/b.txt',
      allowOutsideWorkspace: 'true',
      outsideFileGrant: grant.outsideFileGrant,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('secret');
    expect(fsPromises.readFile).toHaveBeenCalledWith('/outside/b.txt');
  });

  it('reads outside raw files without a grant and sets no-referrer', async () => {
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => targetPath),
      stat: vi.fn(async () => ({ isFile: () => true, size: 6 })),
      open: openBytes(Buffer.from('secret')),
    };
    const handler = registerRaw(fsPromises);

    const res = await callRaw(handler, {
      path: '/outside/image.png',
      allowOutsideWorkspace: 'true',
    });

    expect(res.statusCode).toBe(200);
    expect(res.res.getHeader('referrer-policy')).toBe('no-referrer');
  });

  it('stats outside files without a grant', async () => {
    const { app, getRoute } = createRouteRegistry();
    registerFsRoutes(app, {
      path: path.posix,
      os: { homedir: () => '/home/user' },
      fsPromises: {
        realpath: async (targetPath) => targetPath,
        stat: async () => ({ isFile: () => true, size: 100, mtimeMs: 123 }),
      },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: '/repo' }),
      ohpichamberUserConfigRoot: '/home/user/.config',
    });
    const res = await callRead(getRoute('GET', '/api/fs/stat'), { path: '/tmp/plan.txt', allowOutsideWorkspace: 'true' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ path: '/tmp/plan.txt', isFile: true, size: 100, mtimeMs: 123 });
  });

  it.each(['realpath', 'stat'].flatMap((operation) =>
    ['ENOENT', 'ENOTDIR', 'EINVAL', 'ENAMETOOLONG'].map((code) => [operation, code])
  ))('returns an optional missing result for %s %s without logging', async (operation, code) => {
    const error = Object.assign(new Error(code), { code });
    const logError = vi.spyOn(console, 'error').mockImplementation(() => { });

    try {
      const res = await callRead(registerStat({ [operation]: async () => { throw error; } }), {
        path: '/repo/app.asar',
        optional: 'true',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ path: '/repo/app.asar', exists: false });
      expect(logError).not.toHaveBeenCalled();
    } finally {
      logError.mockRestore();
    }
  });

  it('logs and returns 500 for non-optional non-ENOENT filesystem errors', async () => {
    const error = Object.assign(new Error('Invalid package'), { code: 'EINVAL' });
    const logError = vi.spyOn(console, 'error').mockImplementation(() => { });

    try {
      const res = await callRead(registerStat({ realpath: async () => { throw error; } }), {
        path: '/repo/app.asar',
      });

      expect(res.statusCode).toBe(500);
      expect(res.body).toMatchObject({ code: 'INTERNAL_ERROR', detail: 'Failed to stat file.' });
      expect(logError).toHaveBeenCalledWith('Failed to stat file:', expect.stringContaining('Invalid package'));
    } finally {
      logError.mockRestore();
    }
  });

  it.each(['EACCES', 'EPERM'])('keeps %s denied when the stat is optional', async (code) => {
    const error = Object.assign(new Error('denied'), { code });

    const res = await callRead(registerStat({ realpath: async () => { throw error; } }), {
      path: '/repo/protected.asar',
      optional: 'true',
    });

    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ code: 'FORBIDDEN', detail: 'Access to file denied', details: { reason: 'os-permission' } });
  });

  it.each(['realpath', 'stat', 'workspace'].flatMap((operation) =>
    ['EIO', 'EMFILE', undefined].map((code) => [operation, code])
  ).concat([['workspace', 'EINVAL']]))('logs and returns 500 for optional %s failure %s', async (operation, code) => {
    const error = Object.assign(new Error('Unexpected failure'), { code });
    const fail = async () => { throw error; };
    const handler = operation === 'workspace'
      ? registerStat({}, fail)
      : registerStat({ [operation]: fail });
    const logError = vi.spyOn(console, 'error').mockImplementation(() => { });

    try {
      const res = await callRead(handler, { path: '/repo/app.asar', optional: 'true' });

      expect(res.statusCode).toBe(500);
      expect(res.body).toMatchObject({ code: 'INTERNAL_ERROR', detail: 'Failed to stat file.' });
      expect(logError).toHaveBeenCalledWith('Failed to stat file:', expect.stringContaining('Unexpected failure'));
    } finally {
      logError.mockRestore();
    }
  });

  it.each([
    ['ENOENT', 404, { code: 'NOT_FOUND', detail: 'File not found' }],
    ['EACCES', 403, { code: 'FORBIDDEN', detail: 'Access to file denied', details: { reason: 'os-permission' } }],
  ])('reports %s for outside files instead of requiring a grant', async (code, status, body) => {
    const handler = registerRead({
      realpath: async () => { throw Object.assign(new Error(code), { code }); },
    });
    const res = await callRead(handler, { path: '/tmp/plan.txt', allowOutsideWorkspace: 'true' });
    expect(res.statusCode).toBe(status);
    expect(res.body).toMatchObject(body);
  });

  it('rejects outside workspace mkdir without a trusted directory grant', async () => {
    const fsPromises = {
      mkdir: vi.fn(async () => undefined),
    };
    const handler = registerMkdir(fsPromises);

    const res = await callMkdir(handler, { path: '/tmp/staging', allowOutsideWorkspace: true });

    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ code: 'FORBIDDEN', detail: 'Outside workspace directory creation requires a grant.' });
    expect(fsPromises.mkdir).not.toHaveBeenCalled();
  });

  it('logs when empty-read retries are exhausted after non-empty stat', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    const fsPromises = {
      stat: vi.fn(async () => ({ isFile: () => true, size: 3 })),
      readFile: vi.fn(async () => Buffer.from('')),
    };
    const handler = registerRead(fsPromises);

    const res = await callRead(handler, { path: '/repo/file.txt' });

    expect(res.body).toBe('');
    expect(fsPromises.readFile).toHaveBeenCalledTimes(4);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Read retry exhausted for /repo/file.txt'));
    warn.mockRestore();
  });

  it('reads files inside the workspace whose canonical path escapes through a symlinked directory', async () => {
    // ~/test_folder -> /outside/shared: the requested path is lexically inside
    // the workspace, the realpath is not. The read must follow the symlink
    // instead of rejecting it as an outside path.
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => {
        if (targetPath === '/repo/link/file.txt') return '/outside/shared/file.txt';
        return targetPath;
      }),
      stat: vi.fn(async () => ({ isFile: () => true, size: 5 })),
      readFile: vi.fn(async () => Buffer.from('hello')),
    };
    const handler = registerRead(fsPromises);

    const res = await callRead(handler, { path: '/repo/link/file.txt' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('hello');
    expect(fsPromises.readFile).toHaveBeenCalledWith('/outside/shared/file.txt');
  });

  it('rejects reads of canonical paths outside the workspace that no workspace symlink reaches', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    const fsPromises = {
      stat: vi.fn(async () => ({ isFile: () => true, size: 6 })),
      readFile: vi.fn(async () => Buffer.from('secret')),
    };
    const handler = registerRead(fsPromises);

    const res = await callRead(handler, { path: '/outside/shared/file.txt' });

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST', detail: 'Path is outside of active workspace' });
    expect(fsPromises.readFile).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('reads files under a symlinked project root addressed via the client-sent lexical directory', async () => {
    // /home/user/proj -> /real/proj: the validated base is canonical but the
    // client (and the file tree) address files under the lexical root.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => {
        if (targetPath === '/home/user/proj') return '/real/proj';
        if (targetPath === '/home/user/proj/file.txt') return '/real/proj/file.txt';
        return targetPath;
      }),
      stat: vi.fn(async () => ({ isFile: () => true, size: 4 })),
      readFile: vi.fn(async () => Buffer.from('data')),
    };
    const handler = registerRead(fsPromises, async () => ({
      directory: '/real/proj',
      requestedDirectory: '/home/user/proj',
    }));
    const res = createMockResponse();

    await handler({
      query: { path: '/home/user/proj/file.txt' },
      get: (name) => (name === 'x-ohpichamber-directory' ? '/home/user/proj' : undefined),
    }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('data');
    expect(fsPromises.readFile).toHaveBeenCalledWith('/real/proj/file.txt');
    warn.mockRestore();
  });

  it('rejects path traversal that escapes the workspace even when it passes through a symlinked directory', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => {
        if (targetPath === '/repo/link') return '/outside/shared';
        return targetPath;
      }),
      stat: vi.fn(async () => ({ isFile: () => true, size: 6 })),
      readFile: vi.fn(async () => Buffer.from('secret')),
    };
    const handler = registerRead(fsPromises);

    const res = await callRead(handler, { path: '/repo/sub/../../etc/passwd' });

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST', detail: 'Path is outside of active workspace' });
    expect(fsPromises.readFile).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
describe('fs reveal', () => {
  it.each([
    ['linux', 'xdg-open', ['/repo']],
    ['darwin', 'open', ['-R', '/repo/file.txt']],
  ])('returns a controlled error when the %s launcher is unavailable', async (platform, command, args) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => { });
    const child = new EventEmitter();
    child.unref = vi.fn();
    const spawn = vi.fn(() => {
      queueMicrotask(() => child.emit('error', Object.assign(new Error('not found'), { code: 'ENOENT' })));
      return child;
    });
    const handler = registerReveal({
      fsPromises: {
        access: vi.fn(async () => undefined),
        stat: vi.fn(async () => ({ isDirectory: () => false })),
      },
      spawn,
      platform,
    });

    const res = await callReveal(handler, { path: '/repo/file.txt' });

    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ code: 'INTERNAL_ERROR', detail: 'Failed to reveal path.' });
    expect(spawn).toHaveBeenCalledWith(command, args, { windowsHide: true, stdio: 'ignore', detached: true });
    expect(child.unref).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('unrefs a detached launcher only after it spawns successfully', async () => {
    const child = new EventEmitter();
    child.unref = vi.fn();
    const spawn = vi.fn(() => {
      queueMicrotask(() => child.emit('spawn'));
      return child;
    });
    const handler = registerReveal({
      fsPromises: {
        access: vi.fn(async () => undefined),
        stat: vi.fn(async () => ({ isDirectory: () => false })),
      },
      spawn,
    });

    const res = await callReveal(handler, { path: '/repo/file.txt' });

    expect(res.body).toEqual({ success: true, path: '/repo/file.txt' });
    expect(child.unref).toHaveBeenCalledOnce();
  });

  it.each([
    [true, '/code/x’;calc;’'],
    [false, '/code/x’;calc;’/a.txt'],
  ])('keeps a Windows path out of the PowerShell command text (directory: %s)', async (isDirectory, target) => {
    const child = new EventEmitter();
    const spawn = vi.fn(() => {
      queueMicrotask(() => child.emit('exit', 0));
      return child;
    });
    const handler = registerReveal({
      fsPromises: {
        access: vi.fn(async () => undefined),
        stat: vi.fn(async () => ({ isDirectory: () => isDirectory })),
      },
      spawn,
      platform: 'win32',
    });

    const res = await callReveal(handler, { path: target });

    expect(res.body).toEqual({ success: true, path: target });
    const [program, args, options] = spawn.mock.calls[0];
    expect(program).toBe('powershell.exe');
    expect(args.join(' ')).not.toContain('calc');
    expect(Object.values(options?.env ?? {})).toContain(target);
  });

  it('returns a controlled error when the launcher throws synchronously', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => { });
    const spawnError = Object.assign(new Error('not found'), { code: 'ENOENT' });
    const handler = registerReveal({
      fsPromises: {
        access: vi.fn(async () => undefined),
        stat: vi.fn(async () => ({ isDirectory: () => false })),
      },
      spawn: vi.fn(() => { throw spawnError; }),
    });

    const res = await callReveal(handler, { path: '/repo/file.txt' });

    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ code: 'INTERNAL_ERROR', detail: 'Failed to reveal path.' });
    expect(error).toHaveBeenCalledWith('Failed to reveal path:', 'Failed to launch file browser');
    error.mockRestore();
  });
});

describe('fs exec output and retention', () => {
  it('caps combined output across commands without splitting UTF-8 or changing exit status', async () => {
    const letter = Buffer.from('é');
    const { spawn } = createSpawn({
      chunksByCommand: {
        summary: [['stdout', letter.subarray(0, 1)], ['stdout', letter.subarray(1)], ['stderr', Buffer.from('note')]],
        report: [['stderr', Buffer.alloc(1_048_569, 'x')], ['stderr', letter], ['stdout', Buffer.from('done')]],
        finish: [['stdout', Buffer.from('finished')]],
      }
    });
    const routes = registerExec({ spawn });

    const res = await callExec(routes, { commands: ['summary', 'report', 'finish'], cwd: '/repo' });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    const [summary, report, finish] = res.body.results;
    expect(report).toMatchObject({ success: true, exitCode: 0, outputTruncated: true, stdout: '' });
    expect(Buffer.byteLength(report.stderr)).toBe(1_048_569);
    expect(/[^x]/u.test(report.stderr)).toBe(false);
    expect(summary).toEqual({ command: 'summary', success: true, exitCode: 0, stdout: 'é', stderr: 'note' });
    expect(finish).toMatchObject({ success: true, exitCode: 0, outputTruncated: true, stdout: '', stderr: '' });
    expect(routes.read(res.body.jobId).raw).toBe(res.raw);
  });

  it('returns an oversized result from POST without retaining it', async () => {
    const blank = ' '.repeat(17 * 1024 * 1024);
    const { spawn, calls } = createSpawn();
    const routes = registerExec({ spawn });

    const res = await callExec(routes, { commands: [blank], cwd: '/repo' });

    expect(res.statusCode).toBe(200);
    expect(calls).toEqual([]);
    expect(Buffer.byteLength(res.raw)).toBeGreaterThan(16 * 1024 * 1024);
    expect(res.body.results[0]).toEqual({ command: blank, success: false, error: 'Invalid command' });
    expect(routes.read(res.body.jobId).statusCode).toBe(404);

    const small = await callExec(routes, { commands: ['summary'], cwd: '/repo' });
    expect(routes.read(small.body.jobId).raw).toBe(small.raw);
  });

  it('expires completed results on the idle timer without another request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const routes = registerExec(createSpawn());
      const { body } = await callExec(routes, { commands: ['summary'], cwd: '/repo' });

      vi.advanceTimersByTime(29 * 60_000);
      expect(routes.read(body.jobId).statusCode).toBe(200);
      vi.advanceTimersByTime(29 * 60_000);
      expect(routes.read(body.jobId).statusCode).toBe(200);
      vi.advanceTimersByTime(30 * 60_000);
      expect(routes.read(body.jobId).statusCode).toBe(404);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses an expired result when wall time advances before the timer fires', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      const routes = registerExec(createSpawn());
      const { body } = await callExec(routes, { commands: ['summary'], cwd: '/repo' });

      vi.setSystemTime(Date.now() + 31 * 60_000);

      expect(routes.read(body.jobId).statusCode).toBe(404);
    } finally {
      vi.useRealTimers();
    }
  });

  it('evicts the least recently used completed result at the entry limit', async () => {
    const routes = registerExec(createSpawn());
    const request = { commands: ['summary'], cwd: '/repo' };
    const first = await callExec(routes, request);
    const second = await callExec(routes, request);
    for (let i = 2; i < 64; i += 1) await callExec(routes, request);
    expect(routes.read(first.body.jobId).statusCode).toBe(200);

    const latest = await callExec(routes, request);

    expect(routes.read(second.body.jobId).statusCode).toBe(404);
    expect(routes.read(first.body.jobId).statusCode).toBe(200);
    expect(routes.read(latest.body.jobId).raw).toBe(latest.raw);
  });

  it('accounts for encoded result bytes before retaining a completed job', async () => {
    const { spawn } = createSpawn({ chunksByCommand: { report: [['stdout', Buffer.alloc(1_048_576)]] } });
    const routes = registerExec({ spawn });
    const request = { commands: ['report'], cwd: '/repo' };
    const first = await callExec(routes, request);
    const second = await callExec(routes, request);
    const third = await callExec(routes, request);

    expect(Buffer.byteLength(third.body.results[0].stdout)).toBe(1_048_576);
    expect(third.body.results[0].outputTruncated).toBeUndefined();
    expect(routes.read(first.body.jobId).statusCode).toBe(404);
    expect(routes.read(second.body.jobId).statusCode).toBe(200);
    expect(routes.read(third.body.jobId).statusCode).toBe(200);
  });
});

describe('fs exec command timeout', () => {
  beforeEach(() => {
    process.env.OHPICHAMBER_FS_EXEC_TIMEOUT_MS = '20';
  });

  afterEach(() => {
    delete process.env.OHPICHAMBER_FS_EXEC_TIMEOUT_MS;
  });

  it('kills the POSIX process group of a timed-out command', () => {
    const kill = vi.fn();
    const child = { pid: 4242, kill: vi.fn() };

    killProcessTree(child, { spawnProcess: vi.fn(), platform: 'linux', kill, forceTaskkill: true, fallbackOnTaskkillExit: true });

    expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL');
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('kills the Windows process tree with taskkill from System32', () => {
    const taskkill = new EventEmitter();
    const spawnProcess = vi.fn(() => taskkill);
    const child = { pid: 4242, kill: vi.fn() };

    killProcessTree(child, { spawnProcess: spawnProcess, platform: 'win32', systemRoot: 'C:\\Windows', forceTaskkill: true, fallbackOnTaskkillExit: true });

    expect(spawnProcess).toHaveBeenCalledWith('C:\\Windows\\System32\\taskkill.exe', ['/T', '/F', '/PID', '4242'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    taskkill.emit('exit', 0);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('falls back to killing the shell when taskkill fails or cannot start', () => {
    for (const outcome of [['exit', 128], ['exit', null], ['error', new Error('ENOENT')]]) {
      const taskkill = new EventEmitter();
      const child = { pid: 4242, kill: vi.fn() };

      killProcessTree(child, { spawnProcess: vi.fn(() => taskkill), platform: 'win32', systemRoot: 'C:\\Windows', forceTaskkill: true, fallbackOnTaskkillExit: true });
      expect(child.kill).not.toHaveBeenCalled();
      taskkill.emit(...outcome);

      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    }
  });

  it('kills only the shell when the command has no usable pid', () => {
    const kill = vi.fn();
    const spawnProcess = vi.fn();

    for (const pid of [undefined, 0, 1]) {
      const child = { pid, kill: vi.fn() };
      killProcessTree(child, { spawnProcess: spawnProcess, platform: 'linux', kill, forceTaskkill: true, fallbackOnTaskkillExit: true });
      expect(child.kill).toHaveBeenCalled();
    }

    expect(kill).not.toHaveBeenCalled();
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it('answers with a timeout result when the killed command leaves a child holding its output pipe', async () => {
    const childKill = vi.fn();
    const spawn = vi.fn(() => {
      const child = new EventEmitter();
      child.stdout = Object.assign(new EventEmitter(), { destroy: () => { } });
      child.stderr = Object.assign(new EventEmitter(), { destroy: () => { } });
      child.kill = childKill;
      return child;
    });
    const handler = registerExec({ spawn });

    const res = await callExec(handler, { commands: ['sleep 600'], cwd: '/repo' });

    expect(spawn.mock.calls[0][1].at(-1)).toBe('sleep 600');
    expect(spawn.mock.calls[0][2].detached).toBe(process.platform !== 'win32');
    expect(childKill).toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.results[0]).toMatchObject({
      command: 'sleep 600',
      success: false,
      error: 'Command timed out after 20ms',
    });
  }, 500);

  it('keeps the output captured before the timeout within the job limit', async () => {
    const spawn = vi.fn(() => {
      const child = new EventEmitter();
      child.stdout = Object.assign(new EventEmitter(), { destroy: () => { } });
      child.stderr = Object.assign(new EventEmitter(), { destroy: () => { } });
      child.kill = () => { };
      queueMicrotask(() => {
        child.stdout.emit('data', Buffer.from('partial '));
        child.stderr.emit('data', Buffer.alloc(1_048_576, 'x'));
      });
      return child;
    });
    const routes = registerExec({ spawn });

    const res = await callExec(routes, { commands: ['build'], cwd: '/repo' });

    expect(res.body.results[0]).toMatchObject({
      command: 'build',
      success: false,
      stdout: 'partial',
      outputTruncated: true,
      error: 'Command timed out after 20ms',
    });
    expect(res.body.results[0].exitCode).toBeUndefined();
    expect(Buffer.byteLength(res.body.results[0].stderr)).toBe(1_048_576 - 'partial '.length);
    expect(routes.read(res.body.jobId).raw).toBe(res.raw);
  }, 500);

  it.skipIf(process.platform === 'win32')('answers promptly and stops the children of a real timed-out command', async () => {
    let output = '';
    const startedAt = performance.now();
    const result = runCommandInDirectory({
      shell: '/bin/sh',
      shellFlag: '-c',
      command: 'sleep 30 & echo $!; wait',
      resolvedCwd: process.cwd(),
      maxOutputBytes: 1024,
      spawn: (...args) => {
        const child = nodeSpawn(...args);
        child.stdout.on('data', (chunk) => { output += chunk; });
        return child;
      },
      execEnv: process.env,
      commandTimeoutMs: 300,
    });

    await expect(result).resolves.toMatchObject({ success: false, error: 'Command timed out after 300ms' });
    expect(performance.now() - startedAt).toBeLessThan(5_000);
    const grandchild = Number(output.trim());
    expect(grandchild).toBeGreaterThan(1);
    await vi.waitFor(() => expect(() => process.kill(grandchild, 0)).toThrow());
  });

  it('waits for a slow failing taskkill and then kills the shell', async () => {
    const taskkill = new EventEmitter();
    const child = { pid: 4242, kill: vi.fn() };
    let settled = false;
    vi.useFakeTimers();

    try {
      const done = killProcessTree(child, { spawnProcess: vi.fn(() => taskkill), platform: 'win32', systemRoot: 'C:\\Windows', forceTaskkill: true, fallbackOnTaskkillExit: true })
        .then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(10);
      expect(settled).toBe(false);
      taskkill.emit('exit', 1);
      await done;
    } finally {
      vi.useRealTimers();
    }

    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('stops a running command on shutdown, forgets one that finished and starts no later one', async () => {
    process.env.OHPICHAMBER_FS_EXEC_TIMEOUT_MS = '60000';
    vi.resetModules();
    const { registerFsRoutes: register } = await import('./routes.js');
    const { stopActiveCommands: stop } = await import('./exec-command.js');
    const children = [];
    const spawn = vi.fn((_shell, args) => {
      const child = new EventEmitter();
      child.stdout = Object.assign(new EventEmitter(), { destroy: () => { } });
      child.stderr = Object.assign(new EventEmitter(), { destroy: () => { } });
      child.kill = vi.fn(() => queueMicrotask(() => child.emit('close', null, 'SIGKILL')));
      children.push(child);
      if (args.at(-1) === 'done') queueMicrotask(() => child.emit('close', 0, null));
      return child;
    });
    const routes = registerExec({ spawn, register });

    await callExec(routes, { commands: ['done'], cwd: '/repo' });
    const running = callExec(routes, { commands: ['serve', 'next'], cwd: '/repo' });
    await vi.waitFor(() => expect(children).toHaveLength(2));
    expect(children[1].kill).not.toHaveBeenCalled();
    await stop();

    expect(children[0].kill).not.toHaveBeenCalled();
    expect(children[1].kill).toHaveBeenCalledWith('SIGKILL');
    const { results } = (await running).body;
    expect(results[0]).toMatchObject({ command: 'serve', success: false });
    expect(results[1]).toMatchObject({ command: 'next', success: false, error: 'Server is shutting down' });
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});

describe('fs exec input validation', () => {
  it('rejects background command execution', async () => {
    const { spawn } = createSpawn();
    const handler = registerExec({ spawn });

    const res = await callExec(handler, { commands: ['id'], cwd: '/repo', background: true });

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ detail: 'Background command execution is not allowed' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('rejects command execution outside the workspace', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    const { spawn } = createSpawn();
    const handler = registerExec({ spawn });

    const res = await callExec(handler, { commands: ['id'], cwd: '/' });

    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ detail: 'Path is outside of active workspace' });
    expect(spawn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('fs route input parsing', () => {
  it('answers a malformed exec body with a 400 problem carrying the zod issue path', async () => {
    const { spawn } = createSpawn();
    const handler = registerExec({ spawn });

    const res = createMockResponse();
    await handler.post({ body: { cwd: 42, commands: 'not-an-array' } }, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      type: 'urn:ohpichamber:problem:INVALID_REQUEST',
      code: 'INVALID_REQUEST',
      status: 400,
    });
    expect(res.body.details.path).toBe('commands');
    expect(res.body.detail).toEqual(expect.any(String));
    expect(spawn).not.toHaveBeenCalled();
  });

  it('answers a malformed write body with the zod issue path for the missing field', async () => {
    const handler = registerWrite({ readFile: vi.fn(async () => Buffer.from('x')) });

    const res = createMockResponse();
    await handler({ body: { content: 'text' } }, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(res.body.details.path).toBe('path');
  });

  it('answers an unexpected async route failure with a problem body and logs redacted text server-side only', async () => {
    const password = 'pw123-secret';
    const failure = Object.assign(new Error(`mkdir failed for https://user:${password}@example.com/repository`), { code: 'EIO' });
    const logError = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      const handler = registerMkdir({
        realpath: async (targetPath) => targetPath,
        mkdir: async () => { throw failure; },
      });

      const res = createMockResponse();
      await handler({ body: { path: '/repo/newdir' } }, res);

      expect(res.statusCode).toBe(500);
      expect(res.body).toMatchObject({
        type: 'urn:ohpichamber:problem:INTERNAL_ERROR',
        code: 'INTERNAL_ERROR',
        detail: 'Failed to create directory.',
      });
      expect(JSON.stringify(res.body)).not.toContain(password);
      expect(JSON.stringify(res.body)).not.toContain('example.com');
      expect(logError).toHaveBeenCalled();
      const logged = logError.mock.calls.map((call) => String(call[1])).join('\n');
      expect(logged).toContain('example.com');
      expect(logged).not.toContain(password);
    } finally {
      logError.mockRestore();
    }
  });
});

describe('fs exec never caches user commands', () => {
  it('re-runs an allowlisted git rev-parse on every request instead of serving a cached read', async () => {
    const command = 'git rev-parse --absolute-git-dir --git-common-dir';
    const { spawn, calls } = createSpawn({ stdoutByCommand: { [command]: '/repo/.git\n.git\n' } });
    const handler = registerExec({ spawn });

    const first = await callExec(handler, { commands: [command], cwd: '/repo' });
    const second = await callExec(handler, { commands: [command], cwd: '/repo' });

    expect(first.body.results[0].stdout).toBe('/repo/.git\n.git');
    expect(second.body.results[0].stdout).toBe('/repo/.git\n.git');
    expect(second.body.success).toBe(true);
    // Both requests spawn: a user command is never answered from the git-read cache.
    expect(calls.length).toBe(2);
  });

  it('returns the new HEAD when git rev-parse HEAD runs again after a commit in a real repository', async () => {
    const repo = await mkdtemp(path.join(tmpdir(), 'oc-exec-rev-parse-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: repo });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
      await nativeFs.writeFile(path.join(repo, 'file.txt'), 'one');
      execFileSync('git', ['add', 'file.txt'], { cwd: repo });
      execFileSync('git', ['commit', '-q', '-m', 'first'], { cwd: repo });

      const { spawn } = await import('node:child_process');
      const { app, getRoute } = createRouteRegistry();
      registerFsRoutes(app, {
        os: { homedir: () => '/home/user' },
        path,
        fsPromises: nativeFs,
        spawn,
        crypto: { randomUUID: (() => { let n = 0; return () => `job-${n++}`; })() },
        normalizeDirectoryPath: (p) => p,
        resolveProjectDirectory: async () => ({ directory: repo }),
        buildAugmentedPath: () => process.env.PATH || '/usr/bin',
        resolveGitBinaryForSpawn: () => 'git',
        ohpichamberUserConfigRoot: path.join(repo, '.config'),
      });
      const post = getRoute('POST', '/api/fs/exec');
      const run = async () => {
        const res = createMockResponse();
        await post({ body: { commands: ['git rev-parse HEAD'], cwd: repo } }, res);
        return parseExecResponse(res);
      };

      const first = await run();
      expect(first.body.results[0].success).toBe(true);
      const firstSha = first.body.results[0].stdout.trim();
      expect(firstSha).toMatch(/^[0-9a-f]{40}$/);

      await nativeFs.writeFile(path.join(repo, 'file.txt'), 'two');
      execFileSync('git', ['add', 'file.txt'], { cwd: repo });
      execFileSync('git', ['commit', '-q', '-m', 'second'], { cwd: repo });

      const second = await run();
      expect(second.body.results[0].success).toBe(true);
      const secondSha = second.body.results[0].stdout.trim();
      expect(secondSha).toMatch(/^[0-9a-f]{40}$/);
      expect(secondSha).not.toBe(firstSha);
      expect(secondSha).toBe(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim());
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});

describe('fs raw byte ranges', () => {
  const registerRawWithFile = (bytes) => {
    const open = openBytes(bytes);
    const readFile = vi.fn(async () => bytes);
    const handler = registerRaw({
      stat: async () => ({ isFile: () => true, size: bytes.length }),
      open,
      readFile,
    });
    return { handler, open, readFile };
  };

  it('answers a bytes span with 206, the span headers, and only those bytes', async () => {
    const { handler, open, readFile } = registerRawWithFile(Buffer.from('0123456789'));
    const response = createStreamingResponse();

    await handler({ query: { path: '/repo/clip.mp4' }, headers: { range: 'bytes=3-' } }, response.res);
    await response.finished;

    expect(response.statusCode).toBe(206);
    expect(response.res.getHeader('content-range')).toBe('bytes 3-9/10');
    expect(response.res.getHeader('content-length')).toBe('7');
    expect(response.res.getHeader('accept-ranges')).toBe('bytes');
    expect(response.body).toBe('3456789');
    expect(open).toHaveBeenCalledWith('/repo/clip.mp4', 'r');
    expect(readFile).not.toHaveBeenCalled();
  });

  it('streams the whole file, advertising ranges, when no span is asked for', async () => {
    const { handler, open, readFile } = registerRawWithFile(Buffer.from('0123456789'));
    const response = createStreamingResponse();

    await handler({ query: { path: '/repo/clip.mp4' }, headers: {} }, response.res);
    await response.finished;

    expect(response.statusCode).toBe(200);
    expect(response.res.getHeader('accept-ranges')).toBe('bytes');
    expect(response.res.getHeader('content-length')).toBe('10');
    expect(response.res.getHeader('content-range')).toBeUndefined();
    expect(response.body).toBe('0123456789');
    expect(open).toHaveBeenCalledWith('/repo/clip.mp4', 'r');
    expect(readFile).not.toHaveBeenCalled();
  });

  it('answers an empty file without opening it', async () => {
    const { handler, open } = registerRawWithFile(Buffer.alloc(0));
    const response = createStreamingResponse();

    await handler({ query: { path: '/repo/empty.txt' }, headers: {} }, response.res);
    await response.finished;

    expect(response.statusCode).toBe(200);
    expect(response.res.getHeader('content-length')).toBe('0');
    expect(response.body).toBe('');
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['complete', 'disconnect', 'disconnect while opening'])('closes the real file handle on %s', async (scenario) => {
    const root = await mkdtemp(path.join(tmpdir(), 'oc-raw-stream-'));
    const file = path.join(root, 'clip.mp4');
    await nativeFs.writeFile(file, Buffer.alloc(256 * 1024));
    let handle;
    let stream;
    let closed;
    let bytesWritten = 0;
    const res = new Writable({
      write(chunk, _encoding, callback) {
        bytesWritten += chunk.length;
        if (scenario === 'disconnect') {
          // Leave a pending write, as with a slow client that then goes away.
          res.destroy();
        } else {
          callback();
        }
      },
    });
    Object.assign(res, {
      status() { return res; },
      type() { return res; },
      setHeader() { },
    });
    const handler = registerRaw({
      realpath: async () => file,
      stat: async () => nativeFs.stat(file),
      open: async () => {
        handle = await nativeFs.open(file, 'r');
        const createReadStream = handle.createReadStream.bind(handle);
        vi.spyOn(handle, 'createReadStream').mockImplementation((options) => {
          stream = createReadStream(options);
          closed = once(stream, 'close');
          return stream;
        });
        if (scenario === 'disconnect while opening') res.destroy();
        return handle;
      },
    });

    try {
      await handler({ query: { path: '/repo/clip.mp4' }, headers: { range: 'bytes=0-' } }, res);
      await closed;
      expect(handle.fd).toBe(-1);
      expect(res.listenerCount('close')).toBe(0);
      if (scenario === 'complete') expect(bytesWritten).toBe(256 * 1024);
      if (scenario === 'disconnect') expect(bytesWritten).toBeGreaterThan(0);
      if (scenario === 'disconnect while opening') expect(bytesWritten).toBe(0);
    } finally {
      // Also clean up the descriptor when running against the broken version.
      stream?.destroy();
      if (handle) await handle.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 2000);

  it('closes the file handle when stream creation throws', async () => {
    const close = vi.fn(async () => { });
    const handler = registerRaw({
      stat: async () => ({ isFile: () => true, size: 10 }),
      open: async () => ({
        createReadStream: () => { throw new Error('stream setup failed'); },
        close,
      }),
    });
    const res = createMockResponse();
    const log = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      await handler({ query: { path: '/repo/clip.mp4' }, headers: { range: 'bytes=0-' } }, res);
      expect(close).toHaveBeenCalledOnce();
      expect(res.statusCode).toBe(500);
    } finally {
      log.mockRestore();
    }
  });

  it('rejects a span past the end with 416 and the file size', async () => {
    const { handler, open } = registerRawWithFile(Buffer.from('0123456789'));
    const res = createMockResponse();
    res.end = vi.fn(() => res);

    await handler({ query: { path: '/repo/clip.mp4' }, headers: { range: 'bytes=10-' } }, res);

    expect(res.statusCode).toBe(416);
    expect(res.getHeader('content-range')).toBe('bytes */10');
    expect(res.end).toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});

describe('fs raw download Content-Disposition', () => {
  it('uses RFC 5987 filename*= encoding for non-ASCII filenames on download', async () => {
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => targetPath),
      stat: vi.fn(async () => ({ isFile: () => true, size: 7 })),
      open: openBytes(Buffer.from('content')),
    };
    const handler = registerRaw(fsPromises);

    const res = await callRaw(handler, {
      path: '/repo/文件.txt',
      download: 'true',
    });

    expect(res.statusCode).toBe(200);
    const cd = res.res.getHeader('content-disposition');
    expect(cd).toContain("filename*=UTF-8''");
    expect(cd).toContain(encodeURIComponent('文件.txt'));
    // ASCII fallback strips non-ASCII chars, leaving extension
    expect(cd).toContain('filename=".txt"');
  });

  it('uses plain filename for ASCII-only filenames on download', async () => {
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => targetPath),
      stat: vi.fn(async () => ({ isFile: () => true, size: 7 })),
      open: openBytes(Buffer.from('content')),
    };
    const handler = registerRaw(fsPromises);

    const res = await callRaw(handler, { path: '/repo/readme.txt', download: 'true' });

    expect(res.statusCode).toBe(200);
    const cd = res.res.getHeader('content-disposition');
    expect(cd).toContain('filename="readme.txt"');
    expect(cd).toContain("filename*=UTF-8''readme.txt");
  });
});

describe('fs list symlink path space (issue 2627)', () => {
  const registerList = (fsPromises) => {
    const { app, getRoute } = createRouteRegistry();
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' },
      path: path.posix,
      fsPromises: {
        realpath: async (targetPath) => targetPath,
        ...fsPromises,
      },
      spawn: vi.fn(),
      crypto: { randomUUID: () => 'job-0' },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: '/workspace' }),
      buildAugmentedPath: () => '/usr/bin',
      resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: '/home/user/.config',
    });
    return getRoute('GET', '/api/fs/list');
  };

  const callList = async (handler, query) => {
    const res = createMockResponse();
    await handler({ query }, res);
    return res;
  };

  it.each(['/real/pkg', '/workspace/pkg'])('keeps requested entry paths when the directory resolves to %s', async (realDirectory) => {
    const dirents = [
      {
        name: 'src',
        isDirectory: () => true,
        isSymbolicLink: () => false,
        isFile: () => false,
      },
      {
        name: 'README.md',
        isDirectory: () => false,
        isSymbolicLink: () => false,
        isFile: () => true,
      },
    ];
    const fsPromises = {
      realpath: vi.fn(async (targetPath) => (
        targetPath === '/workspace/pkg' ? realDirectory : targetPath
      )),
      stat: vi.fn(async () => ({ isDirectory: () => true })),
      readdir: vi.fn(async () => dirents),
    };
    const handler = registerList(fsPromises);

    const res = await callList(handler, { path: '/workspace/pkg' });

    expect(res.statusCode).toBe(200);
    expect(res.body.path).toBe('/workspace/pkg');
    expect(res.body.entries).toEqual([
      {
        name: 'src',
        path: '/workspace/pkg/src',
        isDirectory: true,
        isFile: false,
        isSymbolicLink: false,
      },
      {
        name: 'README.md',
        path: '/workspace/pkg/README.md',
        isDirectory: false,
        isFile: true,
        isSymbolicLink: false,
      },
    ]);
    expect(fsPromises.readdir).toHaveBeenCalledWith(realDirectory, { withFileTypes: true });
  });

  for (const code of ['EACCES', 'EPERM']) {
    it(`maps ${code} to the os-permission contract`, async () => {
      const error = Object.assign(new Error('denied'), { code });
      const handler = registerList({
        stat: vi.fn(async () => ({ isDirectory: () => true })),
        readdir: vi.fn(async () => { throw error; }),
      });

      const res = await callList(handler, { path: '/workspace/protected' });

      expect(res.statusCode).toBe(403);
      expect(res.body).toMatchObject({ code: 'FORBIDDEN', detail: 'Access to directory denied', details: { reason: 'os-permission' } });
    });
  }
});

describe('fs git-dirs', () => {
  const createDirent = (name, type) => ({
    name,
    isDirectory: () => type === 'dir',
    isFile: () => type === 'file',
    isSymbolicLink: () => type === 'symlink',
  });

  // tree maps directory path -> [[name, type], ...]
  const registerGitDirs = (tree, { stat, readdir: readdirOverride, realpath } = {}) => {
    const { app, getRoute } = createRouteRegistry();
    const readdir = readdirOverride ?? vi.fn(async (dirPath) => (tree[dirPath] ?? []).map(([name, type]) => createDirent(name, type)));
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' },
      path: path.posix,
      fsPromises: {
        realpath: realpath ?? (async (targetPath) => targetPath),
        stat: stat ?? vi.fn(async (targetPath) => ({ isDirectory: () => Boolean(tree[targetPath]), isFile: () => false })),
        readdir,
      },
      spawn: vi.fn(),
      crypto: { randomUUID: () => 'job-0' },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: '/workspace' }),
      buildAugmentedPath: () => '/usr/bin',
      resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: '/home/user/.config',
    });
    return { handler: getRoute('GET', '/api/fs/git-dirs'), readdir };
  };

  const callGitDirs = async (handler, query) => {
    const res = createMockResponse();
    await handler({ query: query ?? {} }, res);
    return res;
  };

  it('lists a nested project when the root itself is a repository', async () => {
    const { handler, readdir } = registerGitDirs({
      '/workspace': [['.git', 'dir'], ['proj-a', 'dir']],
      '/workspace/proj-a': [['.git', 'dir']],
    });

    const res = await callGitDirs(handler, { path: '/workspace' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ path: '/workspace', complete: true, repositories: [{ path: '/workspace/proj-a', name: 'proj-a' }] });
    expect(readdir).toHaveBeenCalledTimes(2);
  });

  it('finds nested repositories with a .git directory', async () => {
    const { handler } = registerGitDirs({
      '/workspace': [['proj-a', 'dir'], ['proj-b', 'dir']],
      '/workspace/proj-a': [['.git', 'dir'], ['src', 'dir']],
      '/workspace/proj-a/src': [['index.ts', 'file']],
      '/workspace/proj-b': [['.git', 'dir']],
    });

    const res = await callGitDirs(handler, { path: '/workspace' });

    expect(res.statusCode).toBe(200);
    expect(res.body.repositories).toEqual([
      { path: '/workspace/proj-a', name: 'proj-a' },
      { path: '/workspace/proj-b', name: 'proj-b' },
    ]);
  });

  it('treats a .git file (linked worktree) as a repository boundary', async () => {
    const { handler } = registerGitDirs({
      '/workspace': [['worktree', 'dir']],
      '/workspace/worktree': [['.git', 'file']],
    });

    const res = await callGitDirs(handler, { path: '/workspace' });

    expect(res.statusCode).toBe(200);
    expect(res.body.repositories).toEqual([{ path: '/workspace/worktree', name: 'worktree' }]);
  });

  it('includes repositories below another repository', async () => {
    const { handler, readdir } = registerGitDirs({
      '/workspace': [['outer', 'dir']],
      '/workspace/outer': [['.git', 'dir'], ['inner', 'dir']],
      '/workspace/outer/inner': [['.git', 'dir']],
    });

    const res = await callGitDirs(handler, { path: '/workspace' });

    expect(res.statusCode).toBe(200);
    expect(res.body.repositories).toEqual([{ path: '/workspace/outer', name: 'outer' }, { path: '/workspace/outer/inner', name: 'inner' }]);
    expect(readdir).toHaveBeenCalledWith('/workspace/outer/inner', { withFileTypes: true });
  });

  it('skips junk directories', async () => {
    const { handler, readdir } = registerGitDirs({
      '/workspace': [['node_modules', 'dir'], ['dist', 'dir'], ['real', 'dir']],
      '/workspace/node_modules': [['dep', 'dir']],
      '/workspace/node_modules/dep': [['.git', 'dir']],
      '/workspace/dist': [['.git', 'dir']],
      '/workspace/real': [['.git', 'dir']],
    });

    const res = await callGitDirs(handler, { path: '/workspace' });

    expect(res.statusCode).toBe(200);
    expect(res.body.repositories).toEqual([{ path: '/workspace/real', name: 'real' }]);
    expect(readdir).not.toHaveBeenCalledWith('/workspace/node_modules', { withFileTypes: true });
  });

  it('follows symlinked directories and reports repositories under the link path', async () => {
    // /workspace groups repositories kept elsewhere through links.
    const links = { '/workspace/api': '/src/api', '/workspace/web': '/src/web' };
    const { handler } = registerGitDirs({
      '/workspace': [['api', 'symlink'], ['web', 'symlink'], ['notes.md', 'symlink']],
      '/workspace/api': [['.git', 'dir']],
      '/workspace/web': [['.git', 'file']],
    }, {
      realpath: async (targetPath) => links[targetPath] ?? targetPath,
    });

    const res = await callGitDirs(handler, { path: '/workspace' });

    expect(res.statusCode).toBe(200);
    expect(res.body.repositories).toEqual([
      { path: '/workspace/api', name: 'api' },
      { path: '/workspace/web', name: 'web' },
    ]);
  });

  it('walks each real directory once, so a link loop or a second link to a repository does not repeat it', async () => {
    const links = { '/workspace/loop': '/workspace', '/workspace/again': '/workspace/real' };
    const { handler, readdir } = registerGitDirs({
      '/workspace': [['again', 'symlink'], ['loop', 'symlink'], ['real', 'dir']],
      '/workspace/real': [['.git', 'dir']],
      '/workspace/again': [['.git', 'dir']],
      '/workspace/loop': [['again', 'symlink'], ['loop', 'symlink'], ['real', 'dir']],
    }, {
      realpath: async (targetPath) => links[targetPath] ?? targetPath,
    });

    const res = await callGitDirs(handler, { path: '/workspace' });

    expect(res.statusCode).toBe(200);
    expect(res.body.repositories).toEqual([{ path: '/workspace/again', name: 'again' }]);
    expect(readdir).toHaveBeenCalledTimes(2);
  });

  it('returns repositories in deterministic order', async () => {
    const { handler } = registerGitDirs({
      '/workspace': [['zebra', 'dir'], ['alpha', 'dir']],
      '/workspace/zebra': [['.git', 'dir']],
      '/workspace/alpha': [['.git', 'dir']],
    });

    const res = await callGitDirs(handler, { path: '/workspace' });

    expect(res.body.repositories.map((repo) => repo.name)).toEqual(['alpha', 'zebra']);
  });

  it('never descends through an outside link inside a repository or accepts it as the scan root', async () => {
    const { handler, readdir } = registerGitDirs({
      '/workspace': [['.git', 'dir'], ['alias', 'symlink']],
      '/workspace/alias': [['.git', 'dir']],
    }, { realpath: async (dir) => dir === '/workspace/alias' ? '/outside' : dir });
    expect((await callGitDirs(handler, { path: '/workspace' })).body.repositories).toEqual([]);
    expect((await callGitDirs(handler, { path: '/workspace/alias' })).statusCode).toBe(400);
    expect(readdir).toHaveBeenCalledTimes(1);
  });

  it('marks a bounded scan as incomplete without losing repositories already found', async () => {
    const { handler, readdir } = registerGitDirs({
      '/workspace': [['a', 'dir'], ...Array.from({ length: 108 }, (_, i) => [`other${i}`, 'dir'])],
      '/workspace/a': [['.git', 'dir']],
    });
    const result = await callGitDirs(handler, { path: '/workspace' });
    expect(result.body.complete).toBe(false);
    expect(result.body.repositories).toEqual([{ path: '/workspace/a', name: 'a' }]);
    expect(readdir).toHaveBeenCalledTimes(100);
  });

  it('excludes sibling worktrees of the project, not nested checkouts or a different repository’s worktree', async () => {
    const scratch = await mkdtemp(path.join(tmpdir(), 'git-directory-test-'));
    const project = path.join(scratch, 'project');
    const other = path.join(scratch, 'other');
    const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: dir, stdio: 'pipe' });
    try {
      for (const dir of [project, other]) {
        await mkdir(dir);
        git(dir, 'init', '-q');
        git(dir, 'commit', '--allow-empty', '-qm', 'base');
      }
      const root = path.join(scratch, 'linked');
      git(project, 'worktree', 'add', '-q', root);
      git(project, 'worktree', 'add', '-q', path.join(root, 'ignored'));
      git(other, 'worktree', 'add', '-q', path.join(root, 'external'));
      git(root, 'init', '-q', 'nested');
      git(root, 'init', '-q', 'ignored/subtree');
      git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', other, 'vendor/lib');
      const { app, getRoute } = createRouteRegistry();
      registerFsRoutes(app, {
        os: { homedir: () => scratch }, path, fsPromises: nativeFs,
        spawn: vi.fn(), crypto: { randomUUID: () => 'unused' },
        normalizeDirectoryPath: (value) => value,
        resolveProjectDirectory: async () => ({ directory: root }),
        buildAugmentedPath: () => '', resolveGitBinaryForSpawn: () => 'git',
        ohpichamberUserConfigRoot: scratch,
      });
      const result = await callGitDirs(getRoute('GET', '/api/fs/git-dirs'), { path: root });
      expect(result.body.complete).toBe(true);
      expect(result.body.repositories.map((repo) => path.relative(root, repo.path))).toEqual(['external', 'nested', path.join('vendor', 'lib')]);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('returns 400 when path is missing', async () => {
    const { handler } = registerGitDirs({});

    const res = await callGitDirs(handler, {});

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(res.body.details.path).toBe('path');
  });

  it('returns 400 when the path is not a directory', async () => {
    const { handler } = registerGitDirs({
      '/workspace': [['file.txt', 'file']],
    }, {
      stat: vi.fn(async (targetPath) => ({ isDirectory: () => targetPath !== '/workspace/file.txt' })),
    });

    const res = await callGitDirs(handler, { path: '/workspace/file.txt' });

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST', detail: 'Specified path is not a directory', details: { reason: 'not-directory' } });
  });

  it('returns 404 when the directory does not exist', async () => {
    const error = Object.assign(new Error('missing'), { code: 'ENOENT' });
    const { handler } = registerGitDirs({}, {
      stat: vi.fn(async () => { throw error; }),
    });

    const res = await callGitDirs(handler, { path: '/workspace/missing' });

    expect(res.statusCode).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND', detail: 'Directory not found', details: { reason: 'not-found' } });
  });

  for (const code of ['EACCES', 'EPERM']) {
    it(`maps root ${code} to the os-permission contract`, async () => {
      const error = Object.assign(new Error('denied'), { code });
      const { handler } = registerGitDirs({}, {
        stat: vi.fn(async () => ({ isDirectory: () => true })),
        readdir: vi.fn(async () => { throw error; }),
      });

      const res = await callGitDirs(handler, { path: '/workspace' });

      expect(res.statusCode).toBe(403);
      expect(res.body).toMatchObject({ code: 'FORBIDDEN', detail: 'Access to directory denied', details: { reason: 'os-permission' } });
    });
  }

  it('skips unreadable subtrees without failing the scan', async () => {
    const tree = {
      '/workspace': [['blocked', 'dir'], ['open', 'dir']],
      '/workspace/open': [['.git', 'dir']],
    };
    const blockedError = Object.assign(new Error('denied'), { code: 'EACCES' });
    const { handler } = registerGitDirs(tree, {
      readdir: vi.fn(async (dirPath) => {
        if (dirPath === '/workspace/blocked') {
          throw blockedError;
        }
        return (tree[dirPath] ?? []).map(([name, type]) => createDirent(name, type));
      }),
    });

    const res = await callGitDirs(handler, { path: '/workspace' });

    expect(res.statusCode).toBe(200);
    expect(res.body.complete).toBe(false);
    expect(res.body.repositories).toEqual([{ path: '/workspace/open', name: 'open' }]);
  });
});

describe('fs stat directory scope (issue 3019)', () => {
  // Wires the real project-directory runtime so the stat route resolves the
  // workspace exactly as the server does: explicit x-ohpichamber-directory header
  // first, then the settings.lastDirectory fallback. The renderer's file
  // reference probes must send the header because lastDirectory reflects the
  // directory the UI last browsed, not the session's directory.
  const registerStatWithProjectDirectoryRuntime = () => {
    const projectDirectoryRuntime = createProjectDirectoryRuntime({
      fsPromises: {
        stat: async (targetPath) => {
          if (targetPath === '/repo-a' || targetPath === '/repo-b') {
            return { isDirectory: () => true };
          }
          return { isDirectory: () => false, isFile: () => true, size: 12 };
        },
        realpath: async (targetPath) => targetPath,
      },
      path: { resolve: (p) => path.posix.resolve(p) },
      normalizeDirectoryPath: (p) => p,
      readSettingsFromDiskMigrated: async () => ({ lastDirectory: '/repo-a', projects: [] }),
      getReadSettingsFromDiskMigrated: undefined,
      sanitizeProjects: (input) => input,
    });

    const { app, getRoute } = createRouteRegistry();
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' },
      path: path.posix,
      fsPromises: {
        realpath: async (targetPath) => targetPath,
        stat: async (targetPath) => (
          targetPath === '/repo-b'
            ? { isDirectory: () => true, mtimeMs: 123 }
            : { isFile: () => true, size: 12, mtimeMs: 456 }
        ),
      },
      spawn: vi.fn(),
      crypto: { randomUUID: () => 'job-0' },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: projectDirectoryRuntime.resolveProjectDirectory,
      buildAugmentedPath: () => '/usr/bin',
      resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: '/home/user/.config',
    });
    return getRoute('GET', '/api/fs/stat');
  };

  const callStat = async (handler, { headers = {}, query }) => {
    const res = createMockResponse();
    const req = {
      query,
      get: (name) => headers[name.toLowerCase()] ?? undefined,
    };
    await handler(req, res);
    return res;
  };

  it('rejects a stat for a file under the session directory when only lastDirectory resolves the workspace', async () => {
    const handler = registerStatWithProjectDirectoryRuntime();

    const res = await callStat(handler, { query: { path: '/repo-b/src/index.ts', optional: 'true' } });

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST', detail: 'Path is outside of active workspace' });
  });

  it('accepts the same stat when the session directory rides the x-ohpichamber-directory header', async () => {
    const handler = registerStatWithProjectDirectoryRuntime();

    const res = await callStat(handler, {
      headers: { 'x-ohpichamber-directory': '/repo-b' },
      query: { path: '/repo-b/src/index.ts', optional: 'true' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.isFile).toBe(true);
  });

});

describe('fs stat directory error handling', () => {
  it('loads in Node without workspace node_modules, as packaged desktop does', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'ohpichamber-fs-import-'));
    try {
      await mkdir(path.join(directory, 'fs'));
      await mkdir(path.join(directory, 'git'));
      await mkdir(path.join(directory, 'shared'));
      await mkdir(path.join(directory, 'directory-reachability'));
      const helpers = [
        'routes', 'route-context', 'route-support', 'directory-routes', 'search-routes', 'read-routes',
        'text-write', 'text-encoding', 'mutation-routes', 'system-routes',
        'canonical-path', 'workspace-target', 'byte-range', 'preview-bridge', 'workspace-file-names',
        'content-search', 'search', 'windows-shell-open', 'exec-jobs', 'exec-output', 'exec-command',
      ];
      const require = createRequire(import.meta.url);
      const compiler = path.join(path.dirname(require.resolve('typescript/package.json')), 'bin/tsc');
      execFileSync(process.execPath, [
        compiler, '--ignoreConfig', '--noCheck', '--noResolve', '--target', 'ES2022', '--module', 'ESNext',
        '--rootDir', fileURLToPath(new URL('../', import.meta.url)),
        '--outDir', directory,
        ...helpers.map((name) => fileURLToPath(new URL(`./${name}.ts`, import.meta.url))),
        fileURLToPath(new URL('../git/redaction.ts', import.meta.url)),
        fileURLToPath(new URL('../git/git-launch.ts', import.meta.url)),
        fileURLToPath(new URL('../shared/error-fields.ts', import.meta.url)),
        fileURLToPath(new URL('../shared/object-guards.ts', import.meta.url)),
        fileURLToPath(new URL('../shared/kill-process-tree.ts', import.meta.url)),
        fileURLToPath(new URL('../shared/http-problem.ts', import.meta.url)),
        fileURLToPath(new URL('../path-realpath-cache.ts', import.meta.url)),
        ...['index', 'probe-process', 'while-reachable'].map((name) => fileURLToPath(new URL(`../directory-reachability/${name}.ts`, import.meta.url))),
      ], { cwd: directory, stdio: 'pipe' });
      await copyFile(new URL('../shared/guards.ts', import.meta.url), path.join(directory, 'shared/guards.js'));
      const rootNodeModules = fileURLToPath(new URL('../../../../../node_modules', import.meta.url));
      await mkdir(path.join(directory, 'node_modules', '@ohpichamber'), { recursive: true });
      await symlink(path.join(rootNodeModules, 'zod'), path.join(directory, 'node_modules', 'zod'), 'junction');
      await symlink(fileURLToPath(new URL('../../../../../packages/agent-contract', import.meta.url)), path.join(directory, 'node_modules', '@ohpichamber', 'agent-contract'), 'junction');
      expect(() => execFileSync('node', [
        '--input-type=module',
        '--eval',
        'await import(process.argv[1])',
        pathToFileURL(path.join(directory, 'fs/routes.js')).href,
      ], { cwd: directory, stdio: 'pipe' })).not.toThrow();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('returns directory-missing reasons and permission errors for directory stat', async () => {
    const { app, getRoute } = createRouteRegistry();
    const enoent = Object.assign(new Error('missing'), { code: 'ENOENT' });
    const enotdir = Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
    const eacces = Object.assign(new Error('denied'), { code: 'EACCES' });
    const stat = vi.fn(async (targetPath) => {
      if (targetPath === '/repo-b') throw enoent;
      if (targetPath === '/repo-b/file.txt/child') throw enotdir;
      if (targetPath === '/repo-b/protected') throw eacces;
      if (targetPath === '/repo-b/file.txt') return { isDirectory: () => false };
      if (targetPath === '/repo-b/failure') throw new Error('unavailable');
      return { isDirectory: () => true, mtimeMs: 1 };
    });
    const readdir = vi.fn(async () => []);
    const callStat = async (handler, { headers = {}, query }) => {
      const res = createMockResponse();
      const req = {
        url: `/api/fs/directory-stat?${new URLSearchParams(query)}`,
        query,
        get: (name) => headers[name.toLowerCase()] ?? undefined,
      };
      await handler(req, res);
      return res;
    };
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' },
      path: path.posix,
      fsPromises: {
        realpath: async (targetPath) => targetPath,
        stat,
        readdir,
      },
      spawn: vi.fn(),
      crypto: { randomUUID: () => 'job-0' },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: '/repo' }),
      buildAugmentedPath: () => '/usr/bin',
      resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: '/home/user/.config',
    });
    const handler = getRoute('GET', '/api/fs/directory-stat');

    const available = await callStat(handler, { query: { path: '/other-project' } });
    expect(available.statusCode).toBe(200);
    expect(available.body).toEqual({ isDirectory: true });
    expect(available.getHeader('Cache-Control')).toBe('no-store');
    expect(stat).toHaveBeenCalledTimes(1);

    const invalid = await callStat(handler, { query: { path: ' ' } });
    expect(invalid.statusCode).toBe(400);
    expect(stat).toHaveBeenCalledTimes(1);

    for (const query of ['path=/repo&path=/other', 'path[]=/repo', '']) {
      const malformed = createMockResponse();
      await handler({ url: `/api/fs/directory-stat?${query}` }, malformed);
      expect(malformed.statusCode).toBe(400);
    }
    expect(stat).toHaveBeenCalledTimes(1);

    const missing = await callStat(handler, { headers: { 'x-ohpichamber-directory': '/repo-b' }, query: { path: '/repo-b', directory: 'true' } });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).toMatchObject({ code: 'NOT_FOUND', detail: 'Directory not found', details: { reason: 'not-found' } });

    const notDir = await callStat(handler, { headers: { 'x-ohpichamber-directory': '/repo-b' }, query: { path: '/repo-b/file.txt/child', directory: 'true' } });
    expect(notDir.statusCode).toBe(400);
    expect(notDir.body).toMatchObject({ code: 'INVALID_REQUEST', detail: 'Specified path is not a directory', details: { reason: 'not-directory' } });

    const denied = await callStat(handler, { headers: { 'x-ohpichamber-directory': '/repo-b' }, query: { path: '/repo-b/protected', directory: 'true' } });
    expect(denied.statusCode).toBe(403);
    expect(denied.body).toMatchObject({ code: 'FORBIDDEN', detail: 'Access to directory denied', details: { reason: 'os-permission' } });

    const file = await callStat(handler, { query: { path: '/repo-b/file.txt' } });
    expect(file.statusCode).toBe(400);
    expect(file.body.details.reason).toBe('not-directory');

    const failure = await callStat(handler, { query: { path: '/repo-b/failure' } });
    expect(failure.statusCode).toBe(500);
    expect(failure.body).toMatchObject({ code: 'INTERNAL_ERROR', detail: 'Failed to stat directory.' });
    expect(readdir).not.toHaveBeenCalled();
  });

  it('answers many directory stats in one request, isolating failures per path', async () => {
    const { app, getRoute } = createRouteRegistry();
    const enoent = Object.assign(new Error('missing'), { code: 'ENOENT' });
    const stat = vi.fn(async (targetPath) => {
      if (targetPath === '/gone') throw enoent;
      if (targetPath === '/file') return { isDirectory: () => false };
      return { isDirectory: () => true };
    });
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' },
      path: path.posix,
      fsPromises: {
        realpath: async (targetPath) => {
          if (targetPath === '/unresolvable') throw new Error('loop');
          return targetPath === '/link' ? '/repo' : targetPath;
        },
        stat,
        readdir: vi.fn(async () => []),
      },
      spawn: vi.fn(),
      crypto: { randomUUID: () => 'job-0' },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: '/repo' }),
      buildAugmentedPath: () => '/usr/bin',
      resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: '/home/user/.config',
    });
    const handler = getRoute('POST', '/api/fs/directory-stats');

    const response = createMockResponse();
    await handler({ body: { paths: ['/repo', '/link', '/unresolvable', '/gone', '/file'] } }, response);
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      results: [
        { path: '/repo', isDirectory: true, realPath: '/repo' },
        { path: '/link', isDirectory: true, realPath: '/repo' },
        { path: '/unresolvable', isDirectory: true },
        { path: '/gone', isDirectory: false, reason: 'not-found' },
        { path: '/file', isDirectory: false, reason: 'not-directory' },
      ]
    });

    const invalid = createMockResponse();
    await handler({ body: { paths: [] } }, invalid);
    expect(invalid.statusCode).toBe(400);

    const tooMany = createMockResponse();
    await handler({ body: { paths: Array.from({ length: 201 }, (_, index) => `/repo-${index}`) } }, tooMany);
    expect(tooMany.statusCode).toBe(400);
  });
});

describe('fs managed chats root', () => {
  const registerWithChatsRoot = ({ managedChatsRoot, fsPromises = {} } = {}) => {
    const { app, getRoute } = createRouteRegistry();
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' },
      path: path.posix,
      fsPromises: {
        realpath: async (targetPath) => targetPath,
        mkdir: async () => undefined,
        ...fsPromises,
      },
      spawn: vi.fn(),
      crypto: { randomUUID: () => 'job-0' },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: '/repo' }),
      buildAugmentedPath: () => '/usr/bin',
      resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: '/home/user/.config/ohpichamber',
      managedChatsRoot,
    });
    return {
      home: getRoute('GET', '/api/fs/home'),
      mkdir: getRoute('POST', '/api/fs/mkdir'),
    };
  };

  it('exposes the default chats root next to the home directory', async () => {
    const { home } = registerWithChatsRoot();

    const res = createMockResponse();
    await home(undefined, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.home).toBe('/home/user');
    expect(res.body.chatsRoot).toBe('/home/user/.config/ohpichamber/chats');
  });

  it('exposes a relocated chats root when OHPICHAMBER_CHATS_DIR is configured upstream', async () => {
    const { home } = registerWithChatsRoot({ managedChatsRoot: '/srv/ohpichamber-chats' });

    const res = createMockResponse();
    await home(undefined, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.chatsRoot).toBe('/srv/ohpichamber-chats');
  });

  it('fails home lookup on permission errors and retries the next request', async () => {
    const failure = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    let inaccessible = true;
    const { home } = registerWithChatsRoot({
      fsPromises: {
        realpath: async directory => { if (inaccessible) throw failure; return directory; },
      }
    });
    const failed = createMockResponse();
    await home(undefined, failed);
    expect(failed.statusCode).toBe(500);
    expect(failed.body).toMatchObject({ code: 'INTERNAL_ERROR', detail: 'Failed to resolve home directory.' });
    inaccessible = false;
    const recovered = createMockResponse();
    await home(undefined, recovered);
    expect(recovered.statusCode).toBe(200);
    expect(recovered.body.chatsRoot).toBe('/home/user/.config/ohpichamber/chats');
  });

  it('keeps an accessible relocated root available when legacy alias lookup fails', async () => {
    const { home } = registerWithChatsRoot({
      managedChatsRoot: '/srv/chat-alias',
      fsPromises: {
        realpath: async directory => {
          if (directory === '/srv/chat-alias') return '/storage/chats';
          throw Object.assign(new Error('legacy root is inaccessible'), { code: 'EACCES' });
        },
      },
    });
    const response = createMockResponse();
    await home(undefined, response);
    expect(response.statusCode).toBe(200);
    expect(response.body.canonicalChatsRoot).toBe('/storage/chats');
    expect(response.body.canonicalLegacyChatsRoot).toBeUndefined();
  });

  it('allows mkdir inside the relocated chats root outside the active workspace', async () => {
    const mkdirCalls = [];
    const { mkdir } = registerWithChatsRoot({
      managedChatsRoot: '/srv/ohpichamber-chats',
      fsPromises: {
        mkdir: async (targetPath) => {
          mkdirCalls.push(targetPath);
        },
      },
    });

    const res = createMockResponse();
    await mkdir({ body: { path: '/srv/ohpichamber-chats/2026-08-25/session-a' } }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mkdirCalls).toEqual(['/srv/ohpichamber-chats/2026-08-25/session-a']);
  });

  it('accepts a canonical relocated root even when the config root cannot be resolved', async () => {
    const { mkdir } = registerWithChatsRoot({
      managedChatsRoot: '/srv/chat-alias',
      fsPromises: {
        realpath: async directory => {
          if (directory === '/srv/chat-alias') return '/storage/chats';
          if (directory.startsWith('/storage/chats')) return directory;
          throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        },
      },
    });
    const response = createMockResponse();
    await mkdir({ body: { path: '/storage/chats/day/session-a' } }, response);
    expect(response.statusCode).toBe(200);
    expect(response.body.path).toBe('/storage/chats/day/session-a');
  });

  it('stops mkdir when the parent inside the chats root cannot be resolved', async () => {
    const mkdirCalls = [];
    const { mkdir } = registerWithChatsRoot({
      managedChatsRoot: '/srv/ohpichamber-chats',
      fsPromises: {
        realpath: async directory => {
          if (directory === '/srv/ohpichamber-chats/day/session-a') {
            throw Object.assign(new Error('not found'), { code: 'ENOENT' });
          }
          if (directory === '/srv/ohpichamber-chats/day') {
            throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
          }
          return directory;
        },
        mkdir: async (targetPath) => { mkdirCalls.push(targetPath); },
      },
    });
    const response = createMockResponse();
    await mkdir({ body: { path: '/srv/ohpichamber-chats/day/session-a' } }, response);
    expect(response.statusCode).toBe(403);
    expect(mkdirCalls).toEqual([]);
  });

  it('still rejects mkdir outside the workspace and all managed roots', async () => {
    const { mkdir } = registerWithChatsRoot({ managedChatsRoot: '/srv/ohpichamber-chats' });

    const res = createMockResponse();
    await mkdir({ body: { path: '/etc/passwd-holder' } }, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST', detail: 'Path is outside of active workspace' });
  });
});

describe('canonical managed roots with real filesystem aliases', () => {
  const setup = async (context, { relocated = false, caseAlias = false, noProject = false } = {}) => {
    const root = await nativeFs.mkdtemp(path.join(tmpdir(), 'oc-canonical-chats-'));
    context.onTestFinished(() => nativeFs.rm(root, { recursive: true, force: true }));
    const home = path.join(root, 'Home');
    await nativeFs.mkdir(home);
    const reportedHome = path.join(root, caseAlias ? 'home' : 'home-alias');
    if (!caseAlias) await nativeFs.symlink(home, reportedHome, 'junction');
    const config = path.join(reportedHome, '.config/ohpichamber');
    const rawChats = relocated ? path.join(reportedHome, 'scratch/chats') : path.join(config, 'chats');
    const canonicalHome = await nativeFs.realpath(home);
    if (caseAlias && await nativeFs.realpath(reportedHome).catch(() => null) !== canonicalHome) {
      context.skip('This volume distinguishes Home from home');
    }
    const canonicalChats = path.join(canonicalHome, relocated ? 'scratch/chats' : '.config/ohpichamber/chats');
    const { app, getRoute } = createRouteRegistry();
    registerFsRoutes(app, {
      os: { homedir: () => reportedHome }, path, fsPromises: nativeFs,
      normalizeDirectoryPath: value => value,
      resolveProjectDirectory: async () => noProject
        ? { directory: null, error: 'Directory parameter or active project is required' }
        : { directory: path.join(root, 'unrelated-project') },
      ohpichamberUserConfigRoot: config, managedChatsRoot: rawChats,
    });
    return { getRoute, canonicalHome, canonicalChats, rawChats, reportedHome };
  };

  for (const relocated of [false, true]) {
    it(`returns canonical paths before the ${relocated ? 'relocated' : 'default'} root exists and permits its lifecycle`, async context => {
      const { getRoute, canonicalHome, canonicalChats, rawChats, reportedHome } = await setup(context, { relocated });
      const home = createMockResponse();
      await getRoute('GET', '/api/fs/home')({}, home);
      expect(home.body).toEqual({
        home: reportedHome, chatsRoot: rawChats,
        canonicalChatsRoot: canonicalChats,
        canonicalLegacyChatsRoot: path.join(canonicalHome, '.config/ohpichamber/chats'),
      });
      await expect(nativeFs.stat(canonicalChats)).rejects.toMatchObject({ code: 'ENOENT' });

      const directory = path.join(home.body.canonicalChatsRoot, 'day/session-a');
      const created = createMockResponse();
      await getRoute('POST', '/api/fs/mkdir')({ body: { path: directory } }, created);
      expect(created.statusCode).toBe(200);
      expect(await nativeFs.realpath(directory)).toBe(directory);
      const deleted = createMockResponse();
      await getRoute('POST', '/api/fs/delete')({ body: { path: directory } }, deleted);
      expect(deleted.statusCode).toBe(200);
      await expect(nativeFs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });

      const legacy = createMockResponse();
      await getRoute('POST', '/api/fs/mkdir')({ body: { path: path.join(rawChats, 'legacy-session') } }, legacy);
      expect(legacy.statusCode).toBe(200);
      expect((await nativeFs.stat(path.join(canonicalChats, 'legacy-session'))).isDirectory()).toBe(true);
    });
  }

  it('creates and deletes managed chats without any configured project', async context => {
    const { getRoute, canonicalChats, rawChats, canonicalHome } = await setup(context, { relocated: true, noProject: true });
    for (const chatsRoot of [rawChats, canonicalChats]) {
      const directory = path.join(chatsRoot, 'day', 'session-first');
      const created = createMockResponse();
      await getRoute('POST', '/api/fs/mkdir')({ body: { path: directory } }, created);
      expect(created.statusCode).toBe(200);
      expect((await nativeFs.stat(directory)).isDirectory()).toBe(true);
      const deleted = createMockResponse();
      await getRoute('POST', '/api/fs/delete')({ body: { path: directory } }, deleted);
      expect(deleted.statusCode).toBe(200);
      await expect(nativeFs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    }

    const outside = path.join(canonicalHome, 'unmanaged', 'session-no');
    const denied = createMockResponse();
    await getRoute('POST', '/api/fs/mkdir')({ body: { path: outside } }, denied);
    expect(denied.statusCode).toBe(400);
    await expect(nativeFs.stat(outside)).rejects.toMatchObject({ code: 'ENOENT' });

    const escape = path.join(canonicalChats, 'escape');
    await nativeFs.symlink(canonicalHome, escape, 'junction');
    const escaped = createMockResponse();
    await getRoute('POST', '/api/fs/mkdir')({ body: { path: path.join(escape, 'escaped-session') } }, escaped);
    expect(escaped.statusCode).toBe(400);
    await expect(nativeFs.stat(path.join(canonicalHome, 'escaped-session'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reads and writes chat files without any configured project when the chats root is behind a symlink', async context => {
    const { getRoute, canonicalChats } = await setup(context, { relocated: true, noProject: true });
    const directory = path.join(canonicalChats, '2026-11-29', 'session-linked');
    await nativeFs.mkdir(directory, { recursive: true });
    const file = path.join(directory, 'notes.md');
    await nativeFs.writeFile(file, 'chat notes');

    const read = createMockResponse();
    await getRoute('GET', '/api/fs/read')({ query: { path: file } }, read);
    expect(read.statusCode).toBe(200);
    expect(read.body).toBe('chat notes');

    const write = createMockResponse();
    await getRoute('POST', '/api/fs/write')({ body: { path: file, content: 'updated notes' } }, write);
    expect(write.statusCode).toBe(200);
    expect(await nativeFs.readFile(file, 'utf8')).toBe('updated notes');

    const outsideFile = path.join(await nativeFs.realpath(path.join(canonicalChats, '..', '..')), 'outside.md');
    await nativeFs.writeFile(outsideFile, 'outside');
    const denied = createMockResponse();
    await getRoute('GET', '/api/fs/read')({ query: { path: outsideFile } }, denied);
    expect(denied.statusCode).toBe(400);
  });

  for (const enclosingRoot of ['project', 'config']) {
    it(`creates chats through an independently authorized alias nested under the ${enclosingRoot} root`, async context => {
      const root = await nativeFs.mkdtemp(path.join(tmpdir(), 'oc-overlapping-chat-roots-'));
      context.onTestFinished(() => nativeFs.rm(root, { recursive: true, force: true }));
      const project = path.join(root, 'project');
      const config = path.join(root, 'config');
      const relocatedChats = path.join(root, 'relocated-chats');
      const unmanaged = path.join(root, 'unmanaged');
      await Promise.all([project, config, relocatedChats, unmanaged].map(directory => nativeFs.mkdir(directory)));
      const chatsRoot = path.join(enclosingRoot === 'project' ? project : config, 'chats');
      await nativeFs.symlink(relocatedChats, chatsRoot, 'junction');
      const { app, getRoute } = createRouteRegistry();
      registerFsRoutes(app, {
        os: { homedir: () => root }, path, fsPromises: nativeFs,
        normalizeDirectoryPath: value => value,
        resolveProjectDirectory: async () => ({ directory: project }),
        ohpichamberUserConfigRoot: config, managedChatsRoot: chatsRoot,
      });

      const directory = path.join(chatsRoot, 'day', 'session');
      const created = createMockResponse();
      await getRoute('POST', '/api/fs/mkdir')({ body: { path: directory } }, created);
      expect(created.statusCode).toBe(200);
      expect(await nativeFs.realpath(directory)).toBe(path.join(relocatedChats, 'day', 'session'));

      await nativeFs.symlink(unmanaged, path.join(relocatedChats, 'escape'), 'junction');
      const denied = createMockResponse();
      await getRoute('POST', '/api/fs/mkdir')({ body: { path: path.join(chatsRoot, 'escape', 'session') } }, denied);
      expect(denied.statusCode).toBe(400);
      await expect(nativeFs.stat(path.join(unmanaged, 'session'))).rejects.toMatchObject({ code: 'ENOENT' });
    });
  }

  describe('with the active project above a linked chats root', () => {
    const setupLinkedChats = async (context) => {
      const root = await nativeFs.realpath(await nativeFs.mkdtemp(path.join(tmpdir(), 'oc-linked-chats-')));
      context.onTestFinished(() => nativeFs.rm(root, { recursive: true, force: true }));
      const project = path.join(root, 'home');
      const config = path.join(project, '.config/ohpichamber');
      const realChats = path.join(root, 'other-drive/chats');
      const outside = path.join(root, 'outside');
      for (const directory of [config, realChats, outside]) await nativeFs.mkdir(directory, { recursive: true });
      const chats = path.join(config, 'chats');
      await nativeFs.symlink(realChats, chats, 'junction');
      const { app, getRoute } = createRouteRegistry();
      registerFsRoutes(app, {
        os: { homedir: () => project }, path, fsPromises: nativeFs,
        normalizeDirectoryPath: value => value,
        resolveProjectDirectory: async () => ({ directory: project }),
        ohpichamberUserConfigRoot: config, managedChatsRoot: chats,
      });
      const post = async (route, body) => {
        const response = createMockResponse();
        await getRoute('POST', route)({ body }, response);
        return response;
      };
      return { post, project, config, chats, realChats, outside };
    };

    it('creates and cleans up the first session folder of a day at the real chats location', async context => {
      const { post, chats, realChats } = await setupLinkedChats(context);
      const directory = path.join(chats, '2026-11-25/session-a');
      const created = await post('/api/fs/mkdir', { path: directory });
      expect(created.statusCode).toBe(200);
      expect(await nativeFs.realpath(directory)).toBe(path.join(realChats, '2026-11-25/session-a'));

      const deleted = await post('/api/fs/delete', { path: directory });
      expect(deleted.statusCode).toBe(200);
      expect(await nativeFs.readdir(path.join(realChats, '2026-11-25'))).toEqual([]);
    });

    it('refuses a session folder whose day folder links outside the chats root', async context => {
      const { post, chats, realChats, outside } = await setupLinkedChats(context);
      await nativeFs.symlink(outside, path.join(realChats, '2026-11-25'), 'junction');
      await nativeFs.mkdir(path.join(outside, 'session-kept'));

      const created = await post('/api/fs/mkdir', { path: path.join(chats, '2026-11-25/session-a') });
      const deleted = await post('/api/fs/delete', { path: path.join(chats, '2026-11-25/session-kept') });

      expect(created.statusCode).toBe(400);
      expect(deleted.statusCode).toBe(403);
      expect(await nativeFs.readdir(outside)).toEqual(['session-kept']);
    });

    it('keeps allowing a day folder that links elsewhere inside the project', async context => {
      const { post, project, chats, realChats } = await setupLinkedChats(context);
      const archive = path.join(project, 'archive');
      await nativeFs.mkdir(archive);
      await nativeFs.symlink(archive, path.join(realChats, '2026-11-25'), 'junction');
      await nativeFs.writeFile(path.join(archive, 'session-notes.md'), 'hi');

      const created = await post('/api/fs/mkdir', { path: path.join(chats, '2026-11-25/session-a') });
      const deleted = await post('/api/fs/delete', { path: path.join(chats, '2026-11-25/session-notes.md') });

      expect(created.statusCode).toBe(200);
      expect(deleted.statusCode).toBe(200);
      expect(await nativeFs.readdir(archive)).toEqual(['session-a']);
    });

    it('keeps the project as the base for other folders and moves', async context => {
      const { post, project, config, chats, realChats } = await setupLinkedChats(context);
      await nativeFs.mkdir(path.join(realChats, 'notes'));
      await nativeFs.mkdir(path.join(realChats, '2026-11-25/session-a/src'), { recursive: true });
      for (const target of ['notes', '2026-11-25/session-a/src']) {
        expect((await post('/api/fs/delete', { path: path.join(chats, target) })).statusCode).toBe(403);
      }

      await nativeFs.writeFile(path.join(project, 'note.md'), 'hi');
      const moved = await post('/api/fs/rename', {
        oldPath: path.join(project, 'note.md'), newPath: path.join(config, 'note.md'),
      });
      expect(moved.statusCode).toBe(200);
      expect(await nativeFs.readFile(path.join(config, 'note.md'), 'utf8')).toBe('hi');
    });
  });

  it('reports on-disk home casing on a case-insensitive macOS volume', { skip: process.platform !== 'darwin' }, async context => {
    const { getRoute, canonicalChats, rawChats, reportedHome } = await setup(context, { caseAlias: true });
    const response = createMockResponse();
    await getRoute('GET', '/api/fs/home')({}, response);
    expect(response.body).toEqual({
      home: reportedHome, chatsRoot: rawChats,
      canonicalChatsRoot: canonicalChats, canonicalLegacyChatsRoot: canonicalChats,
    });
  });
});

describe('fs html preview grants', () => {
  const files = new Map([
    ['/workspace/site/index.html', '<img src="logo.png">'],
    ['/workspace/site/logo.png', 'png'],
    ['/workspace/data.json', '{}'],
    ['/home/user/.config/ohpichamber/projects/p1/canvases/c1/index.html', '<h1>canvas</h1>'],
    ['/home/user/.config/ohpichamber/projects/p1/canvases/c1/data.json', '[]'],
    ['/home/user/.config/ohpichamber/guest-auth.json', '{"token":"secret"}'],
  ]);

  const register = ({ size, readFile = async (targetPath) => Buffer.from(files.get(targetPath)) } = {}) => {
    const routes = [];
    const app = {
      get: (routePath, handler) => routes.push({ method: 'GET', routePath, handler }),
      post: (routePath, handler) => routes.push({ method: 'POST', routePath, handler }),
    };
    let uuid = 0;
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' },
      path: path.posix,
      fsPromises: {
        realpath: async (targetPath) => targetPath,
        stat: async (targetPath) => {
          if (!files.has(targetPath)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
          return { isFile: () => true, size: size ?? files.get(targetPath).length };
        },
        readFile,
      },
      spawn: vi.fn(),
      crypto: { randomUUID: () => `grant-${++uuid}` },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: '/workspace' }),
      buildAugmentedPath: () => '/usr/bin',
      resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: '/home/user/.config/ohpichamber',
    });
    const mintHandler = routes.find((route) => route.method === 'POST' && route.routePath === '/api/fs/preview').handler;
    const serveRoute = routes.find((route) => route.method === 'GET' && route.routePath instanceof RegExp && route.routePath.test('/api/fs/preview/g/x'));
    const mint = async (pagePath) => {
      const res = createMockResponse();
      await mintHandler({ body: { path: pagePath }, query: {} }, res);
      return res;
    };
    const serve = async (url) => {
      const match = url.match(serveRoute.routePath);
      const res = createMockResponse();
      await serveRoute.handler({ params: { 0: decodeURIComponent(match[1]), 1: decodeURIComponent(match[2]) }, query: {} }, res);
      return res;
    };
    return { mint, serve };
  };

  it('rejects previews larger than 100 MiB before loading their bytes', async () => {
    const readFile = vi.fn();
    const { mint, serve } = register({ size: 100 * 1024 * 1024 + 1, readFile });
    const { grant } = (await mint('/workspace/site/index.html')).body;
    const oversized = await serve(`/api/fs/preview/${grant}/workspace/site/index.html`);
    expect(oversized.statusCode).toBe(413);
    expect(oversized.body.code).toBe('PAYLOAD_TOO_LARGE');
    expect(readFile).not.toHaveBeenCalled();
  });

  it('evicts the oldest preview grant after 256 live grants', async () => {
    const { mint, serve } = register();
    const page = '/workspace/site/index.html';
    const first = (await mint(page)).body.grant;
    for (let index = 1; index < 256; index++) await mint(page);
    expect((await serve(`/api/fs/preview/${first}/workspace/site/index.html`)).statusCode).toBe(200);
    const latest = (await mint(page)).body.grant;
    expect((await serve(`/api/fs/preview/${first}/workspace/site/index.html`)).statusCode).toBe(403);
    expect((await serve(`/api/fs/preview/${latest}/workspace/site/index.html`)).statusCode).toBe(200);
  });

  it('serves a project page and its neighbours sandboxed, readable from script only inside the project', async () => {
    const { mint, serve } = register();
    const minted = await mint('/workspace/site/index.html');
    expect(minted.statusCode).toBe(200);
    const { grant } = minted.body;

    const page = await serve(`/api/fs/preview/${grant}/workspace/site/index.html`);
    expect(page.statusCode).toBe(200);
    expect(page.getHeader('content-security-policy')).toMatch(/^sandbox allow-scripts /);
    expect(page.getHeader('content-security-policy')).not.toContain('allow-same-origin');
    expect(page.getHeader('access-control-allow-origin')).toBe('null');

    const sibling = await serve(`/api/fs/preview/${grant}/workspace/data.json`);
    expect(sibling.statusCode).toBe(200);
    expect(sibling.getHeader('access-control-allow-origin')).toBe('null');

    // OhPiChamber's own folder can be embedded but never read from script.
    const managed = await serve(`/api/fs/preview/${grant}/home/user/.config/ohpichamber/guest-auth.json`);
    expect(managed.statusCode).toBe(200);
    expect(managed.getHeader('access-control-allow-origin')).toBeUndefined();
  });

  it('limits a page inside the OhPiChamber folder to reading its own folder', async () => {
    const { mint, serve } = register();
    const { grant } = (await mint('/home/user/.config/ohpichamber/projects/p1/canvases/c1/index.html')).body;

    const data = await serve(`/api/fs/preview/${grant}/home/user/.config/ohpichamber/projects/p1/canvases/c1/data.json`);
    expect(data.statusCode).toBe(200);
    expect(data.getHeader('access-control-allow-origin')).toBe('null');

    const secret = await serve(`/api/fs/preview/${grant}/home/user/.config/ohpichamber/guest-auth.json`);
    expect(secret.getHeader('access-control-allow-origin')).toBeUndefined();
  });

  it('refuses unknown grants and files outside the workspace', async () => {
    const { mint, serve } = register();
    expect((await serve('/api/fs/preview/forged/workspace/site/index.html')).statusCode).toBe(403);

    const { grant } = (await mint('/workspace/site/index.html')).body;
    expect((await serve(`/api/fs/preview/${grant}/etc/passwd`)).statusCode).toBe(400);
    expect((await mint('/etc/passwd')).statusCode).toBe(400);
  });
});

describe('GET /api/fs/find-by-name', () => {
  let repo;
  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'oc-find-by-name-'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    await mkdir(path.join(repo, 'src', 'chat'), { recursive: true });
    await mkdir(path.join(repo, 'lib'), { recursive: true });
    await nativeFs.writeFile(path.join(repo, 'src', 'chat', 'Renderer.tsx'), 'x');
    await nativeFs.writeFile(path.join(repo, 'lib', 'util.ts'), 'x');
    await nativeFs.writeFile(path.join(repo, 'src', 'util.ts'), 'x');
    await nativeFs.writeFile(path.join(repo, 'README.md'), 'x');
    execFileSync('git', ['add', 'src/chat/Renderer.tsx', 'lib/util.ts'], { cwd: repo });
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('finds tracked and untracked files by name anywhere in the workspace', async () => {
    const { spawn } = await import('node:child_process');
    const { app, getRoute } = createRouteRegistry();
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' },
      path,
      fsPromises: nativeFs,
      spawn,
      crypto: { randomUUID: () => 'job-0' },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: repo }),
      buildAugmentedPath: () => '/usr/bin',
      resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: '/home/user/.config',
    });
    const route = getRoute('GET', '/api/fs/find-by-name');
    const ask = async (name) => {
      const res = createMockResponse();
      await route({ query: { name }, headers: {} }, res);
      return res;
    };

    expect((await ask('Renderer.tsx')).body).toEqual({ paths: [path.join(repo, 'src/chat/Renderer.tsx')] });
    expect((await ask('util.ts')).body.paths.sort()).toEqual([path.join(repo, 'lib/util.ts'), path.join(repo, 'src/util.ts')].sort());
    expect((await ask('README.md')).body).toEqual({ paths: [path.join(repo, 'README.md')] });
    expect((await ask('Missing.ts')).body).toEqual({ paths: [] });
    for (const bad of ['src/util.ts', '*.ts', '', '..']) {
      expect((await ask(bad)).statusCode, bad).toBe(400);
    }
  });
});
describe('GET /api/fs/search', () => {
  let repo;
  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'oc-file-search-route-'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    await mkdir(path.join(repo, 'build'));
    await nativeFs.writeFile(path.join(repo, 'build/needle.ts'), '');
    await nativeFs.writeFile(path.join(repo, '.needle.ts'), '');
    await nativeFs.writeFile(path.join(repo, 'needle.ts'), '');
    await nativeFs.writeFile(path.join(repo, '.gitignore'), 'build/\n');
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  const register = async (overrides = {}) => {
    const { spawn } = await import('node:child_process');
    const { app, getRoute } = createRouteRegistry();
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' }, path, fsPromises: nativeFs, spawn,
      crypto: { randomUUID: () => 'job-0' }, normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: repo }),
      buildAugmentedPath: () => '/usr/bin', resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: '/home/user/.config',
      ...overrides,
    });
    return async (query) => {
      const response = createMockResponse();
      await getRoute('GET', '/api/fs/search')({ query, headers: {} }, response);
      return response;
    };
  };

  it('honors both toggles including gitignored build directories', async () => {
    const ask = await register();
    expect((await ask({ query: 'needle' })).body.map((file) => file.relativePath)).toEqual(['needle.ts']);
    expect((await ask({ query: 'needle', includeHidden: 'true' })).body.map((file) => file.relativePath).sort())
      .toEqual(['.needle.ts', 'needle.ts']);
    const expanded = await ask({ query: 'needle', respectGitignore: 'false' });
    expect(expanded.body.map((file) => file.relativePath).sort()).toEqual(['build/needle.ts', 'needle.ts']);
    expect(expanded.getHeader('cache-control')).toBe('no-store');
    expect((await ask({ query: 'needle', includeHidden: 'true', respectGitignore: 'false', limit: '1' })).body).toHaveLength(1);
  });

  it('stops the walk and sends nothing once the client closes the response', async () => {
    let reads = 0;
    let closeResponse;
    const fsPromises = {
      ...nativeFs,
      stat: nativeFs.stat,
      realpath: nativeFs.realpath,
      readdir: async (...args) => {
        reads += 1;
        closeResponse();
        return nativeFs.readdir(...args);
      },
    };
    await nativeFs.mkdir(path.join(repo, 'src/deep'), { recursive: true });
    const { app, getRoute } = createRouteRegistry();
    const { spawn } = await import('node:child_process');
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' }, path, fsPromises, spawn,
      crypto: { randomUUID: () => 'job-0' }, normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: repo }),
      buildAugmentedPath: () => '/usr/bin', resolveGitBinaryForSpawn: () => 'git',
      ohpichamberUserConfigRoot: '/home/user/.config',
    });
    const response = createMockResponse();
    response.on = (event, listener) => {
      if (event === 'close') closeResponse = listener;
      return response;
    };
    await getRoute('GET', '/api/fs/search')({ query: { query: 'needle', respectGitignore: 'false' }, headers: {} }, response);
    expect(reads).toBe(1);
    expect(response.body).toBeNull();

    // Already gone before the route got this far: no walk at all.
    reads = 0;
    const gone = createMockResponse();
    gone.destroyed = true;
    await getRoute('GET', '/api/fs/search')({ query: { query: 'needle', respectGitignore: 'false' }, headers: {} }, gone);
    expect(reads).toBe(0);
    expect(gone.body).toBeNull();
  });

  it('returns paths under the requested symlink and reports missing directories', async () => {
    const link = `${repo}-link`;
    await nativeFs.symlink(repo, link);
    try {
      const ask = await register();
      const response = await ask({ directory: link, query: 'needle', respectGitignore: 'false' });
      expect(response.body.every((file) => file.path.startsWith(`${link}${path.sep}`))).toBe(true);
      expect((await ask({ directory: path.join(repo, 'absent') })).statusCode).toBe(404);
    } finally {
      await rm(link, { force: true });
    }
  });

  it('reads Git ignores once per repository and preserves nested rules and tracked files', async () => {
    const { spawn } = await import('node:child_process');
    const gitReads = [];
    const ask = await register({ spawn: (...args) => { gitReads.push(args[1][1]); return spawn(...args); } });
    for (let index = 0; index < 12; index++) {
      const directory = path.join(repo, `dir-${index}`);
      await mkdir(directory);
      await nativeFs.writeFile(path.join(directory, 'ordinary.txt'), '');
    }
    await mkdir(path.join(repo, 'src'));
    await nativeFs.writeFile(path.join(repo, 'src/.gitignore'), '*.ts\n!keep-needle.ts\n');
    await nativeFs.writeFile(path.join(repo, 'src/keep-needle.ts'), '');
    await nativeFs.writeFile(path.join(repo, 'src/drop-needle.ts'), '');
    await nativeFs.writeFile(path.join(repo, 'build/tracked-needle.ts'), '');
    execFileSync('git', ['add', '-f', 'build/tracked-needle.ts'], { cwd: repo });
    const nested = path.join(repo, 'nested');
    await mkdir(nested);
    execFileSync('git', ['init', '-q'], { cwd: nested });
    await nativeFs.writeFile(path.join(nested, '.gitignore'), '*.ts\n!keep-needle.ts\n');
    await nativeFs.writeFile(path.join(nested, 'keep-needle.ts'), '');
    await nativeFs.writeFile(path.join(nested, 'drop-needle.ts'), '');

    const files = (await ask({ query: 'needle', includeHidden: 'true' })).body;
    expect(files.map((file) => file.relativePath)).toEqual([
      'needle.ts', '.needle.ts', 'src/keep-needle.ts', 'nested/keep-needle.ts', 'build/tracked-needle.ts',
    ]);
    expect(gitReads.sort()).toEqual((await Promise.all([repo, nested].map((directory) => nativeFs.realpath(directory)))).sort());
  });

  it('refreshes ignore rules on the next query and isolates requested directories', async () => {
    await mkdir(path.join(repo, 'src'));
    await nativeFs.writeFile(path.join(repo, 'src/needle.ts'), '');
    try {
      const ask = await register();
      expect((await ask({ query: 'needle', respectGitignore: 'false' })).body.map((file) => file.relativePath).sort())
        .toEqual(['build/needle.ts', 'needle.ts', 'src/needle.ts']);
      await nativeFs.writeFile(path.join(repo, '.gitignore'), 'build/\nneedle.ts\n');
      expect((await ask({ query: 'needle' })).body).toEqual([]);
      expect((await ask({ directory: path.join(repo, 'src'), query: 'needle', respectGitignore: 'false' })).body.map((file) => file.relativePath)).toEqual(['needle.ts']);
    } finally {
      await rm(path.join(repo, 'src'), { recursive: true, force: true });
    }
  });

  it('refuses a search root outside the workspace instead of enumerating it', async () => {
    const outside = await mkdtemp(path.join(tmpdir(), 'oc-file-search-outside-'));
    try {
      await nativeFs.writeFile(path.join(outside, 'secret-needle.txt'), '');
      const ask = await register();
      const response = await ask({ directory: outside, query: 'needle' });
      expect(response.statusCode).toBe(400);
      expect(response.body).toMatchObject({ code: 'INVALID_REQUEST', detail: 'Path is outside of active workspace' });
      // A symlink that leaves the workspace is refused on its canonical target.
      const escapeLink = `${repo}-escape`;
      await nativeFs.symlink(outside, escapeLink);
      try {
        expect((await ask({ directory: escapeLink, query: 'needle' })).statusCode).toBe(400);
      } finally {
        await rm(escapeLink, { force: true });
      }
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('reports a root readdir failure instead of answering an empty search', async () => {
    const root = await nativeFs.realpath(repo);
    const fsPromises = {
      ...nativeFs,
      readdir: vi.fn(async (target, options) => {
        if (target === root) {
          const error = new Error('root unavailable');
          error.code = 'EACCES';
          throw error;
        }
        return nativeFs.readdir(target, options);
      }),
    };
    const ask = await register({ fsPromises });
    const response = await ask({ query: 'needle' });
    expect(response.statusCode).toBe(403);
    expect(response.body).toMatchObject({ code: 'FORBIDDEN', detail: 'Access to directory denied', details: { reason: 'os-permission' } });
  });

  it('returns directories when the client asks for them', async () => {
    await mkdir(path.join(repo, 'src'));
    try {
      const ask = await register();
      expect((await ask({ query: 'src', type: 'directory', respectGitignore: 'false' })).body.map((hit) => hit.relativePath))
        .toEqual(['src']);
      expect((await ask({ query: 'src', type: 'file', respectGitignore: 'false' })).body).toEqual([]);
    } finally {
      await rm(path.join(repo, 'src'), { recursive: true, force: true });
    }
  });

  it('respects an ignored search root while retaining tracked exceptions', async () => {
    const ask = await register();
    const query = { directory: path.join(repo, 'build'), query: 'needle' };
    expect((await ask(query)).body).toEqual([]);
    await nativeFs.writeFile(path.join(repo, 'build/other-needle.ts'), '');
    execFileSync('git', ['add', '-f', 'build/needle.ts'], { cwd: repo });
    expect((await ask(query)).body.map((file) => file.relativePath)).toEqual(['needle.ts']);
  });
});


const findInFilesRipgrep = await createRipgrepResolver({ fs: fsSync, path }).resolveRipgrepBinary();

describe.skipIf(!findInFilesRipgrep)('GET /api/fs/find-in-files', () => {
  let repo;
  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'oc-find-in-files-route-'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    await mkdir(path.join(repo, 'src'), { recursive: true });
    await nativeFs.writeFile(path.join(repo, 'src', 'a.ts'), 'first needle\nsecond needle\n');
    await nativeFs.writeFile(path.join(repo, 'ignored.log'), 'needle\n');
    await nativeFs.writeFile(path.join(repo, '.gitignore'), '*.log\n');
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  const register = async (overrides = {}) => {
    const { spawn } = await import('node:child_process');
    const { createRipgrepResolver } = await import('./ripgrep.js');
    const fs = await import('node:fs');
    const { app, getRoute } = createRouteRegistry();
    registerFsRoutes(app, {
      os: { homedir: () => '/home/user' },
      path,
      fsPromises: nativeFs,
      spawn,
      crypto: { randomUUID: () => 'job-0' },
      normalizeDirectoryPath: (p) => p,
      resolveProjectDirectory: async () => ({ directory: repo }),
      buildAugmentedPath: () => '/usr/bin',
      resolveGitBinaryForSpawn: () => 'git',
      resolveRipgrepBinary: createRipgrepResolver({ fs: fs.default, path }).resolveRipgrepBinary,
      ohpichamberUserConfigRoot: '/home/user/.config',
      ...overrides,
    });
    const route = getRoute('GET', '/api/fs/find-in-files');
    return async (query) => {
      const res = createMockResponse();
      await route({ query, headers: {} }, res);
      return res;
    };
  };

  it('answers matching lines with the stop reason', async () => {
    const ask = await register();
    const res = await ask({ query: 'needle' });
    expect(res.statusCode).toBe(200);
    expect(res.getHeader('cache-control')).toBe('no-store');
    expect(res.body.stopped).toBeNull();
    expect(res.body.matches.map((match) => [match.relativePath, match.line, match.text])).toEqual([
      ['src/a.ts', 1, 'first needle'],
      ['src/a.ts', 2, 'second needle'],
    ]);
    expect(res.body.matches[0]).toMatchObject({ path: path.join(repo, 'src/a.ts'), column: 7, ranges: [[6, 12]], cutStart: false });

    const limited = await ask({ query: 'needle', limit: '1' });
    expect(limited.body.stopped).toBe('limit');
    expect(limited.body.matches).toHaveLength(1);

    const unignored = await ask({ query: 'needle', respectGitignore: 'false' });
    expect(unignored.body.matches.map((match) => match.relativePath)).toContain('ignored.log');
  });

  it('builds result paths under the root the client asked for when it is a symlink', async () => {
    const link = `${repo}-link`;
    await nativeFs.symlink(repo, link, 'junction');
    try {
      const ask = await register({
        resolveProjectDirectory: async () => ({ directory: repo, requestedDirectory: link }),
      });
      const res = await ask({ query: 'first' });
      expect(res.body.matches.map((match) => match.path)).toEqual([path.join(link, 'src/a.ts')]);
    } finally {
      await rm(link, { force: true });
    }
  });

  it('rejects an empty query and an invalid regular expression', async () => {
    const ask = await register();
    expect((await ask({ query: '   ' })).statusCode).toBe(400);
    const invalid = await ask({ query: '(', regex: 'true' });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).toMatchObject({ code: 'INVALID_REQUEST', detail: 'unclosed group', details: { reason: 'invalid-pattern' } });
  });

  it('answers 501 when no ripgrep can be found', async () => {
    const ask = await register({ resolveRipgrepBinary: async () => null });
    const res = await ask({ query: 'needle' });
    expect(res.statusCode).toBe(501);
    expect(res.body.details.reason).toBe('search-unavailable');
  });

  it('requires an active workspace', async () => {
    const ask = await register({ resolveProjectDirectory: async () => ({ directory: null, error: 'No workspace' }) });
    const res = await ask({ query: 'needle' });
    expect(res.statusCode).toBe(400);
    expect(res.body.detail).toBe('No workspace');
  });
});
