import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RuntimeUrlQuery, RuntimeUrlResolver } from '@ohpichamber/ui/lib/runtime-url';

const runtimeFetchMock = vi.fn();

afterEach(() => {
  vi.unstubAllGlobals();
});

vi.mock('@ohpichamber/ui/lib/runtime-fetch', () => ({
  runtimeFetch: runtimeFetchMock,
}));

const toUrl = (path: string, query?: RuntimeUrlQuery): string => {
  const params = query instanceof URLSearchParams ? query : new URLSearchParams();
  const queryString = params.toString();
  return queryString ? `${path}?${queryString}` : path;
};

const urls: RuntimeUrlResolver = {
  api: toUrl,
  authenticatedAsset: toUrl,
  assetWithUrlToken: (path: string, _token: string, query?: RuntimeUrlQuery) => toUrl(path, query),
  auth: toUrl,
  health: (query?: RuntimeUrlQuery) => toUrl('/health', query),
  rawFile: (path: string) => toUrl('/api/fs/raw', new URLSearchParams({ path })),
  sse: toUrl,
  websocket: toUrl,
};

const hostProblem = (
  status: number,
  code: string,
  detail: string,
  details?: Record<string, unknown>,
): Response => Response.json({
  type: `urn:ohpichamber:problem:${code}`,
  title: 'Host request failed',
  status,
  detail,
  code,
  retryable: status >= 500,
  details,
}, { status });

describe('createWebFilesAPI', () => {
  it('uses scoped exclusive creation and never falls back to a save on conflict or an old host', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/stale' });
    runtimeFetchMock.mockClear();
    runtimeFetchMock.mockResolvedValueOnce(hostProblem(409, 'CONFLICT', 'File already exists', { reason: 'already-exists' }));
    await expect(api.createFile?.('/repo/a', { directory: '/repo' })).rejects.toMatchObject({ reason: 'already-exists', status: 409 });
    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/create', {
      method: 'POST',
      query: { directory: '/repo' },
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '/repo/a' }),
    });
    runtimeFetchMock.mockResolvedValueOnce(new Response('<html>old host</html>'));
    await expect(api.createFile?.('/repo/a')).rejects.toMatchObject({ reason: 'invalid-response' });
    runtimeFetchMock.mockResolvedValueOnce(hostProblem(404, 'NOT_FOUND', 'Unknown route'));
    await expect(api.createFile?.('/repo/a')).rejects.toMatchObject({ status: 404 });
    expect(runtimeFetchMock.mock.calls.map(([route]) => route)).toEqual(Array(3).fill('/api/fs/create'));
  });

  it('searches through the scoped Host filesystem contract', async () => {
    // Import after the transport mock is registered to exercise the runtime boundary.
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/stale-workspace' });
    runtimeFetchMock.mockResolvedValueOnce(Response.json([
      { name: 'file.ts', path: '/workspace/src/file.ts', relativePath: 'src/file.ts', extension: 'ts' },
    ]));
    await expect(api.search({ directory: '/workspace', query: 'file', maxResults: 12, includeHidden: true, respectGitignore: false }))
      .resolves.toEqual([{ path: '/workspace/src/file.ts', preview: ['src/file.ts'] }]);
    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/search', {
      query: { directory: '/workspace', query: 'file', limit: '12', type: 'file', includeHidden: 'true', respectGitignore: 'false' },
      signal: expect.any(AbortSignal),
    });
  });

  it('does not turn a failed Host search into empty success', async () => {
    // Import after transport mocking, as above.
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls });
    runtimeFetchMock.mockResolvedValueOnce(hostProblem(403, 'FORBIDDEN', 'Access to directory denied', { reason: 'os-permission' }));
    await expect(api.search({ directory: '/workspace', query: 'file' })).rejects.toThrow('Access to directory denied');
  });

  it('preserves the directory permission failure contract', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/workspace' });
    runtimeFetchMock.mockResolvedValueOnce(hostProblem(403, 'FORBIDDEN', 'Access to directory denied', { reason: 'os-permission' }));

    const error = await api.listDirectory('/protected').catch((caught) => caught);

    expect(error).toMatchObject({
      name: 'FilesystemError',
      reason: 'os-permission',
      status: 403,
      message: 'Access to directory denied',
    });
  });

  it('rejects malformed successful directory listings', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/workspace' });
    runtimeFetchMock.mockResolvedValueOnce(Response.json({ path: '/workspace' }));

    await expect(api.listDirectory('/workspace')).rejects.toMatchObject({
      reason: 'invalid-response',
    });
  });

  it('forwards respectGitignore only when the caller asks for it', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/workspace' });

    runtimeFetchMock.mockResolvedValueOnce(Response.json({ path: '/workspace', entries: [] }));
    await api.listDirectory('/workspace', { respectGitignore: true });
    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/list', {
      query: new URLSearchParams({ path: '/workspace', respectGitignore: 'true', directory: '/workspace' }),
    });

    runtimeFetchMock.mockResolvedValueOnce(Response.json({ path: '/workspace', entries: [] }));
    await api.listDirectory('/workspace');
    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/list', {
      query: new URLSearchParams({ path: '/workspace', directory: '/workspace' }),
    });
  });

  it('uses per-call workspace directory for stat and read requests', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/stale-workspace' });

    runtimeFetchMock.mockResolvedValueOnce(Response.json({ path: '/worktree-b/file.txt', isFile: true, size: 12 }));
    await api.statFile?.('/worktree-b/file.txt', { directory: '/worktree-a' });

    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/stat', {
      query: new URLSearchParams({ path: '/worktree-b/file.txt', directory: '/worktree-a' }),
      signal: expect.any(AbortSignal),
    });

    runtimeFetchMock.mockResolvedValueOnce(new Response('content'));
    await api.readFile?.('/worktree-b/file.txt', { directory: '/worktree-a' });

    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/read', {
      query: new URLSearchParams({ path: '/worktree-b/file.txt', directory: '/worktree-a' }),
      signal: expect.any(AbortSignal),
      cache: 'default',
    });

    runtimeFetchMock.mockResolvedValueOnce(new Response('fresh content'));
    await api.readFile?.('/worktree-b/file.txt', { directory: '/worktree-a', fresh: true });

    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/read', {
      query: new URLSearchParams({ path: '/worktree-b/file.txt', directory: '/worktree-a' }),
      cache: 'no-store',
      signal: expect.any(AbortSignal),
    });
  });

  it('sends the workspace directory query for downloads', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/current-workspace' });

    runtimeFetchMock.mockResolvedValueOnce(new Response('', { status: 500 }));
    await expect(api.downloadFile?.('/current-workspace/file.txt')).rejects.toThrow('Download failed');

    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/raw', {
      query: new URLSearchParams({ path: '/current-workspace/file.txt', download: 'true', directory: '/current-workspace' }),
    });
  });

  it('forwards allowOutsideWorkspace for a download of an outside file', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/workspace' });

    // The request is sent before the response is inspected, so a failed status
    // still proves the query the client built.
    runtimeFetchMock.mockResolvedValueOnce(new Response('', { status: 500 }));
    await expect(api.downloadFile?.('/tmp/model.obj', { allowOutsideWorkspace: true, directory: '/workspace' }))
      .rejects.toThrow('Download failed');

    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/raw', {
      query: new URLSearchParams({ path: '/tmp/model.obj', download: 'true', allowOutsideWorkspace: 'true', directory: '/workspace' }),
    });
  });

  it('reads an outside file directly without a grant', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/workspace' });
    const content = Array.from({ length: 100 }, (_, line) => `Line ${line + 1}`).join('\n');
    runtimeFetchMock.mockResolvedValueOnce(new Response(content));

    await expect(api.readFile?.('/tmp/plan.txt', { allowOutsideWorkspace: true }))
      .resolves.toEqual({ path: '/tmp/plan.txt', content });
    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/read', {
      query: new URLSearchParams({ path: '/tmp/plan.txt', allowOutsideWorkspace: 'true', directory: '/workspace' }),
      cache: 'default',
      signal: expect.any(AbortSignal),
    });
  });

  it('rejects a stalled file read when its deadline expires', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/workspace' });
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    runtimeFetchMock.mockImplementationOnce((_path: string, options: RequestInit) => new Promise((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
    }));
    try {
      const pending = api.readFile?.('/tmp/plan.txt', { allowOutsideWorkspace: true });
      const rejected = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
      expect(timeout).toHaveBeenCalledWith(30_000);
      controller.abort(new DOMException('The operation timed out', 'TimeoutError'));
      await rejected;
    } finally {
      timeout.mockRestore();
    }
  });

  it('uploads binary file contents to the active workspace', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/workspace' });
    const file = new Blob([new Uint8Array([0, 1, 255])]);
    runtimeFetchMock.mockResolvedValueOnce(Response.json({ success: true, path: '/workspace/image.bin' }));

    await api.uploadFile?.('/workspace/image.bin', file, { directory: '/workspace' });

    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/upload', {
      method: 'POST',
      query: { path: '/workspace/image.bin', overwrite: undefined, directory: '/workspace' },
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: file,
    });
  });

  it('forwards existing-file conditions and propagates save conflicts', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls });
    runtimeFetchMock.mockResolvedValueOnce(Response.json({ success: true, path: '/workspace/file.txt' }));
    await api.writeFile?.('/workspace/file.txt', '', { mustExist: true });
    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/write', expect.objectContaining({
      body: JSON.stringify({ path: '/workspace/file.txt', content: '', mustExist: true }),
    }));
    const message = 'File no longer exists. It may have been renamed or deleted outside the app.';
    runtimeFetchMock.mockResolvedValueOnce(hostProblem(409, 'CONFLICT', message));
    await expect(api.writeFile?.('/workspace/file.txt', 'edited', { mustExist: true })).rejects.toThrow(message);
  });

  it('scopes directory mutations with the query and never an engine header', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/workspace' });

    runtimeFetchMock.mockResolvedValueOnce(Response.json({ success: true, path: '/workspace/new' }));
    await api.createDirectory?.('/workspace/new');
    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/mkdir', {
      method: 'POST',
      query: { directory: '/workspace' },
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '/workspace/new' }),
    });

    runtimeFetchMock.mockResolvedValueOnce(Response.json({ success: true, path: '/workspace/file.txt' }));
    await api.writeFile?.('/workspace/file.txt', 'body');
    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/write', {
      method: 'POST',
      query: { directory: '/workspace' },
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '/workspace/file.txt', content: 'body' }),
    });

    runtimeFetchMock.mockResolvedValueOnce(Response.json({ success: true }));
    await api.delete?.('/workspace/file.txt');
    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/delete', {
      method: 'POST',
      query: { directory: '/workspace' },
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '/workspace/file.txt' }),
    });

    runtimeFetchMock.mockResolvedValueOnce(Response.json({ success: true, path: '/workspace/renamed.txt' }));
    await api.rename?.('/workspace/file.txt', '/workspace/renamed.txt');
    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/rename', {
      method: 'POST',
      query: { directory: '/workspace' },
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPath: '/workspace/file.txt', newPath: '/workspace/renamed.txt' }),
    });

    runtimeFetchMock.mockResolvedValueOnce(Response.json({ success: true }));
    await api.revealPath?.('/workspace/file.txt');
    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/reveal', {
      method: 'POST',
      query: { directory: '/workspace' },
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '/workspace/file.txt' }),
    });

    for (const [path, options] of runtimeFetchMock.mock.calls) {
      expect(path).toMatch(/^\/api\/fs\//);
      const headers = (options as { headers?: Record<string, string> } | undefined)?.headers;
      expect(headers?.['x-ohpichamber-directory']).toBeUndefined();
      expect(headers?.['x-opencode-directory']).toBeUndefined();
    }
  });

  it('preserves upload conflict details for explicit overwrite handling', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/workspace' });
    runtimeFetchMock.mockResolvedValueOnce(hostProblem(409, 'CONFLICT', 'File already exists', { reason: 'already-exists' }));

    await expect(api.uploadFile?.('/workspace/file.txt', new Blob(['new']))).rejects.toMatchObject({
      reason: 'already-exists',
      status: 409,
    });
  });

  it('reports a rename onto an existing name as a conflict', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/workspace' });
    runtimeFetchMock.mockResolvedValueOnce(hostProblem(409, 'CONFLICT', 'Destination path already exists', { reason: 'already-exists' }));

    await expect(api.rename?.('/workspace/src/a.ts', '/workspace/lib/a.ts')).rejects.toMatchObject({
      reason: 'already-exists',
      status: 409,
    });
  });

  it('opens the native share sheet for downloads in the Capacitor app', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/workspace' });
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('navigator', {});
    Object.defineProperty(window, 'Capacitor', { configurable: true, value: { isNativePlatform: () => true } });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    runtimeFetchMock.mockResolvedValueOnce(new Response('hello', { headers: { 'Content-Type': 'text/plain' } }));

    await api.downloadFile?.('/workspace/hello.txt');

    expect(share).toHaveBeenCalledWith({ files: [expect.objectContaining({ name: 'hello.txt', type: 'text/plain' })] });
  });

  it('hands downloads to the native FileShare plugin on Android, where WebView has no Web Share API', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ urls, getDirectory: () => '/workspace' });
    const share = vi.fn().mockResolvedValue(undefined);
    const registerPlugin = vi.fn(() => ({ share }));
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('navigator', {});
    Object.defineProperty(window, 'Capacitor', {
      configurable: true,
      value: { isNativePlatform: () => true, getPlatform: () => 'android', registerPlugin },
    });
    runtimeFetchMock.mockResolvedValueOnce(new Response('hello', { headers: { 'Content-Type': 'text/plain' } }));

    await api.downloadFile?.('/workspace/hello.txt');

    expect(registerPlugin).toHaveBeenCalledWith('FileShare');
    expect(share).toHaveBeenCalledWith({ fileName: 'hello.txt', mimeType: 'text/plain', data: btoa('hello') });
  });
});

describe('streamed runtime downloads', () => {
  const desktopSink = () => {
    const sink = {
      open: vi.fn(async (_name: string): Promise<string | null> => 'token'),
      write: vi.fn(async (_id: string, chunk: Uint8Array) => chunk.byteLength),
      finish: vi.fn(async (_id: string, bytes: number) => bytes),
      abort: vi.fn(async () => undefined),
    };
    vi.stubGlobal('window', { __OHPICHAMBER_DESKTOP__: { fileDownload: sink } });
    return sink;
  };

  it('pipes bounded chunks to the approved sink with backpressure and byte progress', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({ getDirectory: () => '/work' });
    const sink = desktopSink();
    const data = new Uint8Array(1024 * 1024 + 13);
    const response = new Response(data, { headers: { 'content-length': String(data.length) } });
    const blob = vi.spyOn(response, 'blob');
    runtimeFetchMock.mockResolvedValueOnce(response);
    const progress = vi.fn();
    const complete = vi.fn();
    let release: (size: number) => void = () => { throw new Error('write was not started'); };
    sink.write.mockReturnValueOnce(new Promise<number>((resolve) => { release = resolve; }));
    const result = api.downloadFile?.('/work/output.bin', { outsideFileGrant: 'grant' }, { onProgress: progress, onComplete: complete });
    await vi.waitFor(() => expect(sink.write).toHaveBeenCalledTimes(1));
    expect(sink.finish).not.toHaveBeenCalled();
    release(1024 * 1024);
    await result;
    expect(sink.open).toHaveBeenCalledWith('output.bin');
    expect(runtimeFetchMock).toHaveBeenLastCalledWith('/api/fs/raw', {
      query: new URLSearchParams({ path: '/work/output.bin', download: 'true', outsideFileGrant: 'grant', directory: '/work' }),
    });
    expect(sink.write.mock.calls.map(([, chunk]) => chunk.length)).toEqual([1024 * 1024, 13]);
    expect(progress).toHaveBeenLastCalledWith({ receivedBytes: data.length, totalBytes: data.length });
    expect(sink.finish).toHaveBeenCalledWith('token', data.length);
    expect(complete).toHaveBeenCalledWith({ status: 'saved', bytes: data.length });
    expect(sink.abort).not.toHaveBeenCalled();
    expect(blob).not.toHaveBeenCalled();
  });

  it('cancels before fetching or mid-read, and rejects a truncated transfer', async () => {
    const { createWebFilesAPI } = await import('./files');
    const api = createWebFilesAPI({});
    const sink = desktopSink();
    const complete = vi.fn();
    sink.open.mockResolvedValueOnce(null);
    const before = runtimeFetchMock.mock.calls.length;
    await api.downloadFile?.('/work/file', {}, { onComplete: complete });
    expect(runtimeFetchMock.mock.calls.length).toBe(before);
    expect(complete).toHaveBeenCalledWith({ status: 'canceled' });
    const controller = new AbortController();
    const cancel = vi.fn();
    const stream = new ReadableStream({ start: (reader) => reader.enqueue(Uint8Array.of(2)), cancel });
    runtimeFetchMock.mockResolvedValueOnce(new Response(stream));
    await api.downloadFile?.('/work/file', {}, {
      signal: controller.signal, onProgress: ({ receivedBytes }) => { if (receivedBytes) controller.abort(); },
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(sink.abort).toHaveBeenCalledTimes(1);
    runtimeFetchMock.mockResolvedValueOnce(new Response('hi', { headers: { 'content-length': '5' } }));
    await expect(api.downloadFile?.('/work/file')).rejects.toThrow('Incomplete download');
    expect(sink.abort).toHaveBeenCalledTimes(2);
    expect(sink.finish).not.toHaveBeenCalled();
  });

  it('accepts only same-origin raw runtime links without promoting optional grant fields', async () => {
    const { parseFileDownloadLink } = await import('./file-download');
    const here = 'ohpichamber-ui://app/index.html';
    const raw = '/api/fs/raw?download=true&path=%2Fdoc&allowOutsideWorkspace=true';
    expect(parseFileDownloadLink(raw, here)).toEqual({ path: '/doc' });
    expect(parseFileDownloadLink('ohpichamber-ui://elsewhere' + raw, here)).toBeNull();
    expect(parseFileDownloadLink('https://app' + raw, here)).toBeNull();
    expect(parseFileDownloadLink('/api/fs/read?path=a', here)).toBeNull();
  });
});
