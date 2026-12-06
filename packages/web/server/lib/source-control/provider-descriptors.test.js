import { describe, expect, it } from 'vitest';
import {
  createProviderDescriptors,
  publicProviderDescriptor,
  sourceControlProviderDescriptors,
} from './provider-descriptors.js';
import { isProviderId, isReservedProviderId } from './provider-id.js';

const github = sourceControlProviderDescriptors.get('github');

describe('source control provider descriptors', () => {
  it('lists the built-in providers in priority order', () => {
    expect(sourceControlProviderDescriptors.list().map((descriptor) => descriptor.id)).toEqual(['github']);
    expect(sourceControlProviderDescriptors.has('github')).toBe(true);
    expect(sourceControlProviderDescriptors.get('sourcehut')).toBeNull();
  });

  it.each([
    ['github.com', 'github.com'],
    ['GitHub.com.', 'github.com'],
    ['HTTPS://GHE.Example.com/', 'ghe.example.com'],
    ['ghe.example.com', 'ghe.example.com'],
  ])('normalizes the GitHub instance %s as before', (input, expected) => {
    expect(github.instance.normalize(input)).toBe(expected);
  });

  it.each([
    'https://ghe.example.com/api/v3', 'https://user@example.com', 'https://example.com:8443', 'http://ghe.example.com', 'git hub.com',
  ])('refuses the GitHub instance %s', (input) => {
    expect(() => github.instance.normalize(input)).toThrow('GitHub instance must be an HTTPS origin');
  });

  it('builds the origin every caller used to spell out per provider', () => {
    expect(github.instance.origin('github.com').origin).toBe('https://github.com');
    expect(github.instance.origin('ghe.example.com').origin).toBe('https://ghe.example.com');
  });

  it('keeps the transport username and clone policy the provider had', () => {
    expect(github.transport).toMatchObject({ httpsUsername: { kind: 'fixed', value: 'x-access-token' }, managedHttpsInstances: 'default-only', appendDotGitToHttpsClone: false });
    expect(github.capabilities.merge.methods).toEqual(['merge', 'squash', 'rebase']);
  });

  it('publishes the branch maintenance the provider can perform', () => {
    expect(publicProviderDescriptor(github, 0).features).toMatchObject({ baseChange: true, updateBranch: true, rebase: true });
  });

  it('publishes plain JSON without functions, patterns or transport policy', () => {
    for (const [order, descriptor] of sourceControlProviderDescriptors.list().entries()) {
      const published = publicProviderDescriptor(descriptor, order);
      expect(JSON.parse(JSON.stringify(published))).toEqual(published);
      expect(published).not.toHaveProperty('transport');
      expect(published).not.toHaveProperty('extension');
      expect(published.capabilities.reviewThreads).toEqual({ start: expect.any(Boolean), reply: expect.any(Boolean), resolve: expect.any(Boolean) });
    }
    expect(publicProviderDescriptor(github, 0).terminology).toMatchObject({ changeRequest: 'pullRequest', changeRequestPrefix: '#' });
    expect(publicProviderDescriptor(github, 0).auth).toMatchObject({ methods: ['device', 'pat', 'cli'], cliName: 'gh' });
    // The noun English model-facing text uses for the automation on a change request.
    expect(sourceControlProviderDescriptors.list().map((descriptor) => [descriptor.id, publicProviderDescriptor(descriptor, 0).terminology.ci]))
      .toEqual([['github', 'checks']]);
    // A host without the diff read publishes it off; the built-in reads it.
    expect(publicProviderDescriptor({ ...github, capabilities: { ...github.capabilities, changeRequestPatch: false } }, 0).features.changeRequestPatch).toBe(false);
    expect(sourceControlProviderDescriptors.list().every((descriptor) => publicProviderDescriptor(descriptor, 0).features.changeRequestPatch)).toBe(true);
  });

  it('refuses a descriptor list with an invalid, reserved or duplicate id', () => {
    expect(() => createProviderDescriptors([{ id: 'Bad' }])).toThrow();
    expect(() => createProviderDescriptors([{ id: 'link' }])).toThrow();
    expect(() => createProviderDescriptors([{ id: 'binding' }])).toThrow();
    expect(() => createProviderDescriptors([github, github])).toThrow();
  });
});

describe('provider ids', () => {
  it('accepts the open syntax and nothing else', () => {
    for (const id of ['github', 'sourcehut', 'a', 'host-2']) expect(isProviderId(id)).toBe(true);
    for (const id of ['', 'GitHub', '1abc', '-x', 'a'.repeat(33), 'git_hub', null, 7]) expect(isProviderId(id)).toBe(false);
    expect(isReservedProviderId('repository')).toBe(true);
    expect(isReservedProviderId('github')).toBe(false);
  });
});

describe('review surfaces on the built-in descriptors', () => {
  it('publishes dismissal and thread capabilities to the client', () => {
    const published = publicProviderDescriptor(github, 0).capabilities;
    expect(published).toMatchObject({ reviewDismiss: 'others' });
    expect(published).toEqual({ reviewThreads: { start: false, reply: true, resolve: true }, reviewDismiss: 'others' });
    expect(published).not.toHaveProperty('reviewUndismiss');
  });

  it('declares how the host withdraws a submitted review', () => {
    expect(github.capabilities.reviewDismiss).toBe('others');
    expect(github.capabilities).not.toHaveProperty('reviewUndismiss');
  });
});
