import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { archiveAgentRuntime } from '../../electron/scripts/archive-agent-runtime.mjs';
import { AgentRuntimeInstallError, installAgentRuntime } from './agent-runtime-install.mjs';

const VERSION = '9.9.9';
const KEY = `${process.platform}-${process.arch}`;
let root;
let packageRoot;
let dataDir;
let archive;

function writeRuntime(directory) {
  const bun = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const files = {
    [bun]: 'bun',
    'service/dist/index.js': 'export {};',
    'service/dist/worker/index.js': 'export {};',
    'cli/dist/cli.js': 'export {};',
    'packages/0/index.js': 'export const dep = 0;',
  };
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    fs.writeFileSync(path.join(directory, file), content);
  }
  const manifest = {
    platform: process.platform,
    architecture: process.arch,
    files: [
      ...Object.keys(files).map((file) => ({ path: file, sha256: 'unused' })),
      ...(process.platform === 'win32' ? [] : [{ path: 'service/node_modules/dep', link: '../../packages/0' }]),
    ],
  };
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest));
}

function writeIndex(entry = archive) {
  fs.mkdirSync(path.join(packageRoot, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(packageRoot, 'resources', 'agent-runtime-index.json'), JSON.stringify({
    version: VERSION,
    baseUrl: 'https://example.invalid/releases/download/v9.9.9/',
    archives: entry ? { [KEY]: { name: entry.name, size: entry.size, sha256: entry.sha256 } } : {},
  }));
}

const env = (source) => ({ OHPICHAMBER_DATA_DIR: dataDir, OHPICHAMBER_AGENT_RUNTIME_ARCHIVE: source });
const runtimesDir = () => path.join(dataDir, 'agent-runtime');

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-runtime-install-'));
  packageRoot = path.join(root, 'package');
  dataDir = path.join(root, 'data');
  const runtime = path.join(root, 'runtime');
  writeRuntime(runtime);
  archive = { ...archiveAgentRuntime({ runtimeRoot: runtime, outDir: path.join(root, 'archives'), version: VERSION }) };
  archive.file = path.join(root, 'archives', archive.name);
  writeIndex();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

test('installs the archive once, restores links, and keeps only the newest other version', async () => {
  fs.mkdirSync(path.join(runtimesDir(), `1.0.0-${KEY}`), { recursive: true });
  fs.mkdirSync(path.join(runtimesDir(), `1.1.0-${KEY}`), { recursive: true });
  fs.utimesSync(path.join(runtimesDir(), `1.0.0-${KEY}`), new Date(1000), new Date(1000));

  const installed = await installAgentRuntime({ packageRoot, env: env(archive.file) });
  const target = path.join(runtimesDir(), `${VERSION}-${KEY}`);
  expect(installed).toEqual({ status: 'installed', root: target });
  expect(fs.readFileSync(path.join(target, 'service/dist/index.js'), 'utf8')).toBe('export {};');
  if (process.platform !== 'win32') {
    expect(fs.readFileSync(path.join(target, 'service/node_modules/dep/index.js'), 'utf8')).toBe('export const dep = 0;');
  }
  expect(fs.readdirSync(runtimesDir()).sort()).toEqual([`1.1.0-${KEY}`, `${VERSION}-${KEY}`]);

  const again = await installAgentRuntime({ packageRoot, env: env(path.join(root, 'missing.tar.gz')) });
  expect(again).toEqual({ status: 'present', root: target });
});

test('downloads over HTTP and refuses a corrupted or truncated archive without leaving files behind', async () => {
  const bytes = fs.readFileSync(archive.file);
  let mode = 'whole';
  const server = http.createServer((_request, response) => {
    if (mode === 'truncated') {
      response.writeHead(200, { 'content-length': bytes.length });
      response.write(bytes.subarray(0, Math.floor(bytes.length / 2)), () => response.destroy());
      return;
    }
    const body = Buffer.from(bytes);
    if (mode === 'corrupted') body[body.length - 1] ^= 0xff;
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/${archive.name}`;
  try {
    for (mode of ['corrupted', 'truncated']) {
      const failure = installAgentRuntime({ packageRoot, env: env(url) });
      await expect(failure).rejects.toThrow(AgentRuntimeInstallError);
      await expect(failure).rejects.toThrow(/OHPICHAMBER_AGENT_RUNTIME_ARCHIVE/);
      expect(fs.readdirSync(runtimesDir())).toEqual([]);
    }
    mode = 'whole';
    expect((await installAgentRuntime({ packageRoot, env: env(url) })).status).toBe('installed');
  } finally {
    server.close();
  }
});

test('names the supported platforms when this one has no archive', async () => {
  writeIndex(null);
  await expect(installAgentRuntime({ packageRoot, env: env(archive.file) })).rejects.toThrow(
    new RegExp(`no Agent runtime for ${KEY}`),
  );
});

test('an install without an index is not needed', async () => {
  fs.rmSync(path.join(packageRoot, 'resources'), { recursive: true });
  expect(await installAgentRuntime({ packageRoot, env: env(archive.file) })).toEqual({ status: 'not-needed', root: null });
});
