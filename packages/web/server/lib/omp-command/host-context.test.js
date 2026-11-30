import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { buildHostOmpCommandContext } from './host-context.js';
import { resolveWebAgentRuntime } from '../../../scripts/standalone-loader.mjs';

// The builder resolves through a resolver seam: production reads the staged
// runtime through the standalone loader's default lookup; these tests drive
// the seam with real fixture outcomes. A resolver that raises is exactly the
// input the null contract covers (N7): a corrupt or mismatched runtime makes
// resolveWebAgentRuntime throw, and the Host route must answer 503 — the
// builder returning null — instead of letting the exception escape.

describe('buildHostOmpCommandContext', () => {
  it('answers null when the resolver throws a validation failure', () => {
    const throwing = () => {
      throw new Error('Missing Agent runtime file: /x/service/dist/index.js');
    };
    expect(buildHostOmpCommandContext({ env: {}, homeDir: os.tmpdir(), resolveRuntime: throwing })).toBeNull();
  });

  it('answers null when the resolver throws a platform mismatch', () => {
    const throwing = () => {
      throw new Error('Packaged Agent runtime does not match this platform and architecture');
    };
    expect(buildHostOmpCommandContext({ env: {}, homeDir: os.tmpdir(), resolveRuntime: throwing })).toBeNull();
  });

  it('answers null when no runtime is staged at all', () => {
    expect(buildHostOmpCommandContext({ env: {}, homeDir: os.tmpdir(), resolveRuntime: () => null })).toBeNull();
  });

  it('builds a stable context from a resolved runtime manifest', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omp-hostctx-'));
    try {
      const runtimeDir = path.join(root, 'agent-runtime');
      fs.mkdirSync(runtimeDir, { recursive: true });
      const resolver = () => ({
        bunPath: path.join(runtimeDir, 'bun'),
        entrypoint: path.join(runtimeDir, 'service', 'dist', 'index.js'),
        worker: path.join(runtimeDir, 'service', 'dist', 'worker', 'index.js'),
        root: runtimeDir,
        manifest: {
          platform: process.platform,
          architecture: process.arch,
          bunVersion: '1.4.5',
          packages: [{ name: '@oh-my-pi/pi-coding-agent', version: '19.2.1', path: 'packages/0' }],
          files: [],
        },
      });
      const context = buildHostOmpCommandContext({ env: {}, homeDir: os.tmpdir(), resolveRuntime: resolver });
      expect(context).not.toBeNull();
      expect(context.runtime.stable).toBe(true);
      expect(context.runtime.version).toBe('19.2.1');
      expect(context.runtime.id).toBe('omp-19.2.1-bun1.4.5');
      expect(context.runtime.cliEntry).toBe(path.join(runtimeDir, 'cli', 'dist', 'cli.js'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('the default resolution input really throws on a mismatched manifest (the production throw path)', () => {
    // Pins the input the try/catch contract covers: resolveWebAgentRuntime
    // raises on invalid runtimes rather than returning null, which is why the
    // builder must catch. Fixture mirrors agent-runtime.test.js.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omp-hostctx-mismatch-'));
    try {
      const runtimeDir = path.join(root, 'resources', 'agent-runtime');
      fs.mkdirSync(runtimeDir, { recursive: true });
      fs.writeFileSync(
        path.join(runtimeDir, 'manifest.json'),
        JSON.stringify({ platform: 'other-os', architecture: 'other-arch', files: [] }),
      );
      expect(() => resolveWebAgentRuntime(root)).toThrow(/does not match this platform and architecture/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('marks the runtime unstable in the desktop in-process server, so install requires the complete copy', () => {
    // The desktop injects OPENCHAMBER_RUNTIME=desktop (through
    // assignInjectedEnv, so the stripped env no longer carries it) and
    // OHPICHAMBER_BUN pointing into packaged resources — an AppImage mount on
    // Linux. A launcher rendered against those paths breaks on the next
    // launch, so the context must not be stable.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omp-hostctx-desktop-'));
    try {
      const runtimeDir = path.join(root, 'agent-runtime');
      fs.mkdirSync(runtimeDir, { recursive: true });
      const resolver = () => ({
        bunPath: path.join(runtimeDir, 'bun'),
        entrypoint: path.join(runtimeDir, 'service', 'dist', 'index.js'),
        worker: path.join(runtimeDir, 'service', 'dist', 'worker', 'index.js'),
        root: runtimeDir,
        manifest: {
          platform: process.platform,
          architecture: process.arch,
          bunVersion: '1.4.5',
          packages: [{ name: '@oh-my-pi/pi-coding-agent', version: '19.2.1', path: 'packages/0' }],
          files: [],
        },
      });
      const desktopEnv = {
        OPENCHAMBER_RUNTIME: 'desktop',
        OPENCHAMBER_INJECTED_ENV: 'OPENCHAMBER_RUNTIME,OHPICHAMBER_BUN',
        OHPICHAMBER_BUN: '/tmp/OhPiChamber.AppImage.mounted/agent-runtime/bun',
      };
      const context = buildHostOmpCommandContext({ env: desktopEnv, homeDir: os.tmpdir(), resolveRuntime: resolver });
      expect(context).not.toBeNull();
      expect(context.runtime.stable).toBe(false);
      // The injected variables never reach the launcher's environment either.
      expect(context.env.OPENCHAMBER_RUNTIME).toBeUndefined();
      expect(context.env.OHPICHAMBER_BUN).toBeUndefined();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('marks the runtime stable for npm-package contexts without the desktop marker', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'omp-hostctx-npm-'));
    try {
      const runtimeDir = path.join(root, 'agent-runtime');
      fs.mkdirSync(runtimeDir, { recursive: true });
      const resolver = () => ({
        bunPath: path.join(runtimeDir, 'bun'),
        entrypoint: path.join(runtimeDir, 'service', 'dist', 'index.js'),
        worker: path.join(runtimeDir, 'service', 'dist', 'worker', 'index.js'),
        root: runtimeDir,
        manifest: {
          platform: process.platform,
          architecture: process.arch,
          bunVersion: '1.4.5',
          packages: [{ name: '@oh-my-pi/pi-coding-agent', version: '19.2.1', path: 'packages/0' }],
          files: [],
        },
      });
      const context = buildHostOmpCommandContext({ env: {}, homeDir: os.tmpdir(), resolveRuntime: resolver });
      expect(context).not.toBeNull();
      expect(context.runtime.stable).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
