#!/usr/bin/env node
// End-to-end check of the built OhPiChamber Host git API against a real
// temporary repository. Boots `packages/web/bin/cli.js serve` on an isolated
// HOME/data dir, waits for readiness by polling, then asserts:
//
//   a. GET /api/git/status reflects an untracked and a modified file.
//   b. A conflicting merge reports its files through /api/git/conflict-details.
//   c. A commit and a checkout fired concurrently both complete without
//      index.lock errors and leave a consistent repository.
//   d. An operation on a non-existent ref answers application/problem+json
//      without raw git stderr or absolute temp paths in the body.
//   e. POST /api/fs/exec returns a fresh `git rev-parse HEAD` after a commit.
//
// Usage: node scripts/qa/host-git-e2e.mjs [--port <n>] [--keep]
// Exit code is non-zero when any step fails. The Host and temp dirs are
// always cleaned up unless --keep is passed.

import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const problemDetailsSchema = z.looseObject({
  type: z.string(),
  title: z.string(),
  status: z.number(),
  detail: z.string(),
  code: z.string(),
});

const execResultSchema = z.looseObject({
  success: z.boolean(),
  stdout: z.string().optional(),
});

const execResponseSchema = z.looseObject({
  results: z.array(execResultSchema),
});

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(REPO_ROOT, 'packages/web/bin/cli.js');
const DIST = path.join(REPO_ROOT, 'packages/web/dist');

const parseArgs = (argv) => {
  const options = { port: 5316, keep: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--port') options.port = Number(argv[++index]);
    else if (value === '--keep') options.keep = true;
    else if (value === '--help') {
      console.log('Usage: node scripts/qa/host-git-e2e.mjs [--port <n>] [--keep]');
      process.exit(0);
    } else throw new Error(`Unknown option: ${value}`);
  }
  return options;
};

const options = parseArgs(process.argv.slice(2));

if (!existsSync(path.join(DIST, 'index.html'))) {
  console.error(`FAIL setup: ${DIST}/index.html is missing; run bun run build:web first.`);
  process.exit(1);
}

const results = [];
const record = (name, pass, detail = '') => {
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const git = (cwd, args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

const root = mkdtempSync(path.join(tmpdir(), 'ohpichamber-qa-git-e2e-'));
const repoDir = path.join(root, 'repo');
const stateDir = path.join(root, 'state');
const serverLog = path.join(root, 'server.log');

let server = null;

const shutdown = async () => {
  if (server) {
    const child = server.child;
    server = null;
    try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { void 0; } }
    const deadline = Date.now() + 10_000;
    while (child.exitCode === null && Date.now() < deadline) await wait(200);
    if (child.exitCode === null) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { void 0; } }
    }
  }
  if (!options.keep) {
    rmSync(root, { recursive: true, force: true });
  } else {
    console.log(`kept ${root}`);
  }
};

const fail = async (name, detail) => {
  record(name, false, detail);
  await shutdown();
  console.log(`${results.filter((entry) => entry.pass).length}/${results.length} steps passed`);
  process.exit(1);
};

const api = async (method, route, { body, headers } = {}) => {
  const response = await fetch(`http://127.0.0.1:${options.port}${route}`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-ohpichamber-directory': repoDir,
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { void 0; }
  return { status: response.status, contentType: response.headers.get('content-type') || '', json, text };
};

const main = async () => {
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, ['init', '-b', 'main']);
  git(repoDir, ['config', 'user.name', 'QA Bot']);
  git(repoDir, ['config', 'user.email', 'qa@example.invalid']);
  writeFileSync(path.join(repoDir, 'tracked.txt'), 'line one\n');
  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'initial']);

  mkdirSync(path.join(stateDir, 'home'), { recursive: true });
  mkdirSync(path.join(stateDir, 'oc-data'), { recursive: true });
  const env = {
    HOME: path.join(stateDir, 'home'),
    USER: process.env.USER ?? '',
    PATH: process.env.PATH ?? '',
    SHELL: process.env.SHELL ?? '/bin/sh',
    TMPDIR: process.env.TMPDIR ?? '/tmp',
    LANG: process.env.LANG ?? 'en_US.UTF-8',
    OHPICHAMBER_DATA_DIR: path.join(stateDir, 'oc-data'),
    OHPICHAMBER_DIST_DIR: DIST,
    PI_CONFIG_DIR: path.join(stateDir, 'agent'),
  };
  const logStream = createWriteStream(serverLog);
  const child = spawn(process.execPath, [CLI, 'serve', '--port', String(options.port), '--foreground', '--plain'], {
    cwd: repoDir,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(logStream);
  child.stderr.pipe(logStream);
  server = { child };
  child.on('error', () => { void 0; });

  const url = `http://127.0.0.1:${options.port}`;
  let ready = false;
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline && child.exitCode === null) {
    ready = await fetch(`${url}/health`).then((response) => response.ok, () => false)
      || await fetch(`${url}/`).then((response) => response.ok, () => false);
    if (ready) break;
    await wait(500);
  }
  if (!ready) {
    const log = existsSync(serverLog) ? readFileSync(serverLog, 'utf8').slice(-4000) : '';
    await fail('setup: server readiness', `server did not answer on ${url}; tail of log:\n${log}`);
    return;
  }
  record('setup: server readiness', true);

  // (a) status shows an untracked and a modified file.
  try {
    writeFileSync(path.join(repoDir, 'untracked.txt'), 'fresh\n');
    writeFileSync(path.join(repoDir, 'tracked.txt'), 'line one\nline two\n');
    const before = await api('GET', `/api/git/status?directory=${encodeURIComponent(repoDir)}`);
    if (before.status !== 200) throw new Error(`status answered HTTP ${before.status}: ${before.text.slice(0, 300)}`);
    const files = before.json?.files;
    if (!Array.isArray(files)) throw new Error(`status payload has no files array: ${before.text.slice(0, 300)}`);
    const paths = files.map((file) => file.path);
    const hasUntracked = paths.includes('untracked.txt');
    const hasModified = files.some((file) => file.path === 'tracked.txt' && (file.working_dir === 'M' || file.index === 'M'));
    if (!hasUntracked || !hasModified) {
      throw new Error(`expected untracked.txt and modified tracked.txt in status, got ${JSON.stringify(paths)}`);
    }
    if (before.json.isClean !== false) throw new Error(`expected isClean false, got ${JSON.stringify(before.json.isClean)}`);
    git(repoDir, ['checkout', '--', 'tracked.txt']);
    rmSync(path.join(repoDir, 'untracked.txt'));
    record('a: status shows untracked and modified files', true);
  } catch (error) {
    await fail('a: status shows untracked and modified files', error instanceof Error ? error.message : String(error));
    return;
  }

  // (b) a conflicting merge reports its files through the conflict endpoint.
  try {
    git(repoDir, ['checkout', '-b', 'left']);
    writeFileSync(path.join(repoDir, 'conflict.txt'), 'left\n');
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'left side']);
    git(repoDir, ['checkout', 'main']);
    git(repoDir, ['checkout', '-b', 'right']);
    writeFileSync(path.join(repoDir, 'conflict.txt'), 'right\n');
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'right side']);

    const merge = await api('POST', `/api/git/merge?directory=${encodeURIComponent(repoDir)}`, { body: { branch: 'left' } });
    if (merge.status !== 200) throw new Error(`merge answered HTTP ${merge.status}: ${merge.text.slice(0, 300)}`);
    if (merge.json?.conflict !== true) {
      throw new Error(`expected merge conflict:true, got ${merge.text.slice(0, 300)}`);
    }
    if (!Array.isArray(merge.json.conflictFiles) || !merge.json.conflictFiles.includes('conflict.txt')) {
      throw new Error(`expected conflict.txt in merge conflictFiles, got ${JSON.stringify(merge.json?.conflictFiles)}`);
    }

    const conflicts = await api('GET', `/api/git/conflict-details?directory=${encodeURIComponent(repoDir)}`);
    if (conflicts.status !== 200) throw new Error(`conflict-details answered HTTP ${conflicts.status}: ${conflicts.text.slice(0, 300)}`);
    if (!Array.isArray(conflicts.json?.unmergedFiles) || !conflicts.json.unmergedFiles.includes('conflict.txt')) {
      throw new Error(`expected conflict.txt in unmergedFiles, got ${JSON.stringify(conflicts.json?.unmergedFiles)}`);
    }
    if (conflicts.json.operation !== 'merge') {
      throw new Error(`expected operation merge, got ${JSON.stringify(conflicts.json.operation)}`);
    }
    const abort = await api('POST', `/api/git/merge/abort?directory=${encodeURIComponent(repoDir)}`, { body: {} });
    if (abort.status !== 200) throw new Error(`merge/abort answered HTTP ${abort.status}: ${abort.text.slice(0, 300)}`);
    git(repoDir, ['checkout', 'main']);
    for (const branch of ['left', 'right']) git(repoDir, ['branch', '-D', branch]);
    record('b: conflicting merge reports conflicted files', true);
  } catch (error) {
    try { git(repoDir, ['merge', '--abort']); } catch { void 0; }
    try { git(repoDir, ['checkout', 'main']); } catch { void 0; }
    await fail('b: conflicting merge reports conflicted files', error instanceof Error ? error.message : String(error));
    return;
  }

  // (c) a commit and a checkout fired concurrently complete without index.lock.
  try {
    git(repoDir, ['checkout', '-b', 'concurrency-a']);
    writeFileSync(path.join(repoDir, 'race.txt'), 'racy\n');
    const [commit, checkout] = await Promise.all([
      api('POST', `/api/git/commit?directory=${encodeURIComponent(repoDir)}`, {
        body: { message: 'concurrent commit', addAll: true },
      }),
      api('POST', `/api/git/checkout?directory=${encodeURIComponent(repoDir)}`, {
        body: { branch: 'main' },
      }),
    ]);
    const bodies = `${commit.text}\n${checkout.text}`;
    if (commit.status !== 200) throw new Error(`commit answered HTTP ${commit.status}: ${commit.text.slice(0, 300)}`);
    if (checkout.status !== 200) throw new Error(`checkout answered HTTP ${checkout.status}: ${checkout.text.slice(0, 300)}`);
    if (/index\.lock/i.test(bodies)) throw new Error(`index.lock text in a response body: ${bodies.slice(0, 300)}`);
    if (commit.json?.success !== true) throw new Error(`expected commit success:true, got ${commit.text.slice(0, 300)}`);
    const realBranch = git(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (realBranch !== 'main' && realBranch !== 'concurrency-a') {
      throw new Error(`expected HEAD on main or concurrency-a after both operations, got ${realBranch}`);
    }
    const headAfter = git(repoDir, ['rev-parse', 'HEAD']);
    if (!/^[0-9a-f]{40}$/.test(headAfter)) throw new Error(`HEAD is not a valid commit: ${headAfter}`);
    const commitInHistory = git(repoDir, ['log', '--oneline', '--all', '--grep', 'concurrent commit']);
    if (!commitInHistory) throw new Error('the concurrent commit is not reachable from any branch');
    const statusPorcelain = git(repoDir, ['status', '--porcelain']);
    if (statusPorcelain) throw new Error(`working tree not clean after both operations: ${statusPorcelain.slice(0, 200)}`);
    const fsck = git(repoDir, ['fsck', '--no-progress']);
    if (/error|corrupt|missing/i.test(fsck)) throw new Error(`git fsck reports repository damage: ${fsck.slice(0, 200)}`);
    if (existsSync(path.join(repoDir, '.git', 'index.lock'))) throw new Error('.git/index.lock left behind');
    record('c: concurrent commit and checkout complete in order', true);
  } catch (error) {
    await fail('c: concurrent commit and checkout complete in order', error instanceof Error ? error.message : String(error));
    return;
  }

  // (d) a failure answers application/problem+json without stderr or temp paths.
  try {
    const response = await api('POST', `/api/git/checkout?directory=${encodeURIComponent(repoDir)}`, {
      body: { branch: 'refs/heads/does-not-exist-qa-e2e' },
    });
    if (response.status < 400) {
      throw new Error(`expected an error status, got HTTP ${response.status}: ${response.text.slice(0, 300)}`);
    }
    if (!response.contentType.includes('application/problem+json')) {
      throw new Error(`expected application/problem+json, got ${response.contentType || '(none)'}`);
    }
    const parsed = problemDetailsSchema.safeParse(response.json);
    if (!parsed.success) {
      throw new Error(`problem body violates the ProblemDetails shape: ${parsed.error.issues[0]?.message ?? 'invalid'} in ${response.text.slice(0, 300)}`);
    }
    const body = parsed.data;
    if (body.status !== response.status) {
      throw new Error(`problem status ${JSON.stringify(body.status)} does not match HTTP ${response.status}`);
    }
    if (!body.type.startsWith('urn:ohpichamber:problem:')) {
      throw new Error(`unexpected problem type ${JSON.stringify(body.type)}`);
    }
    if (/fatal:|error:|usage:|git-checkout/i.test(body.detail)) {
      throw new Error(`problem detail carries raw git output: ${body.detail}`);
    }
    if (response.text.includes(repoDir) || response.text.includes(root)) {
      throw new Error(`problem body leaks an absolute temp path: ${response.text.slice(0, 300)}`);
    }
    record('d: unknown failure answers redacted problem+json', true);
  } catch (error) {
    await fail('d: unknown failure answers redacted problem+json', error instanceof Error ? error.message : String(error));
    return;
  }

  // (e) /api/fs/exec returns a fresh git rev-parse HEAD after a commit.
  try {
    const execOnce = async () => {
      const response = await api('POST', '/api/fs/exec', {
        body: { commands: ['git rev-parse HEAD'], cwd: repoDir },
      });
      if (response.status !== 200) {
        throw new Error(`/api/fs/exec answered HTTP ${response.status}: ${response.text.slice(0, 300)}`);
      }
      const parsed = execResponseSchema.safeParse(response.json);
      if (!parsed.success || parsed.data.results.length !== 1) {
        throw new Error(`expected one valid exec result, got ${response.text.slice(0, 300)}`);
      }
      const [entry] = parsed.data.results;
      if (entry.success !== true || entry.stdout === undefined) {
        throw new Error(`exec did not succeed: ${JSON.stringify(entry).slice(0, 300)}`);
      }
      return entry.stdout.trim();
    };

    const first = await execOnce();
    const realFirst = git(repoDir, ['rev-parse', 'HEAD']);
    if (first !== realFirst) {
      throw new Error(`first rev-parse ${first} does not match real HEAD ${realFirst}`);
    }

    writeFileSync(path.join(repoDir, 'exec-freshness.txt'), `fresh ${Date.now()}\n`);
    const commit = await api('POST', `/api/git/commit?directory=${encodeURIComponent(repoDir)}`, {
      body: { message: 'exec freshness commit', addAll: true },
    });
    if (commit.status !== 200 || commit.json?.success !== true) {
      throw new Error(`freshness commit failed: HTTP ${commit.status} ${commit.text.slice(0, 300)}`);
    }

    const second = await execOnce();
    const realSecond = git(repoDir, ['rev-parse', 'HEAD']);
    if (second === first) {
      throw new Error(`/api/fs/exec returned the cached pre-commit HEAD ${second}`);
    }
    if (second !== realSecond) {
      throw new Error(`second rev-parse ${second} does not match real HEAD ${realSecond}`);
    }
    record('e: /api/fs/exec returns fresh git rev-parse HEAD', true);
  } catch (error) {
    await fail('e: /api/fs/exec returns fresh git rev-parse HEAD', error instanceof Error ? error.message : String(error));
    return;
  }

  await shutdown();
  const passed = results.filter((entry) => entry.pass).length;
  console.log(`${passed}/${results.length} steps passed`);
  process.exit(passed === results.length ? 0 : 1);
};

process.on('SIGINT', () => { void shutdown().finally(() => process.exit(130)); });
process.on('SIGTERM', () => { void shutdown().finally(() => process.exit(143)); });

main().catch(async (error) => {
  console.error(`FAIL harness: ${error instanceof Error ? error.message : String(error)}`);
  await shutdown();
  process.exit(1);
});
