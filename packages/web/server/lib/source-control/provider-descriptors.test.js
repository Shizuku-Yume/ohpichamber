import { afterEach, describe, expect, it } from 'vitest';
import {
  createProviderDescriptors,
  publicProviderDescriptor,
  sourceControlProviderDescriptors,
} from './provider-descriptors.js';
import { extensionProviderId, isExtensionProviderId, isProviderId, isReservedProviderId } from './provider-id.js';
import { detachExtensionDescriptors } from './provider-descriptors.test-support.js';

const github = sourceControlProviderDescriptors.get('github');

// A generic origin-form host descriptor, the shape an extension contributes:
// token and CLI sign-in, no threads, no uploads, no stacks.
const forgeDescriptor = Object.freeze({
  id: 'ext-forge',
  label: 'Forge',
  terminology: Object.freeze({ changeRequest: 'pullRequest', ci: 'checks' }),
  referencePrefix: Object.freeze({ changeRequest: '#', issue: '#' }),
  instance: Object.freeze({
    form: 'origin',
    defaultInstances: Object.freeze([]),
    normalize: (value) => value,
    origin: (instance) => new URL(instance),
  }),
  repositoryPath: 'owner/name',
  capabilities: Object.freeze({
    merge: Object.freeze({ methods: Object.freeze(['merge', 'squash', 'rebase']) }),
    reviewThreads: Object.freeze({ start: false, reply: false, resolve: false }),
    reviewDismiss: 'others',
    reviewUndismiss: true,
    uploads: false,
    stacks: false,
    referencePicker: false,
  }),
  authMethods: Object.freeze({ device: false, pat: true, cli: Object.freeze({ tool: 'gt' }) }),
  transport: Object.freeze({
    httpsUsername: Object.freeze({ kind: 'login' }),
    managedHttpsInstances: 'any',
    appendDotGitToHttpsClone: true,
  }),
  limits: Object.freeze({ commentMaxLength: 65_536, reviewerId: /^\d+$/, labelsMax: 20, reviewersMax: 10 }),
  settings: Object.freeze([
    Object.freeze({ key: 'instance', type: 'instance-url', secret: false, scope: 'instance' }),
    Object.freeze({ key: 'token', type: 'personal-access-token', secret: true, scope: 'instance' }),
  ]),
  presentation: Object.freeze({
    sharedNumberSpace: true,
    abbreviation: 'PR',
    promptNoun: 'pull request',
    icon: Object.freeze({ sprite: 'forge', filledSprite: 'forge-fill' }),
    instances: Object.freeze({
      multiple: true, allowLoopbackHttp: false, allowPort: true,
      reserved: Object.freeze([]), placeholder: 'https://forge.example.com',
    }),
    cliTransport: false,
    urls: Object.freeze({
      changeRequest: Object.freeze(['/{owner}/{repo}/pulls/{number}']),
      issue: Object.freeze(['/{owner}/{repo}/issues/{number}']),
    }),
    features: Object.freeze({
      referenceSearch: true, referenceDetail: true, listStatuses: true, referencesAcross: true,
      startThread: false, authorCanReview: true, projectUploads: false, absoluteProjectUploads: false, issueCloseReason: false,
      baseChange: true, updateBranch: true, rebase: false,
      changeRequestTemplates: Object.freeze([]),
    }),
  }),
});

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
    expect(() => createProviderDescriptors([{ ...forgeDescriptor, id: 'ext-forge' }])).toThrow();
    expect(() => createProviderDescriptors([{ ...forgeDescriptor, id: 'ext-' }])).toThrow();
  });
});

describe('extension provider descriptors', () => {
  afterEach(() => detachExtensionDescriptors());

  const extension = (id) => Object.freeze({ ...forgeDescriptor, id });

  it('lists the built-ins first, then attached extensions sorted by id', () => {
    const before = sourceControlProviderDescriptors.list();
    sourceControlProviderDescriptors.attachExtension(extension('ext-zeta'));
    sourceControlProviderDescriptors.attachExtension(extension('ext-alpha'));

    const listed = sourceControlProviderDescriptors.list();
    expect(listed.map((descriptor) => descriptor.id)).toEqual(['github', 'ext-alpha', 'ext-zeta']);
    expect(Object.isFrozen(listed)).toBe(true);
    expect(before.map((descriptor) => descriptor.id)).toEqual(['github']);
    expect(sourceControlProviderDescriptors.has('ext-alpha')).toBe(true);
    expect(sourceControlProviderDescriptors.get('ext-zeta').id).toBe('ext-zeta');
  });

  it('replaces an attached extension with the same id and detaches it again', () => {
    const forge = Object.freeze({ ...forgeDescriptor, id: 'forge' });
    const descriptors = createProviderDescriptors([forge]);
    const first = extension('ext-forge');
    const second = extension('ext-forge');
    descriptors.attachExtension(first);
    descriptors.attachExtension(second);
    expect(descriptors.list()).toEqual([forge, second]);

    expect(descriptors.detachExtension('ext-forge')).toBe(true);
    expect(descriptors.detachExtension('ext-forge')).toBe(false);
    expect(descriptors.detachExtension('forge')).toBe(false);
    expect(descriptors.get('ext-forge')).toBeNull();
    expect(descriptors.list()).toEqual([forge]);
  });

  it('attaches only extension ids', () => {
    const forge = Object.freeze({ ...forgeDescriptor, id: 'forge' });
    const descriptors = createProviderDescriptors([forge]);
    for (const id of ['forge', 'github', 'ext-', 'ext-Bad', undefined]) {
      expect(() => descriptors.attachExtension({ ...forgeDescriptor, id })).toThrow();
    }
  });

  it('publishes the extension marker only when given', () => {
    expect(publicProviderDescriptor(extension('ext-forge'), 2)).not.toHaveProperty('extension');
    const marker = { guestId: 'forge', name: 'Forge', version: '1.0.0', token: { header: 'authorization' } };
    expect(publicProviderDescriptor(extension('ext-forge'), 3, marker).extension).toEqual({ guestId: 'forge', name: 'Forge', version: '1.0.0' });
  });

  it('publishes the review-thread capabilities an extension descriptor carries', () => {
    const declared = {
      ...extension('ext-forge'),
      capabilities: { ...forgeDescriptor.capabilities, reviewThreads: { start: false, reply: true, resolve: false } },
    };
    expect(publicProviderDescriptor(declared, 3).capabilities.reviewThreads).toEqual({ start: false, reply: true, resolve: false });
    expect(publicProviderDescriptor(extension('ext-forge'), 3).capabilities.reviewThreads).toEqual(forgeDescriptor.capabilities.reviewThreads);
  });

  it('describes the extension shape as a token and CLI provider without threads, uploads or stacks', () => {
    expect(forgeDescriptor.instance.defaultInstances).toEqual([]);
    expect(forgeDescriptor.authMethods).toEqual({ device: false, pat: true, cli: { tool: 'gt' } });
    expect(forgeDescriptor.transport.httpsUsername).toEqual({ kind: 'login' });
    expect(forgeDescriptor.capabilities).toMatchObject({
      merge: { methods: ['merge', 'squash', 'rebase'] },
      reviewThreads: { start: false, reply: false, resolve: false },
      uploads: false, stacks: false, referencePicker: false,
    });
    const published = publicProviderDescriptor(extension('ext-forge'), 2);
    expect(published).toMatchObject({ id: 'ext-forge', auth: { methods: ['pat', 'cli'], cliName: 'gt', cliTransport: false }, instances: { defaultInstance: null } });
  });
});

describe('provider ids', () => {
  it('accepts the open syntax and nothing else', () => {
    for (const id of ['github', 'sourcehut', 'a', 'host-2']) expect(isProviderId(id)).toBe(true);
    for (const id of ['', 'GitHub', '1abc', '-x', 'a'.repeat(33), 'git_hub', null, 7]) expect(isProviderId(id)).toBe(false);
    expect(isReservedProviderId('repository')).toBe(true);
    expect(isReservedProviderId('github')).toBe(false);
  });

  it('derives extension provider ids from guest ids that fit', () => {
    expect(extensionProviderId('forge')).toBe('ext-forge');
    expect(extensionProviderId('a'.repeat(28))).toBe(`ext-${'a'.repeat(28)}`);
    for (const guestId of ['a'.repeat(29), 'Forge', '1forge', '', null]) expect(extensionProviderId(guestId)).toBeNull();
    expect(isExtensionProviderId('ext-forge')).toBe(true);
    for (const id of ['github', 'ext-', 'ext-Forge', `ext-${'a'.repeat(29)}`, 7]) expect(isExtensionProviderId(id)).toBe(false);
  });

  describe('change-host extensions', () => {
    const changeHost = (capabilities, features = {}) => ({
      ...forgeDescriptor,
      id: 'review',
      capabilities: { ...forgeDescriptor.capabilities, ...capabilities },
      presentation: { ...forgeDescriptor.presentation, features: { ...forgeDescriptor.presentation.features, ...features } },
    });

    it('publishes the change-host features only when declared', () => {
      const published = publicProviderDescriptor(changeHost(
        { merge: { methods: ['submit'] }, reviewModel: 'votes', revisions: true, createVia: 'push' },
        { branchHeads: false, submitRequirements: true },
      ), 3);
      expect(published.features).toMatchObject({
        reviewModel: 'votes', revisions: true, createByPush: true, branchHeads: false, submitRequirements: true,
      });
      const features = publicProviderDescriptor(github, 0).features;
      for (const key of ['reviewModel', 'revisions', 'createByPush', 'branchHeads', 'submitRequirements']) {
        expect(features).not.toHaveProperty(key);
      }
    });

    it('refuses submit beside another merge method, and unknown change-host values', () => {
      expect(() => createProviderDescriptors([changeHost({ merge: { methods: ['submit', 'merge'] } })])).toThrow('submit must be the only method');
      expect(() => createProviderDescriptors([changeHost({ reviewModel: 'stars' })])).toThrow('review model');
      expect(() => createProviderDescriptors([changeHost({ createVia: 'email' })])).toThrow('create method');
      expect(() => createProviderDescriptors([changeHost({ revisions: 'yes' })])).toThrow('revisions');
      expect(() => createProviderDescriptors([changeHost({ reviewDismiss: 'any' })])).toThrow('review dismissal');
      expect(createProviderDescriptors([changeHost({ merge: { methods: ['submit'] } })]).has('review')).toBe(true);
      const facade = createProviderDescriptors([]);
      expect(() => facade.attachExtension({ ...changeHost({ merge: { methods: ['squash', 'submit'] } }), id: 'ext-review' })).toThrow('submit');
    });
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

  it('publishes the review dismissal and undismissal an extension descriptor declares', () => {
    const published = publicProviderDescriptor({ ...forgeDescriptor, id: 'ext-forge' }, 3).capabilities;
    expect(published).toMatchObject({ reviewDismiss: 'others', reviewUndismiss: true });
  });
});
