import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveAgentRuntime, materializeOmpRuntimeCopy } from './agent-runtime.mjs';

function createMockRuntimeFixture(platform = process.platform) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-agent-runtime-'));
  const runtimeDir = path.join(root, 'agent-runtime');
  const serviceDir = path.join(runtimeDir, 'service', 'dist');
  const workerDir = path.join(serviceDir, 'worker');
  fs.mkdirSync(workerDir, { recursive: true });

  const manifest = {
    platform,
    architecture: process.arch,
    bunVersion: '1.1.0',
    files: [],
  };
  fs.writeFileSync(path.join(runtimeDir, 'manifest.json'), JSON.stringify(manifest), 'utf8');

  const bunPath = path.join(runtimeDir, platform === 'win32' ? 'bun.exe' : 'bun');
  const entrypoint = path.join(serviceDir, 'index.js');
  const workerEntry = path.join(workerDir, 'index.js');

  fs.writeFileSync(bunPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(entrypoint, '// service entry\n');
  fs.writeFileSync(workerEntry, '// worker entry\n');

  const cliDist = path.join(runtimeDir, 'cli', 'dist');
  fs.mkdirSync(cliDist, { recursive: true });
  fs.writeFileSync(path.join(cliDist, 'cli.js'), '// cli entry\n');

  return { root, runtimeDir, bunPath, entrypoint };
}

test('resolveAgentRuntime resolves the bundled runtime', () => {
  const fixture = createMockRuntimeFixture();
  try {
    const resolved = resolveAgentRuntime(fixture.root, { env: {} });
    assert.equal(resolved.bunPath, fixture.bunPath);
    assert.equal(resolved.entrypoint, fixture.entrypoint);
    assert.equal(resolved.source, 'bundled');
    assert.equal(resolved.bunVersion, '1.1.0');
    assert.equal(resolved.env, undefined);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('resolveAgentRuntime rejects a platform or architecture mismatch', () => {
  const fixture = createMockRuntimeFixture('other-os');
  try {
    assert.throws(() => resolveAgentRuntime(fixture.root, { env: {} }), /does not match this platform and architecture/);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('resolveAgentRuntime rejects a bundle with missing files', () => {
  const fixture = createMockRuntimeFixture();
  try {
    fs.rmSync(fixture.entrypoint);
    assert.throws(() => resolveAgentRuntime(fixture.root, { env: {} }), /Missing Agent runtime file/);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('resolveAgentRuntime honors the explicit operator override', () => {
  const fixture = createMockRuntimeFixture();
  try {
    const customBun = '/opt/custom/bin/bun';
    const customEntrypoint = '/opt/custom/service/index.js';
    const resolved = resolveAgentRuntime(fixture.root, {
      env: { OHPICHAMBER_BUN: customBun, OHPICHAMBER_AGENT_SERVICE_ENTRYPOINT: customEntrypoint },
    });
    assert.equal(resolved.source, 'operator');
    assert.equal(resolved.bunPath, customBun);
    assert.equal(resolved.entrypoint, customEntrypoint);
    assert.equal(resolved.path, customBun);
    assert.equal(resolved.env, undefined);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('resolveAgentRuntime falls back to the bundled entrypoint for an operator Bun without an entrypoint override', () => {
  const fixture = createMockRuntimeFixture();
  try {
    const resolved = resolveAgentRuntime(fixture.root, { env: { OHPICHAMBER_BUN: '/opt/custom/bin/bun' } });
    assert.equal(resolved.source, 'operator');
    assert.equal(resolved.bunPath, '/opt/custom/bin/bun');
    assert.equal(resolved.entrypoint, fixture.entrypoint);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('resolveAgentRuntime passes BUN_BE_BUN through only when the operator set it', () => {
  const fixture = createMockRuntimeFixture();
  try {
    const operatorOmp = path.join(fixture.root, process.platform === 'win32' ? 'omp.exe' : 'omp');
    const resolved = resolveAgentRuntime(fixture.root, {
      env: {
        OHPICHAMBER_BUN: operatorOmp,
        OHPICHAMBER_AGENT_SERVICE_ENTRYPOINT: fixture.entrypoint,
        BUN_BE_BUN: '1',
      },
    });
    assert.equal(resolved.source, 'operator');
    assert.deepEqual(resolved.env, { BUN_BE_BUN: '1' });

    const plain = resolveAgentRuntime(fixture.root, {
      env: { OHPICHAMBER_BUN: '/opt/custom/bin/bun', BUN_BE_BUN: '0' },
    });
    assert.equal(plain.env, undefined);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('resolveAgentRuntime does not treat the injected bundled default env as an operator override', () => {
  const fixture = createMockRuntimeFixture();
  try {
    const resolved = resolveAgentRuntime(fixture.root, {
      env: { OHPICHAMBER_BUN: fixture.bunPath, OHPICHAMBER_AGENT_SERVICE_ENTRYPOINT: fixture.entrypoint },
    });
    assert.equal(resolved.source, 'bundled');
    assert.equal(resolved.env, undefined);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

// Builds the deduplicated store layout `prepare-agent-runtime` stages: real
// packages under `packages/<n>` next to `cli/`, with `cli/node_modules` and
// each package's own `node_modules` carrying relative symlinks that escape the
// CLI payload into the store. `shared` is linked from both parents, exactly
// like the staged runtime's `devtools-protocol` (linked from `puppeteer-core`
// and `chromium-bidi`).
function createCliStoreFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omp-copy-fixture-'));
  const cli = path.join(root, 'cli');
  fs.mkdirSync(path.join(cli, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(cli, 'dist', 'cli.js'), '// cli entry\n');
  const store = path.join(root, 'packages');
  for (const name of ['1', '2', '3']) fs.mkdirSync(path.join(store, name), { recursive: true });
  fs.writeFileSync(path.join(store, '1', 'package.json'), JSON.stringify({ name: 'parent-a', version: '1.0.0' }));
  fs.writeFileSync(path.join(store, '2', 'package.json'), JSON.stringify({ name: 'parent-b', version: '1.0.0' }));
  fs.writeFileSync(path.join(store, '3', 'package.json'), JSON.stringify({ name: 'shared', version: '1.0.0' }));
  fs.writeFileSync(path.join(store, '3', 'index.js'), 'module.exports = 1;\n');
  fs.mkdirSync(path.join(store, '1', 'node_modules'), { recursive: true });
  fs.mkdirSync(path.join(store, '2', 'node_modules'), { recursive: true });
  fs.symlinkSync(path.relative(path.join(store, '1', 'node_modules'), path.join(store, '3')), path.join(store, '1', 'node_modules', 'shared'), 'dir');
  fs.symlinkSync(path.relative(path.join(store, '2', 'node_modules'), path.join(store, '3')), path.join(store, '2', 'node_modules', 'shared'), 'dir');
  fs.mkdirSync(path.join(cli, 'node_modules'), { recursive: true });
  fs.symlinkSync(path.relative(path.join(cli, 'node_modules'), path.join(store, '1')), path.join(cli, 'node_modules', 'parent-a'), 'dir');
  fs.symlinkSync(path.relative(path.join(cli, 'node_modules'), path.join(store, '2')), path.join(cli, 'node_modules', 'parent-b'), 'dir');
  fs.writeFileSync(path.join(root, 'bun'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const runtime = {
    bunPath: path.join(root, 'bun'),
    cli: {
      root: cli,
      entrypoint: path.join(cli, 'dist', 'cli.js'),
      id: 'omp-test-bun1.0.0',
      version: 'test',
    },
  };
  return { root, runtime };
}

test('materializeOmpRuntimeCopy keeps a package linked from two parents resolvable at both positions', async () => {
  const fixture = createCliStoreFixture();
  try {
    const versions = path.join(fixture.root, 'versions');
    fs.mkdirSync(versions, { recursive: true });
    const result = await materializeOmpRuntimeCopy(fixture.runtime, versions);
    for (const parent of ['parent-a', 'parent-b']) {
      const sharedPackage = path.join(result.root, 'node_modules', parent, 'node_modules', 'shared', 'package.json');
      assert.ok(
        fs.existsSync(sharedPackage),
        `shared dependency must resolve from ${parent}: missing ${sharedPackage}`,
      );
      const parsed = JSON.parse(fs.readFileSync(sharedPackage, 'utf8'));
      assert.equal(parsed.name, 'shared');
    }
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('materializeOmpRuntimeCopy normalizes file modes and never copies group/other-writable bits', async () => {
  const fixture = createCliStoreFixture();
  try {
    const worldWritable = path.join(fixture.root, 'packages', '3', 'world-writable.js');
    fs.writeFileSync(worldWritable, '// mode test\n');
    fs.chmodSync(worldWritable, 0o666);
    const executable = path.join(fixture.root, 'packages', '3', 'tool.js');
    fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(executable, 0o777);
    const versions = path.join(fixture.root, 'versions');
    fs.mkdirSync(versions, { recursive: true });
    const result = await materializeOmpRuntimeCopy(fixture.runtime, versions);
    const copiedWritable = path.join(result.root, 'node_modules', 'parent-a', 'node_modules', 'shared', 'world-writable.js');
    const copiedExecutable = path.join(result.root, 'node_modules', 'parent-a', 'node_modules', 'shared', 'tool.js');
    assert.equal(fs.statSync(copiedWritable).mode & 0o777, 0o644, 'a 0666 source file must land as 0644');
    assert.equal(fs.statSync(copiedExecutable).mode & 0o777, 0o755, 'an executable source file must land as 0755');
    assert.equal(fs.statSync(result.bunPath).mode & 0o777, 0o755, 'the copied bun binary must be 0755');
    // No copied entry may be group/other-writable, whatever the source modes were.
    const scan = (directory) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) continue;
        assert.equal(fs.statSync(file).mode & 0o022, 0, `${file} must not be group/other-writable`);
        if (entry.isDirectory()) scan(file);
      }
    };
    scan(result.root);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('materializeOmpRuntimeCopy treats a copy without the completion marker as not materialized and rebuilds it', async () => {
  const fixture = createCliStoreFixture();
  try {
    const versions = path.join(fixture.root, 'versions');
    fs.mkdirSync(versions, { recursive: true });
    const first = await materializeOmpRuntimeCopy(fixture.runtime, versions);
    assert.ok(fs.existsSync(path.join(first.root, '.copy-complete')), 'the copy writes the completion marker');
    const marker = fs.readFileSync(path.join(first.root, '.copy-complete'), 'utf8');
    assert.equal(marker.trim(), fixture.runtime.cli.id);
    // A present-but-incomplete copy directory — marker removed, as a crashed
    // or interrupted copy would leave it — must never be used: the rebuild
    // replaces it wholesale.
    fs.rmSync(path.join(first.root, '.copy-complete'));
    const sentinel = path.join(first.root, 'node_modules', 'parent-a', 'node_modules', 'shared', 'stale-file.js');
    fs.writeFileSync(sentinel, '// stale\n');
    const second = await materializeOmpRuntimeCopy(fixture.runtime, versions);
    assert.ok(fs.existsSync(path.join(second.root, '.copy-complete')), 'the rebuild restores the completion marker');
    assert.ok(!fs.existsSync(sentinel), 'the rebuild replaces the incomplete directory instead of reusing it');
    // A complete copy is reused as-is: drop a marker of reuse and confirm it survives.
    const reuseSentinel = path.join(second.root, 'reuse-sentinel');
    fs.writeFileSync(reuseSentinel, 'x');
    const third = await materializeOmpRuntimeCopy(fixture.runtime, versions);
    assert.ok(fs.existsSync(path.join(third.root, 'reuse-sentinel')), 'a complete copy is not rebuilt');
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('materializeOmpRuntimeCopy keeps the most recent previous version and prunes older ones', async () => {
  const fixture = createCliStoreFixture();
  try {
    const versions = path.join(fixture.root, 'versions');
    fs.mkdirSync(versions, { recursive: true });
    const makeVersion = (id, daysAgo) => {
      const directory = path.join(versions, id);
      fs.mkdirSync(directory, { recursive: true });
      const time = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
      fs.utimesSync(directory, time, time);
      return directory;
    };
    const newest = makeVersion('omp-oldnew-bun1.0.0', 1);
    const middle = makeVersion('omp-oldmid-bun1.0.0', 5);
    const oldest = makeVersion('omp-oldold-bun1.0.0', 10);
    await materializeOmpRuntimeCopy(fixture.runtime, versions);
    assert.ok(fs.existsSync(newest), 'the most recent previous version survives pruning');
    assert.ok(!fs.existsSync(middle), 'older version directories are pruned');
    assert.ok(!fs.existsSync(oldest), 'older version directories are pruned');
    assert.ok(fs.existsSync(path.join(versions, fixture.runtime.cli.id)), 'the current version exists');
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});
