import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createOutboundHandles } from '../source-control/outbound-handles.js';
import { createTrackerAccounts, trackerAccountsPersistPath } from './extension-accounts.js';
import { createTrackerOAuth } from './extension-oauth.js';
import { createExtensionTrackers } from './extension-trackers.js';
import { createTrackerRegistry } from './registry.js';

const contribution = {
  wire: 1, label: 'YouTrack', instances: { kind: 'user', label: 'Server address' },
  auth: { token: { header: 'authorization', scheme: 'bearer' } },
  capabilities: { stateUpdate: true, filters: {} }, stateFilters: ['open', 'all'], identifier: 'key-number', urls: { item: ['/issue/{id}'] },
};
const guestRow = (overrides = {}) => ({
  id: 'youtrack', name: 'YouTrack Bridge', version: '1.0.0', packageRoot: '/pkg/yt', enabled: true,
  service: { entry: 'service/main.js', runtime: 'host', provides: ['tracker'] },
  tracker: contribution, capabilityGrants: ['service'], ...overrides,
});

const dirs = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }))); });

const harness = async (catalog = [guestRow()]) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-ext-trackers-'));
  dirs.push(dir);
  const registry = createTrackerRegistry([], { foreignIds: [] });
  const accounts = createTrackerAccounts({ persistPath: trackerAccountsPersistPath(dir) });
  const realHandles = createOutboundHandles({ fetch: async () => new Response('{}', { status: 200 }) });
  const revokeGuest = vi.fn(realHandles.revokeGuest);
  const handles = { ...realHandles, revokeGuest };
  const sessionStatus = { forget: vi.fn() };
  const emitChanged = vi.fn();
  const warnings = [];
  let listFailure = null;
  const state = { catalog };
  const trackers = createExtensionTrackers({
    listGuests: async () => { if (listFailure) throw listFailure; return state.catalog; },
    currentGuest: async (guestId) => state.catalog.find((guest) => guest.id === guestId) ?? null,
    registry, accounts, handles, oauth: createTrackerOAuth(), sessionStatus,
    proxyServiceRequest: async (params) => {
      state.proxied = (state.proxied ?? 0) + 1;
      const request = JSON.parse(params.body);
      if (request.method === 'auth.verify' && state.holdVerify) {
        state.verifyWaiting = true;
        await state.holdVerify;
      }
      const data = request.method === 'auth.probe' ? { supported: true }
        : request.method === 'comments.create' ? { comment: { id: 'c-1' } }
          : { account: { id: 'u-1', login: 'mona' } };
      return { status: 200, body: JSON.stringify({ ok: true, data }) };
    },
    persistPath: '/data/extensions.json',
    emitChanged,
    warn: (...args) => warnings.push(args.join(' ')),
  });
  return { trackers, registry, accounts, sessionStatus, emitChanged, warnings, revokeGuest, state, proxied: () => state.proxied ?? 0, failListWith: (error) => { listFailure = error; } };
};

describe('extension trackers follow the catalog', () => {
  it('attaches an eligible guest once, and again only when it changed', async () => {
    const h = await harness();
    await h.trackers.reconcile();
    expect(h.registry.list()).toEqual(['ext-youtrack']);
    expect(h.registry.descriptor('ext-youtrack')).toMatchObject({ name: 'YouTrack', urlPatterns: [] });
    expect(h.emitChanged).toHaveBeenCalledTimes(1);
    const first = await h.registry.implementation('ext-youtrack');

    await h.trackers.reconcile();
    expect(h.emitChanged).toHaveBeenCalledTimes(1);
    expect(await h.registry.implementation('ext-youtrack')).toBe(first);

    // A new version rebuilds the descriptor and the adapter; the guest's handles stay, the comment runtime is rebuilt.
    h.state.catalog = [guestRow({ version: '1.1.0', tracker: { ...contribution, label: 'YouTrack 2' } })];
    await h.trackers.reconcile();
    expect(h.registry.descriptor('ext-youtrack').name).toBe('YouTrack 2');
    expect(await h.registry.implementation('ext-youtrack')).not.toBe(first);
    expect(h.emitChanged).toHaveBeenCalledTimes(2);
    expect(h.sessionStatus.forget).toHaveBeenCalledWith('ext-youtrack');
    expect(h.revokeGuest).not.toHaveBeenCalled();
  });

  it('a replacement keeps what the old adapter started: a connect in flight still commits', async () => {
    const h = await harness();
    await h.trackers.reconcile();
    const first = await h.registry.implementation('ext-youtrack');
    let release;
    h.state.holdVerify = new Promise((resolve) => { release = resolve; });
    const connecting = first.auth.connectToken({ instance: 'https://yt.example.com', token: 't' });
    await vi.waitFor(() => expect(h.state.verifyWaiting).toBe(true));
    // The extension updates while the service verifies the token.
    h.state.catalog = [guestRow({ version: '1.1.0' })];
    await h.trackers.reconcile();
    const second = await h.registry.implementation('ext-youtrack');
    expect(second).not.toBe(first);
    release();
    expect(await connecting).toMatchObject({ instance: 'https://yt.example.com', activeAccountId: 'u-1' });
    expect((await second.auth.status()).connected).toBe(true);
  });

  it('the descriptor\'s links follow the connected server, and a connect brings the set up to date', async () => {
    const h = await harness();
    await h.trackers.reconcile();
    const tracker = await h.registry.implementation('ext-youtrack');
    await tracker.auth.connectToken({ instance: 'https://yt.example.com', token: 't' });
    // The adapter asked for a reconcile; wait for it.
    await h.trackers.reconcile();
    expect(h.registry.descriptor('ext-youtrack').urlPatterns).toEqual([{ host: 'yt.example.com', path: expect.stringContaining('^/issue/') }]);
    expect((await h.registry.implementation('ext-youtrack')).matchUrl('https://yt.example.com/issue/PROJ-1')).toBe('PROJ-1');
    expect(h.emitChanged).toHaveBeenCalledTimes(2);
  });

  it('detaches a guest that stopped being eligible, stops its comments and handles, and forgets accounts only on removal', async () => {
    const h = await harness();
    await h.trackers.reconcile();
    const tracker = await h.registry.implementation('ext-youtrack');
    await tracker.auth.connectToken({ instance: 'https://yt.example.com', token: 't' });

    h.state.catalog = [guestRow({ enabled: false })];
    await h.trackers.deactivated({ guestId: 'youtrack' });
    expect(h.registry.list()).toEqual([]);
    expect(h.sessionStatus.forget).toHaveBeenCalledWith('ext-youtrack');
    expect(h.revokeGuest).toHaveBeenCalledWith('youtrack');
    await expect(tracker.list()).rejects.toMatchObject({ code: 'UNKNOWN_TRACKER' });
    // Paused keeps the account; the user comes back to it.
    expect((await h.accounts.publicView('ext-youtrack')).accounts).toHaveLength(1);

    h.state.catalog = [];
    await h.trackers.deactivated({ guestId: 'youtrack', removed: true });
    expect(await h.accounts.read('ext-youtrack')).toBeNull();
    // A withdrawn grant reads the same way: not eligible.
    h.state.catalog = [guestRow({ capabilityGrants: [] })];
    await h.trackers.reconcile();
    expect(h.registry.list()).toEqual([]);
  });

  it('a browser sign-in started before a pause cannot finish after the resume', async () => {
    const withOauth = { ...contribution, auth: { oauth: { authorizeUrl: '/hub/auth', tokenUrl: '/hub/token' } } };
    const h = await harness([guestRow({ tracker: withOauth })]);
    await h.trackers.reconcile();
    const first = await h.registry.implementation('ext-youtrack');
    await first.auth.setOAuthClient({ instance: 'https://yt.example.com', clientId: 'client-1', clientSecret: 's' });
    const started = await first.auth.start({ origin: 'web', callbackOrigin: 'https://app.example.com', instance: 'https://yt.example.com' });
    const state = new URL(started.authorizationUrl).searchParams.get('state');

    h.state.catalog = [guestRow({ tracker: withOauth, enabled: false })];
    await h.trackers.deactivated({ guestId: 'youtrack' });
    expect(h.registry.list()).toEqual([]);
    h.state.catalog = [guestRow({ tracker: withOauth })];
    await h.trackers.reconcile();
    const second = await h.registry.implementation('ext-youtrack');
    expect(second).not.toBe(first);
    await expect(second.auth.completeAuthorization({ code: 'c', state, error: '', errorDescription: '' })).rejects.toMatchObject({ code: 'STATE_MISMATCH' });
    // The client the user saved is still there for a fresh sign-in.
    expect((await second.auth.status()).connect.hasClient).toBe(true);
  });

  it('keeps the trackers as they are when the catalog cannot be read, and one broken contribution leaves the others', async () => {
    const h = await harness([guestRow(), guestRow({ id: 'broken', name: 'Broken', tracker: { ...contribution, urls: { item: ['/browse/(.*)'] } } })]);
    await h.trackers.reconcile();
    expect(h.registry.list()).toEqual(['ext-youtrack']);
    expect(h.warnings.join('\n')).toContain('broken cannot serve a tracker');
    h.failListWith(new Error('disk'));
    await h.trackers.reconcile();
    expect(h.registry.list()).toEqual(['ext-youtrack']);
    expect(h.warnings.join('\n')).toContain('catalog could not be read');
  });
});
