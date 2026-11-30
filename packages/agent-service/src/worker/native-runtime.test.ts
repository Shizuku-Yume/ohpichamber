import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Settings, resetSettingsForTest } from '@oh-my-pi/pi-coding-agent/config/settings';
import { cfgWebSearchEnabled } from '@oh-my-pi/pi-coding-agent/tools/settings';
import { cfgMemoryBackend } from '@oh-my-pi/pi-coding-agent/memory-backend/settings';
import { cfgMcpShared } from '@oh-my-pi/pi-coding-agent/mcp/settings';
import { applyHostControlledSettings } from './native-runtime.ts';

let root: string;
let settings: Settings;
beforeEach(async () => {
  resetSettingsForTest();
  root = await mkdtemp(join(tmpdir(), 'native-runtime-'));
  const cwd = join(root, 'workspace');
  const agentDir = join(root, 'agent');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  settings = await Settings.init({ cwd, agentDir });
});
afterEach(async () => {
  resetSettingsForTest();
  await rm(root, { recursive: true, force: true });
});

test('an allowlisted key lands as a runtime override', () => {
  expect(cfgWebSearchEnabled.get(settings)).toBe(true);
  applyHostControlledSettings(settings, { 'web_search.enabled': false });
  expect(cfgWebSearchEnabled.get(settings)).toBe(false);
  expect(settings.getProvenance(cfgWebSearchEnabled)).toBe('runtime');
});

test('the memory backend pin lands as a runtime override', () => {
  applyHostControlledSettings(settings, { 'memory.backend': 'mnemopi' });
  expect(cfgMemoryBackend.get(settings)).toBe('mnemopi');
});

test('a non-allowlisted key is dropped even though the setting exists', () => {
  const before = cfgMcpShared.get(settings);
  applyHostControlledSettings(settings, { 'mcp.shared': !before });
  expect(cfgMcpShared.get(settings)).toBe(before);
});

test('an unknown key is dropped', () => {
  expect(() => applyHostControlledSettings(settings, { 'no.such.setting': true })).not.toThrow();
});

test('a value the setting type rejects is dropped without failing the worker', () => {
  applyHostControlledSettings(settings, { 'web_search.enabled': 'not-a-boolean' });
  expect(cfgWebSearchEnabled.get(settings)).toBe(true);
});

test('the Host pin wins over the user-configured value', () => {
  cfgWebSearchEnabled.override(settings, true);
  applyHostControlledSettings(settings, { 'web_search.enabled': false });
  expect(cfgWebSearchEnabled.get(settings)).toBe(false);
});

test('undefined overrides are a no-op', () => {
  expect(cfgWebSearchEnabled.get(settings)).toBe(true);
  applyHostControlledSettings(settings, undefined);
  expect(cfgWebSearchEnabled.get(settings)).toBe(true);
});
