import { describe, expect, it } from 'vitest';
import { detectDesktopNotify, detectPlanModeExperiment, isEnvFlagDisabled, isEnvFlagEnabled, shouldSkipApiCompression } from './env-flags.js';

describe('env flags', () => {
  it('reads truthy enable flags from strings, numbers, and booleans', () => {
    expect(isEnvFlagEnabled('1')).toBe(true);
    expect(isEnvFlagEnabled('true')).toBe(true);
    expect(isEnvFlagEnabled(' TRUE ')).toBe(true);
    expect(isEnvFlagEnabled(true)).toBe(true);
    expect(isEnvFlagEnabled(1)).toBe(true);
    expect(isEnvFlagEnabled('0')).toBe(false);
    expect(isEnvFlagEnabled('false')).toBe(false);
    expect(isEnvFlagEnabled('yes')).toBe(false);
    expect(isEnvFlagEnabled('')).toBe(false);
    expect(isEnvFlagEnabled(undefined)).toBe(false);
    expect(isEnvFlagEnabled(0)).toBe(false);
    expect(isEnvFlagEnabled(false)).toBe(false);
    expect(isEnvFlagEnabled(2)).toBe(false);
  });

  it('reads truthy disable flags only from explicit off values', () => {
    expect(isEnvFlagDisabled('0')).toBe(true);
    expect(isEnvFlagDisabled('false')).toBe(true);
    expect(isEnvFlagDisabled(' FALSE ')).toBe(true);
    expect(isEnvFlagDisabled(false)).toBe(true);
    expect(isEnvFlagDisabled(0)).toBe(true);
    expect(isEnvFlagDisabled('1')).toBe(false);
    expect(isEnvFlagDisabled('true')).toBe(false);
    expect(isEnvFlagDisabled(undefined)).toBe(false);
  });

  it('skips api compression for the explicit skip flag, desktop runtime, or disabled compression override', () => {
    expect(shouldSkipApiCompression({ env: { OHPICHAMBER_SKIP_API_COMPRESSION: '1' } })).toBe(true);
    expect(shouldSkipApiCompression({ env: { OHPICHAMBER_RUNTIME: 'desktop' } })).toBe(true);
    expect(shouldSkipApiCompression({ env: { OHPICHAMBER_COMPRESS_API: '0' } })).toBe(true);
    expect(shouldSkipApiCompression({ env: {} })).toBe(false);
  });

  it('lets the compression enable flag win over desktop runtime but not over the skip flag', () => {
    expect(shouldSkipApiCompression({ env: { OHPICHAMBER_RUNTIME: 'desktop', OHPICHAMBER_COMPRESS_API: '1' } })).toBe(false);
    expect(shouldSkipApiCompression({ env: { OHPICHAMBER_SKIP_API_COMPRESSION: '1', OHPICHAMBER_COMPRESS_API: '1' } })).toBe(true);
  });

  it('detects desktop notification output from the explicit flag, desktop runtime, or the server binary argv', () => {
    expect(detectDesktopNotify({ env: { OHPICHAMBER_DESKTOP_NOTIFY: 'true' }, argv: [] })).toBe(true);
    expect(detectDesktopNotify({ env: { OHPICHAMBER_RUNTIME: 'desktop' }, argv: [] })).toBe(true);
    expect(detectDesktopNotify({ env: {}, argv: ['/opt/OhPiChamber/ohpichamber-server'] })).toBe(true);
    expect(detectDesktopNotify({ env: {}, argv: ['/usr/bin/node', '/opt/OhPiChamber/OHPICHAMBER-SERVER'] })).toBe(true);
    expect(detectDesktopNotify({ env: {}, argv: ['/usr/bin/node', '/srv/app/index.js'] })).toBe(false);
    expect(detectDesktopNotify({ env: {} })).toBe(false);
  });

  it('detects the plan mode experiment from either legacy experiment flag', () => {
    expect(detectPlanModeExperiment({ env: { OPENCODE_EXPERIMENTAL_PLAN_MODE: '1' } })).toBe(true);
    expect(detectPlanModeExperiment({ env: { OPENCODE_EXPERIMENTAL: 'true' } })).toBe(true);
    expect(detectPlanModeExperiment({ env: {} })).toBe(false);
  });
});
