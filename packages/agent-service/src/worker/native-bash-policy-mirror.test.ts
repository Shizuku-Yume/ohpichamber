import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Settings, resetSettingsForTest } from '@oh-my-pi/pi-coding-agent/config/settings';
import { resolveApprovalFromContext } from '@oh-my-pi/pi-coding-agent/tools/approval';
import { resolveNativeBashPolicy } from './native-permission-bridge.ts';
import { BashTool } from '@oh-my-pi/pi-coding-agent/tools/bash';
import { cfgBashPatterns } from '@oh-my-pi/pi-coding-agent/exec/settings';
import { cfgToolsApproval, cfgToolsApprovalMode, cfgToolsRestrictedFolders } from '@oh-my-pi/pi-coding-agent/tools/settings';
import type { ClientBridgePermissionToolCall } from '@oh-my-pi/pi-coding-agent/session/client-bridge';

/**
 * Pins the resolution the bridge depends on against the SDK's own
 * `resolveApproval` semantics. The bridge must know whether a call is
 * override-forced before it decides whether an always-answer may be cached;
 * if an OMP upgrade changes `resolveApproval`'s contract — the tier a mode
 * auto-approves, what `override` means, how restrictions or user policies
 * decide — this matrix fails loudly instead of letting the cache drift.
 * The production closure in session.ts IS this module's
 * `resolveNativeBashPolicy`, so the rows below pin the live resolution itself.
 */

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'bash-policy-mirror-'));
  const cwd = join(root, 'workspace');
  const agentDirectory = join(root, 'agent');
  const settings = await Settings.loadIsolated({ cwd, agentDir: agentDirectory });
  const bashPolicy = new BashTool({
    cwd, hasUI: true, settings,
    getSessionFile: () => null,
    getSessionSpawns: () => '*',
  });
  const call = (command: string, id = 'matrix-call'): ClientBridgePermissionToolCall => ({
    toolCallId: id, toolName: 'bash', title: 'bash', rawInput: { command },
  });
  return {
    root, cwd, settings, bashPolicy, call,
    resolve: (toolCall: ClientBridgePermissionToolCall) => resolveNativeBashPolicy(settings, bashPolicy, cwd, toolCall),
    async close() {
      settings.cancelPendingSaves();
      await rm(root, { recursive: true, force: true });
    },
  };
}

beforeEach(resetSettingsForTest);
afterEach(resetSettingsForTest);

test('a critical command pattern resolves an override-forced prompt in every mode', async () => {
  const f = await fixture();
  try {
    cfgToolsApprovalMode.override(f.settings, 'write');
    // `rm -rf --no-preserve-root …` matches CRITICAL_BASH_PATTERNS: the SDK forces a per-call
    // prompt no mode or grant can cache. The mirror must surface exactly that —
    // `override: true` is what keeps the bridge from remembering an always answer.
    for (const mode of ['write', 'always-ask', 'always-ask-cached'] as const) {
      cfgToolsApprovalMode.override(f.settings, mode);
      expect(f.resolve(f.call('rm -rf --no-preserve-root /tmp/matrix-canary')), mode).toEqual({ policy: 'prompt', override: true });
    }
  } finally { await f.close(); }
});

test('an explicit bash.patterns prompt rule resolves an override-forced prompt', async () => {
  const f = await fixture();
  try {
    cfgToolsApprovalMode.override(f.settings, 'write');
    cfgBashPatterns.override(f.settings, [{ match: 'git push*', approval: 'prompt' }]);
    // The user's own prompt rule is override-forced: it must ask every time,
    // never cached — and it outranks the mode's auto-approval of lower tiers.
    expect(f.resolve(f.call('git push origin main'))).toEqual({ policy: 'prompt', override: true });
    // A command the rule does not match is unaffected.
    expect(f.resolve(f.call('printf loose'))).toEqual({ policy: 'prompt', override: false });
  } finally { await f.close(); }
});

test('an explicit bash.patterns deny rule resolves deny', async () => {
  const f = await fixture();
  try {
    cfgToolsApprovalMode.override(f.settings, 'write');
    cfgBashPatterns.override(f.settings, [{ match: 'curl*evil*', approval: 'deny' }]);
    expect(f.resolve(f.call('curl evil.example.com'))).toEqual({ policy: 'deny', override: true });
  } finally { await f.close(); }
});

test('a restricted folder forces a prompt even where the mode auto-approves', async () => {
  const f = await fixture();
  try {
    cfgToolsApprovalMode.override(f.settings, 'write');
    cfgToolsRestrictedFolders.override(f.settings, [f.cwd]);
    // The call runs in the restricted cwd itself: even a benign command prompts,
    // and the restriction is override-forced so it is never remembered.
    const resolved = f.resolve(f.call('printf restricted'));
    expect(resolved).toEqual({ policy: 'prompt', override: true });
    // Clearing the restriction returns the same command to the mode's own decision.
    cfgToolsRestrictedFolders.override(f.settings, []);
    expect(f.resolve(f.call('printf restricted'))).toEqual({ policy: 'prompt', override: false });
  } finally { await f.close(); }
});

test('the write mode auto-approves a write-tier allow-pattern command and prompts exec-tier', async () => {
  const f = await fixture();
  try {
    cfgToolsApprovalMode.override(f.settings, 'write');
    cfgBashPatterns.override(f.settings, [{ match: 'ls*', approval: 'allow' }]);
    // The pattern's allow decision drops the call to write tier, which `write`
    // mode auto-approves: policy allow, no override — the one resolution whose
    // prompt-free path the bridge may serve without a card.
    expect(f.resolve(f.call('ls -la'))).toEqual({ policy: 'allow', override: false });
    // An ordinary command stays exec-tier: `write` mode prompts, cacheable.
    expect(f.resolve(f.call('printf ordinary'))).toEqual({ policy: 'prompt', override: false });
  } finally { await f.close(); }
});

test('an unpinned yolo downgrades to always-ask while a configured yolo stays yolo', async () => {
  const f = await fixture();
  try {
    // The mirror's own divergence: OMP's schema default is yolo, but the fork
    // never lets an UNCONFIGURED session resolve as yolo — the bridge downgrade
    // is what stands between the SDK default and a silent exec grant. Pinning
    // this row is what fails loudly if an upgrade reorders the resolution inputs.
    cfgToolsApprovalMode.clearOverride(f.settings);
    const unconfigured = f.resolve(f.call('printf anything'));
    expect(cfgToolsApprovalMode.get(f.settings)).toBe('yolo');
    expect(cfgToolsApprovalMode.isConfigured(f.settings)).toBe(false);
    expect(unconfigured).toEqual({ policy: 'prompt', override: false });
    // A configured yolo — the user's own choice — resolves allow as OMP intends.
    cfgToolsApprovalMode.override(f.settings, 'yolo');
    expect(f.resolve(f.call('printf anything'))).toEqual({ policy: 'allow', override: false });
  } finally { await f.close(); }
});

test('a user tools.approval deny policy outranks the mode', async () => {
  const f = await fixture();
  try {
    cfgToolsApprovalMode.override(f.settings, 'yolo');
    // `tools.approval.bash: deny` is the user's per-tool policy: authoritative
    // even in yolo, and the mirror must carry it into the bridge verbatim.
    const { userPolicies } = resolveApprovalFromContext({ settings: f.settings });
    expect(userPolicies).toEqual({});
    // Writing through the typed handle is the catalog path's own write.
    cfgToolsApproval.override(f.settings, { bash: 'deny' });
    expect(f.resolve(f.call('printf denied'))).toEqual({ policy: 'deny', override: false });
  } finally { await f.close(); }
});

