import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBindingService } from './binding-service.js';
import { createBindingStore } from './binding-storage.js';
import { parseBindingStore } from './binding-contract.js';
import { createMutationStore } from './mutation-storage.js';
import { allowsTopLevelProjects, joinProjectPath, splitProjectPath } from './project-path.js';
import { sourceControlProviderDescriptors } from './provider-descriptors.js';
import { detachExtensionDescriptors } from './provider-descriptors.test-support.js';
import { buildExtensionDescriptor } from './extension-descriptor.js';
import { fingerprintRemoteUrl, redactRemoteUrl } from './url-redaction.js';
import { parseTrackedItem, trackedItemKey } from '../tracked-items/items.js';

/**
 * A path provider hosts projects with no owner segment (`demo`) as well as
 * nested ones (`team/app/sub`). Selectors keep `{ owner, name }`, split on
 * the last slash, with an empty owner for a top-level project; every other
 * provider keeps requiring an owner, and every key it stored reads exactly
 * as before. The path provider here is an extension: no built-in provider
 * uses path-form projects.
 */
const PATH_INSTANCE = 'https://pathforge.example.com';
const pathForgeContribution = {
  wire: 1,
  label: 'PathForge',
  terminology: { changeRequest: 'pullRequest', ci: 'checks' },
  referencePrefix: { changeRequest: '#', issue: '#' },
  repositoryPath: 'path',
  instances: {
    defaultInstances: [],
    custom: true,
    allowLoopbackHttp: true,
    allowPort: true,
    placeholder: PATH_INSTANCE,
  },
  capabilities: {
    projects: true, issues: true, changeRequests: true, draftChangeRequests: false,
    merge: { methods: ['merge'] }, ci: false, comments: true, commentEdit: false, reviews: false,
    state: true, labels: false, reviewers: false, changeRequestPatch: false, liveSummaries: true,
  },
  token: { header: 'authorization', scheme: 'token', scopes: ['repo'] },
  transport: { httpsUsername: { kind: 'login' }, appendDotGitToHttpsClone: false },
  limits: { commentMaxLength: 65_536, reviewerId: 'numeric', labelsMax: 20, reviewersMax: 10 },
  trackedItems: { batchLimit: 25 },
  presentation: {
    abbreviation: 'PR',
    promptNoun: 'pull request',
    sharedNumberSpace: true,
    iconPath: 'M2 6h15v5.5z',
    urls: { changeRequest: ['/{owner}/{repo}/pulls/{number}'], issue: ['/{owner}/{repo}/issues/{number}'] },
    features: { authorCanReview: true, issueCloseReason: false },
    changeRequestTemplates: [],
  },
};
const ownerForgeContribution = { ...pathForgeContribution, repositoryPath: 'owner/name' };
const nsForgeContribution = { ...pathForgeContribution, repositoryPath: 'namespace/name' };
const attachPathForges = () => {
  if (!sourceControlProviderDescriptors.has('ext-pathforge')) {
    sourceControlProviderDescriptors.attachExtension(
      buildExtensionDescriptor({ guestId: 'pathforge', contribution: pathForgeContribution, guest: { name: 'PathForge', version: '1.0.0' } }),
    );
  }
  if (!sourceControlProviderDescriptors.has('ext-ownerforge')) {
    sourceControlProviderDescriptors.attachExtension(
      buildExtensionDescriptor({ guestId: 'ownerforge', contribution: ownerForgeContribution, guest: { name: 'OwnerForge', version: '1.0.0' } }),
    );
  }
  if (!sourceControlProviderDescriptors.has('ext-nsforge')) {
    sourceControlProviderDescriptors.attachExtension(
      buildExtensionDescriptor({ guestId: 'nsforge', contribution: nsForgeContribution, guest: { name: 'NsForge', version: '1.0.0' } }),
    );
  }
};

const directories = [];
afterEach(async () => {
  detachExtensionDescriptors();
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe('project paths', () => {
  it('splits on the last slash and joins back', () => {
    attachPathForges();
    expect(splitProjectPath('team/app/sub')).toEqual({ owner: 'team/app', name: 'sub' });
    expect(splitProjectPath('demo')).toEqual({ owner: '', name: 'demo' });
    expect(joinProjectPath('team/app', 'sub')).toBe('team/app/sub');
    expect(joinProjectPath('', 'demo')).toBe('demo');
    expect(allowsTopLevelProjects(sourceControlProviderDescriptors.get('ext-pathforge'))).toBe(true);
    for (const id of ['github', 'ext-ownerforge']) expect(allowsTopLevelProjects(sourceControlProviderDescriptors.get(id))).toBe(false);
  });
});

describe('top-level projects in bindings', () => {
  const endpoint = (url) => ({ rawUrl: url, displayUrl: redactRemoteUrl(url), fingerprint: fingerprintRemoteUrl(url) });
  const bindClone = async (url, provider = 'ext-pathforge', instance = PATH_INSTANCE) => {
    attachPathForges();
    const remote = { name: 'origin', fetch: endpoint(url), push: endpoint(url) };
    const context = { supported: true, repositoryId: 'repo_one', configRevision: 'config_one', bare: false, remotes: [remote], transportRevision: 'transport_one' };
    const files = new Map();
    const fsImpl = {
      readFile: async (file) => { if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files.get(file); },
      mkdir: async () => { }, chmod: async () => { }, rm: async (file) => { files.delete(file); },
      writeFile: async (file, text) => { files.set(file, text); },
      rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from); },
      open: async (file) => {
        if (files.has(file)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
        files.set(file, '');
        return { writeFile: async (text) => { files.set(file, text); }, stat: async () => ({ dev: 1n, ino: 1n }), close: async () => { } };
      },
      lstat: async () => ({ dev: 1n, ino: 1n }), unlink: async (file) => { files.delete(file); },
    };
    const service = createBindingService({
      store: createBindingStore({ filePath: '/bindings.json', fsImpl }),
      resolveRepository: async () => ({ ...context, remotes: [{ name: 'origin', fetch: { displayUrl: remote.fetch.displayUrl, fingerprint: remote.fetch.fingerprint }, push: { displayUrl: remote.push.displayUrl, fingerprint: remote.push.fingerprint } }] }),
      resolveTransportRepository: vi.fn(async () => structuredClone(context)),
    });
    const result = await service.bindClonedRepository({
      directory: '/repo', approvedEndpoint: url, transportMode: 'anonymous',
      providerAccount: { provider, instance, accountId: 'acct-1' },
    });
    return { result, persisted: files.get('/bindings.json') };
  };

  it('binds a nested path-provider project with its owner path', async () => {
    const { result } = await bindClone(`${PATH_INSTANCE}/team/app/sub`);
    expect(result.binding.providers[0].repository).toEqual({ owner: 'team/app', name: 'sub' });
  });

  it('binds a top-level path-provider project and keeps the persisted record readable by older builds', async () => {
    const { result, persisted } = await bindClone(`${PATH_INSTANCE}/demo`);
    expect(result.binding.providers[0]).toMatchObject({ provider: 'ext-pathforge', readiness: 'ready' });
    // No `repository` with an empty owner is written: the strict parser of a
    // build that predates top-level projects reads the file as it always did.
    expect(result.binding.providers[0]).not.toHaveProperty('repository');
    expect(() => parseBindingStore(JSON.parse(persisted))).not.toThrow();
    expect(persisted).not.toContain('"owner":""');
  });

  it('still refuses a single-segment path for an owner/name provider', async () => {
    await expect(bindClone('https://ownerforge.example.com/demo', 'ext-ownerforge', 'https://ownerforge.example.com'))
      .rejects.toMatchObject({ code: 'INVALID_SOURCE_CONTROL_BINDING' });
  });
});

describe('top-level projects in mutation records', () => {
  const makeStore = async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ohpichamber-project-path-'));
    directories.push(directory);
    return createMutationStore({ filePath: path.join(directory, 'source-control-mutations.json') });
  };
  const claim = (provider, owner) => ({
    key: `${provider}-${owner || 'top'}`, inputDigest: 'digest', kind: 'change-request-merge',
    actor: { provider, instance: 'https://forge.example.com', accountId: 'acct-1' },
    target: { repositoryId: 'repo', bindingRevision: 1, primaryRemote: 'origin', project: { id: 'demo', owner, name: 'demo' }, number: 4 },
  });

  it('accepts an empty owner only for a path provider, and round-trips it', async () => {
    attachPathForges();
    const store = await makeStore();
    await expect(store.claim(claim('ext-pathforge', ''))).resolves.toMatchObject({ status: 'claimed' });
    await expect(store.complete('ext-pathforge-top', 'digest', { state: 'succeeded', result: { project: { id: 'demo', owner: '', name: 'demo' } } }))
      .resolves.toMatchObject({ state: 'succeeded' });
    await expect(store.read('ext-pathforge-top')).resolves.toMatchObject({ target: { project: { owner: '' } } });
    await expect(store.claim(claim('ext-ownerforge', ''))).rejects.toThrow();
  });
});

describe('top-level projects in tracked items', () => {
  const item = (provider, owner) => ({ provider, instance: PATH_INSTANCE, kind: 'pull', owner, repo: 'demo', number: 7 });

  it('accepts an empty owner only for a path provider and keys it by the joined path', () => {
    attachPathForges();
    const pathforge = parseTrackedItem(item('ext-pathforge', ''));
    expect(pathforge).toMatchObject({ owner: '', repo: 'demo' });
    expect(trackedItemKey(pathforge)).toBe('ext-pathforge|https://pathforge.example.com|pull|demo#7');
    expect(parseTrackedItem(item('ext-ownerforge', ''))).toBeNull();
    // Owners that exist keep the key they always had.
    expect(trackedItemKey(parseTrackedItem(item('ext-ownerforge', 'team')))).toBe('ext-ownerforge|https://pathforge.example.com|pull|team/demo#7');
    expect(trackedItemKey(parseTrackedItem(item('ext-nsforge', 'team/app')))).toBe('ext-nsforge|https://pathforge.example.com|pull|team/app/demo#7');
  });
});
