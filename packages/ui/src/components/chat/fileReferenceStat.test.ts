import { afterEach, describe, expect, test } from 'bun:test';

import { fileReferenceExists, findUniqueFileByName } from './fileReferenceStat';

const originalFetch = globalThis.fetch;

const calls: Array<{ url: string; headers: Headers }> = [];

const stubFetchWith = (respond: () => Response) => {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    const headers = new Headers(init?.headers);
    calls.push({ url, headers });
    return respond();
    // SAFETY: the stub preserves the fetch signature; every caller in this
    // file restores globalThis.fetch in afterEach.
  }) as typeof fetch;
};

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('fileReferenceExists directory scoping (issue 3019)', () => {
  test('keeps edge spaces in stat requests and cache keys', async () => {
    stubFetchWith(() => Response.json({ exists: true }));
    for (const path of ['/spaces-test/report.md', '/spaces-test/  report.md', '/spaces-test/report.md  ']) {
      expect(await fileReferenceExists(path, '/spaces-test')).toBe(true);
    }
    expect(calls.map(({ url }) => new URL(url, 'http://localhost').searchParams.get('path'))).toEqual([
      '/spaces-test/report.md', '/spaces-test/  report.md', '/spaces-test/report.md  ',
    ]);
  });

  test('sends the session directory on the stat probe', async () => {
    stubFetchWith(() => new Response(JSON.stringify({ path: '/repo-b/src/index.ts', isFile: true, size: 12 }), { status: 200 }));

    const exists = await fileReferenceExists('/repo-b/src/index.ts', '/repo-b');

    expect(exists).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/fs/stat?path=%2Frepo-b%2Fsrc%2Findex.ts&optional=true&directory=%2Frepo-b');
    expect(calls[0].headers.has('x-ohpichamber-directory')).toBe(false);
    expect(calls[0].headers.has('x-opencode-directory')).toBe(false);
  });

  test('treats a workspace rejection under one directory as unknown under another directory', async () => {
    // Directory A resolves the workspace on the server (the browsed
    // lastDirectory), so the probe for a path under B is rejected with 400
    // and resolves false. The same path probed under B itself must issue a
    // fresh request rather than reuse A's cached rejection.
    stubFetchWith(() => {
      const directoryHint = new URL(calls[calls.length - 1]?.url ?? '', 'http://localhost').searchParams.get('directory');
      if (directoryHint !== '/repo-b') {
        return new Response(JSON.stringify({ error: 'Path is outside of active workspace' }), { status: 400 });
      }
      return new Response(JSON.stringify({ path: '/repo-b/lib/main.ts', isFile: true, size: 12 }), { status: 200 });
    });

    const rejectedUnderA = await fileReferenceExists('/repo-b/lib/main.ts', '/repo-a');
    const acceptedUnderB = await fileReferenceExists('/repo-b/lib/main.ts', '/repo-b');

    expect(rejectedUnderA).toBe(false);
    expect(acceptedUnderB).toBe(true);
    expect(calls).toHaveLength(2);
  });

  test('evicts a 503 answer so the probe runs again when the share returns', async () => {
    let unreachable = true;
    stubFetchWith(() => {
      if (unreachable) return new Response(JSON.stringify({ error: { code: 'DIRECTORY_UNREACHABLE' } }), { status: 503 });
      return new Response(JSON.stringify({ path: '/share-eject/eject-lib.ts', isFile: true, size: 4 }), { status: 200 });
    });

    const whileDown = await fileReferenceExists('/share-eject/eject-lib.ts', '/share-eject');
    unreachable = false;
    const afterReturn = await fileReferenceExists('/share-eject/eject-lib.ts', '/share-eject');

    expect(whileDown).toBe(false);
    expect(afterReturn).toBe(true);
    expect(calls).toHaveLength(2);
  });

  test('evicts a dropped connection so the next probe retries instead of caching missing', async () => {
    let drop = true;
    stubFetchWith(() => {
      if (drop) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ path: '/share-drop/drop-lib.ts', isFile: true, size: 4 }), { status: 200 });
    });

    const whileDown = await fileReferenceExists('/share-drop/drop-lib.ts', '/share-drop');
    drop = false;
    const afterReturn = await fileReferenceExists('/share-drop/drop-lib.ts', '/share-drop');

    expect(whileDown).toBe(false);
    expect(afterReturn).toBe(true);
    expect(calls).toHaveLength(2);
  });

  test('keeps caching a definitive missing answer', async () => {
    stubFetchWith(() => new Response(JSON.stringify({ exists: false }), { status: 200 }));

    await fileReferenceExists('/share/gone.ts', '/share');
    const again = await fileReferenceExists('/share/gone.ts', '/share');

    expect(again).toBe(false);
    expect(calls).toHaveLength(1);
  });

  test('serves a repeated probe under the same directory from the cache', async () => {
    stubFetchWith(() => new Response(JSON.stringify({ path: '/repo-c/lib.ts', isFile: true, size: 4 }), { status: 200 }));

    await fileReferenceExists('/repo-c/lib.ts', '/repo-c');
    const warm = await fileReferenceExists('/repo-c/lib.ts', '/repo-c');

    expect(warm).toBe(true);
    expect(calls).toHaveLength(1);
  });
});

describe('findUniqueFileByName directory scoping', () => {
  test('sends the directory as the query and never an engine header', async () => {
    stubFetchWith(() => new Response(JSON.stringify({ paths: ['src/Renderer.tsx'] }), { status: 200 }));

    await expect(findUniqueFileByName('Renderer.tsx', '/repo-b')).resolves.toBe('src/Renderer.tsx');

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/fs/find-by-name?name=Renderer.tsx&directory=%2Frepo-b');
    expect(calls[0].headers.has('x-ohpichamber-directory')).toBe(false);
    expect(calls[0].headers.has('x-opencode-directory')).toBe(false);
  });
});
