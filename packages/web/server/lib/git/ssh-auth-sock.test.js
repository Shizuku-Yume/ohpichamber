import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { resolveSshAuthSock } from './ssh-auth-sock.js';

it.runIf(process.platform !== 'win32')('coalesces the whole lookup per HOME and PATH, including equal missing socket paths', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpi-gpg-'));
  try {
    vi.stubEnv('SSH_AUTH_SOCK', undefined);
    vi.stubEnv('GNUPGHOME', undefined);
    vi.stubEnv('GPG_TEST_ROOT', root);
    for (const bin of ['first', 'second']) {
      fs.mkdirSync(path.join(root, bin));
      fs.writeFileSync(path.join(root, bin, 'gpgconf'), [
        '#!/bin/sh',
        `echo "${bin} \${HOME##*/} $1" >> "$GPG_TEST_ROOT/log"`,
        '[ "$1" = --list-dirs ] && echo "$GPG_TEST_ROOT/missing"',
        'exit 0',
      ].join('\n'), { mode: 0o755 });
    }
    const lookup = (home, bin) => {
      vi.stubEnv('HOME', path.join(root, home));
      vi.stubEnv('PATH', path.join(root, bin));
      return resolveSshAuthSock();
    };
    const probes = [lookup('a', 'first'), lookup('a', 'first'), lookup('a', 'second'), lookup('b', 'first')];
    expect(await Promise.all(probes)).toEqual([null, null, null, null]);
    expect(await lookup('a', 'first')).toBeNull();
    const calls = fs.readFileSync(path.join(root, 'log'), 'utf8').trim().split('\n');
    expect(calls).toHaveLength(9);
    expect(calls.filter((line) => line.endsWith('--launch')).sort()).toEqual([
      'first a --launch', 'first b --launch', 'second a --launch',
    ]);
    vi.stubEnv('SSH_AUTH_SOCK', '/explicit');
    expect(await resolveSshAuthSock()).toBe('/explicit');
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it.runIf(process.platform !== 'win32')('rechecks a missing socket after the retry window and never shares a positive value with another HOME', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpi-gpg-'));
  try {
    vi.stubEnv('SSH_AUTH_SOCK', undefined);
    vi.stubEnv('GNUPGHOME', undefined);
    vi.stubEnv('HOME', root);
    vi.stubEnv('PATH', root);
    fs.writeFileSync(path.join(root, 'gpgconf'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    expect(await resolveSshAuthSock()).toBeNull();
    const socket = path.join(root, '.gnupg', 'S.gpg-agent.ssh');
    const stat = fs.promises.stat;
    vi.spyOn(fs.promises, 'stat').mockImplementation(async (name, ...args) =>
      name === socket ? { isSocket: () => true } : stat(name, ...args));
    expect(await resolveSshAuthSock()).toBeNull();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    expect(await resolveSshAuthSock()).toBe(socket);
    vi.stubEnv('HOME', path.join(root, 'other'));
    expect(await resolveSshAuthSock()).toBeNull();
    vi.stubEnv('HOME', root);
    expect(await resolveSshAuthSock()).toBe(socket);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
