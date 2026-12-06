import { afterAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

// The Host must boot cleanly on a data directory left behind by a version that
// still had the Guest SDK: an installed guest package on disk, the extension
// store, and settings keys the extension system once owned. Nothing may read,
// rewrite, or delete that data; the routes it powered answer 404; and the
// built-in agent waits (`timer`, `script`) keep working through the control
// service the server wires. `OHPICHAMBER_DATA_DIR` is pinned before the
// runtime import because server modules resolve it once at load time.

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-host-noguests-'));
const dataDir = path.join(root, 'data');
fs.mkdirSync(dataDir, { recursive: true });

const previousDataDir = process.env.OHPICHAMBER_DATA_DIR;
const previousRelayHost = process.env.OHPICHAMBER_RELAY_HOST;
process.env.OHPICHAMBER_DATA_DIR = dataDir;
process.env.OHPICHAMBER_RELAY_HOST = 'off';

const runtime = await import('./runtime.js');
const { createOhPiChamberControlService } = await import('./lib/ohpichamber-control/service.js');
const { createWaitsRuntime } = await import('./lib/waits/runtime.js');

let serverHandle = null;

afterAll(async () => {
  if (serverHandle) await serverHandle.stop({ exitProcess: false });
  if (previousDataDir === undefined) delete process.env.OHPICHAMBER_DATA_DIR;
  else process.env.OHPICHAMBER_DATA_DIR = previousDataDir;
  if (previousRelayHost === undefined) delete process.env.OHPICHAMBER_RELAY_HOST;
  else process.env.OHPICHAMBER_RELAY_HOST = previousRelayHost;
  fs.rmSync(root, { recursive: true, force: true });
});

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

const request = async (port, method, pathname, body) => {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed };
};

const snapshotTree = (directory) => {
  const entries = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else entries.push(path.relative(directory, full));
    }
  };
  walk(directory);
  return entries.sort();
};

const seedLegacyGuestData = () => {
  const packageRoot = path.join(dataDir, 'guest-packages', 'docker');
  fs.mkdirSync(path.join(packageRoot, 'service'), { recursive: true });
  fs.writeFileSync(path.join(packageRoot, 'package.json'), `${JSON.stringify({
    name: 'docker',
    version: '1.0.0',
    ohpichamber: {
      apiVersion: 1,
      contributes: { panel: { id: 'docker', name: 'Docker', icon: 'apps', entry: 'index.html' } },
    },
  }, null, 2)}\n`);
  fs.writeFileSync(path.join(packageRoot, 'index.html'), '<html><body>docker guest</body></html>');
  fs.writeFileSync(path.join(packageRoot, 'service', 'main.js'), '// guest service entry\n');
  fs.writeFileSync(path.join(dataDir, 'extensions.json'), `${JSON.stringify({
    version: 1,
    paths: [packageRoot],
    sources: { docker: 'path' },
    capabilityGrants: { docker: ['service', 'filesystem'] },
  }, null, 2)}\n`);
  return { packageRoot };
};

const seedSettings = (extra = {}) => {
  fs.writeFileSync(path.join(dataDir, 'settings.json'), `${JSON.stringify({
    version: 1,
    browserProvider: 'docker',
    sidebarPageOrder: ['overview', 'guest:docker'],
    sidebarHiddenPages: ['guest:voice'],
    ...extra,
  }, null, 2)}\n`);
};

describe('Host without the guest runtime', () => {
  it('boots on leftover guest data, answers 404 for removed routes, keeps built-in waits, and deletes nothing', async () => {
    const { packageRoot } = seedLegacyGuestData();
    seedSettings();
    const before = snapshotTree(dataDir);
    const extensionsBefore = fs.readFileSync(path.join(dataDir, 'extensions.json'), 'utf8');

    const port = await freePort();
    serverHandle = await runtime.startWebUiServer({ port, host: '127.0.0.1', attachSignals: false });

    // startWebUiServer resolves only after the server's listening event fires
    // with every route registered, so /health is answerable as soon as it returns.
    const health = await request(port, 'GET', '/health');
    expect(health.status).toBe(200);

    for (const [method, pathname] of [
      ['GET', '/api/guests'],
      ['POST', '/api/guests'],
      ['POST', '/api/guests/upload'],
      ['GET', '/api/guests/docker'],
      ['DELETE', '/api/guests/docker'],
      ['PUT', '/api/guests/docker/enabled'],
      ['GET', '/api/guests/docker/files'],
      ['POST', '/api/guests/docker/request'],
      ['GET', '/api/guests/docker/service/status'],
      ['POST', '/api/guests/docker/service/request'],
      ['POST', '/api/guests/docker/storage'],
      ['POST', '/api/guests/updates/check'],
      ['POST', '/api/guests/docker/update'],
      ['POST', '/api/guests/mentions/search'],
      ['GET', '/api/guests/marks'],
      ['GET', '/api/guest-files/some-grant/index.html'],
      ['GET', '/api/notifications/channels'],
      ['PUT', '/api/notifications/channels/docker/account'],
    ]) {
      const response = await request(port, method, pathname, method === 'GET' ? undefined : {});
      expect(response.status, `${method} ${pathname}`).toBe(404);
    }

    // The dedicated extension registry route is gone: `/api/quota/extensions`
    // now falls through to the generic `/api/quota/:providerId` handler and
    // must behave exactly like any provider id that was never registered,
    // instead of answering the extension registry it once served.
    const extensionsQuota = await request(port, 'GET', '/api/quota/extensions');
    const unknownQuota = await request(port, 'GET', '/api/quota/never-existed-provider');
    expect(extensionsQuota.status).toBe(unknownQuota.status);
    expect(extensionsQuota.status).not.toBe(200);

    // The built-in quota catalog route survives next to the removed extension
    // registry: it answers the catalog problem shape (503 on a data dir with
    // no configured workspace), not the extension registry's 404 contract.
    expect((await request(port, 'GET', '/api/quota/providers')).status).toBe(503);
    expect((await request(port, 'GET', '/api/extension-waits')).status).toBe(200);

    // wait.start runs through the control service's host-action path, the same
    // dispatch the agent worker uses. The probe constructs the control service
    // the way server/runtime.ts wires it, over the real waits runtime on the
    // isolated data dir, because the HTTP control route carries no session
    // context for wait.start.
    const agent = {
      sessions: {},
      send: vi.fn(async (sessionID, payload, id) => ({ run: { sessionId: sessionID, runId: id } })),
      open: vi.fn(async (sessionID) => ({ session: { sessionId: sessionID, runtimeStatus: 'idle' } })),
      steer: vi.fn(async (sessionID, payload, id) => ({ sessionId: sessionID, runId: id, acceptedAt: Date.now() })),
    };
    const waitsRuntime = createWaitsRuntime({
      sessionService: agent,
      dataDir,
      scriptWaitsEnabled: async () => {
        try {
          return JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).agentScriptWaitsEnabled === true;
        } catch {
          return false;
        }
      },
    });
    waitsRuntime.start({
      subscribeEvent: () => () => { },
      subscribeStatus: () => () => { },
      retainSession: async () => ({ release: async () => { } }),
    });
    const scope = {
      rootSessionId: 'ses_hosttest',
      projectId: 'project',
      workspaceId: 'workspace',
      cwd: dataDir,
      agentDirectory: dataDir,
    };
    const controlService = createOhPiChamberControlService({
      waits: waitsRuntime,
      readSettingsFromDiskMigrated: async () => ({ agentControlToolEnabled: true }),
      service: { request: vi.fn() },
      sessionService: { ...agent, history: vi.fn() },
      resolveSessionScope: async () => scope,
      resolveWorkspaceScope: vi.fn(),
      listWorkspaceScopes: vi.fn(),
      listProjects: vi.fn(),
    });

    const startWait = (input) => controlService.invokeHostAction(scope, {
      toolName: 'ohpichamber',
      action: 'wait.start',
      sessionId: 'ses_hosttest',
      input,
    });

    try {
      const timer = await startWait({ source: 'timer', args: { minutes: 30 } });
      expect(timer).toMatchObject({ ok: true, value: { waiting: { sessionID: 'ses_hosttest', source: 'timer' } } });

      const scriptRefused = await startWait({ source: 'script', args: { code: 'return false', minutes: 5 } });
      expect(scriptRefused.ok).toBe(false);

      seedSettings({ agentScriptWaitsEnabled: true });
      const script = await startWait({ source: 'script', args: { code: 'return false', minutes: 60 } });
      expect(script).toMatchObject({ ok: true, value: { waiting: { sessionID: 'ses_hosttest', source: 'script' } } });
    } finally {
      waitsRuntime.stop();
      await waitsRuntime.flush();
    }

    expect(snapshotTree(dataDir)).toEqual(expect.arrayContaining(before));
    expect(fs.readFileSync(path.join(dataDir, 'extensions.json'), 'utf8')).toBe(extensionsBefore);
    expect(fs.existsSync(path.join(packageRoot, 'index.html'))).toBe(true);
  }, 60_000);
});
