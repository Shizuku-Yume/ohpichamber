#!/usr/bin/env node
// `node --test scripts/upstream-watch.test.mjs`. No live network: the upstream
// remote is a fixture repository on disk served through `file://`, the npm
// document is a fixture object served by a loopback HTTP server (node's fetch
// does not speak `file://`), and the fork repository is a fixture with a
// `main` carrying Ported-from trailers. Parsing, release ranges, the
// ported-commit matching and the failure report are covered without touching
// github.com or registry.npmjs.org.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { after, test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildReleases,
  compareVersions,
  mirrorKey,
  parseLsRemoteTags,
  parsePortedLog,
  parseRevListLog,
  readPinnedOmpVersion,
  renderOmp,
  renderOhPiChamber,
} from './upstream-watch.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'upstream-watch.mjs');
const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const mkroot = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'upstream-watch-'));
  roots.push(root);
  return root;
};

const git = (cwd, args, env = {}) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
  });

// A fixture upstream remote with tagged commits; `commitSpecs` is a list of
// `{ message, tag?, date?, trailer? }` committed in order on main.
const buildUpstream = (root, commitSpecs) => {
  const work = path.join(root, 'upstream-work');
  mkdirSync(work, { recursive: true });
  git(work, ['init', '-q', '-b', 'main']);
  git(work, ['config', 'user.email', 'fixture@example.com']);
  git(work, ['config', 'user.name', 'fixture']);
  const shas = [];
  for (const spec of commitSpecs) {
    writeFileSync(path.join(work, 'file.txt'), `${spec.message}\n`);
    git(work, ['add', 'file.txt']);
    const message = spec.trailer ? `${spec.message}\n\n${spec.trailer}` : spec.message;
    const env = spec.date ? { GIT_COMMITTER_DATE: spec.date, GIT_AUTHOR_DATE: spec.date } : {};
    git(work, ['commit', '-q', '-m', message], env);
    shas.push(git(work, ['rev-parse', 'HEAD']).trim());
    if (spec.tag) git(work, ['tag', spec.tag]);
  }
  return { work, shas };
};

// A fixture fork repository: the baseline, the pinned package.json, and a main
// whose commits optionally carry Ported-from trailers.
const buildFork = (root, { forkPointSha, portedShas = [] }) => {
  const fork = path.join(root, 'fork');
  mkdirSync(fork, { recursive: true });
  git(fork, ['init', '-q', '-b', 'main']);
  git(fork, ['config', 'user.email', 'fixture@example.com']);
  git(fork, ['config', 'user.name', 'fixture']);
  mkdirSync(path.join(fork, '.workflow'), { recursive: true });
  writeFileSync(
    path.join(fork, '.workflow/upstream-baseline.json'),
    JSON.stringify({ upstream: { repository: 'unused', revision: forkPointSha, metadataVersion: '2.8.0' } }),
  );
  writeFileSync(
    path.join(fork, 'package.json'),
    JSON.stringify({ overrides: { '@oh-my-pi/pi-coding-agent': 'file:vendor/omp/x/tarballs/oh-my-pi-pi-coding-agent-19.1.0.tgz' } }),
  );
  writeFileSync(path.join(fork, 'seed.txt'), 'seed\n');
  git(fork, ['add', '-A']);
  git(fork, ['commit', '-q', '-m', 'seed']);
  for (const upstreamSha of portedShas) {
    writeFileSync(path.join(fork, 'seed.txt'), `port of ${upstreamSha}\n`);
    git(fork, ['add', '-A']);
    git(fork, ['commit', '-q', '-m', `fix: port\n\nPorted-from: openchamber/openchamber@${upstreamSha}`]);
  }
  return fork;
};

const sha = (n) => String(n).padStart(40, '0');

// A loopback HTTP server serving one JSON document; the script under test
// fetches it exactly like the npm registry document, and the server closes
// when the fixture root is cleaned up.
const serveJson = async (document) => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(document);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/`;
};

// The script clones the upstream URL through git, so the fixture remote must
// be a `file://` URL: a plain path makes git ignore the partial-clone filter
// and copies objects instead of exercising the remote protocol.
const fileUrl = (work) => `file://${work}`;

// Async spawn: a spawnSync parent blocks its own event loop, and the loopback
// npm server above then cannot answer the child under test.
const runScript = (env) =>
  new Promise((resolve, reject) => {
    const child = spawn('node', [SCRIPT], {
      cwd: env.fork,
      env: { ...process.env, ...env.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });

test('parseLsRemoteTags keeps release tags and prefers peeled rows', () => {
  const out = parseLsRemoteTags([
    `${sha(1)}\trefs/tags/v2.8.0`,
    `${sha(2)}\trefs/tags/v2.8.1`,
    `${sha(3)}\trefs/tags/nightly`,
    `${sha(4)}\trefs/tags/v2.9.0`,
    `${sha(5)}\trefs/tags/v2.9.0^{}`,
    '',
  ].join('\n'));
  assert.deepEqual(out, [
    { name: 'v2.8.0', commit: sha(1) },
    { name: 'v2.8.1', commit: sha(2) },
    { name: 'v2.9.0', commit: sha(5) },
  ]);
});

test('buildReleases ranges consecutive tags, starting at the fork point', () => {
  const tags = [
    { name: 'v2.8.0', commit: sha(1) },
    { name: 'v2.8.1', commit: sha(2) },
    { name: 'v2.9.0', commit: sha(3) },
  ];
  assert.deepEqual(buildReleases(tags, sha(1)), [
    { name: 'v2.8.1', commit: sha(2), base: sha(1) },
    { name: 'v2.9.0', commit: sha(3), base: sha(2) },
  ]);
  assert.deepEqual(buildReleases(tags, sha(2)), [
    { name: 'v2.9.0', commit: sha(3), base: sha(2) },
  ]);
  // A fork point no tag points at reports nothing it cannot range honestly.
  assert.deepEqual(buildReleases(tags, sha(9)), [
    { name: 'v2.8.0', commit: sha(1), base: null },
    { name: 'v2.8.1', commit: sha(2), base: sha(1) },
    { name: 'v2.9.0', commit: sha(3), base: sha(2) },
  ]);
});

test('parsePortedLog reads only real Ported-from trailers', () => {
  const upstream = 'a'.repeat(40);
  const forkA = 'b'.repeat(40);
  const forkB = 'c'.repeat(40);
  const text = [
    `${forkA}\x1fopenchamber/openchamber@${upstream}`,
    `${forkB}\x1f`,
    '\x1f',
    `garbage-no-separator`,
  ].join('\0');
  const ported = parsePortedLog(`${text}\0`);
  assert.equal(ported.get(upstream), forkA);
  assert.equal(ported.size, 1);
});

test('parsePortedLog reads distinct full and short SHAs from one commit', () => {
  const fork = 'c'.repeat(40);
  const full = 'a'.repeat(40);
  const short = 'b'.repeat(8);
  const trailers = [
    `openchamber/openchamber@${full}`,
    `other/repo@${'e'.repeat(40)}`,
    `openchamber/openchamber@${short}`,
    `openchamber/openchamber@${full}`,
  ].join('\n');

  assert.deepEqual(parsePortedLog(`${fork}\x1f${trailers}\0`), new Map([
    [full, fork],
    [short, fork],
  ]));
});

test('parseRevListLog reads sha and date rows', () => {
  const text = `${'a'.repeat(40)}\x1f2026-11-26T23:57:36+02:00\0${'b'.repeat(40)}\x1f2026-11-27T00:44:35+02:00\0`;
  assert.deepEqual(parseRevListLog(text), [
    { sha: 'a'.repeat(40), date: '2026-11-26T23:57:36+02:00' },
    { sha: 'b'.repeat(40), date: '2026-11-27T00:44:35+02:00' },
  ]);
});

test('readPinnedOmpVersion reads vendored tarball and bare version pins', () => {
  const vendored = JSON.stringify({ overrides: { '@oh-my-pi/pi-coding-agent': 'file:vendor/omp/a7135b8f/tarballs/oh-my-pi-pi-coding-agent-19.1.0.tgz' } });
  assert.equal(readPinnedOmpVersion(vendored), '19.1.0');
  const bare = JSON.stringify({ dependencies: { '@oh-my-pi/pi-coding-agent': '19.2.1' } });
  assert.equal(readPinnedOmpVersion(bare), '19.2.1');
});

test('compareVersions orders semver numerically', () => {
  assert.ok(compareVersions('19.1.1', '19.1.0') > 0);
  assert.ok(compareVersions('19.2.0', '19.1.9') > 0);
  assert.ok(compareVersions('19.1.0', '19.1.0') === 0);
  assert.ok(compareVersions('2.8.10', '2.8.9') > 0);
});

test('renderOmp lists only versions newer than the pin with dates', () => {
  const lines = renderOmp({
    pinned: '19.1.0',
    versions: [
      { version: '19.2.1', date: '2026-11-27T08:00:00.000Z' },
      { version: '19.1.0', date: '2026-11-21T14:42:15.434Z' },
      { version: '19.1.1', date: '2026-11-23T10:00:00.000Z' },
    ],
  });
  assert.deepEqual(lines, [
    '@oh-my-pi/pi-coding-agent versions newer than pinned 19.1.0:',
    '  19.1.1 (2026-11-23)',
    '  19.2.1 (2026-11-27)',
  ]);
});

test('renderOhPiChamber names ported commits and their counts', () => {
  const upstreamSha = 'a'.repeat(40);
  const otherSha = 'b'.repeat(40);
  const forkSha = 'c'.repeat(40);
  const ported = new Map([[upstreamSha, forkSha]]);
  const lines = renderOhPiChamber({
    forkVersion: '2.8.0',
    ported,
    releases: [
      { name: 'v2.8.1', commit: 'd'.repeat(40), commits: [{ sha: upstreamSha, date: '2026-11-26T23:57:36+02:00' }, { sha: otherSha, date: '2026-11-26T23:57:36+02:00' }] },
      { name: 'v2.9.0', commit: 'e'.repeat(40), commits: [{ sha: 'f'.repeat(40), date: '2026-12-01T10:00:00+02:00' }] },
    ],
  });
  assert.deepEqual(lines, [
    'OpenChamber releases after v2.8.0 (fork point):',
    '  v2.8.1 (2026-11-26)',
    '    ported commits: 1/2',
    `      ${upstreamSha.slice(0, 10)} ported in ${forkSha.slice(0, 10)}`,
    '  v2.9.0 (2026-12-01)',
    '    ported commits: none of 1',
  ]);
});

// End-to-end against fixture repositories: the script's clone/fetch/rev-list
// machinery runs against the fixture remote on disk, never the network.
test('fixture run lists releases, ported commits, and newer OMP versions', async () => {
  const root = mkroot();
  const upstream = buildUpstream(root, [
    { message: 'fork point commit', tag: 'v2.8.0', date: '2026-11-22T02:19:13+02:00' },
    { message: 'fix one', date: '2026-11-26T23:00:00+02:00' },
    { message: 'fix two', date: '2026-11-26T23:30:00+02:00' },
    { message: 'fix three', tag: 'v2.8.1', date: '2026-11-27T00:44:35+02:00' },
  ]);
  const [forkPoint, firstPort, secondPort] = upstream.shas;
  const fork = buildFork(root, { forkPointSha: forkPoint });
  git(fork, ['commit', '-q', '--allow-empty', '-m', [
    'fix: port both changes',
    '',
    `Ported-from: openchamber/openchamber@${firstPort}`,
    `Ported-from: openchamber/openchamber@${secondPort.slice(0, 9)}`,
    `Ported-from: openchamber/openchamber@${firstPort}`,
  ].join('\n')]);
  const cacheDir = path.join(root, 'cache');

  const npmUrl = await serveJson(JSON.stringify({
    versions: { '19.1.0': {}, '19.1.1': {}, '19.2.1': {} },
    time: {
      '19.1.0': '2026-11-21T14:42:15.434Z',
      '19.1.1': '2026-11-23T10:00:00.000Z',
      '19.2.1': '2026-11-27T08:00:00.000Z',
    },
  }));

  const result = await runScript({
    fork,
    env: {
      UPSTREAM_WATCH_OHPICHAMBER_URL: fileUrl(upstream.work),
      UPSTREAM_WATCH_NPM_URL: npmUrl,
      UPSTREAM_WATCH_CACHE_DIR: cacheDir,
    },
  });

  assert.equal(result.status, 0, `stderr: ${result.stderr}`);
  assert.match(result.stdout, /OpenChamber releases after v2\.8\.0/);
  assert.match(result.stdout, /v2\.8\.1 \(2026-11-27\)/);
  assert.match(result.stdout, /ported commits: 2\/3/);
  assert.match(result.stdout, new RegExp(`${firstPort.slice(0, 10)} ported in`));
  assert.match(result.stdout, new RegExp(`${secondPort.slice(0, 10)} ported in`));
  assert.match(result.stdout, /19\.1\.1 \(2026-11-23\)/);
  assert.match(result.stdout, /19\.2\.1 \(2026-11-27\)/);
  assert.doesNotMatch(result.stdout, /19\.1\.0 \(2026-11-21\)/);
});

test('a failed source exits 1, names the source, and still prints the other', async () => {
  const root = mkroot();
  const upstream = buildUpstream(root, [
    { message: 'fork point commit', tag: 'v2.8.0', date: '2026-11-22T02:19:13+02:00' },
    { message: 'fix one', tag: 'v2.8.1', date: '2026-11-27T00:44:35+02:00' },
  ]);
  const fork = buildFork(root, { forkPointSha: upstream.shas[0] });
  const cacheDir = path.join(root, 'cache');

  const npmUrl = await serveJson(JSON.stringify({
    versions: { '19.1.0': {}, '19.2.0': {} },
    time: { '19.1.0': '2026-11-21T14:42:15.434Z', '19.2.0': '2026-11-26T08:00:00.000Z' },
  }));

  // The OhPiChamber URL points at a repository that does not exist: the clone
  // fails, the failure names the OhPiChamber source, and the npm list prints.
  const missing = fileUrl(path.join(root, 'no-such-remote'));
  const result = await runScript({
    fork,
    env: {
      UPSTREAM_WATCH_OHPICHAMBER_URL: missing,
      UPSTREAM_WATCH_NPM_URL: npmUrl,
      UPSTREAM_WATCH_CACHE_DIR: cacheDir,
    },
  });

  assert.equal(result.status, 1, `stdout: ${result.stdout} stderr: ${result.stderr}`);
  assert.match(result.stderr, /could not read OpenChamber releases/);
  assert.match(result.stderr, /failed sources: OpenChamber releases/);
  assert.match(result.stdout, /@oh-my-pi\/pi-coding-agent versions newer than pinned 19\.1\.0/);
  assert.match(result.stdout, /19\.2\.0 \(2026-11-26\)/);
  assert.doesNotMatch(result.stdout, /v2\.8\.1/);
});

test('a failed npm source exits 1 and still prints the OhPiChamber list', async () => {
  const root = mkroot();
  const upstream = buildUpstream(root, [
    { message: 'fork point commit', tag: 'v2.8.0', date: '2026-11-22T02:19:13+02:00' },
    { message: 'fix one', tag: 'v2.8.1', date: '2026-11-27T00:44:35+02:00' },
  ]);
  const fork = buildFork(root, { forkPointSha: upstream.shas[0] });
  const cacheDir = path.join(root, 'cache');

  const result = await runScript({
    fork,
    env: {
      UPSTREAM_WATCH_OHPICHAMBER_URL: fileUrl(upstream.work),
      UPSTREAM_WATCH_NPM_URL: 'http://127.0.0.1:9/unreachable',
      UPSTREAM_WATCH_CACHE_DIR: cacheDir,
      UPSTREAM_WATCH_NPM_TIMEOUT_MS: '5000',
    },
  });

  assert.equal(result.status, 1, `stdout: ${result.stdout} stderr: ${result.stderr}`);
  assert.match(result.stderr, /could not read @oh-my-pi\/pi-coding-agent versions/);
  assert.match(result.stderr, /failed sources: @oh-my-pi\/pi-coding-agent versions/);
  assert.match(result.stdout, /v2\.8\.1 \(2026-11-27\)/);
});

// A release-range failure must fail the whole OhPiChamber source (exit 1,
// named) rather than return a partial list as success. Here the fork-point sha
// is a well-formed sha no upstream commit matches, so the first release has no
// base tag and the range cannot be constructed; the failure persists across the
// rebuild, and the npm list still prints.
test('a release-range failure fails the OhPiChamber source and still prints npm', async () => {
  const root = mkroot();
  const upstream = buildUpstream(root, [
    { message: 'fork point commit', tag: 'v2.8.0', date: '2026-11-22T02:19:13+02:00' },
    { message: 'fix one', tag: 'v2.8.1', date: '2026-11-27T00:44:35+02:00' },
  ]);
  const foreignForkPoint = 'f'.repeat(40);
  const fork = buildFork(root, { forkPointSha: foreignForkPoint });
  const cacheDir = path.join(root, 'cache');

  const npmUrl = await serveJson(JSON.stringify({
    versions: { '19.1.0': {}, '19.2.0': {} },
    time: { '19.1.0': '2026-11-21T14:42:15.434Z', '19.2.0': '2026-11-26T08:00:00.000Z' },
  }));

  const result = await runScript({
    fork,
    env: {
      UPSTREAM_WATCH_OHPICHAMBER_URL: fileUrl(upstream.work),
      UPSTREAM_WATCH_NPM_URL: npmUrl,
      UPSTREAM_WATCH_CACHE_DIR: cacheDir,
    },
  });

  assert.equal(result.status, 1, `stdout: ${result.stdout} stderr: ${result.stderr}`);
  assert.match(result.stderr, /could not read OpenChamber releases/);
  assert.match(result.stderr, /failed sources: OpenChamber releases/);
  assert.match(result.stdout, /@oh-my-pi\/pi-coding-agent versions newer than pinned 19\.1\.0/);
  assert.match(result.stdout, /19\.2\.0 \(2026-11-26\)/);
});

// A mirror damaged in place (HEAD present, objects gone) is rebuilt once and
// the read succeeds, so the rebuild path rather than the failure path runs.
test('a damaged mirror with HEAD present is rebuilt and read', async () => {
  const root = mkroot();
  const upstream = buildUpstream(root, [
    { message: 'fork point commit', tag: 'v2.8.0', date: '2026-11-22T02:19:13+02:00' },
    { message: 'fix one', tag: 'v2.8.1', date: '2026-11-27T00:44:35+02:00' },
  ]);
  const fork = buildFork(root, { forkPointSha: upstream.shas[0] });
  const cacheDir = path.join(root, 'cache');

  const url = fileUrl(upstream.work);
  const mirror = path.join(cacheDir, mirrorKey(url), 'ohpichamber-partial.git');
  mkdirSync(path.dirname(mirror), { recursive: true });
  execFileSync('git', ['clone', '-q', '--bare', upstream.work, mirror], { stdio: 'ignore' });
  rmSync(path.join(mirror, 'objects'), { recursive: true, force: true });
  mkdirSync(path.join(mirror, 'objects'));
  assert.ok(existsSync(path.join(mirror, 'HEAD')), 'the damaged mirror keeps HEAD so it is not re-cloned from scratch');

  const npmUrl = await serveJson(JSON.stringify({
    versions: { '19.1.0': {}, '19.2.0': {} },
    time: { '19.1.0': '2026-11-21T14:42:15.434Z', '19.2.0': '2026-11-26T08:00:00.000Z' },
  }));

  const result = await runScript({
    fork,
    env: {
      UPSTREAM_WATCH_OHPICHAMBER_URL: url,
      UPSTREAM_WATCH_NPM_URL: npmUrl,
      UPSTREAM_WATCH_CACHE_DIR: cacheDir,
    },
  });

  assert.equal(result.status, 0, `stdout: ${result.stdout} stderr: ${result.stderr}`);
  assert.match(result.stdout, /v2\.8\.1 \(2026-11-27\)/);
});

// A lock whose owner process has exited is reclaimed once rather than held
// forever: the read proceeds as if no lock existed.
test('a lock with a dead owner pid is reclaimed', async () => {
  const root = mkroot();
  const upstream = buildUpstream(root, [
    { message: 'fork point commit', tag: 'v2.8.0', date: '2026-11-22T02:19:13+02:00' },
    { message: 'fix one', tag: 'v2.8.1', date: '2026-11-27T00:44:35+02:00' },
  ]);
  const fork = buildFork(root, { forkPointSha: upstream.shas[0] });
  const cacheDir = path.join(root, 'cache');

  // A pid that is certainly dead: a child that has already exited.
  const deadChild = spawn('node', ['-e', 'process.exit(0)']);
  const deadPid = deadChild.pid;
  await new Promise((resolve) => deadChild.on('close', resolve));

  const url = fileUrl(upstream.work);
  const lock = path.join(cacheDir, mirrorKey(url), 'lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(path.join(lock, 'owner'), `${deadPid}\n`);

  const npmUrl = await serveJson(JSON.stringify({
    versions: { '19.1.0': {}, '19.2.0': {} },
    time: { '19.1.0': '2026-11-21T14:42:15.434Z', '19.2.0': '2026-11-26T08:00:00.000Z' },
  }));

  const result = await runScript({
    fork,
    env: {
      UPSTREAM_WATCH_OHPICHAMBER_URL: url,
      UPSTREAM_WATCH_NPM_URL: npmUrl,
      UPSTREAM_WATCH_CACHE_DIR: cacheDir,
    },
  });

  assert.equal(result.status, 0, `stdout: ${result.stdout} stderr: ${result.stderr}`);
  assert.match(result.stdout, /v2\.8\.1 \(2026-11-27\)/);
  // The lock the run leaves behind is removed in its finally, so no lock remains.
  assert.ok(!existsSync(lock), 'the reclaimed lock is released after the run');
});
