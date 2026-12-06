import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { readHostError } from './hostProblem';
import type { Spy } from 'bun:test';
import type { JsonValue } from '@ohpichamber/agent-contract';

import { getDefaultMagicPromptTemplate, loadMagicPrompts, resolveMagicPromptTemplate } from './magicPrompts';
import { switchRuntimeEndpoint } from './runtime-switch';

type Call = { url: URL; headers: Headers };

const json = (body: JsonValue, status = 200): Response => (
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
);

let calls: Call[] = [];
let respond: () => Response = () => json({ version: 1, overrides: {} });
let request: Spy<typeof fetch>;

beforeEach(() => {
  calls = [];
  switchRuntimeEndpoint({ apiBaseUrl: 'https://runtime-a.test', runtimeKey: 'runtime-a' });
  request = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    // A runtime switch refreshes its URL token; that request is not under test.
    if (url.pathname === '/auth/url-token') return json({ token: 'test-url-token', expiresAt: Date.now() + 60_000 });
    calls.push({ url, headers: new Headers(init?.headers) });
    return respond();
  });
});

afterEach(() => {
  request.mockRestore();
});

describe('resolveMagicPromptTemplate', () => {
  test('takes project, then global, then built-in text, and an empty override is a value', () => {
    const layers = {
      project: new Map([['plan.todo.instructions', '']]),
      global: new Map([['plan.todo.visible', 'global todo'], ['plan.todo.instructions', 'global steps']]),
    };

    expect(resolveMagicPromptTemplate(layers, 'plan.todo.instructions')).toEqual({ template: '', source: 'project' });
    expect(resolveMagicPromptTemplate(layers, 'plan.todo.visible')).toEqual({ template: 'global todo', source: 'global' });
    expect(resolveMagicPromptTemplate(layers, 'plan.improve.visible')).toEqual({
      template: getDefaultMagicPromptTemplate('plan.improve.visible'),
      source: 'builtin',
    });
  });
});

describe('loadMagicPrompts', () => {
  test('reads the prompts of the directory as sessionDirectory, so a space folder stays on the host', async () => {
    respond = () => json({ version: 1, overrides: { 'plan.todo.visible': 'Project: {{todo_text}}' } });

    const prompts = await loadMagicPrompts('/spaces/space-1/repo');

    expect(prompts.render('plan.todo.visible', { todo_text: 'ship it' })).toBe('Project: ship it');
    expect(prompts.render('plan.improve.visible', { plan_title: 'X' })).toContain('X');
    expect(calls).toHaveLength(1);
    expect([...calls[0].url.searchParams.entries()]).toEqual([['sessionDirectory', '/spaces/space-1/repo']]);
    expect(calls[0].headers.has('x-ohpichamber-directory')).toBe(false);
    expect(calls[0].headers.has('x-opencode-directory')).toBe(false);
  });

  test('a failed or malformed read rejects instead of giving built-in text', async () => {
    respond = () => json({ type: 'urn:ohpichamber:problem:CONFLICT', title: 'Host request failed', status: 409, detail: 'Magic prompts in /work/repo/.ohpichamber/project.json cannot be read', code: 'CONFLICT', retryable: false, details: { reason: 'project_prompts_invalid' } }, 409);
    await expect(loadMagicPrompts('/work/repo')).rejects.toThrow('cannot be read');

    respond = () => json({ version: 1, overrides: { 'plan.todo.visible': 5 } });
    await expect(loadMagicPrompts('/work/repo')).rejects.toThrow();
  });

  test('a malformed or partial error body is handled through the shared host-problem fallback', async () => {
    const bodies: Array<{ label: string; body: unknown }> = [
      { label: 'missing detail', body: { type: 'urn:ohpichamber:problem:CONFLICT', title: 'Host request failed', status: 409, code: 'CONFLICT', retryable: false } },
      { label: 'wrong shape', body: { detail: 'plain legacy error object without problem fields' } },
      { label: 'mismatched urn type', body: { type: 'urn:ohpichamber:problem:INTERNAL_ERROR', title: 'Host request failed', status: 409, detail: 'type does not match code', code: 'CONFLICT', retryable: false } },
      { label: 'non-json object', body: 'not a json object at all' },
    ];
    for (const { label, body } of bodies) {
      // SAFETY: The fixture bodies intentionally include non-JSON-value shapes to probe malformed responses.
      respond = () => json(body as JsonValue, 409);
      const shared = await readHostError(new Response(JSON.stringify(body), { status: 409, headers: { 'Content-Type': 'application/json' } }));
      const failure = await loadMagicPrompts('/work/repo').then(
        () => { throw new Error(`expected loadMagicPrompts to reject for ${label}`); },
        (cause: unknown) => cause,
      );
      expect(failure, label).toBeInstanceOf(Error);
      // SAFETY: Narrowed by the `toBeInstanceOf(Error)` assertion immediately above; a non-Error failure makes the test fail first.
      expect((failure as Error).message, label).toBe(shared.message);
      // SAFETY: `loadMagicPrompts` only ever throws MagicPromptError, which carries `code`; the instance check above fails first otherwise.
      expect((failure as Error & { code: string | null }).code, label).toBeNull();
    }
  });

  test('a well-formed problem body still surfaces its detail and details.reason', async () => {
    respond = () => json({ type: 'urn:ohpichamber:problem:CONFLICT', title: 'Host request failed', status: 409, detail: 'Magic prompts in /work/repo/.ohpichamber/project.json cannot be read', code: 'CONFLICT', retryable: false, details: { reason: 'project_prompts_invalid' } }, 409);

    const failure = await loadMagicPrompts('/work/repo').then(
      () => { throw new Error('expected loadMagicPrompts to reject'); },
      (cause: unknown) => cause,
    );

    expect(failure).toBeInstanceOf(Error);
    // SAFETY: Narrowed by the `toBeInstanceOf(Error)` assertion immediately above; a non-Error failure makes the test fail first.
    expect((failure as Error).message).toBe('Magic prompts in /work/repo/.ohpichamber/project.json cannot be read');
    // SAFETY: `loadMagicPrompts` only ever throws MagicPromptError, which carries `code`; the instance check above fails first otherwise.
    expect((failure as Error & { code: string | null }).code).toBe('project_prompts_invalid');
  });
});
