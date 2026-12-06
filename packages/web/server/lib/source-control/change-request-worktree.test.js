import { describe, expect, it, vi } from 'vitest';
import { createChangeRequestWorktreeSource } from './change-request-worktree.js';
import { ownedOriginInstance } from './origin-instance.js';
import { sshHostMatches } from './ssh-url.js';

const remote = (name, url) => ({
  name,
  fetch: { displayUrl: url, fingerprint: `fp-${name}` },
  push: { displayUrl: url, fingerprint: `fp-${name}` },
});
const read = ({ remotes, providers = null, revision = 4 }) => ({
  revision,
  repository: { repositoryId: 'repo_one', remotes },
  binding: providers ? { providers, remotes: [] } : null,
});
const head = {
  project: { id: 'acme/app', owner: 'acme', name: 'app' },
  headSha: 'b'.repeat(40),
  headBranch: 'feature/fix',
  headOwner: 'Alice',
};

/**
 * The registry order the dialog resolves in. GitHub uses a host-rule fake;
 * the extension-shaped provider owns its origins and, where the instance
 * configures one, a separate SSH address — the two ownership rules the
 * resolution walks, exercised without a built-in behind them.
 */
const githubOwner = () => ({
  auth: {
    listInstances: async () => [],
    ownsHost: ({ host, knownInstances }) => (knownInstances.includes(host) ? host : null),
  },
});
const originOwner = ({ instances, sshUrls }) => ({
  auth: {
    listInstances: async () => instances,
    ownsHost: (endpoint) => {
      const owned = ownedOriginInstance(endpoint);
      if (owned) return owned;
      // An SSH remote reaches the instance through the SSH address it configured,
      // on the address's own port; an HTTPS remote on that host is not the instance.
      if (endpoint.sshPort !== undefined) {
        for (const [instance, sshUrl] of Object.entries(sshUrls)) {
          if (!instances.includes(instance)) continue;
          if (sshHostMatches(sshUrl, endpoint.host, endpoint.sshPort)) return instance;
        }
      }
      return null;
    },
    listSshHosts: async () => Object.entries(sshUrls).map(([instance, sshUrl]) => ({ instance, sshUrl })),
  },
});

const registryWith = ({ extInstances = [], extSshHosts = [], order = ['github', 'ext-forge'], failing = [] } = {}) => {
  const sshUrls = Object.fromEntries(extSshHosts.map(({ instance, sshUrl }) => [instance, sshUrl]));
  const implementations = {
    github: githubOwner(),
    'ext-forge': originOwner({ instances: extInstances, sshUrls }),
  };
  const descriptors = {
    github: { id: 'github', label: 'GitHub', instance: { defaultInstances: ['github.com'] } },
    'ext-forge': { id: 'ext-forge', label: 'Forge', instance: { defaultInstances: [] } },
  };
  return {
    list: () => order.map((id) => descriptors[id]),
    implementation: async (id) => {
      if (failing.includes(id)) throw new Error(`${id} failed to load`);
      return implementations[id] ?? null;
    },
  };
};

const setup = ({ binding, accounts = {}, extInstances = [], extSshHosts = [], order, failing }) => {
  const readChangeRequestHead = vi.fn(async () => head);
  const readCurrentAccountId = vi.fn(async ({ provider, instance }) => accounts[`${provider}:${instance}`] ?? null);
  const resolve = createChangeRequestWorktreeSource({
    readBinding: vi.fn(async () => binding),
    providers: registryWith({ extInstances, extSshHosts, order, failing }),
    readCurrentAccountId,
    readChangeRequestHead,
  });
  return { resolve, readChangeRequestHead, readCurrentAccountId };
};

describe('change request source for a worktree made by number', () => {
  it('reads an unbound GitHub project with the current account and its primary remote', async () => {
    const { resolve, readChangeRequestHead } = setup({
      binding: read({ remotes: [remote('upstream', 'https://example.com/x.git'), remote('origin', 'git@github.com:acme/app.git')], revision: 0 }),
      accounts: { 'github:github.com': 'github.com#7' },
    });

    const result = await resolve({ directory: '/repo', number: 42 });

    const context = {
      directory: '/repo', repositoryId: 'repo_one', provider: 'github', instance: 'github.com',
      accountId: 'github.com#7', bindingRevision: 0, primaryRemote: 'origin',
    };
    expect(readChangeRequestHead).toHaveBeenCalledExactlyOnceWith({ context, number: 42 });
    expect(result).toEqual({
      headBranch: 'feature/fix',
      sourceRequest: {
        context, project: head.project, number: 42,
        expectedHeadSha: 'b'.repeat(40), requestedRemoteName: 'pr-alice',
      },
    });
  });

  it('uses a ready bound provider and does not ask for that host\'s current account', async () => {
    const { resolve, readChangeRequestHead, readCurrentAccountId } = setup({
      binding: read({
        remotes: [remote('origin', 'https://github.com/acme/app.git')],
        providers: [{
          provider: 'github', instance: 'github.com', accountId: 'github.com#9', primaryRemote: 'origin',
          readiness: 'ready', endpoint: { fingerprint: 'fp-origin' },
        }],
      }),
      accounts: { 'github:github.com': 'github.com#7' },
    });

    await resolve({ directory: '/repo', number: 42 });

    expect(readCurrentAccountId).not.toHaveBeenCalled();
    expect(readChangeRequestHead.mock.calls[0][0].context).toMatchObject({ accountId: 'github.com#9', bindingRevision: 4 });
  });

  it.each([
    'git@forgessh.example.com:team/app.git',
    'ssh://git@forgessh.example.com/team/app.git',
    'ssh://git@forgessh.example.com:22/team/app.git',
  ])('reads a pull request through the instance\'s separate SSH address: %s', async (url) => {
    const { resolve, readChangeRequestHead } = setup({
      binding: read({ remotes: [remote('origin', url)] }),
      accounts: { 'ext-forge:https://forge.example.com': 'https://forge.example.com#3' },
      extInstances: ['https://forge.example.com'],
      extSshHosts: [{ instance: 'https://forge.example.com', sshUrl: 'ssh://forgessh.example.com' }],
      order: ['ext-forge', 'github'],
    });

    await resolve({ directory: '/repo', number: 7 });

    expect(readChangeRequestHead.mock.calls[0][0].context).toMatchObject({
      provider: 'ext-forge', instance: 'https://forge.example.com', accountId: 'https://forge.example.com#3',
    });
  });

  it('reads a pull request through a non-default SSH port', async () => {
    const { resolve, readChangeRequestHead } = setup({
      binding: read({ remotes: [remote('origin', 'ssh://git@forgessh.example.com:2222/team/app.git')] }),
      accounts: { 'ext-forge:https://forge.example.com': 'https://forge.example.com#3' },
      extInstances: ['https://forge.example.com'],
      extSshHosts: [{ instance: 'https://forge.example.com', sshUrl: 'ssh://forgessh.example.com:2222' }],
      order: ['ext-forge', 'github'],
    });

    await resolve({ directory: '/repo', number: 7 });

    expect(readChangeRequestHead.mock.calls[0][0].context).toMatchObject({
      provider: 'ext-forge', instance: 'https://forge.example.com', accountId: 'https://forge.example.com#3',
    });
  });

  it('does not claim an instance on another SSH port', async () => {
    const { resolve } = setup({
      binding: read({ remotes: [remote('origin', 'ssh://git@forgessh.example.com:2200/team/app.git')] }),
      accounts: { 'ext-forge:https://forge.example.com': 'https://forge.example.com#3' },
      extInstances: ['https://forge.example.com'],
      extSshHosts: [{ instance: 'https://forge.example.com', sshUrl: 'ssh://forgessh.example.com:2222' }],
      order: ['ext-forge', 'github'],
    });

    await expect(resolve({ directory: '/repo', number: 7 })).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
  });

  it.each([
    ['https://forgessh.example.com/team/app.git', 'ssh://forgessh.example.com'],
    ['https://forgessh.example.com/team/app.git', 'ssh://forgessh.example.com:443'],
    ['https://forgessh.example.com:2222/team/app.git', 'ssh://forgessh.example.com:2222'],
  ])('refuses an HTTPS remote on the SSH-only host: %s and %s', async (url, sshUrl) => {
    const { resolve, readChangeRequestHead, readCurrentAccountId } = setup({
      binding: read({ remotes: [remote('origin', url)] }),
      accounts: { 'ext-forge:https://forge.example.com': 'https://forge.example.com#3' },
      extInstances: ['https://forge.example.com'],
      extSshHosts: [{ instance: 'https://forge.example.com', sshUrl }],
      order: ['ext-forge'],
    });

    await expect(resolve({ directory: '/repo', number: 7 })).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    expect(readCurrentAccountId).not.toHaveBeenCalled();
    expect(readChangeRequestHead).not.toHaveBeenCalled();
  });

  it('prefers the earlier provider in registry order, as the dialog does', async () => {
    const binding = read({ remotes: [remote('origin', 'https://forge.example.com/acme/app.git'), remote('mirror', 'https://github.com/acme/app.git')] });
    const accounts = { 'ext-forge:https://forge.example.com': 'forge#1', 'github:github.com': 'github.com#7' };
    const extInstances = ['https://forge.example.com'];
    const { resolve, readChangeRequestHead } = setup({ binding, accounts, extInstances });

    await resolve({ directory: '/repo', number: 42 });

    expect(readChangeRequestHead.mock.calls[0][0].context).toMatchObject({ provider: 'github', primaryRemote: 'mirror' });

    // The order is the registry's, not a provider name's.
    const reversed = setup({ binding, accounts, extInstances, order: ['ext-forge', 'github'] });
    await reversed.resolve({ directory: '/repo', number: 42 });
    expect(reversed.readChangeRequestHead.mock.calls[0][0].context).toMatchObject({ provider: 'ext-forge', primaryRemote: 'origin' });
  });

  it('reads a change request on a connected self-hosted instance', async () => {
    const { resolve, readChangeRequestHead } = setup({
      binding: read({ remotes: [remote('origin', 'git@forge.example.com:team/app.git')] }),
      accounts: { 'ext-forge:https://forge.example.com': 'https://forge.example.com#3' },
      extInstances: ['https://forge.example.com'],
    });

    await resolve({ directory: '/repo', number: 7 });

    expect(readChangeRequestHead.mock.calls[0][0]).toMatchObject({
      number: 7,
      context: { provider: 'ext-forge', instance: 'https://forge.example.com', accountId: 'https://forge.example.com#3' },
    });
  });

  it('tells two instances on one host apart by the remote\'s port', async () => {
    const { resolve, readChangeRequestHead } = setup({
      binding: read({ remotes: [remote('origin', 'https://forge.example.com:8443/team/app.git')] }),
      accounts: {
        'ext-forge:https://forge.example.com': 'https://forge.example.com#3',
        'ext-forge:https://forge.example.com:8443': 'https://forge.example.com:8443#4',
      },
      extInstances: ['https://forge.example.com', 'https://forge.example.com:8443'],
    });

    await resolve({ directory: '/repo', number: 7 });

    expect(readChangeRequestHead.mock.calls[0][0].context)
      .toMatchObject({ instance: 'https://forge.example.com:8443', accountId: 'https://forge.example.com:8443#4' });
  });

  it('still reads with GitHub when another provider fails to load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    const { resolve, readChangeRequestHead } = setup({
      binding: read({ remotes: [remote('origin', 'https://github.com/acme/app.git')] }),
      accounts: { 'github:github.com': 'github.com#7' },
      failing: ['ext-forge'],
    });

    await resolve({ directory: '/repo', number: 42 });

    expect(readChangeRequestHead.mock.calls[0][0].context).toMatchObject({ provider: 'github' });
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('refuses a project no connected account can read, before asking any provider', async () => {
    const { resolve, readChangeRequestHead } = setup({
      binding: read({ remotes: [remote('origin', 'https://github.com/acme/app.git')] }),
    });

    await expect(resolve({ directory: '/repo', number: 42 })).rejects.toMatchObject({
      status: 409, code: 'AUTHENTICATION_REQUIRED', message: 'No connected GitHub or Forge account can read this project',
    });
    expect(readChangeRequestHead).not.toHaveBeenCalled();
  });

  it('passes a provider refusal through unchanged', async () => {
    const gone = Object.assign(new Error('Pull request #42 has no branch to check out: its fork was deleted'), { status: 409 });
    const { resolve, readChangeRequestHead } = setup({
      binding: read({ remotes: [remote('origin', 'https://github.com/acme/app.git')] }),
      accounts: { 'github:github.com': 'github.com#7' },
    });
    readChangeRequestHead.mockRejectedValueOnce(gone);

    await expect(resolve({ directory: '/repo', number: 42 })).rejects.toBe(gone);
  });
});
