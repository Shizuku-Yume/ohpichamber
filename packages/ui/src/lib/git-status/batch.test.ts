import { expect, test } from 'bun:test';
import { getGitStatus } from '../gitApiHttp';

test('a folder that stops being a repository keeps a complete, safe Changes status', async () => {
  const earlierFetch = globalThis.fetch;
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const events = new EventTarget();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(events, { location: { origin: 'http://localhost' } }),
  });
  try {
    const removed = { isGitRepository: false, files: [], branch: null, ahead: 0, behind: 0 };
    globalThis.fetch = Object.assign(async () => Response.json(removed), earlierFetch);
    const status = await getGitStatus('/former-worktree');
    expect(status).toEqual({
      current: null, tracking: null, unborn: false, ahead: 0, behind: 0, aheadBase: null, files: [], isClean: true,
    });
    globalThis.fetch = Object.assign(async () => Response.json({ files: [] }), earlierFetch);
    await expect(getGitStatus('/malformed')).rejects.toThrow();
    globalThis.fetch = Object.assign(async () => Response.json(removed), earlierFetch);
    expect(await getGitStatus('/malformed')).toEqual(status);
  } finally {
    globalThis.fetch = earlierFetch;
    if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
