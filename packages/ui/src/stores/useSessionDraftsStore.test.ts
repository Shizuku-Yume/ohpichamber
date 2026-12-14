import { afterEach, describe, expect, test } from 'bun:test';

import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import type { AttachedFile } from '@/stores/types/sessionTypes';
import { getDeferredSafeStorage } from '@/stores/utils/safeStorage';
import { forgetSessionDraftComposerAttachments, hasUnsyncedSessionDraft, useSessionDraftsStore, type SessionDraft } from './useSessionDraftsStore';

const originalFetch = globalThis.fetch;
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const image: AttachedFile = { id: 'img', file: new File([], 'shot.png'), filename: 'shot.png', mimeType: 'image/png', size: 8, source: 'local', dataUrl: PNG };
const content = (text: string) => ({ directory: '/repo', projectId: 'p1', text, mentions: [], attachments: [image] });

type SentBody = { directory?: string; text?: string; attachments?: Array<{ id: string; dataUrl?: string }> };
type RecordedRequest = { method: string; path: string; body: SentBody | null };

const serve = (online: () => boolean, requests: RecordedRequest[]) => {
  const stored = new Map<string, SessionDraft>();
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://host').pathname;
    const method = init?.method ?? 'GET';
    const body: SentBody | null = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ method, path, body });
    if (!online()) throw new TypeError('Failed to fetch');
    if (method === 'GET') return new Response(JSON.stringify({ drafts: [...stored.values()] }));
    const id = path.split('/').at(-1) ?? '';
    if (method === 'DELETE') {
      stored.delete(id);
      return new Response(JSON.stringify({ deleted: true }));
    }
    const draft: SessionDraft = {
      id, directory: String(body?.directory), projectId: 'p1', text: String(body?.text), mentions: [],
      attachments: (body?.attachments ?? []).map(({ id }) => ({
        id, filename: 'shot.png', mimeType: 'image/png', size: 8, kind: 'data',
      })),
      createdAt: 1, updatedAt: 2,
    };
    stored.set(id, draft);
    return new Response(JSON.stringify({ draft }));
  }, originalFetch);
};

afterEach(async () => {
  await useSessionDraftsStore.getState().discard('d1').catch(() => undefined);
  await useSessionDraftsStore.getState().discard('d2').catch(() => undefined);
  useSessionDraftsStore.setState({ drafts: [], runtimeKey: null });
  globalThis.fetch = originalFetch;
});

describe('a new session draft the server did not get', () => {
  test('keeps a row with its text and is sent again once the server answers', async () => {
    let online = false;
    const requests: RecordedRequest[] = [];
    serve(() => online, requests);
    const store = useSessionDraftsStore.getState();

    await expect(store.save('d1', content('Fix the login page'))).rejects.toThrow();

    expect(hasUnsyncedSessionDraft('d1')).toBe(true);
    expect(useSessionDraftsStore.getState().drafts).toMatchObject([{ id: 'd1', text: 'Fix the login page', attachments: [{ kind: 'data' }] }]);
    expect(useSessionDraftsStore.getState().runtimeKey).toBe(getRuntimeKey());
    const kept = JSON.parse(getDeferredSafeStorage().getItem('ohpichamber.sessionDrafts.unsynced.v1') ?? '[]');
    expect(kept).toMatchObject([{ draft: { id: 'd1', text: 'Fix the login page' }, body: { attachments: [{ id: 'aimg' }] } }]);
    expect(kept[0].body.attachments[0].dataUrl).toBeUndefined();

    useSessionDraftsStore.setState({ drafts: [], runtimeKey: null });
    await store.load();
    expect(useSessionDraftsStore.getState().drafts.map((draft) => draft.id)).toEqual(['d1']);

    online = true;
    requests.length = 0;
    await store.load();
    expect(useSessionDraftsStore.getState().drafts.map((draft) => draft.id)).toEqual(['d1']);
    await useSessionDraftsStore.getState().move('d1', '/repo');

    const puts = requests.filter((request) => request.method === 'PUT');
    expect(puts[0]?.body).toMatchObject({ text: 'Fix the login page', attachments: [{ id: 'aimg', dataUrl: PNG }] });
    expect(hasUnsyncedSessionDraft('d1')).toBe(false);
    expect(getDeferredSafeStorage().getItem('ohpichamber.sessionDrafts.unsynced.v1')).toBeNull();
    expect(useSessionDraftsStore.getState().drafts).toMatchObject([{ id: 'd1', updatedAt: 2 }]);
  });

  test('loses its row when the user throws it away offline', async () => {
    serve(() => false, []);
    await useSessionDraftsStore.getState().save('d2', content('Draft')).catch(() => undefined);
    await useSessionDraftsStore.getState().discard('d2');

    expect(hasUnsyncedSessionDraft('d2')).toBe(false);
    expect(useSessionDraftsStore.getState().drafts).toEqual([]);
  });
});

describe('server attachment identity across saves', () => {
  const open = () => {
    const requests: RecordedRequest[] = [];
    serve(() => true, requests);
    const stored: SessionDraft = {
      id: 'd1', directory: '/repo', projectId: 'p1', text: 'See [shot.png]', mentions: [],
      attachments: ['first', 'second'].map((id) => ({ id, filename: 'shot.png', mimeType: 'image/png', size: 8, kind: 'data' })),
      createdAt: 1, updatedAt: 2,
    };
    useSessionDraftsStore.setState({ drafts: [stored], runtimeKey: getRuntimeKey() });
    forgetSessionDraftComposerAttachments(stored.id);
    return () => requests.filter((request) => request.method === 'PUT').map((request) => request.body?.attachments);
  };

  test('snapshots pending ids before queued writes and never revives an explicitly removed namesake', async () => {
    const puts = open();
    const { save } = useSessionDraftsStore.getState();
    const first = { ...image, id: 'restored-1', draftAttachmentId: 'first' };
    const second = { ...image, id: 'restored-2', draftAttachmentId: 'second' };
    const edit = content('See [shot.png]');
    await Promise.all([
      save('d1', { ...edit, attachments: [] }),
      save('d1', { ...edit, attachments: [first] }),
      save('d1', { ...edit, attachments: [second] }),
      save('d1', { ...edit, attachments: [] }),
    ]);
    expect(puts().map((files) => files?.map((file) => file.id))).toEqual([
      ['first', 'second'], ['first', 'second'], ['second'], [],
    ]);
    for (const files of puts()) for (const file of files ?? []) expect(file.dataUrl).toBeUndefined();
  });

  test('keeps a pending upload by stable id, sends its bytes once and honors removal', async () => {
    const requests: RecordedRequest[] = [];
    serve(() => true, requests);
    const { save } = useSessionDraftsStore.getState();
    await Promise.all([
      save('d2', content('first')),
      save('d2', { ...content('edited'), attachments: [{ ...image, dataUrl: '' }] }),
      save('d2', { ...content('without image'), attachments: [] }),
    ]);
    const attachments = requests.map((request) => request.body?.attachments);
    expect(attachments[0]).toMatchObject([{ id: 'aimg', dataUrl: PNG }]);
    expect(attachments[1]?.[0]?.id).toBe('aimg');
    expect(attachments[1]?.[0]?.dataUrl).toBeUndefined();
    expect(attachments[2]).toEqual([]);
  });

  test('never carries stored images into a different workspace or a queued write into a new runtime', async () => {
    const puts = open();
    const { save } = useSessionDraftsStore.getState();
    await save('d1', { ...content('other'), directory: '/elsewhere', attachments: [] });
    expect(puts()).toEqual([[]]);
    const original = { runtimeKey: getRuntimeKey(), apiBaseUrl: getRuntimeApiBaseUrl() };
    const queued = save('d1', content('never send elsewhere'));
    try {
      switchRuntimeEndpoint({ runtimeKey: 'other', apiBaseUrl: 'https://other.invalid' });
      await queued;
      expect(puts()).toEqual([[]]);
    } finally {
      switchRuntimeEndpoint(original);
    }
  });
});
