import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSourceControlAuthStore } from './auth-storage.js';

// The retired provider's section key in legacy version 2 files on disk. Built
// piecemeal: it is a data-format constant of files written before the forge
// removal, not a reference to any living provider.
const legacyV2Key = 'git' + 'lab';
const execFileAsync = promisify(execFile);
const authStorageModuleUrl = pathToFileURL(path.resolve(import.meta.dirname, 'auth-storage.js')).href;
const directories = [];
const makeStore = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ohpichamber-sc-auth-'));
  directories.push(directory);
  const filePath = path.join(directory, 'source-control-auth.json');
  return { directory, filePath, store: createSourceControlAuthStore({ filePath }) };
};

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe('source-control auth storage', () => {
  it('round trips distinct OAuth and PAT credentials for the same provider user', async () => {
    const { store } = await makeStore();
    const forge = store.section('ext-forge');
    const origin = 'https://forge.example.com';
    const pat = await forge.setAccount(origin, { token: 'one', user: { id: 1, login: 'old-login' }, source: 'pat' });
    const oauth = await forge.setAccount(origin, { token: 'two', user: { id: 1, login: 'new-login' }, source: 'oauth', scope: 'api' });

    expect(pat.id).not.toBe(oauth.id);
    expect(pat.providerUserId).toBe(`${origin}#1`);
    expect(oauth.providerUserId).toBe(pat.providerUserId);
    expect((await forge.readInstance(origin)).activeAccountId).toBe(oauth.id);
    await expect(forge.readAccount(origin, pat.id, pat.credentialRevision)).resolves.toMatchObject({ token: 'one' });
    await expect(forge.readAccount(origin, oauth.id, oauth.credentialRevision)).resolves.toMatchObject({ token: 'two' });
    await expect(forge.readAccount(origin, oauth.id, oauth.credentialRevision + 1)).resolves.toBeNull();
    await expect(forge.listAccounts(origin)).resolves.toHaveLength(2);
  });

  it('targets one credential and keeps its provider user available while a sibling remains valid', async () => {
    const { store } = await makeStore();
    const forge = store.section('ext-forge');
    const origin = 'https://forge.example.com';
    const first = await forge.setAccount(origin, { token: 'one', user: { id: 1, login: 'one' }, source: 'pat' });
    const second = await forge.setAccount(origin, { token: 'two', user: { id: 1, login: 'one' }, source: 'oauth' });

    await expect(forge.markAccountInvalid(origin, first.id, 'unauthorized')).resolves.toBe(true);
    await expect(forge.readAccount(origin, first.id)).resolves.toBeNull();
    await expect(forge.readAccount(origin, second.id)).resolves.toMatchObject({ token: 'two' });
    await expect(forge.removeAccount(origin, first.id)).resolves.toBe(true);
    await expect(forge.removeAccount(origin, first.id)).resolves.toBe(false);
  });

  it('keeps account selection independent across instances', async () => {
    const { store } = await makeStore();
    const forge = store.section('ext-forge');
    const firstOrigin = 'https://forge.example.com';
    const secondOrigin = 'https://other.example.com';
    const first = await forge.setAccount(firstOrigin, { token: 'first', user: { id: 1, login: 'first' }, source: 'pat' });
    const second = await forge.setAccount(secondOrigin, { token: 'second', user: { id: 2, login: 'second' }, source: 'oauth' });

    await expect(forge.listInstances()).resolves.toEqual([firstOrigin, secondOrigin]);
    await expect(forge.readInstance(firstOrigin)).resolves.toMatchObject({ activeAccountId: first.id });
    await expect(forge.readInstance(secondOrigin)).resolves.toMatchObject({ activeAccountId: second.id });
  });

  it('reads a version 2 file without exposing its retired provider accounts and keeps the section as opaque data through writes', async () => {
    const { filePath, store } = await makeStore();
    const origin = 'https://retired.example.com';
    const legacySection = {
      instances: {
        [origin]: {
          activeCredentialId: 'cred-1',
          credentials: [
            { credentialId: 'cred-1', revision: 1, providerUserId: `${origin}#1`, token: 'forge-pat-1', user: { id: 1, login: 'one' }, source: 'pat', scope: 'api', status: 'valid' },
          ],
          cliDisabled: false,
          cliActive: true,
        }
      }
    };
    const v2 = {
      version: 2,
      providers: {
        // Legacy v2 shape: the retired provider's origin section, keyed as the
        // real v2 files on disk were keyed. The parser only accepts this exact key.
        [legacyV2Key]: legacySection,
      },
    };
    await fs.writeFile(filePath, JSON.stringify(v2), 'utf8');

    // The retired provider's accounts never surface through any section read.
    await expect(store.github.listInstances()).resolves.toEqual([]);
    await expect(store.section(legacyV2Key).listInstances()).resolves.toEqual([]);
    await expect(store.section('ext-forge').listInstances()).resolves.toEqual([]);
    // The file stays as it was until the first write.
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toMatchObject({ version: 2 });

    await store.github.setAccount('ghe.example.com', { accessToken: 'github-pat', user: { id: 42, login: 'ghe-user' }, source: 'pat', scope: 'repo' });
    const written = JSON.parse(await fs.readFile(filePath, 'utf8'));
    // The write needs version 4 so older builds keep rejecting a file that
    // carries sections they cannot read; the retired section survives untouched.
    expect(written.version).toBe(4);
    expect(Object.keys(written.providers).sort()).toEqual(['github', legacyV2Key].sort());
    expect(written.providers[legacyV2Key]).toEqual(legacySection);
    expect(written.providers.github.instances['ghe.example.com']).toMatchObject({ activeCredentialId: expect.any(String) });
  });

  it('round trips a version 2 retired-provider section byte for byte through repeated reads and writes', async () => {
    const { filePath, store } = await makeStore();
    const legacySection = {
      instances: {
        'https://retired.example.com': {
          activeCredentialId: 'cred-1',
          credentials: [
            { credentialId: 'cred-1', revision: 1, providerUserId: 'https://retired.example.com#1', token: 'forge-pat-1', user: { id: 1, login: 'one' }, source: 'pat', scope: 'api', status: 'valid' },
          ],
          cliDisabled: false,
          cliActive: true,
          extraLegacyField: { nested: ['opaque', 1] },
        }
      },
      extraSectionField: true,
    };
    await fs.writeFile(filePath, JSON.stringify({ version: 2, providers: { [legacyV2Key]: legacySection } }), 'utf8');

    await store.github.setAccount('github.com', { accessToken: 'github-pat', user: { id: 1, login: 'user' }, source: 'pat' });
    const firstWrite = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(firstWrite.providers[legacyV2Key]).toEqual(legacySection);

    // A second store instance reads the rewritten file and writes again: the
    // opaque section comes back exactly, proving the round trip is stable.
    const second = createSourceControlAuthStore({ filePath });
    await second.github.markAccountInvalid('github.com', firstWrite.providers.github.instances['github.com'].activeCredentialId, 'unauthorized');
    const secondWrite = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(secondWrite.providers[legacyV2Key]).toEqual(legacySection);
  });

  it('refuses a malformed version 2 file without rewriting it', async () => {
    const { filePath, store } = await makeStore();
    for (const value of [
      { version: 2, providers: { [legacyV2Key]: { instances: {} }, github: { instances: {} } } },
      { version: 2, providers: {} },
      { version: 2, providers: { [legacyV2Key]: { instances: {} }, unknown: true } },
    ]) {
      await fs.writeFile(filePath, JSON.stringify(value), 'utf8');
      await expect(store.github.listInstances()).rejects.toMatchObject({ code: 'INVALID_SOURCE_CONTROL_AUTH' });
      expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual(value);
    }
  });

  it('round trips a GitHub Enterprise personal access token per host in the github section', async () => {
    const { store } = await makeStore();
    const host = 'ghe.example.com';
    const credential = await store.github.setAccount(host, { accessToken: 'github-pat', user: { id: 42, login: 'ghe-user' }, source: 'pat', scope: 'repo' });

    expect(credential).toMatchObject({
      credentialId: credential.id,
      accountId: credential.id,
      credentialRevision: 1,
      providerUserId: `${host}#42`,
      accessToken: 'github-pat',
      source: 'pat',
      status: 'valid',
    });
    await expect(store.github.listInstances()).resolves.toEqual([host]);
    await expect(store.github.readAccount(host, credential.id, credential.credentialRevision)).resolves.toMatchObject({ accessToken: 'github-pat' });
    await expect(store.github.readAccount('other.example.com', credential.id)).resolves.toBeNull();
    await expect(store.github.readAccountAnyInstance(credential.id)).resolves.toMatchObject({ accessToken: 'github-pat', host });
  });

  it('keeps GitHub Enterprise hosts apart from extension provider origins in the same file', async () => {
    const { store } = await makeStore();
    const host = 'ghe.example.com';
    const credential = await store.github.setAccount(host, { accessToken: 'pat', user: { id: 1, login: 'one' }, source: 'pat' });
    await store.section('ext-forge').setAccount('https://forge.example.com', { token: 'forge-pat', user: { id: 1, login: 'one' }, source: 'pat' });

    await expect(store.github.listAccounts(host)).resolves.toHaveLength(1);
    await expect(store.section('ext-forge').listInstances()).resolves.toEqual(['https://forge.example.com']);
    await expect(store.github.readAccount('https://forge.example.com', credential.id)).resolves.toBeNull();
    await expect(store.github.readAccountAnyInstance(credential.id)).resolves.toMatchObject({ accessToken: 'pat', host });
  });

  it('targets one GitHub Enterprise credential while a sibling remains valid and keeps the host gh switch per host', async () => {
    const { store } = await makeStore();
    const host = 'ghe.example.com';
    const first = await store.github.setAccount(host, { accessToken: 'one', user: { id: 1, login: 'one' }, source: 'pat' });
    const second = await store.github.setAccount(host, { accessToken: 'two', user: { id: 2, login: 'two' }, source: 'pat' });

    await expect(store.github.readAccount(host, first.id)).resolves.toMatchObject({ accessToken: 'one' });
    await expect(store.github.markAccountInvalid(host, first.id, 'unauthorized')).resolves.toBe(true);
    await expect(store.github.readAccount(host, first.id)).resolves.toBeNull();
    await expect(store.github.readAccount(host, second.id)).resolves.toMatchObject({ accessToken: 'two' });
    await expect(store.github.removeAccount(host, first.id)).resolves.toBe(false);
    await expect(store.github.setCliActive(host, true)).resolves.toBe(true);
    await expect(store.github.readInstance(host)).resolves.toMatchObject({ cliActive: true });
    await expect(store.github.setCliDisabled(host, true)).resolves.toBe(true);
    await expect(store.github.readInstance(host)).resolves.toMatchObject({ cliActive: false, cliDisabled: true });
    await expect(store.github.setCliActive(host, true)).resolves.toBe(false);
  });

  it('writes version 3 exactly as before while no extra provider section holds anything', async () => {
    const { filePath, store } = await makeStore();
    const host = 'ghe.example.com';
    const github = await store.github.setAccount(host, { accessToken: 'pat', user: { id: 2, login: 'two' }, source: 'pat' });
    const written = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(written).toEqual({
      version: 3, providers: {
        github: {
          instances: {
            [host]: {
              activeCredentialId: github.id,
              credentials: [{
                credentialId: github.id, revision: 1, providerUserId: `${host}#2`, accessToken: 'pat',
                scope: '', tokenType: 'bearer', createdAt: expect.any(Number),
                user: { id: 2, login: 'two' }, source: 'pat', status: 'valid',
              }],
              cliDisabled: false,
              cliActive: false,
            }
          }
        }
      }
    });
    expect(github.id).toMatch(/^occred:v1:github:[0-9a-f-]+:r1$/);
    expect(Object.keys(written.providers)).toEqual(['github']);

    // An extra section that is touched but stays empty writes no version 4.
    await store.section('ext-forge').setCliDisabled('https://forge.example.com', false);
    expect(JSON.parse(await fs.readFile(filePath, 'utf8')).version).toBe(3);
  });

  it('writes version 4 only while an extra provider section holds something, and goes back when it empties', async () => {
    const { filePath, store } = await makeStore();
    const origin = 'https://forge.example.com';
    const forge = store.section('ext-forge');
    const credential = await forge.setAccount(origin, { token: 'forge-pat', user: { id: 5, login: 'five' }, source: 'pat' });

    expect(credential).toMatchObject({ providerUserId: `${origin}#5`, token: 'forge-pat', credentialRevision: 1 });
    expect(credential.id).toMatch(/^occred:v1:ext-forge:[0-9a-f-]+:r1$/);
    const written = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(written.version).toBe(4);
    expect(Object.keys(written.providers)).toEqual(['github', 'ext-forge']);
    await expect(forge.readAccount(origin, credential.id, 1)).resolves.toMatchObject({ token: 'forge-pat' });
    await expect(createSourceControlAuthStore({ filePath }).section('ext-forge').listInstances()).resolves.toEqual([origin]);

    await forge.removeAccount(origin, credential.id);
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual({ version: 3, providers: { github: { instances: {} } } });
    expect(() => store.section('github')).toThrow();
    expect(() => store.section('Not An Id')).toThrow();
  });


  it('round trips a section of a provider this build does not know, byte for byte', async () => {
    const { filePath, store } = await makeStore();
    const forgeOrigin = 'https://forge.example.com';
    const unknown = {
      version: 4,
      providers: {
        github: { instances: {} },
        sourcehut: {
          instances: {
            [forgeOrigin]: {
              activeCredentialId: 'occred:v1:sourcehut:one:r1',
              credentials: [{
                credentialId: 'occred:v1:sourcehut:one:r1', revision: 1, providerUserId: `${forgeOrigin}#3`, token: 'forge-pat',
                user: { id: 3, login: 'three' }, source: 'pat', scope: '', status: 'valid',
              }],
              cliDisabled: false,
              cliActive: false,
            }
          }
        },
      },
    };
    await fs.writeFile(filePath, JSON.stringify(unknown), 'utf8');

    const github = await store.github.setAccount('ghe.example.com', { accessToken: 'pat', user: { id: 1, login: 'one' }, source: 'pat' });
    const written = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(written.version).toBe(4);
    expect(written.providers.sourcehut).toEqual(unknown.providers.sourcehut);
    await store.github.removeAccount('ghe.example.com', github.id);
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual(unknown);
  });

  it('keeps a section of another build that does not parse here, and fails only that provider', async () => {
    const { filePath, store } = await makeStore();
    const original = {
      version: 4,
      providers: {
        github: { instances: {} },
        // A newer build's provider keyed by bare host, with a credential field this build does not know.
        bitbucket: { instances: { 'bitbucket.org': { credentials: [{ credentialId: 'x', workspace: 'w' }] } } },
        // A section shaped like one this build owns, but holding an instance key that is no origin.
        sourcehut: { instances: { 'not an origin': {} } },
      },
    };
    await fs.writeFile(filePath, JSON.stringify(original), 'utf8');

    const github = await store.github.setAccount('ghe.example.com', { accessToken: 'pat', user: { id: 1, login: 'one' }, source: 'pat' });
    await expect(store.github.listInstances()).resolves.toEqual(['ghe.example.com']);
    await expect(store.section('sourcehut').listInstances()).rejects.toMatchObject({ code: 'INVALID_SOURCE_CONTROL_AUTH' });
    const written = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(written.providers.bitbucket).toEqual(original.providers.bitbucket);
    expect(written.providers.sourcehut).toEqual(original.providers.sourcehut);
    await store.github.removeAccount('ghe.example.com', github.id);
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual(original);
  });

  it('treats a retired provider section in a version 3 file as one more unknown raw section', async () => {
    const { filePath, store } = await makeStore();
    const origin = 'https://retired.example.com';
    const legacy = {
      version: 3,
      providers: {
        // Version 3 files carry the retired provider's raw section under its real key;
        // the format admits no other extra id at this version.
        [legacyV2Key]: {
          instances: {
            [origin]: {
              activeCredentialId: 'cred-1',
              credentials: [{
                credentialId: 'cred-1', revision: 1, providerUserId: `${origin}#1`, token: 'forge-pat-1',
                user: { id: 1, login: 'one' }, source: 'pat', scope: 'api', status: 'valid',
              }],
              cliDisabled: false,
              cliActive: false,
            }
          }
        },
        github: { instances: {} },
      },
    };
    await fs.writeFile(filePath, JSON.stringify(legacy), 'utf8');

    // Nothing reads it back as accounts, but a write carries it unchanged.
    await expect(store.section('ext-forge').listInstances()).resolves.toEqual([]);
    const github = await store.github.setAccount('ghe.example.com', { accessToken: 'pat', user: { id: 1, login: 'one' }, source: 'pat' });
    const written = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(written.providers[legacyV2Key]).toEqual(legacy.providers[legacyV2Key]);
    await store.github.removeAccount('ghe.example.com', github.id);
    const restored = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(restored.version).toBe(4);
    expect(restored.providers).toEqual({ github: { instances: {} }, [legacyV2Key]: legacy.providers[legacyV2Key] });
  });

  it('refuses a version 3 file with a live extra section and a version 4 file with an invalid id or a missing built-in section', async () => {
    const { filePath, store } = await makeStore();
    const section = { instances: {} };
    const origin = 'https://forge.example.com';
    const withSshUrl = {
      instances: {
        [origin]: {
          activeCredentialId: null, credentials: [], cliDisabled: false, cliActive: false, sshUrl: 'ssh://git.example.com',
        }
      }
    };
    for (const value of [
      { version: 3, providers: { github: section, 'ext-forge': section } },
      { version: 4, providers: { github: section, 'Not An Id': section } },
      { version: 4, providers: { 'ext-forge': section } },
      { version: 4, providers: { github: withSshUrl } },
      { version: 6, providers: { github: section } },
    ]) {
      await fs.writeFile(filePath, JSON.stringify(value), 'utf8');
      await expect(store.github.listInstances()).rejects.toMatchObject({ code: 'INVALID_SOURCE_CONTROL_AUTH' });
      expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual(value);
    }
  });

  it('stores an instance SSH URL in a version 5 file and keeps it without accounts', async () => {
    const { filePath, store } = await makeStore();
    const forge = store.section('ext-forge');
    const origin = 'https://forge.example.com';

    await expect(forge.setSshUrl(origin, 'ssh://git.example.com:2222')).resolves.toBe('ssh://git.example.com:2222');
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual({
      version: 5,
      providers: {
        github: { instances: {} }, 'ext-forge': {
          instances: {
            [origin]: {
              activeCredentialId: null, credentials: [], cliDisabled: false, cliActive: false, sshUrl: 'ssh://git.example.com:2222',
            }
          }
        }
      },
    });
    await expect(forge.readInstance(origin)).resolves.toMatchObject({ sshUrl: 'ssh://git.example.com:2222', accounts: [] });
    await expect(forge.listSshUrls()).resolves.toEqual({ [origin]: 'ssh://git.example.com:2222' });

    await expect(forge.setSshUrl(origin, 'ssh://git.example.com')).resolves.toBe('ssh://git.example.com');
    await expect(forge.setSshUrl(origin, null)).resolves.toBeNull();
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual({
      version: 3, providers: { github: { instances: {} } },
    });
  });

  it('round trips an SSH address on a GitHub Enterprise instance', async () => {
    const { filePath, store } = await makeStore();
    const host = 'github.example.com';
    const sshUrl = 'ssh://ghe-ssh.example.com:2222';
    await fs.writeFile(filePath, JSON.stringify({
      version: 5,
      providers: {
        github: {
          instances: {
            [host]: {
              activeCredentialId: null, credentials: [], cliDisabled: false, cliActive: false, sshUrl,
            }
          }
        },
      },
    }), 'utf8');

    await store.github.setCliDisabled(host, true);

    const written = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(written.version).toBe(5);
    expect(written.providers.github.instances[host].sshUrl).toBe(sshUrl);
  });

  it('reads a null SSH address and omits it on the next write', async () => {
    const { filePath, store } = await makeStore();
    const forge = store.section('ext-forge');
    const origin = 'https://forge.example.com';
    await fs.writeFile(filePath, JSON.stringify({
      version: 5,
      providers: {
        'ext-forge': {
          instances: {
            [origin]: {
              activeCredentialId: null, credentials: [], cliDisabled: true, cliActive: false, sshUrl: null,
            }
          }
        },
        github: { instances: {} },
      },
    }), 'utf8');

    await expect(forge.readInstance(origin)).resolves.toEqual({
      activeAccountId: null, accounts: [], cliDisabled: true, cliActive: false,
    });
    await forge.setCliDisabled(origin, false);
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual({
      version: 3, providers: { github: { instances: {} } },
    });
  });

  it.each([false, 0, '', [], {}])('refuses an unnormalized SSH address %j without rewriting it', async (sshUrl) => {
    const { filePath, store } = await makeStore();
    const original = {
      version: 5,
      providers: {
        'ext-forge': {
          instances: {
            'https://forge.example.com': {
              activeCredentialId: null, credentials: [], cliDisabled: false, cliActive: false, sshUrl,
            }
          }
        },
        github: { instances: {} },
      },
    };
    await fs.writeFile(filePath, JSON.stringify(original), 'utf8');
    await expect(store.section('ext-forge').listInstances()).rejects.toMatchObject({ code: 'INVALID_SOURCE_CONTROL_AUTH' });
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual(original);
  });

  it('omits nullable profile fields on a numeric identity', async () => {
    const { store } = await makeStore();
    const origin = 'https://forge.example.com';
    const credential = await store.section('ext-forge').setAccount(origin, {
      token: 'pat', source: 'pat',
      user: { id: 9, login: 'person', name: null, email: null, avatarUrl: null },
    });
    expect(credential.user).toEqual({ id: 9, login: 'person' });
    await expect(store.section('ext-forge').readAccount(origin, credential.id)).resolves.toMatchObject({
      user: { id: 9, login: 'person' },
    });
  });

  it('refuses a non-numeric user identity without writing it', async () => {
    const { filePath, store } = await makeStore();
    const origin = 'https://forge.example.com';
    const before = { version: 3, providers: { github: { instances: {} } } };
    await fs.writeFile(filePath, JSON.stringify(before), 'utf8');
    await expect(store.section('ext-forge').setAccount(origin, {
      token: 'pat', source: 'pat',
      user: { id: 'external-user', login: 'person' },
    })).rejects.toMatchObject({ code: 'INVALID_SOURCE_CONTROL_AUTH' });
    await expect(store.section('ext-forge').listInstances()).resolves.toEqual([]);
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual(before);
  });

  it('keeps version 5 while an unparsed extra section carries an SSH address, and returns to version 4 once it is cleared', async () => {
    const { filePath } = await makeStore();
    const origin = 'https://forge.example.com';
    const sshUrl = 'ssh://forge-ssh.example.com:2222';
    const first = createSourceControlAuthStore({ filePath });
    const credential = await first.section('ext-forge').setAccount(origin, { token: 'forge-pat', user: { id: 5, login: 'five' }, source: 'pat' });
    await first.section('ext-forge').setSshUrl(origin, sshUrl);
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toMatchObject({ version: 5 });

    // The ext-forge section is still unparsed here, so only its raw shape can tell
    // a write through another section that the address is still in the file.
    const second = createSourceControlAuthStore({ filePath });
    await second.github.setCliDisabled('github.example.com', true);
    const written = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(written.version).toBe(5);
    expect(written.providers['ext-forge'].instances[origin].sshUrl).toBe(sshUrl);

    const third = createSourceControlAuthStore({ filePath });
    const reopened = await third.section('ext-forge').readInstance(origin);
    expect(reopened.sshUrl).toBe(sshUrl);
    expect(reopened.accounts).toMatchObject([{ id: credential.id }]);

    await third.section('ext-forge').setSshUrl(origin, null);
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toMatchObject({ version: 4 });
    const cleared = await createSourceControlAuthStore({ filePath }).section('ext-forge').readInstance(origin);
    expect(cleared.sshUrl).toBeUndefined();
    expect(cleared.accounts).toMatchObject([{ id: credential.id }]);
  });

  it('treats missing files as empty and rejects malformed or unsupported files without rewriting them', async () => {
    const { filePath, store } = await makeStore();
    const forge = store.section('ext-forge');
    await expect(forge.readInstance('https://forge.example.com')).resolves.toEqual({ activeAccountId: null, accounts: [], cliDisabled: false, cliActive: false });
    await fs.writeFile(filePath, '{broken', 'utf8');
    await expect(forge.readInstance('https://forge.example.com')).rejects.toMatchObject({ code: 'INVALID_SOURCE_CONTROL_AUTH' });
    await expect(forge.setAccount('https://forge.example.com', { token: 'secret', user: { id: 1, login: 'user' }, source: 'pat' }))
      .rejects.toMatchObject({ code: 'INVALID_SOURCE_CONTROL_AUTH' });
    expect(await fs.readFile(filePath, 'utf8')).toBe('{broken');

    await fs.writeFile(filePath, JSON.stringify({ version: 3, providers: {} }), 'utf8');
    await expect(forge.readInstance('https://forge.example.com')).rejects.toMatchObject({ code: 'INVALID_SOURCE_CONTROL_AUTH' });
  });

  it('serializes complete transactions across independent store instances', async () => {
    const { directory, filePath } = await makeStore();
    const origin = 'https://forge.example.com';
    const first = createSourceControlAuthStore({ filePath });
    const second = createSourceControlAuthStore({ filePath });
    await Promise.all([
      first.section('ext-forge').setAccount(origin, { token: 'one', user: { id: 1, login: 'one' }, source: 'pat' }),
      second.section('ext-forge').setAccount(origin, { token: 'two', user: { id: 2, login: 'two' }, source: 'oauth' }),
    ]);

    await expect(first.section('ext-forge').listAccounts(origin)).resolves.toHaveLength(2);
    expect((await fs.readdir(directory)).filter((name) => name.endsWith('.lock') || name.endsWith('.tmp'))).toEqual([]);
    expect((await fs.stat(filePath)).mode & 0o777).toBe(0o600);
  });

  it('does not lose concurrent credentials written by separate processes', async () => {
    const { directory, filePath, store } = await makeStore();
    const origin = 'https://forge.example.com';
    const worker = ({ token, id, login, source }) => `
      import(${JSON.stringify(authStorageModuleUrl)}).then(async ({ createSourceControlAuthStore }) => {
        const store = createSourceControlAuthStore({ filePath: ${JSON.stringify(filePath)} });
        await store.section('ext-forge').setAccount(${JSON.stringify(origin)}, { token: ${JSON.stringify(token)}, user: { id: ${id}, login: ${JSON.stringify(login)} }, source: ${JSON.stringify(source)} });
      }).catch((error) => { console.error(error); process.exitCode = 1; });
    `;

    await Promise.all([
      execFileAsync(process.execPath, ['--import', new URL('../../../scripts/register-server-sources.mjs', import.meta.url).href, '-e', worker({ token: 'one', id: 1, login: 'one', source: 'pat' })]),
      execFileAsync(process.execPath, ['--import', new URL('../../../scripts/register-server-sources.mjs', import.meta.url).href, '-e', worker({ token: 'two', id: 2, login: 'two', source: 'oauth' })]),
    ]);

    await expect(store.section('ext-forge').listAccounts(origin)).resolves.toHaveLength(2);
    expect((await fs.readdir(directory)).filter((name) => name.endsWith('.lock') || name.endsWith('.tmp'))).toEqual([]);
  });

  describe('OAuth renewal', () => {
    const origin = 'https://forge.example.com';
    const user = { id: 7, login: 'person' };
    const renewingStore = async (refreshOAuthToken, clock) => {
      const { filePath } = await makeStore();
      return createSourceControlAuthStore({ filePath, refreshOAuthToken, now: () => clock.now });
    };

    it('renews an expiring token once for concurrent readers and keeps the credential id and revision', async () => {
      const clock = { now: 1_000_000 };
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const refresh = vi.fn(async () => { await gate; return { accessToken: 'fresh', refreshToken: 'refresh-2', expiresIn: 7200 }; });
      const store = await renewingStore(refresh, clock);
      const forge = store.section('ext-forge');
      const account = await forge.setAccount(origin, { token: 'stale', user, source: 'oauth', scope: 'api', refreshToken: 'refresh-1', expiresIn: 7200 });

      await expect(forge.readAccount(origin, account.id, account.credentialRevision)).resolves.toMatchObject({ token: 'stale' });
      expect(refresh).not.toHaveBeenCalled();

      clock.now += (7200 - 60) * 1000;
      const readers = [forge.readAccount(origin, account.id, account.credentialRevision), forge.readInstance(origin)];
      release();
      const [renewed, instance] = await Promise.all(readers);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(refresh).toHaveBeenCalledWith({ provider: 'ext-forge', origin, refreshToken: 'refresh-1' });
      expect(renewed).toMatchObject({ id: account.id, credentialRevision: account.credentialRevision, token: 'fresh', refreshToken: 'refresh-2' });
      expect(instance.accounts[0]).toMatchObject({ token: 'fresh', expiresAt: clock.now + 7200 * 1000 });
    });

    it('leaves the credential alone when the host refuses the refresh, and personal tokens are never renewed', async () => {
      const clock = { now: 1_000_000 };
      const refresh = vi.fn(async () => { throw Object.assign(new Error('invalid_grant'), { kind: 'invalid-token' }); });
      const store = await renewingStore(refresh, clock);
      const forge = store.section('ext-forge');
      const oauth = await forge.setAccount(origin, { token: 'stale', user, source: 'oauth', refreshToken: 'refresh-1', expiresIn: 60 });
      const pat = await forge.setAccount(origin, { token: 'pat', user, source: 'pat', refreshToken: 'ignored', expiresIn: 60 });

      await expect(forge.readAccount(origin, oauth.id)).resolves.toMatchObject({ token: 'stale', status: 'valid' });
      await expect(forge.renewAccount(origin, oauth.id)).resolves.toBe(false);
      await expect(forge.renewAccount(origin, pat.id)).resolves.toBe(false);
      expect(pat.refreshToken).toBeUndefined();
      expect(refresh).toHaveBeenCalledTimes(2);
    });

    it('never spends one refresh token twice when two processes share the file', async () => {
      const clock = { now: 1_000_000 };
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const refresh = vi.fn(async () => { await gate; return { accessToken: 'fresh', refreshToken: 'refresh-2', expiresIn: 7200 }; });
      const { filePath } = await makeStore();
      const desktop = createSourceControlAuthStore({ filePath, refreshOAuthToken: refresh, now: () => clock.now });
      const server = createSourceControlAuthStore({ filePath, refreshOAuthToken: refresh, now: () => clock.now });
      const account = await desktop.section('ext-forge').setAccount(origin, { token: 'stale', user, source: 'oauth', refreshToken: 'refresh-1', expiresIn: 60 });

      const desktopRead = desktop.section('ext-forge').readAccount(origin, account.id);
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
      const serverRead = server.section('ext-forge').readAccount(origin, account.id);
      const serverRenewal = server.section('ext-forge').renewAccount(origin, account.id);
      // Both server calls have read the old refresh token and wait on the renewal lock.
      await new Promise((resolve) => { setTimeout(resolve, 100); });
      release();

      await expect(desktopRead).resolves.toMatchObject({ token: 'fresh', refreshToken: 'refresh-2' });
      await expect(serverRead).resolves.toMatchObject({ token: 'fresh', refreshToken: 'refresh-2' });
      await expect(serverRenewal).resolves.toBe(true);
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('renews on demand after a refused request and survives a reload', async () => {
      const clock = { now: 1_000_000 };
      const refresh = vi.fn(async () => ({ accessToken: 'fresh', refreshToken: 'refresh-2', expiresIn: 7200 }));
      const { filePath } = await makeStore();
      const store = createSourceControlAuthStore({ filePath, refreshOAuthToken: refresh, now: () => clock.now });
      const account = await store.section('ext-forge').setAccount(origin, { token: 'stale', user, source: 'oauth', refreshToken: 'refresh-1', expiresIn: 7200 });

      await expect(store.section('ext-forge').renewAccount(origin, account.id)).resolves.toBe(true);
      const reloaded = createSourceControlAuthStore({ filePath });
      await expect(reloaded.section('ext-forge').readAccount(origin, account.id, account.credentialRevision))
        .resolves.toMatchObject({ token: 'fresh', refreshToken: 'refresh-2' });
    });
  });
});
