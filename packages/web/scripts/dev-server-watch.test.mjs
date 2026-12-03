import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';

import { createDevServerWatchCommand } from './dev-server-watch.mjs';

describe('createDevServerWatchCommand', () => {
  it('prepares compiled native package exports before either source server command', async () => {
    const { scripts } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    expect(scripts['dev:server:prepare']).toBe('bun run --cwd ../agent-contract build && bun run --cwd ../agent-service build');
    for (const command of ['dev:server', 'dev:server:watch']) {
      expect(scripts[command]).toMatch(/^bun run dev:server:prepare && /);
    }
  });
  it('preserves the injected desktop dev data directory for the HMR server', () => {
    const command = createDevServerWatchCommand({
      platform: 'linux', bunExecutable: 'bun',
      env: {
        OHPICHAMBER_ELECTRON_DEV: '1',
        OHPICHAMBER_DATA_DIR: '/dev-data',
        OHPICHAMBER_ELECTRON_DEV_DATA_DIR: '/dev-data',
        OHPICHAMBER_INJECTED_ENV: 'OHPICHAMBER_DATA_DIR,OHPICHAMBER_UI_PASSWORD',
        OHPICHAMBER_UI_PASSWORD: 'secret',
      },
    });
    expect(command.spawnOptions.env.OHPICHAMBER_DATA_DIR).toBe('/dev-data');
    expect(command.spawnOptions.env.OHPICHAMBER_INJECTED_ENV).toBe('OHPICHAMBER_DATA_DIR');
    expect(command.spawnOptions.env.OHPICHAMBER_UI_PASSWORD).toBeUndefined();
    expect(command.spawnOptions.env.OHPICHAMBER_ELECTRON_DEV_DATA_DIR).toBeUndefined();
  });

  it('retains an explicitly supplied desktop data directory without marking it injected', () => {
    const command = createDevServerWatchCommand({
      platform: 'linux', bunExecutable: 'bun',
      env: {
        OHPICHAMBER_ELECTRON_DEV: '1',
        OHPICHAMBER_DATA_DIR: '/custom',
        OHPICHAMBER_ELECTRON_DEV_DATA_DIR: '/custom',
      },
    });
    expect(command.spawnOptions.env.OHPICHAMBER_DATA_DIR).toBe('/custom');
    expect(command.spawnOptions.env.OHPICHAMBER_INJECTED_ENV).toBeUndefined();
    expect(command.spawnOptions.env.OHPICHAMBER_ELECTRON_DEV_DATA_DIR).toBeUndefined();
  });
  it('uses the package default port and disables relay hosting by default', () => {
    const command = createDevServerWatchCommand({
      platform: 'win32',
      env: {},
      bunExecutable: '/opt/bun/bin/bun',
    });

    expect(command.command).toBe('/opt/bun/bin/bun');
    expect(command.args).toEqual(['--watch', 'server/index.js', '--port', '3001']);
    expect(command.spawnOptions.env.OHPICHAMBER_RELAY_HOST).toBe('off');
    expect(command.spawnOptions.windowsHide).toBe(true);
  });

  it('passes the configured port and relay host to the Bun watcher', () => {
    const command = createDevServerWatchCommand({
      platform: 'win32',
      env: {
        OHPICHAMBER_PORT: '58992',
        OHPICHAMBER_RELAY_HOST: 'relay.example.test',
      },
      bunExecutable: 'C:\\Tools\\Bun\\bun.exe',
    });

    expect(command.args).toEqual(['--watch', 'server/index.js', '--port', '58992']);
    expect(command.spawnOptions.env.OHPICHAMBER_RELAY_HOST).toBe('relay.example.test');
  });

  it('rejects an invalid configured port before spawning', () => {
    expect(() => createDevServerWatchCommand({
      platform: 'win32',
      env: { OHPICHAMBER_PORT: 'not-a-port' },
      bunExecutable: 'bun',
    })).toThrow(/Invalid OHPICHAMBER_PORT/);
  });

  it('watches JavaScript and TypeScript server changes outside Windows', () => {
    const command = createDevServerWatchCommand({
      platform: 'linux',
      env: { OHPICHAMBER_PORT: '4200' },
      bunExecutable: '/opt/bun/bin/bun',
    });

    expect(command.command).toBe('/opt/bun/bin/bun');
    expect(command.args).toEqual([
      'x',
      'nodemon',
      '--watch',
      'server',
      '--ext',
      'js,ts',
      '--exec',
      'bun server/index.js --port 4200',
    ]);
  });

  it('drops what an OhPiChamber app put into the shell and keeps the user\'s own exports', () => {
    const command = createDevServerWatchCommand({
      platform: 'linux',
      env: {
        PATH: '/usr/bin',
        OHPICHAMBER_PORT: '4200',
        OHPICHAMBER_UI_PASSWORD: 'desktop-secret',
        OHPICHAMBER_RUNTIME: 'desktop',
        OPENCODE_PASSWORD: 'theirs',
        OHPICHAMBER_INJECTED_ENV: 'OHPICHAMBER_UI_PASSWORD,OHPICHAMBER_RUNTIME',
      },
      bunExecutable: 'bun',
    });

    const { env } = command.spawnOptions;
    expect(env).not.toHaveProperty('OHPICHAMBER_UI_PASSWORD');
    expect(env).not.toHaveProperty('OHPICHAMBER_RUNTIME');
    expect(env).not.toHaveProperty('OHPICHAMBER_INJECTED_ENV');
    expect(env).toMatchObject({ PATH: '/usr/bin', OHPICHAMBER_PORT: '4200', OPENCODE_PASSWORD: 'theirs' });
  });
});
