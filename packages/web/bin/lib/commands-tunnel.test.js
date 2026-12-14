import { afterEach, describe, expect, it, vi } from 'vitest';
import * as lifecycle from './cli-lifecycle.js';
import { createTunnelCommand, isValidTunnelDoctorResponse, shouldDisplayTunnelQr } from './commands-tunnel.js';
import { EXIT_CODE } from './cli-errors.js';

const profile = {
  id: 'work-id',
  name: 'work',
  provider: 'cloudflare',
  mode: 'managed-remote',
  hostname: 'work.invalid',
  token: 'fixture-only',
};

function harness() {
  const fetch = vi.fn(async () => { throw new Error('Unexpected Host request'); });
  vi.stubGlobal('fetch', fetch);
  const discover = vi.spyOn(lifecycle, 'discoverRunningInstances').mockResolvedValue([{ port: 3001 }]);
  vi.spyOn(lifecycle, 'inspectTunnelAttachability').mockResolvedValue({ attachable: true });
  const serveCommand = vi.fn(async () => 3001);
  const setCancelCleanup = vi.fn();
  const tunnel = createTunnelCommand({
    serveCommand,
    stopCommand: vi.fn(),
    setCancelCleanup,
    boldText: (text) => text,
    ensureTunnelProfilesMigrated: () => ({ version: 1, profiles: [profile] }),
  });
  let output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  return { tunnel, discover, serveCommand, setCancelCleanup, fetch, stdout: () => output };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('tunnel command contracts', () => {
  it('keeps the QR and doctor public helpers compatible', () => {
    expect(shouldDisplayTunnelQr({ explicitQr: true, qr: true })).toBe(true);
    expect(shouldDisplayTunnelQr({ explicitQr: true, qr: true, json: true })).toBe(false);
    expect(shouldDisplayTunnelQr({ explicitQr: true, qr: true, quiet: true })).toBe(false);
    const body = { ok: true, providerChecks: [] };
    expect(isValidTunnelDoctorResponse({ ...body, modes: [{ mode: 'quick', ready: true, blockers: [] }] })).toBe(true);
    expect(isValidTunnelDoctorResponse({ ...body, modes: [{ mode: 'quick', checks: [], summary: { ready: true } }] })).toBe(true);
    expect(isValidTunnelDoctorResponse({ ...body, modes: [{ mode: 'quick' }] })).toBe(false);
  });

  it('validates explicit ports and TTLs before discovery even for dry runs', async () => {
    const { tunnel, discover, fetch } = harness();
    const opts = { json: true, dryRun: true, explicitPort: true, port: 22 };
    await expect(tunnel(opts, 'start')).rejects.toMatchObject({ exitCode: EXIT_CODE.USAGE_ERROR });
    await expect(tunnel({ ...opts, port: 3001, sessionTtl: '1s' }, 'start')).rejects.toMatchObject({
      exitCode: EXIT_CODE.USAGE_ERROR,
    });
    expect(discover).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('resolves a saved profile and TTLs without sending or revealing the token in a dry run', async () => {
    const { tunnel, stdout, fetch, discover } = harness();
    await tunnel({ json: true, dryRun: true, profile: 'WORK', connectTtl: '3m', sessionTtl: '1h' }, 'start');
    expect(JSON.parse(stdout())).toMatchObject({
      dryRun: true, provider: profile.provider, mode: profile.mode, profile: profile.name,
      hostname: profile.hostname, hasToken: true, connectTtlMs: 180000, sessionTtlMs: 3600000,
    });
    expect(stdout()).not.toContain(profile.token);
    expect(discover).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('syncs the selected preset before starting on the existing CLI instance', async () => {
    const { tunnel, stdout, fetch, serveCommand, setCancelCleanup } = harness();
    fetch.mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: true, connectUrl: 'https://work.invalid' }));
    await tunnel({ json: true, profile: 'work', hostname: 'other.invalid' }, 'start');
    expect(fetch.mock.calls.map(([url, init]) => [new URL(url).pathname, init.method])).toEqual([
      ['/api/ohpichamber/tunnel/managed-remote-token', 'PUT'],
      ['/api/ohpichamber/tunnel/start', 'POST'],
    ]);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      presetId: profile.id, managedRemoteTunnelHostname: 'other.invalid', managedRemoteTunnelToken: profile.token,
    });
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({
      managedRemoteTunnelPresetId: profile.id, hostname: 'other.invalid', token: profile.token,
    });
    expect(serveCommand).not.toHaveBeenCalled();
    expect(JSON.parse(stdout()).replayCommand).toContain('--profile');
    expect(stdout()).not.toContain(profile.token);
    expect(setCancelCleanup).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('reports a preset sync failure without attempting a start', async () => {
    const { tunnel, fetch } = harness();
    fetch.mockResolvedValueOnce(Response.json({ ok: false, detail: 'sync failed' }, { status: 400 }));
    await expect(tunnel({ json: true, profile: 'work' }, 'start')).rejects.toThrow('sync failed');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps auto-start protection, health ordering and cancel cleanup', async () => {
    const { tunnel, stdout, fetch, discover, serveCommand, setCancelCleanup } = harness();
    discover.mockResolvedValueOnce([]);
    fetch.mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: true, url: 'https://work.invalid' }));
    await tunnel({ json: true, provider: 'tailscale', httpsPort: 8443 }, 'start');
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/health', '/api/ohpichamber/tunnel/start']);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ provider: 'tailscale', mode: 'serve', httpsPort: 8443 });
    const password = serveCommand.mock.calls[0][0].uiPassword;
    expect(password).toBeTruthy();
    expect(JSON.parse(stdout()).password).toBe(password);
    expect(setCancelCleanup.mock.calls).toEqual([[expect.any(Function)], [null]]);
  });

  it('preserves the Host password error without retrying or restarting the instance', async () => {
    const { tunnel, serveCommand, fetch } = harness();
    fetch.mockResolvedValueOnce(Response.json({ details: { reason: 'ui_password_required' } }, { status: 400 }));
    await expect(tunnel({ json: true }, 'start')).rejects.toThrow('OhPiChamber on port 3001 runs without a UI password');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(serveCommand).not.toHaveBeenCalled();
  });

  it('keeps a successful stop result alongside a second port failure', async () => {
    const { tunnel, discover, fetch, stdout } = harness();
    discover.mockResolvedValue([{ port: 3001 }, { port: 3002 }]);
    fetch.mockResolvedValueOnce(Response.json({ ok: true })).mockRejectedValueOnce(new Error('offline'));
    await tunnel({ all: true, json: true }, 'stop');
    expect(JSON.parse(stdout()).instances).toEqual([
      { port: 3001, result: { ok: true } },
      { port: 3002, error: 'offline' },
    ]);
  });

  it('tries newer doctor endpoints first and sends the saved token only in the body', async () => {
    const { tunnel, fetch, stdout } = harness();
    vi.spyOn(lifecycle, 'resolveDoctorPortStatuses').mockResolvedValue({
      statuses: [{ port: 3001, available: true }, { port: 3002, available: true }],
      availableEntries: [{ port: 3001, mtime: 1 }, { port: 3002, mtime: 2 }],
    });
    const modes = [{ mode: 'quick', ready: false, blockers: ['dependency'] }];
    fetch.mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: true, provider: 'cloudflare', providerChecks: [], modes }));
    await tunnel({ json: true, profile: profile.name }, 'doctor');
    expect(fetch.mock.calls.map(([url]) => new URL(url).port)).toEqual(['3002', '3001']);
    for (const [url, init] of fetch.mock.calls) {
      expect(url).not.toContain(profile.token);
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body).managedRemoteTunnelToken).toBe(profile.token);
    }
    expect(JSON.parse(stdout()).modes).toEqual(modes);
    expect(stdout()).not.toContain(profile.token);
  });

  it('preserves status and ready quiet output', async () => {
    const { tunnel, fetch, stdout } = harness();
    fetch.mockResolvedValueOnce(Response.json({ active: true, provider: 'ngrok', mode: 'quick', url: 'https://work.invalid' }))
      .mockResolvedValueOnce(Response.json({ available: false, message: 'not installed' }));
    await tunnel({ quiet: true }, 'status');
    await tunnel({ quiet: true, provider: 'NGROK' }, 'ready');
    expect(stdout()).toBe('port 3001 active ngrok/quick https://work.invalid\nport 3001 not-ready ngrok not installed\n');
  });
});
