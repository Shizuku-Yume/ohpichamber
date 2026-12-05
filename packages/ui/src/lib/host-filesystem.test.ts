import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { installFakeRuntimeFetch, resetFakeRuntimeFetch } from '@/lib/test-runtime-fetch';

let runtimeKey = 'remote';
const requests: Array<{ path: string; options?: { query?: Record<string, string>; headers?: Record<string, string>; signal?: AbortSignal } }> = [];
const responses: Response[] = [];
mock.module('@/lib/runtime-switch', () => ({ getRuntimeKey: () => runtimeKey }));
mock.module('@/lib/desktop', () => ({ getDesktopHomeDirectory: async () => '/local/home' }));
mock.module('@/contexts/runtimeAPIRegistry', () => ({ getRegisteredRuntimeAPIs: () => null }));
const fakeRuntimeFetchHandler = async (url: string, init?: RequestInit): Promise<Response> => {
  const parsed = new URL(url, 'http://ohpichamber.local');
  const query: Record<string, string> = {};
  parsed.searchParams.forEach((value, key) => {
    query[key] = value;
  });
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, key) => {
    headers[key] = value;
  });
  const options: { query?: Record<string, string>; headers?: Record<string, string>; signal?: AbortSignal } = {};
  if (Object.keys(query).length > 0) options.query = query;
  if (Object.keys(headers).length > 0) options.headers = headers;
  if (init?.signal) options.signal = init.signal;
  requests.push({ path: parsed.pathname, options });
  const response = responses.shift();
  if (!response) throw new Error('No response configured');
  return response;
};
installFakeRuntimeFetch(fakeRuntimeFetchHandler);
// Load after transport/runtime mocks: this intentionally tests the module boundary without an SDK.
const { hostFilesystem } = await import('./host-filesystem');

beforeEach(() => {
  resetFakeRuntimeFetch();
  installFakeRuntimeFetch(fakeRuntimeFetchHandler);
  runtimeKey = 'remote';
  requests.length = 0;
  responses.length = 0;
  hostFilesystem.resetRequests();
  hostFilesystem.setDirectory(undefined);
});
afterEach(() => hostFilesystem.resetRequests());

describe('Host filesystem boundary without an agent SDK', () => {
  test('remote homes come from the active Host, local desktop homes stay local', async () => {
    responses.push(Response.json({ home: '/remote/home' }));
    expect(await hostFilesystem.getFilesystemHome()).toBe('/remote/home');
    expect(requests[0].path).toBe('/api/fs/home');
    runtimeKey = 'local';
    expect(await hostFilesystem.getFilesystemHome()).toBe('/local/home');
    expect(requests).toHaveLength(1);
  });

  test('authoritative home failure is not an older Host omitting chat roots', async () => {
    responses.push(Response.json({
      type: 'urn:ohpichamber:problem:INTERNAL_ERROR',
      title: 'Host operation failed',
      status: 503,
      detail: 'Failed to stat directory.',
      code: 'INTERNAL_ERROR',
      retryable: true,
    }, { status: 503 }));
    await expect(hostFilesystem.getFilesystemHomeInfo()).rejects.toThrow('Failed to stat directory.');
    responses.push(Response.json({ home: '/home/user' }));
    expect(await hostFilesystem.getFilesystemHomeInfo()).toEqual({ home: '/home/user' });
    responses.push(Response.json({ home: 'relative' }));
    await expect(hostFilesystem.getFilesystemHomeInfo()).rejects.toThrow();
  });

  test('missing, unavailable and present directories remain distinct', async () => {
    responses.push(Response.json({
      type: 'urn:ohpichamber:problem:NOT_FOUND',
      title: 'Host request failed',
      status: 404,
      detail: 'Directory not found',
      code: 'NOT_FOUND',
      retryable: false,
      details: { reason: 'not-found' },
    }, { status: 404 }));
    expect(await hostFilesystem.getDirectoryAvailability('/missing')).toBe('missing');
    responses.push(Response.json({
      type: 'urn:ohpichamber:problem:FORBIDDEN',
      title: 'Host request failed',
      status: 403,
      detail: 'Access to directory denied',
      code: 'FORBIDDEN',
      retryable: false,
      details: { reason: 'os-permission' },
    }, { status: 403 }));
    expect(await hostFilesystem.getDirectoryAvailability('/locked')).toBe('unknown');
    responses.push(Response.json({ isDirectory: true }));
    expect(await hostFilesystem.getDirectoryAvailability('/present')).toBe('available');
  });

  test('search scopes its Host request and parses native filesystem hits', async () => {
    hostFilesystem.setDirectory('/repo/with space');
    responses.push(Response.json([{ name: 'src', path: 'C:\\repo\\with space\\src', relativePath: 'src' }]));
    expect(await hostFilesystem.searchFiles('sr', { type: 'directory', includeHidden: true, respectGitignore: false })).toEqual([
      { name: 'src', path: 'C:/repo/with space/src', relativePath: 'src' },
    ]);
    expect(requests[0]).toMatchObject({
      path: '/api/fs/search',
      options: {
        query: { directory: '/repo/with space', query: 'sr', type: 'directory', includeHidden: 'true', respectGitignore: 'false' },
      },
    });
    responses.push(Response.json(['legacy-sdk-path']));
    await expect(hostFilesystem.searchFiles('bad')).rejects.toThrow();
  });

  test('search propagates an already cancelled caller signal', async () => {
    const controller = new AbortController();
    controller.abort();
    responses.push(Response.json([]));
    await hostFilesystem.searchFiles('file', { directory: '/repo', signal: controller.signal });
    expect(requests[0].options?.signal?.aborted).toBe(true);
  });

  test('listing shares reads only until the Host request owner resets', async () => {
    const entries = [{ name: 'file.txt', path: '/repo/file.txt', isDirectory: false, isFile: true }];
    responses.push(Response.json({ entries }));
    expect(await hostFilesystem.listLocalDirectory('/repo')).toEqual(entries);
    expect(await hostFilesystem.listLocalDirectory('/repo')).toEqual(entries);
    expect(requests).toHaveLength(1);
    hostFilesystem.resetRequests();
    responses.push(Response.json({ entries: [] }));
    expect(await hostFilesystem.listLocalDirectory('/repo')).toEqual([]);
    expect(requests).toHaveLength(2);
  });

  test('a project directory creation refusal surfaces the Host problem detail', async () => {
    responses.push(Response.json({
      type: 'urn:ohpichamber:problem:INVALID_REQUEST',
      title: 'Host request failed',
      status: 400,
      detail: 'Path is required',
      code: 'INVALID_REQUEST',
      retryable: false,
    }, { status: 400 }));
    await expect(hostFilesystem.createDirectory('/x', { asProject: true })).rejects.toThrow('Path is required');
    expect(requests[0].path).toBe('/api/ohpichamber/directory');
  });

  test('a working-directory switch refusal surfaces the Host problem detail instead of the fallback', async () => {
    responses.push(Response.json({
      type: 'urn:ohpichamber:problem:INVALID_REQUEST',
      title: 'Host request failed',
      status: 400,
      detail: 'Directory is not readable',
      code: 'INVALID_REQUEST',
      retryable: false,
    }, { status: 400 }));
    await expect(hostFilesystem.setWorkingDirectory('/unreadable')).rejects.toThrow('Directory is not readable');
    responses.push(new Response('not json', { status: 500 }));
    const fallbackFailure = await hostFilesystem.setWorkingDirectory('/unreadable').then(
      () => { throw new Error('expected the switch to reject'); },
      (cause: unknown) => cause,
    );
    if (!(fallbackFailure instanceof Error)) throw new Error('expected an Error rejection');
    expect(fallbackFailure.message).not.toBe('Directory is not readable');
    expect(fallbackFailure.message.length).toBeGreaterThan(0);
  });
});
