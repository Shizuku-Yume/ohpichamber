import { describe, expect, test } from 'bun:test';
import { mergeMetadataPatch } from './session-metadata-store.js';
import { buildLinkEntry, buildLinkPatch, createSessionLinker } from './session-link.js';

class TestError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const createLinker = (metadata = {}) => {
  const store = { metadata, writes: 0 };
  const linker = createSessionLinker({
    updateMetadata: async (_sessionId, decide) => {
      const patch = decide(store.metadata);
      if (!patch) return { metadata: store.metadata, changed: false };
      store.metadata = mergeMetadataPatch(store.metadata, patch);
      store.writes += 1;
      return { metadata: store.metadata, changed: true };
    },
    createError: (message, status) => new TestError(message, status),
    now: () => 42,
  });
  return { linker, store };
};

describe('buildLinkEntry', () => {
  test('a GitHub address becomes the GitHub entry, its path deciding pull or issue', () => {
    expect(buildLinkEntry({ url: 'https://github.com/acme/app/pull/7/files', title: 'Add search', kind: 'issue' }, 1).entry).toEqual({
      id: 'acme/app#7', number: 7, title: 'Add search', url: 'https://github.com/acme/app/pull/7/files', kind: 'pull', linkedAt: 1,
    });
    expect(buildLinkEntry({ url: 'https://github.com/acme/app/issues/12', title: 'Slow', kind: 'change' }, 1).entry.kind).toBe('issue');
  });

  test('an issue tracker address is an external link like any other service', () => {
    expect(buildLinkEntry({ url: 'https://linear.app/acme/issue/eng-12/search', title: 'Search', kind: 'issue' }, 1).entry).toEqual({
      id: 'link:https://linear.app/acme/issue/eng-12/search', kind: 'external', thread: 'issue', identifier: 'linear.app',
      title: 'Search', url: 'https://linear.app/acme/issue/eng-12/search', linkedAt: 1,
    });
  });

  test('any other service is stored as it was described', () => {
    expect(buildLinkEntry({ url: 'https://git.example.com/acme/app/-/merge_requests/42#note', title: 'Fix login', kind: 'change', identifier: '!42' }, 1).entry).toEqual({
      id: 'link:https://git.example.com/acme/app/-/merge_requests/42', kind: 'external', thread: 'change', identifier: '!42',
      title: 'Fix login', url: 'https://git.example.com/acme/app/-/merge_requests/42', linkedAt: 1,
    });
    expect(buildLinkEntry({ url: 'https://www.jira.example/browse/OPS-7', title: 'Outage', kind: 'issue' }, 1).entry.identifier).toBe('jira.example');
  });

  test('a GitHub discussion is an external link under the id and number the UI gives one it links', () => {
    expect(buildLinkEntry({ url: 'https://github.com/acme/app/discussions/5#discussioncomment-9', title: 'Idea', kind: 'issue' }, 1).entry).toEqual({
      id: 'link:https://github.com/acme/app/discussions/5', kind: 'external', thread: 'issue', identifier: '#5',
      title: 'Idea', url: 'https://github.com/acme/app/discussions/5', linkedAt: 1,
    });
    // Its address decides that it is no change, whatever kind the model gave.
    expect(buildLinkEntry({ url: 'https://github.com/acme/app/discussions/5', title: 'Idea', kind: 'change' }, 1).entry.thread).toBe('issue');
  });

  test('an external address keeps its path and query but drops the hash fragment', () => {
    const entry = buildLinkEntry({ url: 'https://git.example.cn/team/sub/app/-/merge_requests/600/diffs?commit_id=abc#note_1', title: 'MR', kind: 'change', identifier: '!600' }, 1).entry;
    expect(entry.id).toBe('link:https://git.example.cn/team/sub/app/-/merge_requests/600/diffs?commit_id=abc');
    expect(entry.url).toBe('https://git.example.cn/team/sub/app/-/merge_requests/600/diffs?commit_id=abc');
  });

  test('refuses what it cannot store', () => {
    expect(buildLinkEntry({ url: 'https://git.example.com/x', title: '', kind: 'change' }, 1).error).toEqual(expect.any(String));
    expect(buildLinkEntry({ url: 'https://git.example.com/x', title: 'T', kind: 'pull' }, 1).error).toEqual(expect.any(String));
    expect(buildLinkEntry({ url: 'file:///etc/passwd', title: 'T', kind: 'issue' }, 1).error).toEqual(expect.any(String));
    expect(buildLinkEntry(undefined, 1).error).toEqual(expect.any(String));
    // A non-object link is refused, never parsed here: the agent tool revives
    // the one stringified shape the transport produces (issue #4591), and this
    // stays the clear rejection for everything else.
    expect(buildLinkEntry('{"url":"https://github.com/acme/app/issues/9","title":"T","kind":"issue"}', 1).error).toEqual(expect.any(String));
    expect(buildLinkEntry(['https://github.com/acme/app/issues/9'], 1).error).toEqual(expect.any(String));
    expect(buildLinkEntry(null, 1).error).toEqual(expect.any(String));
  });
});

describe('session.link', () => {
  const pull = { url: 'https://github.com/acme/app/pull/7', title: 'Add search', kind: 'change' };

  test('links an issue tracker address as an external link', async () => {
    const { linker, store } = createLinker();
    const result = await linker.link({ sessionId: 's1', link: { url: 'https://linear.app/acme/issue/ENG-3', title: 'T', kind: 'issue' } });
    expect(result.linked).toMatchObject({ kind: 'external', identifier: 'linear.app' });
    expect(store.metadata.ohpichamber.linked_issues).toHaveLength(1);
  });

  test('appends to the links already there and keeps other metadata', async () => {
    const existing = { id: 'linear:ENG-1', identifier: 'ENG-1', title: 'Spec', url: 'https://linear.app/x', kind: 'linear', linkedAt: 1 };
    const { linker, store } = createLinker({ ohpichamber: { linked_issues: [existing], custom_field: { text: 'g' } } });
    const result = await linker.link({ sessionId: 's1', directory: '/repo', link: pull });

    expect(result.changed).toBe(true);
    expect(store.metadata.ohpichamber.custom_field).toEqual({ text: 'g' });
    expect(store.metadata.ohpichamber.linked_issues.map((entry) => entry.id)).toEqual(['linear:ENG-1', 'acme/app#7']);
  });

  test('linking the same thing again writes nothing', async () => {
    const { linker, store } = createLinker();
    await linker.link({ sessionId: 's1', link: pull });
    const again = await linker.link({ sessionId: 's1', link: pull });

    expect(again.changed).toBe(false);
    expect(store.writes).toBe(1);
  });

  test('a new title refreshes the entry in place, keeping its link time and what a picker recorded', () => {
    const entry = { id: 'acme/app#7', number: 7, title: 'Old', url: 'u', kind: 'pull', author: 'dev', linkedAt: 5 };
    const patch = buildLinkPatch({ ohpichamber: { linked_issues: [entry] } }, { id: 'acme/app#7', number: 7, title: 'New', url: 'u', kind: 'pull', linkedAt: 99 });
    expect(patch.ohpichamber.linked_issues).toEqual([{ ...entry, title: 'New', linkedAt: 5 }]);
  });

  test('linking a pull request again under another title and address refreshes the one entry', async () => {
    const { linker, store } = createLinker();
    await linker.link({ sessionId: 's1', link: { url: 'https://github.com/acme/app/pull/7', title: 'Add search', kind: 'change' } });
    await linker.link({ sessionId: 's1', link: { url: 'https://github.com/acme/app/pull/7/files', title: 'Add search v2', kind: 'change' } });

    expect(store.metadata.ohpichamber.linked_issues).toHaveLength(1);
    expect(store.metadata.ohpichamber.linked_issues.map((entry) => entry.title)).toEqual(['Add search v2']);
  });

  test('a bad call writes nothing', async () => {
    const { linker, store } = createLinker();
    await expect(linker.link({ sessionId: 's1', link: { url: 'nope', title: 'T', kind: 'issue' } })).rejects.toMatchObject({ status: 400 });
    await expect(linker.link({ sessionId: null, link: pull })).rejects.toMatchObject({ status: 400 });
    expect(store.writes).toBe(0);
  });
});

describe('session.unlink', () => {
  // As the UI and earlier agent links stored them.
  const pull = { id: 'acme/app#7', number: 7, title: 'Add search', url: 'https://github.com/acme/app/pull/7', kind: 'pull', author: 'dev', linkedAt: 1 };
  const otherPull = { id: 'acme/web#7', number: 7, title: 'Fix nav', url: 'https://github.com/acme/web/pull/7', kind: 'pull', linkedAt: 2 };
  const mr = { id: 'link:https://git.example.com/a/b/-/merge_requests/600', kind: 'external', thread: 'change', identifier: '!600', title: 'MR', url: 'https://git.example.com/a/b/-/merge_requests/600/diffs', linkedAt: 3 };
  const linear = { id: 'linear:ENG-3', kind: 'linear', provider: 'linear', identifier: 'ENG-3', title: 'Spec', url: 'https://linear.app/acme/issue/ENG-3/spec', linkedAt: 4 };
  const page = { id: 'link:https://docs.example.com/guide', kind: 'external', thread: 'issue', identifier: 'docs.example.com', title: 'Guide', url: 'https://docs.example.com/guide', linkedAt: 5 };
  const all = [pull, otherPull, mr, linear, page];
  const ids = (store) => store.metadata.ohpichamber.linked_issues.map((entry) => entry.id);

  test('a url removes its thread however the address was written, and keeps everything else', async () => {
    const { linker, store } = createLinker({ ohpichamber: { linked_issues: all, goal: { text: 'g' } } });
    const result = await linker.unlink({ sessionId: 's1', target: { url: 'https://github.com/acme/app/pull/7/files' } });
    expect(result).toMatchObject({ changed: true, unlinked: [{ id: 'acme/app#7', title: 'Add search', url: pull.url, kind: 'pull', number: 7 }] });
    expect(ids(store)).toEqual(['acme/web#7', mr.id, linear.id, page.id]);
    expect(store.metadata.ohpichamber.goal).toEqual({ text: 'g' });

    await linker.unlink({ sessionId: 's1', target: { url: 'https://git.example.com/a/b/-/merge_requests/600' } });
    await linker.unlink({ sessionId: 's1', target: { url: 'https://docs.example.com/guide/#intro' } });
    expect(ids(store)).toEqual(['acme/web#7', linear.id]);
  });

  test('a legacy linear entry still unlinks by its stored url and identifier', async () => {
    const { linker, store } = createLinker({ ohpichamber: { linked_issues: all } });
    const byUrl = await linker.unlink({ sessionId: 's1', target: { url: 'https://linear.app/acme/issue/ENG-3/spec' } });
    expect(byUrl.unlinked).toEqual([expect.objectContaining({ id: 'linear:ENG-3', kind: 'linear' })]);
    expect(ids(store)).toEqual([pull.id, otherPull.id, mr.id, page.id]);

    const { linker: second, store: secondStore } = createLinker({ ohpichamber: { linked_issues: all } });
    await second.unlink({ sessionId: 's1', target: { identifier: 'eng-3' } });
    expect(ids(secondStore)).toEqual([pull.id, otherPull.id, mr.id, page.id]);
  });

  test('an identifier removes the one link it names, in any case', async () => {
    const { linker, store } = createLinker({ ohpichamber: { linked_issues: all } });
    await linker.unlink({ sessionId: 's1', target: { identifier: '!600' } });
    await linker.unlink({ sessionId: 's1', target: { identifier: 'acme/web#7' } });
    expect(ids(store)).toEqual(['acme/app#7', linear.id, page.id]);
  });

  test('an id-only stored link is reported without inventing fields or removing an unvalidated record', async () => {
    const { linker, store } = createLinker({ ohpichamber: { linked_issues: [{ id: 'legacy' }] } });
    const result = await linker.unlink({ sessionId: 's1', target: { identifier: 'LEGACY' } });
    expect(result).toMatchObject({ changed: false, unlinked: [{ id: 'legacy' }] });
    expect(ids(store)).toEqual(['legacy']);
  });

  test('an identifier that names several links removes none and asks for the url', async () => {
    const { linker, store } = createLinker({ ohpichamber: { linked_issues: all } });
    await expect(linker.unlink({ sessionId: 's1', target: { identifier: '#7' } })).rejects.toMatchObject({ status: 409 });
    expect(store.writes).toBe(0);
  });

  test('#N names GitHub threads only, never a merge request the composer stored', async () => {
    const composerMr = { id: 'git.example.com:a/b#7', number: 7, title: 'MR', url: 'https://git.example.com/a/b/-/merge_requests/7', kind: 'pull', linkedAt: 6 };
    const { linker, store } = createLinker({ ohpichamber: { linked_issues: [pull, composerMr] } });
    await linker.unlink({ sessionId: 's1', target: { identifier: '#7' } });
    expect(ids(store)).toEqual(['git.example.com:a/b#7']);
  });

  test('nothing to remove is an error that lists what is linked', async () => {
    const { linker, store } = createLinker({ ohpichamber: { linked_issues: [pull] } });
    const missing = linker.unlink({ sessionId: 's1', target: { url: 'https://github.com/acme/app/pull/8' } });
    await expect(missing).rejects.toMatchObject({ status: 404 });
    await expect(missing).rejects.toThrow(pull.url);
    await expect(linker.unlink({ sessionId: 's1', target: {} })).rejects.toMatchObject({ status: 400 });
    await expect(linker.unlink({ sessionId: null, target: { identifier: '#7' } })).rejects.toMatchObject({ status: 400 });
    expect(store.writes).toBe(0);
  });
});
