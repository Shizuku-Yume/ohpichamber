import { beforeEach, describe, expect, mock, test } from 'bun:test';

import { installFakeRuntimeFetch, resetFakeRuntimeFetch } from '@/lib/test-runtime-fetch';

let fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;

installFakeRuntimeFetch((input, init) => fetchImpl(input, init));
mock.module('@/sync/sync-refs', () => ({ getAllSyncSessionMap: () => new Map() }));
mock.module('@/sync/session-ui-store', () => ({
  useSessionUIStore: { getState: () => ({ getDirectoryForSession: () => '/project' }) },
}));
mock.module('@/lib/host-filesystem', () => ({
  hostFilesystem: { getDirectory: () => '/fallback' },
}));

const { usePermissionStore } = await import('./permissionStore');
const { useUIStore } = await import('@/stores/useUIStore');
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

// The real runtimeFetch awaits async auth-header merging before the transport
// sees a request; one microtask is not enough for a fired call to reach it.
const flushTransport = async () => {
  for (let step = 0; step < 20; step += 1) await Promise.resolve();
};

describe('permission store server policy', () => {
  beforeEach(() => {
    usePermissionStore.getState().reset();
    usePermissionStore.setState({ legacyCandidate: null, legacyRuntimeKey: null });
    fetchImpl = async () => json({ sessions: {} });
    resetFakeRuntimeFetch();
    installFakeRuntimeFetch((input, init) => fetchImpl(input, init));
  });

  test('hydrates the authoritative server snapshot and marks the policy read', async () => {
    expect(usePermissionStore.getState().phase).toBe('unknown');
    fetchImpl = async () => json({ sessions: { root: true } });
    await usePermissionStore.getState().hydrate();
    expect(usePermissionStore.getState().modes).toEqual({ root: 'auto' });
    expect(usePermissionStore.getState().phase).toBe('ready');
  });

  test('an unread policy answers the configured default instead of claiming Ask', () => {
    // The store cannot know a mode it has not read; `ask` would claim a choice.
    expect(usePermissionStore.getState().getCurrentPermissionMode('root')).toBeNull();
    expect(usePermissionStore.getState().getSessionMode('root')).toBe(useUIStore.getState().permissionDefaultMode);
  });

  test('a session with no explicit mode follows the configured default after the read', async () => {
    // The server answers such a session with the current default, so the shield shows it too.
    const previousDefault = useUIStore.getState().permissionDefaultMode;
    useUIStore.setState({ permissionDefaultMode: 'auto' });
    try {
      fetchImpl = async () => json({ sessions: { manual: false }, modes: { manual: 'ask' }, revision: 1 });
      await usePermissionStore.getState().hydrate();
      expect(usePermissionStore.getState().getSessionMode('root')).toBe('auto');
      expect(usePermissionStore.getState().getSessionMode('manual')).toBe('ask');
    } finally {
      useUIStore.setState({ permissionDefaultMode: previousDefault });
    }
  });

  test('a failed read is an error phase, not a read policy with no modes', async () => {
    fetchImpl = async () => json({}, 503);
    await expect(usePermissionStore.getState().hydrate()).rejects.toThrow();
    expect(usePermissionStore.getState().phase).toBe('error');
    expect(usePermissionStore.getState().getCurrentPermissionMode('root')).toBeNull();
  });

  test('reads modes when the server has them and on/off as auto/ask when it does not', async () => {
    fetchImpl = async () => json({ sessions: { root: true, off: false }, modes: { root: 'auto', off: 'ask' }, revision: 1 });
    await usePermissionStore.getState().hydrate();
    expect(usePermissionStore.getState().modes).toEqual({ root: 'auto', off: 'ask' });
    expect(usePermissionStore.getState().getSessionMode('root')).toBe('auto');

    usePermissionStore.getState().reset();
    fetchImpl = async () => json({ sessions: { root: true, off: false } });
    await usePermissionStore.getState().hydrate();
    expect(usePermissionStore.getState().modes).toEqual({ root: 'auto', off: 'ask' });
  });

  test('preserves previous state when hydration fails', async () => {
    usePermissionStore.setState({ modes: { root: 'auto' }, loaded: true });
    fetchImpl = async () => json({}, 503);
    await expect(usePermissionStore.getState().hydrate()).rejects.toThrow();
    expect(usePermissionStore.getState().modes).toEqual({ root: 'auto' });
  });

  test('updates local state only after server persistence succeeds', async () => {
    fetchImpl = async () => json({}, 500);
    await expect(usePermissionStore.getState().setSessionMode('root', 'auto')).rejects.toThrow();
    expect(usePermissionStore.getState().modes).toEqual({});
  });

  test('a refused mode write surfaces the host problem detail in the thrown error', async () => {
    fetchImpl = async () => json({
      type: 'urn:ohpichamber:problem:FORBIDDEN',
      title: 'Host request failed',
      status: 403,
      detail: 'The approval policy is managed by the workspace administrator',
      code: 'FORBIDDEN',
      retryable: false,
    }, 403);
    const failure = await usePermissionStore.getState().setSessionMode('root', 'auto').catch((error) => error);
    expect(failure instanceof Error && failure.message).toBe('The approval policy is managed by the workspace administrator');
    expect(usePermissionStore.getState().modes).toEqual({});
  });

  test('sends the session directory for immediate pending reconciliation', async () => {
    let body: unknown;
    fetchImpl = async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return json({ sessions: { root: true } });
    };
    await usePermissionStore.getState().setSessionMode('root', 'auto');
    expect(body).toEqual({ mode: 'auto', enabled: true, directory: '/project' });
  });

  test('migrates a legacy local policy when the server has no policy yet', async () => {
    usePermissionStore.setState({ legacyCandidate: { root: true }, legacyRuntimeKey: null });
    const requests: string[] = [];
    fetchImpl = async (input) => {
      requests.push(input);
      return input.includes('/sessions/')
        ? json({ sessions: { root: true } })
        : json({ sessions: {} });
    };
    await usePermissionStore.getState().hydrate();
    expect(requests).toEqual(['/api/permission-auto-accept', '/api/permission-auto-accept/sessions/root']);
    expect(usePermissionStore.getState().modes).toEqual({ root: 'auto' });
    expect(usePermissionStore.getState().legacyCandidate).toBe(null);
  });

  test('rejects a hydration response from before reset', async () => {
    let resolveOld!: (response: Response) => void;
    const oldResponse = new Promise<Response>((resolve) => { resolveOld = resolve; });
    fetchImpl = async () => oldResponse;
    const oldHydration = usePermissionStore.getState().hydrate();
    await Promise.resolve();

    usePermissionStore.getState().reset();
    fetchImpl = async () => json({ sessions: { current: true }, revision: 2 });
    await usePermissionStore.getState().hydrate();
    resolveOld(json({ sessions: { stale: true }, revision: 1 }));
    await oldHydration;

    expect(usePermissionStore.getState().modes).toEqual({ current: 'auto' });
  });

  test('rejects a mutation response from before reset', async () => {
    let resolveOld!: (response: Response) => void;
    fetchImpl = async () => new Promise<Response>((resolve) => { resolveOld = resolve; });
    const mutation = usePermissionStore.getState().setSessionMode('stale', 'auto');
    await flushTransport();

    usePermissionStore.getState().reset();
    resolveOld(json({ sessions: { stale: true }, revision: 1 }));
    await mutation;

    expect(usePermissionStore.getState().modes).toEqual({});
    expect(usePermissionStore.getState().saving).toBe(false);
  });

  test('keeps the highest authoritative revision when mutations resolve out of order', async () => {
    const resolvers: Array<(response: Response) => void> = [];
    fetchImpl = async () => new Promise<Response>((resolve) => { resolvers.push(resolve); });
    const first = usePermissionStore.getState().setSessionMode('first', 'auto');
    const second = usePermissionStore.getState().setSessionMode('second', 'auto');
    await flushTransport();

    resolvers[1](json({ sessions: { first: true, second: true }, revision: 2 }));
    await second;
    resolvers[0](json({ sessions: { first: true }, revision: 1 }));
    await first;

    expect(usePermissionStore.getState().modes).toEqual({ first: 'auto', second: 'auto' });
    expect(usePermissionStore.getState().saving).toBe(false);
  });

  test('ignores an older broadcast revision', () => {
    usePermissionStore.getState().applySnapshot({ modes: { current: 'auto' }, revision: 4 });
    usePermissionStore.getState().applySnapshot({ modes: { stale: 'auto' }, revision: 3 });

    expect(usePermissionStore.getState().modes).toEqual({ current: 'auto' });
  });
});
