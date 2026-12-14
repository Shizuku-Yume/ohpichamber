#!/usr/bin/env node
// One command listing what upstream published since the fork points:
//
//   - every OpenChamber release tag after the v2.8.0 fork point, each with its
//     date and the upstream commits in it already carried by a
//     `Ported-from: openchamber/openchamber@<sha>` trailer on `main`;
//   - every `@oh-my-pi/pi-coding-agent` version on npm newer than the pinned
//     one, with its publish date.
//
// The fork point comes from `.workflow/upstream-baseline.json` and the OMP pin
// from the root `package.json`; this script carries no second copy of either.
//
// Usage:
//   bun run upstream:watch         or   node scripts/upstream-watch.mjs
//
// Sources:
//   - OpenChamber tags come from `git ls-remote --tags` on the upstream URL (no
//     fetch into this repository). Because the tags are lightweight and upstream
//     tags every release, a commit range between consecutive tags is exactly the
//     release's commit list. Ranges are computed in a treeless partial clone
//     (`--filter=tree:0`, a few megabytes, commit objects only) under the
//     system temp directory, reused across runs and never inside the checkout.
//   - OMP versions come from the npm registry document.
//   - Ported commits come from `git log` on the local `main`, the trailers the
//     hard-fork decision requires every port to carry.
//
// A source that fails or times out is reported as a failure (exit 1) and the
// other source still prints; a failure is never an empty list.
//
// Environment overrides exist so the test can exercise this script without a
// live network; the real run needs none of them:
//   UPSTREAM_WATCH_OHPICHAMBER_URL   upstream remote (default the baseline repository)
//   UPSTREAM_WATCH_NPM_URL           registry document URL (default registry.npmjs.org)
//   UPSTREAM_WATCH_CACHE_DIR         partial-clone cache (default <tmpdir>/ohpichamber-upstream-watch)
//   UPSTREAM_WATCH_GIT_TIMEOUT_MS    per-git-operation timeout (default 180000; github.com is slow from some networks)
//   UPSTREAM_WATCH_NPM_TIMEOUT_MS    npm document timeout (default 30000)
//   UPSTREAM_WATCH_RANGE_TIMEOUT_MS  offline range-computation timeout (default 30000)

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/u;
const DEFAULT_GIT_TIMEOUT_MS = 180_000;
const DEFAULT_NPM_TIMEOUT_MS = 30_000;
const DEFAULT_RANGE_TIMEOUT_MS = 30_000;
const TRAILER_KEY = 'Ported-from';
const TRAILER_PREFIX = 'openchamber/openchamber@';

const envValue = (overrides, name) => (overrides && name in overrides ? overrides[name] : process.env[name]);

const timeoutOption = (value, fallback) => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

// The display date is the UTC calendar date of the ISO timestamp.
export const formatDate = (iso) => {
  // The npm and git inputs are validated to ISO strings at their boundary; the
  // display date is the UTC calendar date, the leading ten characters.
  return iso.length >= 10 ? iso.slice(0, 10) : 'unknown date';
};

export const compareVersions = (a, b) => {
  const parts = (v) => String(v).replace(/^v/u, '').split('.').map((piece) => Number.parseInt(piece, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] || 0) - (right[index] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

// `git ls-remote --tags` output. Lightweight tags list one row per ref; should
// upstream ever annotate a release, the peeled `^{}` row names the tagged
// commit and supersedes the tag-object row. Non-release refs (nightly, rc)
// are not versioned release tags and drop out here.
export const parseLsRemoteTags = (text) => {
  const tags = new Map();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{40})\trefs\/tags\/(\S+)$/u.exec(line.trim());
    if (!match) continue;
    const [, sha, name] = match;
    if (name.endsWith('^{}')) {
      const base = name.slice(0, -3);
      if (RELEASE_TAG.test(base)) tags.set(base, { name: base, commit: sha });
    } else if (RELEASE_TAG.test(name) && !tags.has(name)) {
      tags.set(name, { name, commit: sha });
    }
  }
  return [...tags.values()].sort((a, b) => compareVersions(a.name, b.name));
};

// `git log` emits one NUL-delimited record per commit, with newline-delimited trailer values.
// The trailer value keeps its `openchamber/openchamber@` prefix so a mistaken
// or foreign trailer cannot be read as a bare sha.
export const parsePortedLog = (text) => {
  const ported = new Map();
  for (const row of text.split('\0')) {
    if (!row) continue;
    const separator = row.indexOf('\x1f');
    if (separator === -1) continue;
    const commit = row.slice(0, separator);
    for (const value of row.slice(separator + 1).split('\n')) {
      const trailer = value.trim();
      if (!trailer.startsWith(TRAILER_PREFIX)) continue;
      const upstreamSha = trailer.slice(TRAILER_PREFIX.length).trim();
      if (!/^[0-9a-f]{7,40}$/u.test(upstreamSha)) continue;
      ported.set(upstreamSha, commit);
    }
  }
  return ported;
};

// `git log` of one range, `-z` rows of `sha<US>committer-iso`.
export const parseRevListLog = (text) => {
  const commits = [];
  for (const row of text.split('\0')) {
    if (!row) continue;
    const parts = row.split('\x1f');
    if (parts.length < 2 || !/^[0-9a-f]{40}$/u.test(parts[0])) continue;
    commits.push({ sha: parts[0], date: parts[1] });
  }
  return commits;
};

// Matching is prefix-based both ways so a short trailer sha still matches the
// full upstream sha and vice versa.
export const shaMatches = (fullSha, trailerSha) =>
  fullSha.startsWith(trailerSha) || trailerSha.startsWith(fullSha);

// Release ordering: the tag immediately after the fork point starts at the
// fork-point commit, every later release starts at the previous release's tag.
// A version comparison is a correct ordering here because upstream releases
// strictly increase and every release is tagged. When the fork-point tag is
// absent (a truncated fixture), every tag after nothing is reported and the
// first one's base is unknown.
export const buildReleases = (tags, forkPointSha) => {
  const sorted = [...tags].sort((a, b) => compareVersions(a.name, b.name));
  const forkIndex = sorted.findIndex((tag) => tag.commit === forkPointSha);
  return sorted
    .map((tag, index) => ({ tag, index }))
    .filter(({ index }) => index > forkIndex)
    .map(({ tag, index }) => {
      const base = forkIndex !== -1 && index === forkIndex + 1
        ? sorted[forkIndex].commit
        : index > 0
          ? sorted[index - 1].commit
          : null;
      return { name: tag.name, commit: tag.commit, base };
    });
};

const gitEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0' });

const runGit = (args, { cwd, timeout }) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    env: gitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

// The local `main` is the fork's own history; a missing or unreadable one is a
// defect in the checkout, not a source failure, so it throws.
export const readPortedCommits = ({ root = REPO_ROOT, timeout = DEFAULT_RANGE_TIMEOUT_MS } = {}) => {
  const format = `%H%x1f%(trailers:key=${TRAILER_KEY},valueonly)`;
  const out = runGit(['log', '-z', `--format=${format}`, 'main'], { cwd: root, timeout });
  return parsePortedLog(out);
};

// A treeless partial clone holds every commit object and no tree or blob, so
// log runs fully offline after one small download. The cache directory is keyed
// by a hash of the upstream URL, so the origin the clone fetches from and the
// URL the tags are listed from cannot diverge. Concurrent runs serialize on an
// atomic mkdir lock; the clone is built in a temporary sibling and renamed into
// place, so a reader never observes a half-written mirror.
export const mirrorKey = (url) => createHash('sha256').update(url).digest('hex').slice(0, 16);

// The owner PID is written into the lock directory so a crashed run's lock is
// not held forever: when the owner process is gone the lock is reclaimed once,
// and a lock whose owner file is missing or unreadable is reclaimed once it is
// older than the git timeout (a live run never holds it that long without
// writing its owner first). A lock with a live owner still fails fast.
const ownerIsAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // ESRCH means no such process; EPERM means it exists but is owned by another
    // user, which is still a live owner.
    return Boolean(error && error.code === 'EPERM');
  }
};

const readLockOwner = (lock) => {
  try {
    const parsed = Number.parseInt(readFileSync(path.join(lock, 'owner'), 'utf8').trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
};

const acquireLock = (cacheDir, { staleAfterMs }) => {
  const lock = path.join(cacheDir, 'lock');
  mkdirSync(cacheDir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      mkdirSync(lock);
      writeFileSync(path.join(lock, 'owner'), `${process.pid}\n`);
      return lock;
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error;
      const owner = readLockOwner(lock);
      const alive = owner !== null && ownerIsAlive(owner);
      if (alive) {
        throw new Error(`another upstream-watch run (pid ${owner}) holds the cache lock at ${lock}`);
      }
      let stale = owner !== null && !ownerIsAlive(owner);
      if (!stale && owner === null) {
        try {
          stale = Date.now() - statSync(lock).mtimeMs > staleAfterMs;
        } catch {
          stale = false;
        }
      }
      if (!stale) {
        throw new Error(`another upstream-watch run holds the cache lock at ${lock}`);
      }
      rmSync(lock, { recursive: true, force: true });
    }
  }
  throw new Error(`another upstream-watch run holds the cache lock at ${lock}`);
};

const cloneMirror = ({ url, mirror, timeout }) => {
  const staging = `${mirror}.staging`;
  rmSync(staging, { recursive: true, force: true });
  rmSync(mirror, { recursive: true, force: true });
  try {
    runGit(
      ['clone', '--bare', '--filter=tree:0', '--no-checkout', '--single-branch', '--branch', 'main', url, staging],
      { cwd: path.dirname(mirror), timeout },
    );
    renameSync(staging, mirror);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
};

// The body of the OhPiChamber read, run once against a mirror that is known to
// exist. Any failure here — fetch, ls-remote, or a release range — throws, so
// the caller decides whether a rebuild is warranted rather than reporting a
// partial list as success.
const readReleasesFromMirror = ({ url, mirror, forkPointSha, gitTimeout, rangeTimeout }) => {
  // One negotiation updates main and every tag; fetching tag refspecs mirrors
  // annotated objects too, so no per-tag work follows.
  runGit(['fetch', '-q', '--filter=tree:0', 'origin', '+refs/heads/main:refs/heads/main', '+refs/tags/*:refs/tags/*'], {
    cwd: mirror,
    timeout: gitTimeout,
  });
  const lsRemote = runGit(['ls-remote', '--tags', url], { cwd: mirror, timeout: gitTimeout });
  const tags = parseLsRemoteTags(lsRemote);
  const releases = buildReleases(tags, forkPointSha);
  return releases.map((release) => {
    if (!release.base) {
      throw new Error(`release ${release.name} has no base tag before it`);
    }
    const out = runGit(
      ['log', '-z', '--format=%H%x1f%cI', `${release.base}..${release.commit}`],
      { cwd: mirror, timeout: rangeTimeout },
    );
    return { ...release, commits: parseRevListLog(out) };
  });
};

export const fetchOhPiChamberReleases = ({
  url,
  cacheDir,
  forkPointSha,
  gitTimeout = DEFAULT_GIT_TIMEOUT_MS,
  rangeTimeout = DEFAULT_RANGE_TIMEOUT_MS,
}) => {
  const root = path.join(cacheDir, mirrorKey(url));
  const mirror = path.join(root, 'ohpichamber-partial.git');
  const lock = acquireLock(root, { staleAfterMs: gitTimeout });
  try {
    if (!existsSync(path.join(mirror, 'HEAD'))) {
      cloneMirror({ url, mirror, timeout: gitTimeout });
    }
    try {
      return readReleasesFromMirror({ url, mirror, forkPointSha, gitTimeout, rangeTimeout });
    } catch (firstError) {
      // A damaged mirror with HEAD present is rebuilt once before the failure is
      // reported. The re-clone is only a recovery attempt: when it cannot run or
      // the rebuilt mirror still fails, the original read failure is the cause
      // worth reporting, not the recovery's own error.
      try {
        cloneMirror({ url, mirror, timeout: gitTimeout });
        return readReleasesFromMirror({ url, mirror, forkPointSha, gitTimeout, rangeTimeout });
      } catch {
        throw firstError;
      }
    }
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
};

// The registry document is decoded once at the fetch boundary; every field the
// report reads is part of the schema, so nothing downstream re-narrows it.
const npmDocumentSchema = z.object({
  versions: z.record(z.string(), z.unknown()),
  time: z.record(z.string(), z.string()).optional(),
});

export const parseNpmDocument = (text) => {
  const parsed = npmDocumentSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error('npm registry document is not a versions/time object');
  const time = parsed.data.time;
  return Object.keys(parsed.data.versions).map((version) => ({
    version,
    date: time?.[version] ?? null,
  }));
};

export const fetchNpmVersions = async ({ url, timeout = DEFAULT_NPM_TIMEOUT_MS }) => {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parseNpmDocument(await response.text());
};

// The root package.json is decoded at the read boundary; the pin lives in the
// overrides spec (a vendored tarball) or a bare dependencies version.
const packageJsonSchema = z.object({
  overrides: z.record(z.string(), z.string()).optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
});

export const readPinnedOmpVersion = (packageJsonText) => {
  const parsed = packageJsonSchema.safeParse(JSON.parse(packageJsonText));
  if (!parsed.success) throw new Error('root package.json is not an object');
  const spec = parsed.data.overrides?.['@oh-my-pi/pi-coding-agent']
    ?? parsed.data.dependencies?.['@oh-my-pi/pi-coding-agent'];
  if (spec === undefined) throw new Error('root package.json carries no @oh-my-pi/pi-coding-agent spec');
  // The pin is a vendored tarball spec or a bare version; either way the version
  // is the trailing `<major>.<minor>.<patch>` of the spec.
  const match = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\.tgz$|(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/u.exec(spec.trim());
  const version = match?.[1] ?? match?.[2];
  if (version === undefined) throw new Error(`cannot read the pinned OMP version from spec: ${spec}`);
  return version;
};

const baselineSchema = z.object({
  upstream: z.object({
    revision: z.string().regex(/^[0-9a-f]{40}$/u),
    repository: z.string(),
    metadataVersion: z.string(),
  }),
});

export const readForkPoint = (baselineText) => {
  const parsed = baselineSchema.safeParse(JSON.parse(baselineText));
  if (!parsed.success) {
    throw new Error('.workflow/upstream-baseline.json carries no valid upstream.revision');
  }
  const upstream = parsed.data.upstream;
  return { revision: upstream.revision, repository: upstream.repository, version: upstream.metadataVersion };
};

export const renderOhPiChamber = ({ releases, ported, forkVersion }) => {
  const lines = [];
  lines.push(`OpenChamber releases after v${forkVersion} (fork point):`);
  if (releases.length === 0) {
    lines.push('  none');
    return lines;
  }
  for (const release of releases) {
    const date = release.commits.length > 0 ? formatDate(release.commits[0].date) : 'unknown date';
    lines.push(`  ${release.name} (${date})`);
    if (release.commitsError) {
      lines.push(`    commit list unavailable: ${release.commitsError}`);
      continue;
    }
    const carried = [];
    for (const commit of release.commits) {
      for (const [trailerSha, forkCommit] of ported.entries()) {
        if (shaMatches(commit.sha, trailerSha)) {
          carried.push({ commit, forkCommit });
          break;
        }
      }
    }
    if (carried.length === 0) {
      lines.push(`    ported commits: none of ${release.commits.length}`);
    } else {
      lines.push(`    ported commits: ${carried.length}/${release.commits.length}`);
      for (const { commit, forkCommit } of carried) {
        lines.push(`      ${commit.sha.slice(0, 10)} ported in ${forkCommit.slice(0, 10)}`);
      }
    }
  }
  return lines;
};

export const renderOmp = ({ versions, pinned }) => {
  const lines = [];
  lines.push(`@oh-my-pi/pi-coding-agent versions newer than pinned ${pinned}:`);
  const newer = versions
    .filter((entry) => compareVersions(entry.version, pinned) > 0)
    .sort((a, b) => compareVersions(a.version, b.version));
  if (newer.length === 0) {
    lines.push('  none');
    return lines;
  }
  for (const entry of newer) {
    lines.push(`  ${entry.version} (${entry.date ? formatDate(entry.date) : 'unknown date'})`);
  }
  return lines;
};

const describeError = (error) => {
  if (error && error.killed) return `timed out after ${error.timeout}ms`;
  if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'timed out';
  if (error && error.cause instanceof Error) return `${error.message} (${error.cause.message})`;
  return error instanceof Error ? error.message : String(error);
};

export const run = async ({
  // The repository under watch is the one the command runs in, not the one the
  // script file happens to sit in: a maintainer runs `bun run upstream:watch`
  // from the checkout, and the test's fixture fork is its own cwd.
  root = process.cwd(),
  env: envOverrides = {},
  stdout = (line) => console.log(line),
  stderr = (line) => console.error(line),
} = {}) => {
  const read = (name) => envValue(envOverrides, name);
  const gitTimeout = timeoutOption(read('UPSTREAM_WATCH_GIT_TIMEOUT_MS'), DEFAULT_GIT_TIMEOUT_MS);
  const npmTimeout = timeoutOption(read('UPSTREAM_WATCH_NPM_TIMEOUT_MS'), DEFAULT_NPM_TIMEOUT_MS);
  const rangeTimeout = timeoutOption(read('UPSTREAM_WATCH_RANGE_TIMEOUT_MS'), DEFAULT_RANGE_TIMEOUT_MS);

  const baselinePath = ['.workflow/upstream-baseline.json', 'scripts/upstream-baseline.json']
    .map((rel) => path.join(root, rel))
    .find((candidate) => existsSync(candidate));
  if (!baselinePath) throw new Error('Upstream baseline not found (.workflow/upstream-baseline.json or scripts/upstream-baseline.json)');
  const baseline = readForkPoint(readFileSync(baselinePath, 'utf8'));
  const pinned = readPinnedOmpVersion(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const upstreamUrl = read('UPSTREAM_WATCH_OHPICHAMBER_URL') || baseline.repository;
  const npmUrl = read('UPSTREAM_WATCH_NPM_URL')
    || 'https://registry.npmjs.org/@oh-my-pi%2fpi-coding-agent';
  const cacheDir = read('UPSTREAM_WATCH_CACHE_DIR') || path.join(tmpdir(), 'ohpichamber-upstream-watch');

  const failures = [];
  const ported = readPortedCommits({ root, timeout: rangeTimeout });

  // The two sources are independent; a slow github.com must not hold the npm
  // answer hostage, and a failed source must not erase the other's report.
  const ohpichamberPromise = (async () => {
    try {
      return {
        ok: true,
        releases: fetchOhPiChamberReleases({
          url: upstreamUrl, cacheDir, forkPointSha: baseline.revision, gitTimeout, rangeTimeout,
        }),
      };
    } catch (error) {
      return { ok: false, error };
    }
  })();
  const npmPromise = (async () => {
    try {
      return { ok: true, versions: await fetchNpmVersions({ url: npmUrl, timeout: npmTimeout }) };
    } catch (error) {
      return { ok: false, error };
    }
  })();

  const [ohpichamber, npm] = await Promise.all([ohpichamberPromise, npmPromise]);

  if (ohpichamber.ok) {
    for (const line of renderOhPiChamber({ releases: ohpichamber.releases, ported, forkVersion: baseline.version })) stdout(line);
  } else {
    failures.push(`OpenChamber releases (${upstreamUrl})`);
    stderr(`upstream-watch: could not read OpenChamber releases from ${upstreamUrl}: ${describeError(ohpichamber.error)}`);
  }

  stdout('');

  if (npm.ok) {
    for (const line of renderOmp({ versions: npm.versions, pinned })) stdout(line);
  } else {
    failures.push(`@oh-my-pi/pi-coding-agent versions (${npmUrl})`);
    stderr(`upstream-watch: could not read @oh-my-pi/pi-coding-agent versions from ${npmUrl}: ${describeError(npm.error)}`);
  }

  if (failures.length > 0) {
    stderr(`upstream-watch: failed sources: ${failures.join('; ')}`);
    return 1;
  }
  return 0;
};

const main = async () => {
  const code = await run();
  process.exit(code);
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`upstream-watch: ${describeError(error)}`);
    process.exit(1);
  });
}
