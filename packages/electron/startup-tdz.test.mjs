import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installNativeElectron } from './test-support/native-electron.mjs';

// The context window controller is constructed before the browser panel
// popup bookkeeping is declared, so a popup predicate handed to it by bare
// reference evaluates inside the const's temporal dead zone and the module
// never finishes loading.
test('main.mjs module load wires the invoke handler without a dead-zone reference', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'oc-tdz-'));
  const dataDirectory = process.env.OPENCHAMBER_DATA_DIR;
  process.env.OPENCHAMBER_DATA_DIR = directory;
  const { handlers, hooks } = installNativeElectron({ directory });
  await import('../web/scripts/register-server-sources.mjs');
  const cwd = process.cwd();
  const resourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  Object.defineProperty(process, 'resourcesPath', { value: directory, configurable: true });
  try {
    await import('./main.mjs');
  } finally {
    process.chdir(cwd);
    if (resourcesPath) Object.defineProperty(process, 'resourcesPath', resourcesPath);
    else delete process.resourcesPath;
    hooks.deregister();
    delete globalThis.nativeElectronTestEdges;
    rmSync(directory, { recursive: true, force: true });
    if (dataDirectory === undefined) delete process.env.OPENCHAMBER_DATA_DIR;
    else process.env.OPENCHAMBER_DATA_DIR = dataDirectory;
  }
  assert.ok(handlers.has('openchamber:invoke'), 'the invoke handler is wired once the module finishes loading');
});
