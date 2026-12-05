import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { HostRequestError } from '@/lib/hostProblem';
import { installFakeRuntimeFetch, resetFakeRuntimeFetch } from '@/lib/test-runtime-fetch';

let requestCount = 0;
let requestPaths: string[] = [];
type GrantBody = { callId?: string; sources: string[] };
let lastGrantBody: GrantBody | null = null;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
);
const fakeHandler = async (url: string, init?: RequestInit) => {
  const path = url.split('?')[0];
  requestPaths.push(path);
  if (path === '/api/fs/stat') {
    return new Response(JSON.stringify({ isFile: true, size: PNG.byteLength }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (path === '/api/fs/raw') {
    return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
  }
  requestCount += 1;
  const body = JSON.parse(String(init?.body)) as GrantBody;
  lastGrantBody = body;
  return new Response(JSON.stringify({
    results: body.sources.map((source) => ({ source, status: 'ready', path: `/repo/${source}` })),
  }), { status: 200, headers: { 'content-type': 'application/json' } });
};
const resolver = {
  api: (path: string, query?: Record<string, string | number | boolean | null | undefined>) => {
    if (!query) return path;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === null || value === undefined) continue;
      params.set(key, String(value));
    }
    const serialized = params.toString();
    return serialized ? `${path}?${serialized}` : path;
  },
  authenticatedAsset: (path: string, query: Record<string, string | undefined>) => {
    const params = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => Boolean(entry[1])));
    return `${path}?${params}`;
  },
};

mock.module('@/lib/runtime-url', () => ({ getRuntimeUrlResolver: () => resolver, configureRuntimeUrlResolver: () => { } }));

beforeEach(() => {
  resetFakeRuntimeFetch();
  installFakeRuntimeFetch(fakeHandler);
});

class TestFileReader {
  result: string | ArrayBuffer | null = null;
  error: DOMException | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((buffer) => {
      this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString('base64')}`;
      this.onload?.();
    }).catch((error) => {
      this.error = error as DOMException;
      this.onerror?.();
    });
  }
}

globalThis.FileReader = TestFileReader as unknown as typeof FileReader;

const {
  getPreparedMarkdownImageUrl,
  ImageGrantRequestError,
  loadPreparedImageAsDataUrl,
  prepareLocalMarkdownImages,
  resolveWorkspaceMarkdownImageSource,
} = await import('./markdownImageAssets');

describe('Markdown image asset preparation', () => {
  test('names the page whose images it prepares, apart from the same images in text', async () => {
    requestCount = 0;
    const request = { sources: ['poster.png'], directory: '/repo', sessionId: 'ses_page', messageId: 'msg_page', signal: new AbortController().signal };

    await prepareLocalMarkdownImages({ ...request, callId: 'call_1' });
    expect(lastGrantBody).toMatchObject({ callId: 'call_1', sources: ['poster.png'] });
    await prepareLocalMarkdownImages(request);

    expect(requestCount).toBe(2);
  });

  test('reuses preparation for one thousand messages after virtualized remounts', async () => {
    requestCount = 0;
    const requests = Array.from({ length: 1000 }, (_, index) => ({
      sources: [`${index}.png`],
      directory: '/repo',
      sessionId: 'ses_long',
      messageId: `msg_${index}`,
      signal: new AbortController().signal,
    }));

    for (const request of requests) await prepareLocalMarkdownImages(request);
    for (const request of requests) await prepareLocalMarkdownImages(request);

    expect(requestCount).toBe(1000);
  });

  test('reuses the existing authenticated raw-file asset URL', () => {
    const url = getPreparedMarkdownImageUrl({
      status: 'ready',
      path: '/tmp/opencode/image.png',
      outsideFileGrant: 'grant-1',
    }, '/repo');

    expect(url).toContain('/api/fs/raw?');
    expect(url).toContain('path=%2Ftmp%2Fopencode%2Fimage.png');
    expect(url).toContain('outsideFileGrant=grant-1');
  });

  test('loads a workspace image through the local filesystem bridge', async () => {
    requestPaths = [];

    const url = await resolveWorkspaceMarkdownImageSource(
      'screens/image.png',
      '/repo',
      new AbortController().signal,
    );

    expect(url.startsWith('data:image/png;base64,')).toBe(true);
    expect(requestPaths).toEqual(['/api/fs/stat', '/api/fs/raw']);
  });

  test('reads a prepared image as a data URL for an opaque page', async () => {
    const url = await loadPreparedImageAsDataUrl(
      { status: 'ready', path: '/repo/image.png' },
      '/repo',
      new AbortController().signal,
    );
    expect(url.startsWith('data:image/png;base64,')).toBe(true);
  });

  test('carries the status and server detail a render-page grant failed with', () => {
    const refusal = new HostRequestError({
      type: 'urn:ohpichamber:problem:INVALID_REQUEST',
      title: 'Host request failed',
      status: 400,
      detail: 'The page names more images than the budget allows',
      code: 'INVALID_REQUEST',
      retryable: false,
    });
    const error = new ImageGrantRequestError(refusal);
    expect(error.status).toBe(400);
    expect(error.message).toBe('The page names more images than the budget allows');
  });
});
