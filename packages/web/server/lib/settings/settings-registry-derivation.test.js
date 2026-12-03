// W6: adding a setting means a registry entry and nothing else. The sanitizer
// iterates the snapshot's validation descriptors, so a key it has never heard
// of round-trips as soon as the registry carries it — no hand-written server
// branch, no sanitizer edit.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createSettingsHelpers } from './settings-helpers.js';
import { parsePreferencesDocument } from './settings-files.js';

const testFilePath = fileURLToPath(import.meta.url);

const createTestHelpers = (settingsRegistryFields) => createSettingsHelpers({
  normalizePathForPersistence: (value) => value,
  normalizeTunnelBootstrapTtlMs: (value) => value,
  normalizeTunnelSessionTtlMs: (value) => value,
  normalizeTunnelProvider: (value) => value,
  normalizeTunnelMode: (value) => value,
  normalizeOptionalPath: (value) => value,
  normalizeManagedRemoteTunnelHostname: (value) => value,
  normalizeManagedRemoteTunnelPresets: () => undefined,
  normalizeManagedRemoteTunnelPresetTokens: () => undefined,
  normalizeStringArray: (input) => input,
  sanitizeModelRefs: () => undefined,
  sanitizeSkillCatalogs: () => undefined,
  sanitizeProjects: () => undefined,
  ...(settingsRegistryFields ? { settingsRegistryFields } : {}),
});

describe('registry-derived sanitizer', () => {
  it('accepts and persists a brand-new boolean field with only a registry entry (W6)', () => {
    const snapshot = JSON.parse(readFileSync(join(dirname(testFilePath), 'settings-registry.json'), 'utf8'));
    const fields = {
      ...snapshot.fields,
      w6FixtureBoolean: { scope: 'profile', validate: { kind: 'boolean' } },
    };
    const helpers = createTestHelpers(fields);

    expect(helpers.sanitizeSettingsUpdate({ w6FixtureBoolean: true })).toEqual({ w6FixtureBoolean: true });
    expect(helpers.sanitizeSettingsUpdate({ w6FixtureBoolean: false })).toEqual({ w6FixtureBoolean: false });
    expect(helpers.sanitizeSettingsUpdate({ w6FixtureBoolean: 'true' })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({ w6FixtureBoolean: 1 })).toEqual({});
    expect(helpers.sanitizeSettingsUpdate({})).toEqual({});

    const persisted = helpers.mergePersistedSettings({}, { w6FixtureBoolean: false });
    expect(helpers.formatSettingsResponse(persisted).w6FixtureBoolean).toBe(false);

    // Without the registry entry the same key is dropped: the registry is the gate.
    const stock = createTestHelpers();
    expect(stock.sanitizeSettingsUpdate({ w6FixtureBoolean: true })).toEqual({});
  });

  it('accepts a new ranged integer field straight from its snapshot descriptor', () => {
    const snapshot = JSON.parse(readFileSync(join(dirname(testFilePath), 'settings-registry.json'), 'utf8'));
    const fields = {
      ...snapshot.fields,
      w6FixtureRatio: { scope: 'profile', validate: { kind: 'clampedInteger', min: 0, max: 100 } },
    };
    const helpers = createTestHelpers(fields);
    expect(helpers.sanitizeSettingsUpdate({ w6FixtureRatio: 250 })).toEqual({ w6FixtureRatio: 100 });
    expect(helpers.sanitizeSettingsUpdate({ w6FixtureRatio: '50' })).toEqual({});
  });
});

describe('legacy preferences surfaces', () => {
  it('reads a preferences document carrying a surface it no longer knows (vscode)', () => {
    // The vscode surface is gone, but a preferences.json written while it
    // existed still parses: unknown surface entries are ignored rather than
    // rejecting the whole document.
    const legacy = JSON.stringify({
      version: 1,
      fields: {
        chatFontSize: {
          updatedAt: 10,
          surfaces: {
            vscode: { value: 99, updatedAt: 9 },
            mobile: { value: 120, updatedAt: 10 },
          },
        },
        fontSize: { value: 100, updatedAt: 8 },
      },
    });
    const parsed = parsePreferencesDocument(legacy);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.fields.chatFontSize.surfaces.vscode).toBeUndefined();
    expect(parsed.fields.chatFontSize.surfaces.mobile).toEqual({ value: 120, updatedAt: 10 });
    expect(parsed.fields.fontSize).toEqual({ value: 100, updatedAt: 8 });
  });

  it('still rejects a preferences document whose known surface entry is malformed', () => {
    const broken = JSON.stringify({
      version: 1,
      fields: {
        chatFontSize: {
          updatedAt: 10,
          surfaces: { mobile: { updatedAt: 10 } },
        },
      },
    });
    const parsed = parsePreferencesDocument(broken);
    expect(parsed.ok).toBe(false);
  });
});
