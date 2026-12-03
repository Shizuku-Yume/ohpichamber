import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ompRuntimeVersion, ompRuntimeId, buildOmpCommandContext } from './omp-command-install.mjs';

const makeRuntime = (overrides = {}) => ({
  bunPath: '/runtime/bun',
  root: '/runtime',
  bunVersion: '1.4.5',
  ompVersion: '19.2.1',
  manifest: { packages: [{ name: '@oh-my-pi/pi-coding-agent', version: '19.2.1' }] },
  ...overrides,
});

test('ompRuntimeVersion prefers the resolved ompVersion field', () => {
  assert.equal(ompRuntimeVersion(makeRuntime()), '19.2.1');
});

test('ompRuntimeVersion falls back to the manifest package entry', () => {
  assert.equal(ompRuntimeVersion(makeRuntime({ ompVersion: undefined })), '19.2.1');
  assert.equal(ompRuntimeVersion(makeRuntime({ ompVersion: undefined, manifest: { packages: [] } })), 'unknown');
});

test('ompRuntimeId versions the copy directory by omp and bun versions', () => {
  assert.equal(ompRuntimeId(makeRuntime()), 'omp-19.2.1-bun1.4.5');
  assert.equal(ompRuntimeId(makeRuntime({ ompVersion: '20.0.0' })), 'omp-20.0.0-bun1.4.5');
});

test('buildOmpCommandContext strips injected env and carries the runtime shape', () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-omp-ctx-'));
  try {
    const ctx = buildOmpCommandContext({
      agentRuntime: makeRuntime(),
      env: { PATH: '/usr/bin', OHPICHAMBER_INJECTED_ENV: 'OHPICHAMBER_BUN', OHPICHAMBER_BUN: '/injected/bun' },
      homeDir,
      appUpdateMessage: 'msg',
    });
    assert.equal(ctx.runtime.bunPath, '/runtime/bun');
    assert.equal(ctx.runtime.version, '19.2.1');
    assert.equal(ctx.runtime.id, 'omp-19.2.1-bun1.4.5');
    assert.equal(ctx.env.OHPICHAMBER_BUN, undefined);
    assert.equal(ctx.env.PATH, '/usr/bin');
    assert.equal(ctx.appUpdateMessage, 'msg');
    assert.equal(ctx.homeDir, homeDir);
    assert.ok(ctx.runtime.cliEntry.endsWith(path.join('cli', 'dist', 'cli.js')));
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});
