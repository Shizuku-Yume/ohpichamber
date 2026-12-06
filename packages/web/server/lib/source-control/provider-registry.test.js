import { describe, expect, it, vi } from 'vitest';
import { createAccountEvents, createSourceControlProviders } from './provider-registry.js';
import { createProviderDescriptors, sourceControlProviderDescriptors } from './provider-descriptors.js';
import { githubDescriptor } from '../github/descriptor.js';

const fakeLoader = (impl) => vi.fn(async () => ({ createProvider: vi.fn((services) => ({ ...impl, services })) }));

describe('source control provider registry', () => {
  it('lists the descriptors in priority order without loading any implementation', () => {
    const loaders = { github: vi.fn() };
    const providers = createSourceControlProviders({ loaders });
    expect(providers.list().map((descriptor) => descriptor.id)).toEqual(['github']);
    expect(providers.describe('github')).toBe(githubDescriptor);
    expect(providers.has('sourcehut')).toBe(false);
    expect(loaders.github).not.toHaveBeenCalled();
  });

  it('loads an implementation once, on first use, with its host services', async () => {
    const github = fakeLoader({ id: 'fake-github' });
    const store = { readInstance: vi.fn() };
    const authStore = { section: vi.fn() };
    const providers = createSourceControlProviders({
      authStore, loaders: { github }, hostServices: { github: { store } },
    });
    const [first, second] = await Promise.all([providers.implementation('github'), providers.implementation('github')]);
    expect(first).toBe(second);
    expect(github).toHaveBeenCalledOnce();
    expect(first.services).toMatchObject({ descriptor: githubDescriptor, authStore, store, events: providers.events });
  });

  it('answers null for an unknown id or a provider without a loader', async () => {
    const providers = createSourceControlProviders({ loaders: {} });
    await expect(providers.implementation('sourcehut')).resolves.toBeNull();
    await expect(providers.implementation('github')).resolves.toBeNull();
    await expect(providers.readTransportCredential({ provider: 'sourcehut', instance: 'x', credentialId: 'y' })).resolves.toBeNull();
  });

  it('tries a failed load again on the next request', async () => {
    let attempts = 0;
    const github = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('module failed');
      return { createProvider: () => ({ ok: true }) };
    });
    const providers = createSourceControlProviders({ loaders: { github } });
    await expect(providers.implementation('github')).rejects.toThrow('module failed');
    await expect(providers.implementation('github')).resolves.toEqual({ ok: true });
  });

  it('reads a transport credential through the provider that owns it', async () => {
    const readCredential = vi.fn(async () => ({ credentialId: 'one', secret: 'token' }));
    const providers = createSourceControlProviders({
      loaders: { github: fakeLoader({ transport: { readCredential } }) },
    });
    await expect(providers.readTransportCredential({
      provider: 'github', instance: 'github.com', credentialId: 'one', credentialRevision: 2,
    })).resolves.toEqual({ credentialId: 'one', secret: 'token' });
    expect(readCredential).toHaveBeenCalledWith({ instance: 'github.com', credentialId: 'one', credentialRevision: 2 });
  });

  it('serves only the descriptors it was given, so a registry can hold one provider', () => {
    const providers = createSourceControlProviders({
      descriptors: createProviderDescriptors([githubDescriptor]), loaders: {},
    });
    expect(providers.list()).toEqual([githubDescriptor]);
    expect(sourceControlProviderDescriptors.list()).toContain(githubDescriptor);
  });
});

describe('account events', () => {
  it('awaits every listener in order and stops calling one that unsubscribed', async () => {
    const events = createAccountEvents();
    const calls = [];
    events.subscribe({ invalidated: async (identity) => { await Promise.resolve(); calls.push(['first', identity.accountId]); } });
    const unsubscribe = events.subscribe({ invalidated: (identity) => calls.push(['second', identity.accountId]) });
    await events.invalidated({ accountId: 'one' });
    unsubscribe();
    await events.invalidated({ accountId: 'two' });
    expect(calls).toEqual([['first', 'one'], ['second', 'one'], ['first', 'two']]);
    await expect(events.connected({})).resolves.toBeUndefined();
  });

  it('passes a listener failure to the reporter, so storage is not changed after it', async () => {
    const events = createAccountEvents();
    events.subscribe({ removed: async () => { throw Object.assign(new Error('busy'), { code: 'SOURCE_CONTROL_LOCK_BUSY' }); } });
    await expect(events.removed({ accountId: 'one' })).rejects.toMatchObject({ code: 'SOURCE_CONTROL_LOCK_BUSY' });
  });
});
