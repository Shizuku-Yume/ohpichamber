import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { configureRuntimeUrlResolver, getRuntimeUrlResolver, setRuntimeUrlResolver } from '@/lib/runtime-url';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { selectAutoReviewRun, useAutoReviewStore, type AutoReviewRun } from './useAutoReviewStore';

const originalResolver = getRuntimeUrlResolver();
const originalFetch = globalThis.fetch;

type Seen = { method: string; path: string; directory: string | null };
let seen: Seen[] = [];

const problem = (status: number, detail: string, code = 'OPERATION_FAILED') => Response.json(
  { type: `urn:ohpichamber:problem:${code}`, title: 'Host operation failed', status, detail, code, retryable: status >= 500 },
  { status },
);
let answer: (request: Request) => Response | Promise<Response> = () => Response.json({ revision: 0, runs: [] });

const run = (sessionID: string, extra: Partial<AutoReviewRun> = {}): AutoReviewRun => ({
  originalSessionID: sessionID,
  reviewSessionID: `${sessionID}-review`,
  directory: '/repo',
  status: 'running',
  step: 'review',
  round: 0,
  maxRounds: 15,
  startedAt: 1,
  updatedAt: 1,
  ...extra,
});

const update = (revision: number, sessionID: string, value: AutoReviewRun | null, directory = '/repo') => ({
  revision,
  originalSessionID: sessionID,
  directory,
  run: value,
});

/** What a chat in `directory` shows for `sessionID`. */
const shown = (sessionID: string) => selectAutoReviewRun(sessionID)(useAutoReviewStore.getState());

beforeEach(() => {
  configureRuntimeUrlResolver({ apiBaseUrl: 'https://auto-review.example' });
  useAutoReviewStore.getState().resetForRuntimeSwitch();
  seen = [];
  answer = () => Response.json({ revision: 0, runs: [] });
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const directory = request.headers.get('x-ohpichamber-directory');
    seen.push({ method: request.method, path: url.pathname, directory: directory === null ? null : decodeURIComponent(directory) });
    return answer(request);
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  setRuntimeUrlResolver(originalResolver);
});

describe('auto-review projection', () => {
  test('a snapshot sets the host runs and an older broadcast does not undo a newer one', async () => {
    answer = () => Response.json({ revision: 5, runs: [run('ses_a')] });
    await useAutoReviewStore.getState().hydrate();
    expect(shown('ses_a')?.status).toBe('running');

    const store = useAutoReviewStore.getState();
    store.applyUpdate(update(7, 'ses_a', run('ses_a', { status: 'clean' })), getRuntimeKey());
    store.applyUpdate(update(6, 'ses_a', run('ses_a', { step: 'implement' })), getRuntimeKey());
    store.applyUpdate(update(4, 'ses_b', run('ses_b')), getRuntimeKey());
    expect(shown('ses_a')?.status).toBe('clean');
    expect(shown('ses_b')).toBeNull();

    store.applyUpdate(update(8, 'ses_a', null), getRuntimeKey());
    expect(useAutoReviewStore.getState().runs).toEqual({});
  });

  test('a failed hydrate leaves status error without masquerading as an empty list', async () => {
    answer = () => problem(503, 'offline');
    await expect(useAutoReviewStore.getState().hydrate()).rejects.toThrow();
    expect(useAutoReviewStore.getState().status).toBe('error');
    expect(useAutoReviewStore.getState().runs).toEqual({});
  });

  test('a successful hydrate marks status ready', async () => {
    answer = () => Response.json({ revision: 5, runs: [run('ses_a')] });
    await useAutoReviewStore.getState().hydrate();
    expect(useAutoReviewStore.getState().status).toBe('ready');
  });

  test('a failed hydrate after a successful one keeps the runs and reports error', async () => {
    answer = () => Response.json({ revision: 5, runs: [run('ses_a')] });
    await useAutoReviewStore.getState().hydrate();
    answer = () => problem(503, 'offline');
    await expect(useAutoReviewStore.getState().hydrate()).rejects.toThrow();
    expect(useAutoReviewStore.getState().status).toBe('error');
    expect(shown('ses_a')?.status).toBe('running');
  });

  test('a hydrate during runtime reset does not clobber the idle status', async () => {
    answer = () => Response.json({ revision: 5, runs: [run('ses_a')] });
    await useAutoReviewStore.getState().hydrate();
    useAutoReviewStore.getState().resetForRuntimeSwitch();
    expect(useAutoReviewStore.getState().status).toBe('idle');
  });

  test('a stop that the server refuses puts the run back and reports it', async () => {
    useAutoReviewStore.getState().applyUpdate(update(2, 'ses_a', run('ses_a')), getRuntimeKey());
    answer = (request) => (request.method === 'DELETE'
      ? problem(500, 'busy')
      : Response.json({ revision: 2, runs: [run('ses_a')] }));

    const removing = useAutoReviewStore.getState().removeRun('ses_a', '/repo');
    expect(shown('ses_a')).toBeNull();
    await expect(removing).rejects.toThrow('busy');
    expect(shown('ses_a')?.status).toBe('running');
    expect(seen.map((call) => `${call.method} ${call.path}`)).toEqual(['DELETE /api/auto-review/runs/ses_a', 'GET /api/auto-review']);
  });

  test('a refused start names the reason the server gave', async () => {
    answer = () => problem(409, 'an auto-review is already running for this session', 'CONFLICT');
    await expect(useAutoReviewStore.getState().startRun({
      originalSessionID: 'ses_a',
      reviewSessionID: 'ses_r',
      directory: '/repo',
      prompts: { reviewStart: 'r', reviewRules: 'rules', feedbackToImplementer: 'f', responseToReviewer: 'i' },
    })).rejects.toThrow('already running');
    expect(useAutoReviewStore.getState().runs).toEqual({});
  });
});
