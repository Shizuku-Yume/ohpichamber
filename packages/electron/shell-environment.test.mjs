import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdtemp, open, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createShellEnvironmentLoader } from './shell-environment.mjs';

test('concurrent callers await one complete environment and later calls reuse it', async () => {
  let complete;
  let calls = 0;
  const load = createShellEnvironmentLoader({
    platform: 'darwin',
    env: { SHELL: '/bin/zsh' },
    execute: (file, args, options) => {
      calls++;
      assert.equal(file, '/bin/zsh');
      assert.deepEqual(args, ['-il', '-c', 'echo __OHPICHAMBER_ENV__; env -0 && echo __OHPICHAMBER_ENV_END__']);
      assert.equal(options.timeout, 5000);
      assert.equal(options.windowsHide, true);
      return new Promise(resolve => { complete = resolve; });
    },
  });
  const first = load();
  const second = load();
  assert.equal(first, second);
  complete({ stdout: Buffer.from('PATH=/shell/bin\0VALUE=a=b\nsecond line\0EMPTY=\0invalid\0=invalid\0') });
  const result = await first;
  assert.deepEqual(result, { PATH: '/shell/bin', VALUE: 'a=b\nsecond line', EMPTY: '' });
  assert.equal(await second, result);
  assert.equal(await load(), result);
  assert.equal(calls, 1);
});

// Stands in for a shell whose interactive rc file prints a banner to stdout
// before it runs the probe command: only the `echo` part of the command and
// `env -0` are emulated.
const shellWithBanner = (banner, environment) => async (_file, args) => {
  const command = args[2];
  const echoed = command.match(/^echo (\S+); /);
  return { stdout: Buffer.from(banner + (echoed ? `${echoed[1]}\n` : '') + environment) };
};

test('keeps shell startup output out of the environment', async () => {
  const load = createShellEnvironmentLoader({
    platform: 'darwin',
    env: { SHELL: '/bin/zsh' },
    execute: shellWithBanner('Welcome to test-host\n', 'HOME=/home/test-user\0PATH=/shell/bin\0'),
  });
  assert.deepEqual(await load(), { HOME: '/home/test-user', PATH: '/shell/bin' });
});

test('keeps startup output that has no trailing newline out of the environment', async () => {
  const load = createShellEnvironmentLoader({
    platform: 'linux',
    env: { SHELL: '/bin/bash' },
    execute: shellWithBanner('mode=banner', 'HOME=/home/test-user\0'),
  });
  assert.deepEqual(await load(), { HOME: '/home/test-user' });
});

for (const failure of ['error', 'empty']) {
  test(`falls back to login-only after ${failure}, keeping callers pending`, async () => {
    const modes = [];
    const load = createShellEnvironmentLoader({
      platform: 'linux', env: { SHELL: '/bin/bash' },
      execute: async (_file, args) => {
        modes.push(args[0]);
        if (args[0] === '-il') {
          if (failure === 'error') throw new Error('Failed shell');
          return { stdout: Buffer.from('') };
        }
        return { stdout: Buffer.from('OHPICHAMBER_SKIP_LOCAL_SERVER=1\0') };
      },
    });
    const [first, second] = await Promise.all([load(), load()]);
    assert.deepEqual(first, { OHPICHAMBER_SKIP_LOCAL_SERVER: '1' });
    assert.equal(first, second);
    assert.deepEqual(modes, ['-il', '-l']);
  });
}

test('caches total failure rather than probing on each startup call', async () => {
  let calls = 0;
  const load = createShellEnvironmentLoader({
    platform: 'linux', env: {},
    execute: async file => {
      assert.equal(file, '/bin/sh');
      calls++;
      throw new Error('Unavailable');
    },
  });
  assert.equal(await load(), null);
  assert.equal(await load(), null);
  assert.equal(calls, 2);
});

test('skips unsupported Nushell without launching a probe', async () => {
  for (const shell of ['/usr/bin/nu', '/usr/bin/nu.exe']) {
    const load = createShellEnvironmentLoader({
      platform: 'linux', env: { SHELL: shell },
      execute: () => assert.fail('Nushell must not receive POSIX shell flags'),
    });
    assert.equal(await load(), null);
  }
});

test('retains the Windows environment loader and caches its result', async () => {
  let calls = 0;
  const load = createShellEnvironmentLoader({
    platform: 'win32',
    loadWindowsEnv: () => { calls++; return { PATH: 'C:\\tools' }; },
    execute: () => assert.fail('Windows must not launch a login shell'),
  });
  assert.deepEqual(await load(), { PATH: 'C:\\tools' });
  await load();
  assert.equal(calls, 1);
});

const withShell = async (t, script) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'oc-shell-env-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const shell = path.join(directory, 'shell');
  await writeFile(shell, '#!/bin/sh\n' + script, { mode: 0o700 });
  return shell;
};

// macOS validates a freshly written executable on its first exec, which costs
// hundreds of milliseconds. A probe deadline in that range then expires on
// process startup instead of on the behavior under test, so run a cheap branch
// of the script once to pay the validation before the probe is timed.
const warmExec = (shell, args) => new Promise(resolve => {
  // Best effort: a warm-up that cannot spawn must not take the file down with
  // an unhandled error, because the probe below still reports the failure.
  spawn(shell, args, { stdio: 'ignore' }).once('close', resolve).once('error', resolve);
});

test('real slow shell leaves the event loop responsive and stdin closed', { skip: process.platform === 'win32' }, async t => {
  const shell = await withShell(t, 'read ignored && exit 1\n/bin/sleep 0.2\nprintf "READY=yes\\0"\n');
  const load = createShellEnvironmentLoader({ env: { SHELL: shell } });
  let finished = false;
  const pending = load().then(result => { finished = true; return result; });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(finished, false, 'a timer must run while the shell is still working');
  assert.deepEqual(await pending, { READY: 'yes' });
});

test('real probe timeout kills the attempt and falls back', { skip: process.platform === 'win32' }, async t => {
  const shell = await withShell(t, 'if [ "$1" = "-il" ]; then printf "%s" "$$" > "$0.pid"; exec /bin/sleep 10; fi\nprintf "FALLBACK=yes\\0"\n');
  await warmExec(shell, ['-l', '-c', 'env -0']);
  const load = createShellEnvironmentLoader({ env: { SHELL: shell }, timeoutMs: 100 });
  assert.deepEqual(await load(), { FALLBACK: 'yes' });
  const pid = Number(await readFile(shell + '.pid', 'utf8').catch(() => ''));
  assert.ok(pid, 'the timed-out probe must have started');
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('real probe failure falls back without accepting partial output', { skip: process.platform === 'win32' }, async t => {
  const shell = await withShell(t, 'if [ "$1" = "-il" ]; then printf "PARTIAL=no\\0"; exit 1; fi\nprintf "COMPLETE=yes\\0"\n');
  const load = createShellEnvironmentLoader({ env: { SHELL: shell } });
  assert.deepEqual(await load(), { COMPLETE: 'yes' });
});

test('ignores verbose shell stderr without losing the environment', { skip: process.platform === 'win32' }, async t => {
  const shell = await withShell(t, `exec "${process.execPath}" -e 'process.stderr.write("x".repeat(2 * 1024 * 1024)); process.stdout.write("READY=yes\\0")'\n`);
  const load = createShellEnvironmentLoader({ env: { SHELL: shell } });
  assert.deepEqual(await load(), { READY: 'yes' });
});

test('bounds stdout and falls back instead of accepting truncated environment', { skip: process.platform === 'win32' }, async t => {
  const shell = await withShell(t, `if [ "$1" = "-il" ]; then exec "${process.execPath}" -e 'process.stdout.write("KEY=" + "x".repeat(2 * 1024 * 1024))'; fi\nprintf "FALLBACK=yes\\0"\n`);
  const load = createShellEnvironmentLoader({ env: { SHELL: shell } });
  assert.deepEqual(await load(), { FALLBACK: 'yes' });
});

test('cancellation before startup launches no shell', async () => {
  const controller = new AbortController();
  controller.abort();
  const load = createShellEnvironmentLoader({
    platform: 'linux', signal: controller.signal,
    execute: () => assert.fail('Canceled startup must not spawn'),
  });
  await assert.rejects(load(), { name: 'AbortError' });
});

test('quit cancels a real in-flight shell, waits for exit and skips fallback', { skip: process.platform === 'win32' }, async t => {
  const shell = await withShell(t, 'printf "%s" "$$" > "$0.pid"\nexec /bin/sleep 10\n');
  const controller = new AbortController();
  const load = createShellEnvironmentLoader({ env: { SHELL: shell }, signal: controller.signal });
  const pending = load();
  let pid;
  for (let attempt = 0; attempt < 100; attempt++) {
    const text = await readFile(shell + '.pid', 'utf8').catch(() => '');
    if (text) { pid = Number(text); break; }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(pid, 'probe process must have started');
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  await assert.rejects(load(), { name: 'AbortError' });
});

// A profile job owns the write end of stdout until the test releases it. Use
// a FIFO rather than racing a fixed sleep against process startup or teardown.
const profileJob = async (t, probe) => {
  const shell = await withShell(t, `if [ "$1" = "-l" ]; then printf "FALLBACK=yes\\0"; exit; fi
(read -r go < "$0.go" && echo tick && : > "$0.done") &
echo "$!" > "$0.job"
${probe}
`);
  execFileSync('mkfifo', [shell + '.go']);
  const gate = await open(shell + '.go', 'r+');
  t.after(() => gate.close());
  return { shell, gate };
};

const waitForFile = (t, file) => new Promise(resolve => {
  const watcher = watch(path.dirname(file), (_event, name) => {
    if (name === path.basename(file)) resolve();
  });
  t.after(() => watcher.close());
});

const posix = { skip: process.platform === 'win32', timeout: 5_000 };
test('a profile job keeps stdout and can still write after a successful login probe', posix, async t => {
  const { shell, gate } = await profileJob(t, 'export PROBE_READY=yes; exec /bin/sh -c "$3"');
  const load = createShellEnvironmentLoader({ env: { SHELL: shell } });
  assert.equal((await load())?.PROBE_READY, 'yes');
  const written = waitForFile(t, shell + '.done');
  await gate.write('go\n');
  await written;
});

for (const [scenario, command] of [
  ['nonzero exit even after the end marker', '/bin/sh -c "$3"; exit 1'],
  ['clean exit before the end marker', 'printf "__OHPICHAMBER_ENV__\\nPARTIAL=no\\0"; exit 0'],
  ['timeout while the shell ignores TERM', 'trap "" TERM; wait'],
]) {
  test(`a profile job cannot block fallback on ${scenario}`, posix, async t => {
    const { shell } = await profileJob(t, command);
    await warmExec(shell, ['-l']);
    const load = createShellEnvironmentLoader({ env: { SHELL: shell }, timeoutMs: 300 });
    assert.deepEqual(await load(), { FALLBACK: 'yes' });
    assert.ok(Number(await readFile(shell + '.job', 'utf8')) > 0);
  });
}

test('quit cancels a probe even if a profile job still holds stdout', posix, async t => {
  const { shell } = await profileJob(t, 'trap "" TERM; : > "$0.ready"; wait');
  const controller = new AbortController();
  const ready = waitForFile(t, shell + '.ready');
  const load = createShellEnvironmentLoader({ env: { SHELL: shell }, signal: controller.signal });
  const pending = load();
  await ready;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});
