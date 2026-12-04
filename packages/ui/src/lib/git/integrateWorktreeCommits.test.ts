import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { Window } from 'happy-dom';
import { z } from 'zod';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement,
  Event: browser.Event, CustomEvent: browser.CustomEvent, localStorage: browser.localStorage,
});

const { switchRuntimeEndpoint } = await import('@/lib/runtime-switch');
const {
  abortIntegrate,
  computeIntegratePlan,
  continueIntegrate,
  integrateWorktreeCommits,
  listIntegrateConflicts,
} = await import('./integrateWorktreeCommits');

const plan = { repoRoot: '/repo', sourceBranch: 'task', targetBranch: 'main', commits: ['aaaa1111'] };
const state = {
  repoRoot: '/repo',
  tempWorktreePath: '/tmp/oc-integrate-x',
  revision: 1,
  sourceBranch: 'task',
  targetBranch: 'main',
  targetSha: 'bbbb2222',
  pickBase: 'cccc3333',
  commits: ['aaaa1111'],
  skippedCommits: [],
  remainingCommits: ['aaaa1111'],
  currentCommit: 'aaaa1111',
};
const conflict = {
  kind: 'conflict',
  state,
  details: { statusPorcelain: '', unmergedFiles: [], diff: '', currentPatchMeta: '', currentPatch: '' },
};

let server: Server | null = null;
let status = 200;
let payloadText = '{}';
const requests: Array<{ path: string; bodyText: string }> = [];

const readBodyText = async (request: import('node:http').IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
};

const addressSchema = z.object({ port: z.number() });


const integrateRequests = () => requests.filter((request) => request.path.startsWith('/api/git/integrate/'));

const requestBody = (index: number) => JSON.parse(integrateRequests()[index]?.bodyText ?? 'null');


beforeEach(async () => {
  requests.length = 0;
  status = 200;
  payloadText = '{}';
  server = createServer((request, response) => {
    void (async () => {
      requests.push({ path: request.url ?? '', bodyText: await readBodyText(request) });
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(payloadText);
    })();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = addressSchema.parse(server.address());
  switchRuntimeEndpoint({ apiBaseUrl: `http://127.0.0.1:${port}`, runtimeKey: `integrate-${port}` });
});

afterEach(async () => {
  server?.close();
  if (server) await once(server, 'close').catch(() => undefined);
  server = null;
});

describe('integrateWorktreeCommits API client', () => {
  test('computes a plan through the integrate route and parses it', async () => {
    payloadText = JSON.stringify(plan);
    await expect(computeIntegratePlan({ repoRoot: '/repo', sourceBranch: 'task', targetBranch: 'main' })).resolves.toEqual(plan);
    expect(integrateRequests().map((request) => request.path)).toEqual(['/api/git/integrate/plan']);
    expect(requestBody(0)).toEqual({ repoRoot: '/repo', sourceBranch: 'task', targetBranch: 'main' });
  });

  test('parses success with the server-reported session move', async () => {
    payloadText = JSON.stringify({ kind: 'success', moved: 1, sessionsMoved: 2, sessionsDirectory: '/repo' });
    await expect(integrateWorktreeCommits(plan)).resolves.toEqual({ kind: 'success', moved: 1, sessionsMoved: 2, sessionsDirectory: '/repo' });
    expect(integrateRequests().map((request) => request.path)).toEqual(['/api/git/integrate/run']);
    expect(requestBody(0)).toEqual({ plan });
  });

  test('lists conflicts and posts abort and continue revisions', async () => {
    payloadText = JSON.stringify([conflict]);
    await expect(listIntegrateConflicts('/repo')).resolves.toEqual([conflict]);
    payloadText = JSON.stringify({ kind: 'aborted', sessionsMoved: 1, sessionsDirectory: '/repo' });
    await expect(abortIntegrate(state)).resolves.toEqual({ kind: 'aborted', sessionsMoved: 1, sessionsDirectory: '/repo' });
    payloadText = JSON.stringify({ kind: 'success', moved: 1, kept: true });
    await expect(continueIntegrate(state)).resolves.toEqual({ kind: 'success', moved: 1, kept: true });
    expect(integrateRequests().map((request) => request.path)).toEqual([
      '/api/git/integrate/conflicts',
      '/api/git/integrate/abort',
      '/api/git/integrate/continue',
    ]);
    expect(requestBody(0)).toEqual({ directory: '/repo' });
    expect(requestBody(1)).toEqual({ state });
    expect(requestBody(2)).toEqual({ state });
  });

  test('rejects a malformed success payload instead of treating it as authoritative', async () => {
    payloadText = JSON.stringify({ kind: 'success', moved: 'one' });
    await expect(integrateWorktreeCommits(plan)).rejects.toThrow();
  });

  test('surfaces the server error message', async () => {
    status = 400;
    payloadText = JSON.stringify({
      type: 'urn:ohpichamber:problem:OPERATION_FAILED',
      title: 'Host operation failed',
      status: 400,
      detail: 'Target branch has local changes',
      code: 'OPERATION_FAILED',
      retryable: false,
    });
    await expect(integrateWorktreeCommits(plan)).rejects.toThrow('Target branch has local changes');
  });
});
