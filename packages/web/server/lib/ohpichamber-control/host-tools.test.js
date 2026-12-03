import { describe, expect, it } from 'vitest';
import { createSettingsHelpers } from '../settings/settings-helpers.js';
import { resolveHostToolsFromSettings } from './host-tools.js';

const createTestHelpers = () => createSettingsHelpers({
  normalizePathForPersistence: (value) => value,
  normalizeTunnelBootstrapTtlMs: (value) => value,
  normalizeTunnelSessionTtlMs: (value) => value,
  normalizeTunnelProvider: (value) => value,
  normalizeTunnelMode: (value) => value,
  normalizeOptionalPath: (value) => value,
  normalizeManagedRemoteTunnelHostname: (value) => value,
  normalizeManagedRemoteTunnelPresets: () => undefined,
  normalizeManagedRemoteTunnelPresetTokens: () => undefined,
  sanitizeTypographySizesPartial: () => undefined,
  normalizeStringArray: (input) => input,
  sanitizeModelRefs: () => undefined,
  sanitizeSkillCatalogs: () => undefined,
  sanitizeProjects: () => undefined,
});

describe('resolveHostToolsFromSettings', () => {
  it('reads per-tool keys through a formatted settings response whose cleared strings are undefined', () => {
    const helpers = createTestHelpers();
    const formatted = helpers.formatSettingsResponse({
      chatsDefaultModel: '',
      agentControlToolEnabled: false,
      agentNotifyToolEnabled: true,
    });
    const resolved = resolveHostToolsFromSettings(formatted);
    expect(resolved.ohpichamber).toBe(false);
    expect(resolved.notify).toBe(true);
    expect(resolved.web).toBe(true);
    expect(resolved.ohpichamber_usage).toBe(false);
  });

  it('falls back to declared defaults for malformed or missing keys rather than dropping the whole document', () => {
    const resolved = resolveHostToolsFromSettings({
      agentControlToolEnabled: 'yes',
      agentNotifyToolEnabled: true,
      chatsDefaultModel: undefined,
    });
    expect(resolved.ohpichamber).toBe(true);
    expect(resolved.notify).toBe(true);
    expect(resolved.ohpichamber_actions).toBe(false);
  });

  it('resolves script waits from the same parsed input', () => {
    expect(resolveHostToolsFromSettings({ agentScriptWaitsEnabled: true }).agentScriptWaitsEnabled).toBe(true);
    expect(resolveHostToolsFromSettings({ agentScriptWaitsEnabled: 'true' }).agentScriptWaitsEnabled).toBe(false);
    expect(resolveHostToolsFromSettings(null).agentScriptWaitsEnabled).toBe(false);
  });

  it('force-disables the workflow tool when the feature is unavailable', () => {
    expect(resolveHostToolsFromSettings({}, { workflowAvailable: false }).ohpichamber_workflow).toBe(false);
    expect(resolveHostToolsFromSettings({}, { workflowAvailable: true }).ohpichamber_workflow).toBe(true);
  });
});
