import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveAgentRuntime } from './agent-runtime.mjs';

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
