import { describe, expect, it } from 'vitest';
import { PERMISSION_MODES, isAutoAnsweringMode, isPermissionMode, migratePermissionMode, toPermissionMode } from './modes.js';

describe('permission modes', () => {
  it('keeps the ordered mode vocabulary', () => {
    expect(PERMISSION_MODES).toEqual(['ask', 'auto']);
  });

  it.each(['ask', 'auto'])('recognizes and preserves %s', (mode) => {
    expect(isPermissionMode(mode)).toBe(true);
    expect(toPermissionMode(mode)).toBe(mode);
  });

  it.each([undefined, null, '', 'always', 0, 1, true, false, {}, [], ['auto']])('rejects the non-mode %j', (value) => {
    expect(isPermissionMode(value)).toBe(false);
    expect(isAutoAnsweringMode(value)).toBe(false);
    expect(toPermissionMode(value)).toBe(value === true ? 'auto' : value === false ? 'ask' : null);
  });

  it.each(['ask', 'auto'])('uses %s only for legacy enabled entries', (legacyEnabledMode) => {
    expect(toPermissionMode(true, legacyEnabledMode)).toBe(legacyEnabledMode);
    expect(toPermissionMode(false, legacyEnabledMode)).toBe('ask');
    expect(toPermissionMode('auto', legacyEnabledMode)).toBe('auto');
  });

  it('auto-answers in auto mode only', () => {
    expect(isAutoAnsweringMode('ask')).toBe(false);
    expect(isAutoAnsweringMode('auto')).toBe(true);
  });

  it('reads a stored safety mode as ask', () => {
    expect(isPermissionMode('safety')).toBe(false);
    expect(migratePermissionMode('safety')).toBe('ask');
    expect(toPermissionMode('safety')).toBe('ask');
  });

  it.each(['ask', 'auto'])('migrates a current %s mode to itself', (mode) => {
    expect(migratePermissionMode(mode)).toBe(mode);
  });

  it.each([undefined, null, '', 'always', 0, true, false, {}])('migrates the non-mode %j to null', (value) => {
    expect(migratePermissionMode(value)).toBe(null);
  });
});
