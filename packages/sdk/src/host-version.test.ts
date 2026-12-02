import { describe, expect, test } from 'bun:test';

import {
  compareOhPiChamberVersions,
  hostMeetsOhPiChamberEngine,
  ohPiChamberEngineMinimum,
  parseOhPiChamberVersion,
} from './host-version.ts';

describe('ohPiChamber host version', () => {
  test('parses core semver', () => {
    expect(parseOhPiChamberVersion('1.22.0')).toEqual({ major: 1, minor: 22, patch: 0 });
    expect(parseOhPiChamberVersion('v1.22.0-beta.1')).toEqual({ major: 1, minor: 22, patch: 0 });
    expect(parseOhPiChamberVersion('junk')).toBeNull();
  });

  test('compares versions', () => {
    expect(compareOhPiChamberVersions('1.22.0', '1.21.9')).toBeGreaterThan(0);
    expect(compareOhPiChamberVersions('1.22.0', '1.22.0')).toBe(0);
    expect(compareOhPiChamberVersions('1.21.0', '1.22.0')).toBeLessThan(0);
  });

  test('normalizes engines.ohpichamber floors', () => {
    expect(ohPiChamberEngineMinimum('1.22.0')).toBe('1.22.0');
    expect(ohPiChamberEngineMinimum('>=1.22.0')).toBe('1.22.0');
    expect(ohPiChamberEngineMinimum('^1.22.0')).toBeNull();
  });

  test('checks host against engines.ohpichamber', () => {
    expect(hostMeetsOhPiChamberEngine('1.22.0', '>=1.22.0')).toBe(true);
    expect(hostMeetsOhPiChamberEngine('1.22.0', '1.22.0')).toBe(true);
    expect(hostMeetsOhPiChamberEngine('1.21.9', '>=1.22.0')).toBe(false);
    expect(hostMeetsOhPiChamberEngine('unknown', '>=1.22.0')).toBe(false);
  });
});
