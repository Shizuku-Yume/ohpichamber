import { describe, expect, spyOn, test } from 'bun:test';

import type { UsageStats, UsageToolsResponse } from '@ohpichamber/agent-contract';
import { canonicalClient } from '@/api/canonicalClient';
import { getRegisteredRuntimeAPIs, registerRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import { useSourceControlAuthStore } from '@/stores/useSourceControlAuthStore';
import type { SourceControlBindingRead } from '@/lib/source-control/types';

import { createUsageStatsStore, selectSharedUsageCheckoutCount, useUsageStatsStore, usageStatsKey, type UsageStatsRequest } from './usageStatsStore';

const toolCalls = (calls: number): UsageToolsResponse => ({ totals: { calls, succeeded: calls, failed: 0, unfinished: 0 }, usage: [], partial: false });

const report = (prompts: number): UsageStats => ({
  range: { from: 0, to: 1 },
  sessions: 1,
  subagents: 0,
  prompts,
  steps: prompts,
  tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  cost: 0,
  tools: { mode: 'none' },
  activeDays: 1,
  streak: 1,
  activity: [],
  providers: [],
  models: [],
  partial: false,
});

type Pending = { request: UsageStatsRequest; signal: AbortSignal; resolve: (stats: UsageStats) => void; reject: (error: Error) => void };

type PendingTools = {
  request: UsageStatsRequest;
  window: UsageStats['range'];
  signal: AbortSignal;
  resolve: (tools: UsageToolsResponse) => void;
  reject: (error: Error) => void;
};

function setup() {
  const pending: Pending[] = [];
  const pendingTools: PendingTools[] = [];
  let runtime = 'runtime-a';
  const store = createUsageStatsStore(
    (request, signal) => new Promise<UsageStats>((resolve, reject) => pending.push({ request, signal, resolve, reject })),
    () => runtime,
    () => 1000,
    (request, window, signal) => new Promise<UsageToolsResponse>((resolve, reject) => pendingTools.push({ request, window, signal, resolve, reject })),
  );
  return { store, pending, pendingTools, setRuntime: (next: string) => { runtime = next; } };
}

const A: UsageStatsRequest = { range: '7d', projectDirectory: null };
const B: UsageStatsRequest = { range: '30d', projectDirectory: '/code/app' };
const entry = (ctx: ReturnType<typeof setup>, request: UsageStatsRequest, runtime = 'runtime-a') =>
  ctx.store.getState().entries[usageStatsKey(runtime, request)];

describe('usage stats cache', () => {
  test('keys by runtime, range and project', () => {
    expect(usageStatsKey('r', A)).not.toBe(usageStatsKey('r', { ...A, range: '30d' }));
    expect(usageStatsKey('r', A)).not.toBe(usageStatsKey('r', { ...A, projectDirectory: '/x' }));
    expect(usageStatsKey('r', A)).not.toBe(usageStatsKey('s', A));
  });

  test('fetches a key once and serves it from cache until forced', async () => {
    const ctx = setup();
    const first = ctx.store.getState().load(A);
    ctx.pending[0].resolve(report(3));
    await first;
    expect(entry(ctx, A)).toEqual({ stats: report(3), fetchedAt: 1000, loading: false, error: null });

    await ctx.store.getState().load(A);
    expect(ctx.pending).toHaveLength(1);

    void ctx.store.getState().load(A, { force: true });
    expect(ctx.pending).toHaveLength(2);
    expect(entry(ctx, A)?.stats).toEqual(report(3));
    expect(entry(ctx, A)?.loading).toBe(true);
  });

  test('a failed refresh keeps the cached report', async () => {
    const ctx = setup();
    const first = ctx.store.getState().load(A);
    ctx.pending[0].resolve(report(3));
    await first;
    const refresh = ctx.store.getState().load(A, { force: true });
    ctx.pending[1].reject(new Error('offline'));
    await refresh;
    expect(entry(ctx, A)).toEqual({ stats: report(3), fetchedAt: 1000, loading: false, error: 'offline' });
  });

  test('a read that finishes after switching filters lands on its own key only', async () => {
    const ctx = setup();
    const a = ctx.store.getState().load(A);
    const b = ctx.store.getState().load(B);
    ctx.pending[1].resolve(report(2));
    await b;
    ctx.pending[0].resolve(report(9));
    await a;
    expect(entry(ctx, A)?.stats).toEqual(report(9));
    expect(entry(ctx, B)?.stats).toEqual(report(2));
  });

  test('a runtime switch clears the cache and drops reads in flight', async () => {
    const ctx = setup();
    const a = ctx.store.getState().load(A);
    ctx.store.getState().reset();
    expect(ctx.pending[0].signal.aborted).toBe(true);
    ctx.setRuntime('runtime-b');
    ctx.pending[0].resolve(report(9));
    await a;
    expect(ctx.store.getState().entries).toEqual({});
  });
});

describe('tool calls on request', () => {
  const tools = (ctx: ReturnType<typeof setup>, request: UsageStatsRequest) =>
    ctx.store.getState().toolEntries[usageStatsKey('runtime-a', request)];

  const loaded = async (ctx: ReturnType<typeof setup>, request: UsageStatsRequest, stats: UsageStats) => {
    const read = ctx.store.getState().load(request);
    ctx.pending.at(-1)!.resolve(stats);
    await read;
  };

  test('the report alone never asks for tool calls', async () => {
    const ctx = setup();
    await loaded(ctx, A, report(3));
    expect(ctx.pendingTools).toHaveLength(0);
  });

  test('counts tool calls over the window of the report on screen', async () => {
    const ctx = setup();
    await loaded(ctx, A, { ...report(3), range: { from: 100, to: 200 } });
    const read = ctx.store.getState().loadTools(A);
    expect(ctx.pendingTools[0].window).toEqual({ from: 100, to: 200 });
    ctx.pendingTools[0].resolve(toolCalls(7));
    await read;
    expect(tools(ctx, A)).toEqual({ tools: toolCalls(7), loading: false, error: null });
  });

  test('a failed read keeps the report and never becomes zero calls', async () => {
    const ctx = setup();
    await loaded(ctx, A, report(3));
    const read = ctx.store.getState().loadTools(A);
    ctx.pendingTools[0].reject(new Error('scan failed'));
    await read;
    expect(tools(ctx, A)).toEqual({ tools: null, loading: false, error: 'scan failed' });
    expect(entry(ctx, A)?.stats).toEqual(report(3));
    expect(entry(ctx, A)?.error).toBeNull();
  });

  test('once asked for, a refreshed report brings fresh tool calls for its new window', async () => {
    const ctx = setup();
    await loaded(ctx, A, report(3));
    const first = ctx.store.getState().loadTools(A);
    ctx.pendingTools[0].resolve(toolCalls(1));
    await first;

    const refresh = ctx.store.getState().load(A, { force: true });
    ctx.pending[1].resolve({ ...report(4), range: { from: 300, to: 400 } });
    await refresh;
    expect(ctx.pendingTools).toHaveLength(2);
    expect(ctx.pendingTools[1].window).toEqual({ from: 300, to: 400 });
  });

  test('a runtime switch drops tool reads in flight', async () => {
    const ctx = setup();
    await loaded(ctx, A, report(3));
    const read = ctx.store.getState().loadTools(A);
    ctx.store.getState().reset();
    expect(ctx.pendingTools[0].signal.aborted).toBe(true);
    ctx.pendingTools[0].resolve(toolCalls(5));
    await read;
    expect(ctx.store.getState().toolEntries).toEqual({});
  });

  test('partial reports and tools retain explicit per-session failures', async () => {
    const ctx = setup();
    const partial = { ...report(3), partial: true, errors: { session_bad: 'Unreadable transcript' } };
    await loaded(ctx, A, partial);
    expect(entry(ctx, A)?.stats).toEqual(partial);
    const read = ctx.store.getState().loadTools(A);
    const result = { ...toolCalls(2), partial: true, errors: partial.errors };
    ctx.pendingTools[0].resolve(result);
    await read;
    expect(tools(ctx, A)?.tools).toEqual(result);
  });

  test('tools finishing after a report refresh cannot replace the new window', async () => {
    const ctx = setup();
    await loaded(ctx, A, report(3));
    const oldTools = ctx.store.getState().loadTools(A);
    const refresh = ctx.store.getState().load(A, { force: true });
    ctx.pending[1].resolve({ ...report(4), range: { from: 300, to: 400 } });
    await refresh;
    ctx.pendingTools[0].resolve(toolCalls(9));
    await oldTools;
    expect(tools(ctx, A)?.tools).toBeNull();
    expect(ctx.pendingTools[1].window).toEqual({ from: 300, to: 400 });
    ctx.pendingTools[1].resolve(toolCalls(2));
    await Promise.resolve();
    expect(tools(ctx, A)?.tools).toEqual(toolCalls(2));
  });

  test('windowMoved race guard rejects tools for an obsolete window and re-fetches for the new window', async () => {
    const ctx = setup();
    const window1 = { from: 100, to: 200 };
    const window2 = { from: 200, to: 300 };
    await loaded(ctx, A, { ...report(3), range: window1 });

    const toolsPromise = ctx.store.getState().loadTools(A);
    expect(ctx.pendingTools).toHaveLength(1);
    expect(ctx.pendingTools[0].window).toEqual(window1);

    const key = usageStatsKey('runtime-a', A);
    ctx.store.setState({
      entries: {
        ...ctx.store.getState().entries,
        [key]: { ...ctx.store.getState().entries[key], stats: { ...report(5), range: window2 } },
      },
    });

    ctx.pendingTools[0].resolve(toolCalls(9));
    await toolsPromise;

    expect(tools(ctx, A)?.tools).not.toEqual(toolCalls(9));
    expect(ctx.pendingTools).toHaveLength(2);
    expect(ctx.pendingTools[1].window).toEqual(window2);

    ctx.pendingTools[1].resolve(toolCalls(15));
    await Promise.resolve();
    expect(tools(ctx, A)?.tools).toEqual(toolCalls(15));
  });

  test('windowMoved race guard on failure re-fetches tools for the new window instead of latching error', async () => {
    const ctx = setup();
    const window1 = { from: 100, to: 200 };
    const window2 = { from: 200, to: 300 };
    await loaded(ctx, A, { ...report(3), range: window1 });

    const toolsPromise = ctx.store.getState().loadTools(A);
    const key = usageStatsKey('runtime-a', A);
    ctx.store.setState({
      entries: {
        ...ctx.store.getState().entries,
        [key]: { ...ctx.store.getState().entries[key], stats: { ...report(5), range: window2 } },
      },
    });

    ctx.pendingTools[0].reject(new Error('old window failure'));
    await toolsPromise;

    expect(tools(ctx, A)?.error).toBeNull();
    expect(ctx.pendingTools).toHaveLength(2);
    expect(ctx.pendingTools[1].window).toEqual(window2);
  });
});

test('canonical usage resolves directory identities and tools reuse explicit report bounds', async () => {
  const workspace = { workspaceId: 'workspace_usage', projectId: 'project_usage', name: 'Usage', displayPath: '.' };
  const resolve = spyOn(canonicalClient, 'resolveWorkspace').mockResolvedValue(workspace);
  const stats = spyOn(canonicalClient, 'getUsageStats').mockResolvedValue({ ...report(3), range: { from: 100, to: 200 } });
  const tools = spyOn(canonicalClient, 'getUsageTools').mockResolvedValue(toolCalls(2));
  try {
    useUsageStatsStore.getState().reset();
    await useUsageStatsStore.getState().load(B);
    expect(resolve.mock.calls[0][0]).toBe('/code/app');
    expect(stats.mock.calls[0][0]).toMatchObject({ workspaceId: workspace.workspaceId, projectId: workspace.projectId });
    const query = stats.mock.calls[0][0];
    if (query.to === undefined) throw new Error('Expected an explicit usage range end');
    const expectedStart = new Date(query.to);
    expectedStart.setHours(0, 0, 0, 0);
    expectedStart.setDate(expectedStart.getDate() - 29);
    expect(query.from).toBe(expectedStart.getTime());
    expect(query.to).toBeGreaterThan(expectedStart.getTime());
    expect(stats.mock.calls[0][0].timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    expect(stats.mock.calls[0][1]?.signal).toBe(resolve.mock.calls[0][1]?.signal);
    await useUsageStatsStore.getState().loadTools(B);
    expect(tools.mock.calls[0][0]).toMatchObject({ from: 100, to: 200, workspaceId: workspace.workspaceId, projectId: workspace.projectId });
  } finally {
    resolve.mockRestore(); stats.mockRestore(); tools.mockRestore();
    useUsageStatsStore.getState().reset();
  }
});

test('failed directory resolution never falls back to unfiltered usage', async () => {
  const resolve = spyOn(canonicalClient, 'resolveWorkspace').mockRejectedValue(new Error('Scope unavailable'));
  const stats = spyOn(canonicalClient, 'getUsageStats');
  try {
    useUsageStatsStore.getState().reset();
    await useUsageStatsStore.getState().load(B);
    expect(stats).not.toHaveBeenCalled();
    expect(Object.values(useUsageStatsStore.getState().entries)[0].error).toBe('Scope unavailable');
  } finally {
    resolve.mockRestore(); stats.mockRestore();
    useUsageStatsStore.getState().reset();
  }
});

test('keys separate both custom dates, preset, zone and provider, including delimiter-like identities', () => {
  const range = { start: '2025-03-01', end: '2025-03-05' };
  const current = { ...B, range, providerId: 'one' };
  const key = usageStatsKey('r', current, 'UTC');
  expect(usageStatsKey('r', current, 'Asia/Shanghai')).not.toBe(key);
  expect(usageStatsKey('r', { ...current, range: { end: range.end, start: range.start } }, 'UTC')).toBe(key);
  for (const other of [
    { ...current, range: { ...range, start: '2025-02-28' } },
    { ...current, range: { ...range, end: '2025-03-06' } },
    { ...current, range: B.range },
    { ...current, providerId: 'two' },
    { ...current, projectDirectory: '/elsewhere' },
  ]) expect(usageStatsKey('r', other, 'UTC')).not.toBe(key);
  expect(usageStatsKey('r', A)).not.toBe(usageStatsKey('r', { ...A, providerId: '__all__' }));
});

test('a pending project lookup captures the zone, custom bounds and provider before awaiting resolution', async () => {
  const previous = process.env.TZ;
  const workspace = { workspaceId: 'w', projectId: 'p', name: 'Usage', displayPath: '.' };
  const resolve = spyOn(canonicalClient, 'resolveWorkspace').mockResolvedValue(workspace);
  const stats = spyOn(canonicalClient, 'getUsageStats').mockResolvedValue(report(3));
  const request = { ...B, range: { start: '2025-03-09', end: '2025-03-09' }, providerId: 'p-one' };
  const store = useUsageStatsStore;
  try {
    store.getState().reset();
    process.env.TZ = 'America/Los_Angeles';
    const first = store.getState().load(request);
    process.env.TZ = 'Asia/Shanghai';
    const second = store.getState().load(request);
    await Promise.all([first, second]);
    expect(stats.mock.calls[0][0]).toEqual({
      timezone: 'America/Los_Angeles', from: Date.UTC(2025, 2, 9, 8), to: Date.UTC(2025, 2, 10, 7),
      workspaceId: 'w', projectId: 'p', providerId: 'p-one',
    });
    expect(stats.mock.calls[1][0]).toMatchObject({
      timezone: 'Asia/Shanghai', from: Date.UTC(2025, 2, 8, 16), to: Date.UTC(2025, 2, 9, 16),
    });
    expect(Object.keys(store.getState().entries)).toHaveLength(2);
    await store.getState().load(request);
    expect(stats).toHaveBeenCalledTimes(2);
    store.getState().setRange(request.range);
    store.getState().setRange('7d');
    expect(store.getState().lastCustom).toEqual(request.range);
  } finally {
    resolve.mockRestore(); stats.mockRestore(); store.getState().reset();
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('the tools request uses exactly the selected provider, zone and report window', async () => {
  const stats = spyOn(canonicalClient, 'getUsageStats').mockResolvedValue({ ...report(2), range: { from: 25, to: 50 } });
  const tools = spyOn(canonicalClient, 'getUsageTools').mockResolvedValue(toolCalls(1));
  const scoped = { ...A, providerId: 'provider-one' };
  try {
    useUsageStatsStore.getState().reset();
    await useUsageStatsStore.getState().load(scoped);
    await useUsageStatsStore.getState().loadTools(scoped);
    expect(tools.mock.calls[0][0]).toMatchObject({
      from: 25, to: 50, providerId: scoped.providerId, timezone: stats.mock.calls[0][0].timezone,
    });
  } finally {
    stats.mockRestore(); tools.mockRestore(); useUsageStatsStore.getState().reset();
  }
});

test('the Host aggregates only the exact bound worktree inventory and tools stay on that same scope', async () => {
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const prior = getRegisteredRuntimeAPIs();
  const previousAuth = useSourceControlAuthStore.getState();
  const owner = { provider: 'github', instance: 'example.test' };
  const user = { ...owner, id: 'user', username: 'user' };
  const current = { id: 'account', user, credentialId: 'fixture', credentialRevision: 1, providerUserId: user.id,
    providerUserStatus: 'available' as const, current: true, source: 'oauth' as const, status: 'valid' as const };
  const scope = { projectId: 'project', workspaceId: 'root', name: 'same' };
  const member = { ...scope, workspaceId: 'member' };
  const endpoint = { fingerprint: 'identical-on-purpose', displayUrl: 'example.test/same' };
  const binding = (repositoryId: string, accountId = current.id): SourceControlBindingRead => ({
    status: 'bound', revision: 1,
    repository: { repositoryId, configRevision: 'cfg', bare: false, remotes: [{ name: 'origin', fetch: endpoint, push: endpoint }] },
    binding: { state: 'bound', revision: 1, repositoryId, configRevision: 'cfg', remotes: [], auxiliary: [],
      providers: [{ ...owner, accountId, primaryRemote: 'origin', endpoint, readiness: 'ready' }] },
  });
  const apis = createWebAPIs();
  let other = binding('repo');
  const list = spyOn(apis.git, 'listGitWorktrees').mockResolvedValue(['/code/app', '/linked/app']
    .map((path) => ({ head: 'head', branch: 'main', name: 'same', path })));
  const read = spyOn(apis.sourceControl, 'repositoryBinding').mockImplementation(async (directory) =>
    directory === '/code/app' ? binding('repo') : other);
  const resolve = spyOn(canonicalClient, 'resolveWorkspace').mockImplementation(async (directory) =>
    directory === '/code/app' ? scope : member);
  const inventory = spyOn(canonicalClient, 'listWorkspaces').mockResolvedValue({ items: [scope, member], errors: {} });
  const stats = spyOn(canonicalClient, 'getUsageStats').mockImplementation(async () => report(4));
  const tools = spyOn(canonicalClient, 'getUsageTools').mockResolvedValue(toolCalls(2));
  const store = useUsageStatsStore.getState();
  const request = { ...B, providerId: 'model-provider' };
  const refresh = () => store.load(request, { force: true });
  const latest = () => stats.mock.calls.at(-1)?.[0];
  const entry = () => Object.values(useUsageStatsStore.getState().entries)[0];
  const local = { projectId: 'project', workspaceId: 'root' };
  try {
    registerRuntimeAPIs(apis);
    useUsageStatsStore.setState({ toolsRequested: false });
    store.reset();
    previousAuth.setStatus(owner, { ...owner, user, status: 'connected', connected: true, accounts: [current] });
    await refresh();
    expect(stats).toHaveBeenCalledTimes(1);
    expect(latest()).toMatchObject({ projectId: 'project', providerId: 'model-provider' });
    expect(latest()?.workspaceId).toBeUndefined();
    expect(entry().stats?.prompts).toBe(4);
    expect(selectSharedUsageCheckoutCount(useUsageStatsStore.getState(), '/code/app')).toBe(2);
    expect(selectSharedUsageCheckoutCount(useUsageStatsStore.getState(), '/other/app')).toBe(0);
    await store.loadTools(request);
    expect(tools.mock.calls[0][0]).toMatchObject({ projectId: 'project', providerId: 'model-provider', from: 0, to: 1 });
    expect(tools.mock.calls[0][0].workspaceId).toBeUndefined();

    other = binding('other-repo');
    await store.loadTools(request, { force: true });
    expect(tools).toHaveBeenCalledTimes(1);
    expect(entry().stats).toBeNull();
    expect(entry().error).toContain('scope changed');
    useUsageStatsStore.setState({ toolsRequested: false });
    await refresh();
    expect(latest()).toMatchObject(local);
    expect(selectSharedUsageCheckoutCount(useUsageStatsStore.getState(), '/code/app')).toBe(0);
    other = binding('repo', 'another-tenant');
    await refresh();
    expect(latest()).toMatchObject(local);
    other = binding('repo');
    resolve.mockResolvedValueOnce(scope).mockResolvedValueOnce({ ...member, projectId: 'different' });
    await refresh();
    expect(latest()).toMatchObject(local);
    inventory.mockResolvedValueOnce({ items: [scope, member, { ...scope, workspaceId: 'nested' }], errors: {} });
    await refresh();
    expect(latest()).toMatchObject(local);
    inventory.mockResolvedValueOnce({ items: [scope, member], errors: { missing: 'MetadataError' } });
    await refresh();
    expect(latest()).toMatchObject(local);
    stats.mockImplementationOnce(async () => { other = binding('changed-in-flight'); return report(90); });
    await refresh();
    expect(entry().stats).toBeNull();
    expect(entry().error).toContain('scope changed');
    other = binding('repo');
    await refresh();
    expect(latest()?.workspaceId).toBeUndefined();
    previousAuth.setStatus(owner, null);
    expect(useUsageStatsStore.getState().entries).toEqual({});
    await refresh();
    expect(latest()).toMatchObject(local);
  } finally {
    store.reset();
    useUsageStatsStore.setState({ toolsRequested: store.toolsRequested });
    registerRuntimeAPIs(prior);
    useSourceControlAuthStore.setState(previousAuth);
    list.mockRestore(); read.mockRestore(); resolve.mockRestore(); inventory.mockRestore();
    stats.mockRestore(); tools.mockRestore();
  }
});
