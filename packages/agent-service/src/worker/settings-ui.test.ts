import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { YAML } from 'bun';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as contract from '@ohpichamber/agent-contract';
import type { JsonValue } from '@ohpichamber/agent-contract';
import { orderedSettings } from '@oh-my-pi/pi-coding-agent/config/all-settings';
import { Settings, resetSettingsForTest } from '@oh-my-pi/pi-coding-agent/config/settings';
import { cfgToolsApprovalMode } from '@oh-my-pi/pi-coding-agent/tools/settings';
import { pinForkApprovalModeDefault } from '@oh-my-pi/pi-coding-agent/ohpichamber/session-settings';
import { OMP_SETTING_EXPOSED_IDS, OMP_SETTING_OWNER_IDS, OMP_SETTING_PLACEMENTS, presentOmpSetting } from './settings-ui.ts';
import { NativeSettings } from './catalog-settings.ts';
import { readFileSync, readdirSync, statSync } from 'node:fs';

beforeEach(resetSettingsForTest);
afterEach(resetSettingsForTest);

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'settings-ui-'));
  const cwd = join(root, 'workspace');
  const agentDirectory = join(root, 'agent');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDirectory, { recursive: true });
  const settings = await Settings.loadIsolated({ cwd, agentDir: agentDirectory });
  pinForkApprovalModeDefault(settings, cfgToolsApprovalMode);
  return {
    settings, cwd, agentDirectory, native: new NativeSettings(settings, agentDirectory),
    async close() {
      settings.cancelPendingSaves();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('every TUI-visible OMP setting has a placement and no hand-kept id list remains', () => {
  expect((contract as Record<string, unknown>).OMP_SETTING_IDS).toBeUndefined();
  const all = orderedSettings();
  const tuiVisible = all.filter(s => s.ui?.tab !== undefined);
  expect(tuiVisible.length).toBe(525);
  expect(all.some(setting => setting.id === 'out.enabled')).toBe(false);
  expect(OMP_SETTING_PLACEMENTS['out.enabled']).toBeUndefined();

  for (const setting of tuiVisible) {
    const placement = OMP_SETTING_PLACEMENTS[setting.id];
    expect(placement, `Missing placement for TUI-visible setting ${setting.id}`).toBeDefined();
    expect(placement.type, `Placement for ${setting.id} must not be hidden`).not.toBe('hidden');
    expect(['page', 'engine', 'tui-only', 'owned-by', 'config-only', 'boundary'], setting.id).toContain(placement.type);
    if (setting.id.startsWith('tui.')) expect(placement.type, setting.id).toBe('tui-only');
    if (placement.type === 'owned-by') {
      expect(placement.owner.length, setting.id).toBeGreaterThan(0);
    }
  }

  // Untabbed settings default to hidden when not explicitly placed
  const untabbedHidden = presentOmpSetting('some.unplaced.untabbed.setting', undefined, null as unknown as Settings);
  expect(untabbedHidden.placement).toEqual({ type: 'hidden' });
});

test('misclassifications are fixed: followUpMode is not a chat owner; recap belongs to Chat → Session recap', () => {
  expect(OMP_SETTING_PLACEMENTS['followUpMode']).toEqual({ type: 'engine' });
  expect(OMP_SETTING_PLACEMENTS['recap.enabled']).toEqual({ type: 'owned-by', owner: 'chat.session-recap' });
  expect(OMP_SETTING_PLACEMENTS['recap.idleSeconds']).toEqual({ type: 'owned-by', owner: 'chat.session-recap' });
  expect(OMP_SETTING_OWNER_IDS).not.toContain('chat.follow-up-behavior');
});

test('an owned-by placement names an owner control, and all placement types stay populated', () => {
  expect([...OMP_SETTING_OWNER_IDS].sort()).toEqual([
    'chat.session-recap', 'chat.suggestion-generator', 'model-roles.section.chat', 'model-roles.section.custom', 'model-roles.section.presets', 'sessions.default-thinking',
    'sessions.fallback-model', 'sessions.model-compaction',
  ]);
  const counts = { page: 0, engine: 0, 'tui-only': 0, 'owned-by': 0, 'config-only': 0, hidden: 0, boundary: 0 };
  for (const placement of Object.values(OMP_SETTING_PLACEMENTS)) {
    counts[placement.type] += 1;
  }
  expect(counts.page).toBeGreaterThan(0);
  expect(counts.engine).toBeGreaterThan(0);
  expect(counts['tui-only']).toBeGreaterThan(0);
  expect(counts['owned-by']).toBeGreaterThan(0);
});

test('reads surface, owner and condition from the pinned definitions', async () => {
  const f = await fixture();
  try {
    const state = await f.native.read('workspace_1', '0');
    // The page needs the file it hides settings from, not a second renderer.
    expect(state.configPath).toBe(join(f.agentDirectory, 'config.yml'));
    const byId = new Map(state.settings.map(setting => [setting.id, setting]));
    expect(byId.get('compaction.thresholdPercent')).toMatchObject({ placement: { type: 'page', page: 'sessions', section: 'compaction' } });
    expect(byId.has('enabledModels')).toBe(false);
    expect(byId.has('tui.renderMermaid')).toBe(false);
    expect(byId.has('images.autoResize')).toBe(false);
    expect(byId.get('images.noAutoResize')).toMatchObject({
      placement: { type: 'page', page: 'chat', section: 'images' }, value: false, default: false,
    });
    expect(byId.get('task.pendingJobs')).toMatchObject({
      placement: { type: 'engine' }, value: 'handoff', enumValues: ['handoff', 'block'],
    });
    expect(byId.get('usage.refreshInterval')?.options?.map(option => option.value)).toEqual(['30s', '1m', '5m', 'off']);
    expect(byId.get('tools.artifactTailLines')).toMatchObject({ placement: { type: 'engine' } });
    expect(byId.has('cycleOrder')).toBe(false);
    // OMP's own `ui.condition` travels with the descriptor and is evaluated
    // against this worker's settings, not a process-wide singleton.
    expect(byId.get('retry.usageReservePct')).toMatchObject({
      condition: 'usageAwareFallbackEnabled', conditionActive: false,
    });
    // The pinned definition gates both plan rows on plan mode itself;
    // `planAutosaveEnabled` belongs to `plan.autosaveDir`, which the
    // no GUI owner draws.
    expect(byId.get('plan.defaultOnStartup')).toMatchObject({ condition: 'planModeEnabled', conditionActive: true });
    expect(byId.get('plan.autosave')).toMatchObject({ condition: 'planModeEnabled', conditionActive: true });
    expect(byId.get('retry.usageReservePolicy')).toMatchObject({ condition: 'usageAwareFallbackEnabled', conditionActive: false });
    // A setting without a condition never claims one.
    expect(byId.get('compaction.enabled')).not.toHaveProperty('condition');
  } finally { await f.close(); }
});

test('a condition turns true when the setting it reads is turned on', async () => {
  const f = await fixture();
  try {
    const read = await f.native.read('workspace_1', '0');
    await f.native.write('workspace_1', '1', {
      expectedRevision: read.revision,
      changes: [
        { id: 'retry.usageAwareFallback', value: true },
        { id: 'plan.enabled', value: false },
      ],
    });
    const after = await f.native.read('workspace_1', '2');
    const byId = new Map(after.settings.map(setting => [setting.id, setting]));
    expect(byId.get('retry.usageReservePct')).toMatchObject({ conditionActive: true });
    expect(byId.get('retry.usageReservePolicy')).toMatchObject({ conditionActive: true });
    // A condition reading a setting no GUI owner draws still
    // evaluates against the same handle, so plan mode being off hides its rows.
    expect(byId.get('plan.defaultOnStartup')).toMatchObject({ conditionActive: false });
    expect(byId.get('plan.autosave')).toMatchObject({ conditionActive: false });
  } finally { await f.close(); }
});

test('an unknown condition name keeps the row visible', async () => {
  const f = await fixture();
  try {
    expect(presentOmpSetting('compaction.enabled', 'someClosedSourceCondition', f.settings)).toEqual({
      placement: { type: 'page', page: 'sessions', section: 'compaction' }, condition: 'someClosedSourceCondition', conditionActive: true,
    });
  } finally { await f.close(); }
});

test('every engine placement carries OMP label and description from the pinned registry', () => {
  for (const setting of orderedSettings()) {
    if (setting.isCredential) continue;
    if (OMP_SETTING_PLACEMENTS[setting.id]?.type !== 'engine') continue;
    expect(setting.ui?.label, `${setting.id} needs an OMP label`).toBeTruthy();
    expect(setting.ui?.description, `${setting.id} needs an OMP description`).toBeTruthy();
  }
});

test('only GUI-owned settings are exposed: boundary, tui-only and unwritten page placements are not', () => {
  for (const id of ['skills.registryUrl', 'plan.autosaveDir', 'tui.renderSvg', 'stt.enabled', 'collab.relayUrl']) {
    expect(OMP_SETTING_EXPOSED_IDS.has(id), id).toBe(false);
  }
  // Terminal renderer switches, print mode, and sensitive settings have
  // no GUI consumer: they stay in config.yml and the route refuses them.
  for (const id of [
    'read.renderMarkdown', 'read.toolResultPreview', 'mcp.renderMarkdownResults',
    'async.printWake', 'extensionRenderers.assistantText',
    'tools.approvalKeys', 'input.confirmInterrupt', 'composer.predictionTimeoutMs', 'display.toolActivity',
    'display.usage.enabled', 'display.usage.items', 'display.stepSummaries', 'startup.modelScopeNotice',
  ]) {
    expect(OMP_SETTING_PLACEMENTS[id], id).toEqual({ type: 'tui-only' });
    expect(OMP_SETTING_EXPOSED_IDS.has(id), id).toBe(false);
  }
  for (const id of [
    'dev.autoqa', 'spotlight.experiment.enabled', 'providers.anthropic.dumpRefusals', 'speech.cloud',
    'providers.openaiExternalWebAccess', 'providers.webSearchProviderChoice', 'images.questionRouting',
    'lsp.projectConfig', 'lsp.localBinaries', 'lsp.workspaceDiagnostics', 'toolInterceptor.enabled',
    'gitlab.enabled', 'act.enabled', 'ssh.multiplexing', 'task.peerMessaging', 'dev.perfSampling',
    'codexResets.expirySalvage',
  ]) {
    expect(OMP_SETTING_PLACEMENTS[id], id).toEqual({ type: 'boundary' });
    expect(OMP_SETTING_EXPOSED_IDS.has(id), id).toBe(false);
  }
  // Record/Array engine settings with no generic choices cannot be edited via GUI controls and stay in config.yml
  for (const id of ['tools.approval', 'bash.patterns', 'model.toolCallLoopGuard.exemptTools']) {
    expect(OMP_SETTING_EXPOSED_IDS.has(id), id).toBe(false);
  }
  for (const id of ['compaction.thresholdPercent', 'recap.enabled', 'defaultThinkingLevel', 'modelRoles', 'modelTags', 'modelPreset', 'modelPresets', 'steeringMode', 'plan.enabled', 'goal.enabled', 'retry.fallbackChains']) {
    expect(OMP_SETTING_EXPOSED_IDS.has(id), id).toBe(true);
  }
  expect(OMP_SETTING_PLACEMENTS['modelPreset']).toEqual({ type: 'owned-by', owner: 'model-roles.section.presets' });
  expect(OMP_SETTING_PLACEMENTS['modelPresets']).toEqual({ type: 'owned-by', owner: 'model-roles.section.presets' });
});

test('a moved row is absent from state and refused on write', async () => {
  const f = await fixture();
  try {
    const state = await f.native.read('workspace_1', '0');
    const byId = new Map(state.settings.map(setting => [setting.id, setting]));
    const moved = [
      'read.renderMarkdown', 'read.toolResultPreview', 'mcp.renderMarkdownResults',
      'async.printWake', 'extensionRenderers.assistantText',
      'dev.autoqa', 'spotlight.experiment.enabled', 'secrets.enabled', 'providers.fetch',
      'git.enabled', 'completion.notify', 'error.notify', 'ask.notify',
      'exa.enabled', 'exa.searchDelayMs', 'providers.webSearchTimeoutSeconds',
      'commands.enableOpencodeProject', 'images.autoResize', 'compaction.idleMethodOrder',
      'providers.anthropic.dumpRefusals', 'speech.cloud', 'lsp.projectConfig', 'lsp.localBinaries',
      'lsp.workspaceDiagnostics', 'gitlab.enabled', 'toolInterceptor.enabled', 'task.peerMessaging',
    ];
    for (const id of moved) {
      expect(byId.has(id), id).toBe(false);
      await expect(f.native.write('workspace_1', '1', {
        expectedRevision: state.revision,
        changes: [{ id, value: true }],
      }), id).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    }
  } finally { await f.close(); }
});

test('discovery exposes only the pinned boolean controls on Commands and Skills', () => {
  const rows = [...OMP_SETTING_EXPOSED_IDS].filter(id => id.startsWith('commands.') || id.startsWith('skills.'));
  const types = new Map(orderedSettings().map(({ id, type }) => [id, type]));
  expect(rows.filter(id => id.startsWith('commands.')).sort()).toEqual([
    'commands.enableClaudeProject',
  ]);
  expect(rows.filter(id => OMP_SETTING_PLACEMENTS[id]?.type === 'page' && id.startsWith('skills.')).sort()).toEqual([
    'skills.enableAgentsProject', 'skills.enableAgentsUser', 'skills.enableClaudeProject', 'skills.enablePiProject',
    'skills.enablePiUser', 'skills.enabled',
  ]);
  for (const id of rows) expect(types.get(id)).toBe('boolean');
  for (const id of [
    'skills.customDirectories', 'skills.ignoredSkills', 'skills.manualSkills', 'skills.includeSkills',
    'commands.enableOpencodeProject',
  ]) {
    expect(OMP_SETTING_PLACEMENTS[id]).toEqual({ type: 'config-only' });
    expect(OMP_SETTING_EXPOSED_IDS.has(id)).toBe(false);
  }
  expect(OMP_SETTING_PLACEMENTS['skills.registryUrl']).toEqual({ type: 'boundary' });
});

test('OMP resets placement exposes reset tuning including automatic redemption on the OMP page', async () => {
  const f = await fixture();
  try {
    const state = await f.native.read('workspace_1', '0');
    const resets = state.settings.filter((setting) => setting.placement.type === 'page' && setting.placement.page === 'omp' && setting.placement.section === 'resets');
    expect(resets.map((setting) => setting.id).sort()).toEqual([
      'claudeResets.autoRedeem5h', 'claudeResets.autoRedeemFable', 'claudeResets.autoRedeemWeekly',
      'claudeResets.keepCredits', 'claudeResets.minBlockedMinutes', 'claudeResets.salvageHorizonHours',
      'codexResets.autoRedeem5h', 'codexResets.autoRedeemWeekly',
      'codexResets.keepCredits', 'codexResets.minBlockedMinutes', 'codexResets.salvageHorizonHours',
    ]);
    expect(state.settings.some((setting) => setting.placement.type === 'page' && setting.placement.page === 'usage')).toBe(false);
    const saved = (await f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [
        { id: 'codexResets.keepCredits', value: 2 },
        { id: 'codexResets.autoRedeem5h', value: 'yes' },
      ],
    })).state;
    expect(saved.settings.find((setting) => setting.id === 'codexResets.keepCredits')?.value).toBe(2);
    expect(saved.settings.find((setting) => setting.id === 'codexResets.autoRedeem5h')?.value).toBe('yes');
    await expect(f.native.write('workspace_1', '2', {
      expectedRevision: saved.revision,
      changes: [{ id: 'codexResets.autoRedeem5h', value: 'sometimes' }],
    })).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
  } finally { await f.close(); }
});

test('a project reset policy is readable without allowing edits to shared config', async () => {
  const f = await fixture();
  try {
    const sharedPath = join(f.agentDirectory, 'config.yml');
    const sharedConfig = 'codexResets:\n  keepCredits: 3\n';
    await writeFile(sharedPath, sharedConfig);
    await mkdir(join(f.cwd, '.omp'));
    await writeFile(join(f.cwd, '.omp', 'config.yml'), 'codexResets:\n  keepCredits: 7\n');
    const state = await f.native.read('workspace_1', '0');
    expect(state.settings.find(({ id }) => id === 'codexResets.keepCredits')).toMatchObject({
      value: 7,
      conditionActive: false,
    });
    await expect(f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{ id: 'codexResets.keepCredits', value: 2 }],
    })).rejects.toMatchObject({ code: 'CATALOG_CONFLICT' });
    expect(readFileSync(sharedPath, 'utf8')).toBe(sharedConfig);
  } finally { await f.close(); }
});

test('shared retry fallback chains round-trip in order and reject stale edits', async () => {
  const f = await fixture();
  try {
    const id = 'retry.fallbackChains';
    const before = await f.native.read('workspace_1', '0');
    const original = before.settings.find((setting) => setting.id === id);
    expect(original?.conditionActive).toBe(true);
    await expect(f.native.write('workspace_1', '1', {
      expectedRevision: before.revision,
      changes: [{ id, value: { default: ['@smol'] }, expectedValue: original?.value }],
    })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    const value = { default: ['another-provider/*', 'openai/o3-mini:high'], 'openai/*': [], judge: ['@smol'] };
    await f.native.write('workspace_1', '1', {
      expectedRevision: before.revision,
      changes: [{ id, value, expectedValue: original?.value }],
    });
    const after = await f.native.read('workspace_1', '2');
    expect(after.settings.find((setting) => setting.id === id)?.value).toEqual(value);
    await expect(f.native.write('workspace_1', '3', {
      expectedRevision: after.revision,
      changes: [{ id, value: {}, expectedValue: original?.value }],
    })).rejects.toMatchObject({ code: 'CATALOG_CONFLICT' });
  } finally { await f.close(); }
});

test('retry fallback edits reject stale native rule order and preserve the reordered keys', async () => {
  const f = await fixture();
  try {
    const id = 'retry.fallbackChains';
    const path = join(f.agentDirectory, 'config.yml');
    await writeFile(path, 'retry:\n  fallbackChains:\n    p/model: [p/first]\n    p/model:high: [p/next]\n');
    const before = await f.native.read('workspace_1', '0');
    const original = before.settings.find((setting) => setting.id === id)?.value;
    const reordered = 'retry:\n  fallbackChains:\n    p/model:high: [p/next]\n    p/model: [p/first]\n';
    await writeFile(path, reordered);
    const value = { 'p/model': ['p/replacement'], 'p/model:high': ['p/next'] };
    await expect(f.native.write('workspace_1', '1', {
      expectedRevision: before.revision, changes: [{ id, value, expectedValue: original }],
    })).rejects.toMatchObject({ code: 'CATALOG_CONFLICT' });
    expect(readFileSync(path, 'utf8')).toBe(reordered);
    const refreshed = await f.native.read('workspace_1', '0');
    const updated = (await f.native.write('workspace_1', '1', {
      expectedRevision: refreshed.revision, changes: [{ id, value, expectedValue: refreshed.settings.find((setting) => setting.id === id)?.value }],
    })).state;
    expect(Object.entries(updated.settings.find((setting) => setting.id === id)?.value ?? {})).toEqual([
      ['p/model:high', ['p/next']], ['p/model', ['p/replacement']],
    ]);
  } finally { await f.close(); }
});

test('Web Search is the only settings writer for the web retry chain', async () => {
  const f = await fixture();
  try {
    const id = 'retry.fallbackChains';
    await writeFile(join(f.agentDirectory, 'config.yml'), 'retry:\n  fallbackChains:\n    web: [web/exa]\n    default: [p/first]\n');
    const before = await f.native.read('workspace_1', '0');
    const expectedValue = before.settings.find((setting) => setting.id === id)?.value;
    for (const value of [{ web: ['web/tavily'], default: ['p/first'] }, { default: ['p/first'] }, null]) {
      await expect(f.native.write('workspace_1', '1', {
        expectedRevision: before.revision, changes: [{ id, value, expectedValue }],
      })).rejects.toMatchObject({ code: 'CATALOG_CONFLICT' });
    }
    const value = { web: ['web/exa'], default: ['p/next'] };
    const after = (await f.native.write('workspace_1', '1', {
      expectedRevision: before.revision, changes: [{ id, value, expectedValue }],
    })).state;
    expect(after.settings.find((setting) => setting.id === id)?.value).toEqual(value);
  } finally { await f.close(); }
});

test.each([
  'retry:\n  fallbackChains:\n    plan: [project/model:high]\n',
  'retry:\n  fallbackChains: null\n',
])('project fallback chains or resets cannot replace the shared record', async (projectConfig) => {
  const f = await fixture();
  try {
    const sharedPath = join(f.agentDirectory, 'config.yml');
    const sharedConfig = 'retry:\n  fallbackChains:\n    default: [shared/model]\n';
    await writeFile(sharedPath, sharedConfig);
    await mkdir(join(f.cwd, '.omp'));
    await writeFile(join(f.cwd, '.omp', 'config.yml'), projectConfig);
    const state = await f.native.read('workspace_1', '0');
    expect(state.settings.find(({ id }) => id === 'retry.fallbackChains')).toMatchObject({ conditionActive: false });
    await expect(f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{ id: 'retry.fallbackChains', value: { default: ['replacement/model'] } }],
    })).rejects.toMatchObject({ code: 'CATALOG_CONFLICT' });
    expect(readFileSync(sharedPath, 'utf8')).toBe(sharedConfig);
  } finally { await f.close(); }
});

test('project discovery overrides cannot change shared settings', async () => {
  const f = await fixture();
  try {
    const config = 'commands:\n  enableClaudeProject: false\nskills:\n  enabled: false\n';
    const sharedPath = join(f.agentDirectory, 'config.yml');
    const projectPath = join(f.cwd, '.omp', 'config.yml');
    await writeFile(sharedPath, config);
    await mkdir(join(f.cwd, '.omp'));
    await writeFile(projectPath, config);
    const state = await f.native.read('workspace_1', '0');
    for (const id of ['commands.enableClaudeProject', 'skills.enabled']) {
      await expect(f.native.write('workspace_1', '1', {
        expectedRevision: state.revision, changes: [{ id, value: true }],
      })).rejects.toMatchObject({ code: 'CATALOG_CONFLICT' });
      expect(state.settings.find(setting => setting.id === id)).toMatchObject({ value: false, conditionActive: false });
    }
    expect(readFileSync(sharedPath, 'utf8')).toBe(config);
    expect(readFileSync(projectPath, 'utf8')).toBe(config);
  } finally { await f.close(); }
});

test('model role and tag records persist key removal across a reload', async () => {
  const f = await fixture();
  try {
    const path = join(f.agentDirectory, 'config.yml');
    await writeFile(path, 'modelRoles:\n  reviewer: provider/model\n  helper: provider/other\nmodelTags:\n  reviewer:\n    name: Reviewer\n  helper:\n    name: Helper\n');
    const state = await f.native.read('workspace_1', '0');
    const roles = state.settings.find((setting) => setting.id === 'modelRoles');
    const tags = state.settings.find((setting) => setting.id === 'modelTags');
    await f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [
        { id: 'modelRoles', value: { reviewer: 'provider/model' }, expectedValue: roles?.value },
        { id: 'modelTags', value: { reviewer: { name: 'Reviewer' } }, expectedValue: tags?.value },
      ],
    });
    const after = await f.native.read('workspace_1', '2');
    expect(after.settings.find((setting) => setting.id === 'modelRoles')?.value).toEqual({ reviewer: 'provider/model' });
    expect(after.settings.find((setting) => setting.id === 'modelTags')?.value).toEqual({ reviewer: { name: 'Reviewer' } });
    expect(readFileSync(path, 'utf8')).not.toContain('helper');
  } finally { await f.close(); }
});

test('project model tags cannot replace the shared record', async () => {
  const f = await fixture();
  try {
    const sharedPath = join(f.agentDirectory, 'config.yml');
    const sharedConfig = 'modelTags:\n  reviewer:\n    name: Shared reviewer\n';
    await writeFile(sharedPath, sharedConfig);
    await mkdir(join(f.cwd, '.omp'));
    await writeFile(join(f.cwd, '.omp', 'config.yml'), 'modelTags:\n  reviewer:\n    name: Project reviewer\n');
    const state = await f.native.read('workspace_1', '0');
    const tags = state.settings.find((setting) => setting.id === 'modelTags');
    expect(tags?.value).toEqual({ reviewer: { name: 'Project reviewer' } });
    await expect(f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{ id: 'modelTags', value: { reviewer: { name: 'Changed' } }, expectedValue: tags?.value }],
    })).rejects.toMatchObject({ code: 'CATALOG_CONFLICT' });
    expect(readFileSync(sharedPath, 'utf8')).toBe(sharedConfig);
    // A write that keeps the project entry intact may proceed: the shared
    // layer is written and the project shadow stays untouched.
    const saved = (await f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{ id: 'modelTags', value: { reviewer: { name: 'Project reviewer' }, helper: { name: 'Helper' } }, expectedValue: tags?.value }],
    })).state;
    expect(saved.settings.find((setting) => setting.id === 'modelTags')?.value).toEqual({
      reviewer: { name: 'Project reviewer' },
      helper: { name: 'Helper' },
    });
  } finally { await f.close(); }
});

test('model presets round-trip through the CAS write path and persist key removal', async () => {
  const f = await fixture();
  try {
    const path = join(f.agentDirectory, 'config.yml');
    await writeFile(path, 'modelPreset: thorough\nmodelPresets:\n  fast:\n    modelRoles:\n      default: provider/fast-model\n      smol: provider/smol-model\n    defaultThinkingLevel: low\n  thorough:\n    modelRoles:\n      default: provider/big-model\n');
    const state = await f.native.read('workspace_1', '0');
    const presets = state.settings.find((setting) => setting.id === 'modelPresets');
    expect(presets).toMatchObject({
      placement: { type: 'owned-by', owner: 'model-roles.section.presets' },
      value: {
        fast: { modelRoles: { default: 'provider/fast-model', smol: 'provider/smol-model' }, defaultThinkingLevel: 'low' },
        thorough: { modelRoles: { default: 'provider/big-model' } },
      },
    });
    // CAS: a stale expected value conflicts and writes nothing.
    await expect(f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{ id: 'modelPresets', value: {}, expectedValue: {} }],
    })).rejects.toMatchObject({ status: 409, code: 'CATALOG_CONFLICT' });
    // Edit one entry and drop the other; deletion persists across a reload.
    const written = (await f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{
        id: 'modelPresets',
        value: { fast: { modelRoles: { default: 'provider/other-model', smol: 'provider/smol-model', plan: null }, defaultThinkingLevel: 'high' } },
        expectedValue: presets?.value,
      }],
    })).state;
    expect(written.settings.find((setting) => setting.id === 'modelPresets')?.value).toEqual({
      fast: { modelRoles: { default: 'provider/other-model', smol: 'provider/smol-model', plan: null }, defaultThinkingLevel: 'high' },
    });
    const after = await f.native.read('workspace_1', '2');
    expect(after.settings.find((setting) => setting.id === 'modelPresets')?.value).toEqual({
      fast: { modelRoles: { default: 'provider/other-model', smol: 'provider/smol-model', plan: null }, defaultThinkingLevel: 'high' },
    });
    expect(after.settings.find((setting) => setting.id === 'modelPreset')?.value).toBeNull();
    expect(readFileSync(path, 'utf8')).not.toContain('thorough');
  } finally { await f.close(); }
});

test('a preset that violates the SDK shape is refused and writes nothing', async () => {
  const f = await fixture();
  try {
    const path = join(f.agentDirectory, 'config.yml');
    await writeFile(path, 'modelPresets:\n  fast:\n    modelRoles:\n      default: provider/fast-model\n');
    const state = await f.native.read('workspace_1', '0');
    const presets = state.settings.find((setting) => setting.id === 'modelPresets');
    const write = (value: JsonValue) => f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{ id: 'modelPresets', value, expectedValue: presets?.value }],
    });
    // A preset whose roles are not a mapping of non-empty selectors.
    await expect(write({ fast: { defaultThinkingLevel: 'low' } })).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    await expect(write({ fast: { modelRoles: { default: '' } } })).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    await expect(write({ fast: { modelRoles: { default: '   ' } } })).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    await expect(write({ fast: { modelRoles: 'provider/fast-model' } })).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    // A thinking level OMP would reject when applying the preset. `off` and
    // `inherit` parse as configured thinking levels but are not valid inside a
    // preset (SDK `isDefaultThinkingLevel`): only `auto` or a concrete effort.
    await expect(write({ fast: { modelRoles: { default: 'provider/fast-model' }, defaultThinkingLevel: 'ludicrous' } }))
      .rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    await expect(write({ fast: { modelRoles: { default: 'provider/fast-model' }, defaultThinkingLevel: 'off' } }))
      .rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    await expect(write({ fast: { modelRoles: { default: 'provider/fast-model' }, defaultThinkingLevel: 'inherit' } }))
      .rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    await expect(write({ fast: { modelRoles: { default: 'provider/fast-model' }, defaultThinkingLevel: 'h' } }))
      .rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    // A name `/modelpreset switch` could never address.
    await expect(write({ '1bad': { modelRoles: { default: 'provider/fast-model' } } })).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    // An extra key the SDK shape does not carry.
    await expect(write({ fast: { modelRoles: { default: 'provider/fast-model' }, extra: true } })).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    // Nothing was written through any of the refusals.
    const after = await f.native.read('workspace_1', '1');
    expect(after.settings.find((setting) => setting.id === 'modelPresets')?.value).toEqual(presets?.value);
    // A valid write still lands after the refusals: a preset without a
    // thinking level and an `auto` thinking level are both in the SDK shape.
    const saved = (await f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{
        id: 'modelPresets',
        value: {
          fast: { modelRoles: { default: 'provider/fast-model' }, defaultThinkingLevel: 'auto' },
          slow_lane: { modelRoles: { default: 'provider/big-model', slow: 'provider/slow-model' } },
        },
        expectedValue: presets?.value,
      }],
    })).state;
    expect(saved.settings.find((setting) => setting.id === 'modelPresets')?.value).toEqual({
      fast: { modelRoles: { default: 'provider/fast-model' }, defaultThinkingLevel: 'auto' },
      slow_lane: { modelRoles: { default: 'provider/big-model', slow: 'provider/slow-model' } },
    });
  } finally { await f.close(); }
});

test('a project layer cannot replace the shared preset record but shadows it whole', async () => {
  const f = await fixture();
  try {
    const sharedPath = join(f.agentDirectory, 'config.yml');
    await writeFile(sharedPath, 'modelPresets:\n  fast:\n    modelRoles:\n      default: provider/shared-fast\n');
    await mkdir(join(f.cwd, '.omp'));
    await writeFile(join(f.cwd, '.omp', 'config.yml'), 'modelPresets:\n  fast:\n    modelRoles:\n      default: provider/project-fast\n  local:\n    modelRoles:\n      default: provider/project-local\n');
    const state = await f.native.read('workspace_1', '0');
    const presets = state.settings.find((setting) => setting.id === 'modelPresets');
    // Same-name entries never merge across layers: the project `fast` wins
    // whole, and the merged record lists the project-only `local` beside it.
    expect(presets?.value).toEqual({
      fast: { modelRoles: { default: 'provider/project-fast' } },
      local: { modelRoles: { default: 'provider/project-local' } },
    });
    // Replacing a project-owned entry is refused: no session in this project
    // would read the shared write.
    await expect(f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{
        id: 'modelPresets',
        value: {
          fast: { modelRoles: { default: 'provider/changed' } },
          local: { modelRoles: { default: 'provider/project-local' } },
        },
        expectedValue: presets?.value,
      }],
    })).rejects.toMatchObject({ code: 'CATALOG_CONFLICT' });
    // A write that keeps the project entries intact may proceed: the shared
    // layer is written and the project shadow stays untouched.
    const saved = (await f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{
        id: 'modelPresets',
        value: {
          fast: { modelRoles: { default: 'provider/project-fast' } },
          local: { modelRoles: { default: 'provider/project-local' } },
          extra: { modelRoles: { default: 'provider/extra-model' }, defaultThinkingLevel: 'medium' },
        },
        expectedValue: presets?.value,
      }],
    })).state;
    expect(saved.settings.find((setting) => setting.id === 'modelPresets')?.value).toEqual({
      fast: { modelRoles: { default: 'provider/project-fast' } },
      local: { modelRoles: { default: 'provider/project-local' } },
      extra: { modelRoles: { default: 'provider/extra-model' }, defaultThinkingLevel: 'medium' },
    });
    const sharedOnDisk = readFileSync(sharedPath, 'utf8');
    expect(sharedOnDisk).toContain('extra');
    expect(sharedOnDisk).not.toContain('project-local');
    expect(sharedOnDisk).toContain('provider/shared-fast');
    expect(sharedOnDisk).not.toContain('provider/project-fast');
  } finally { await f.close(); }
});

test('an unchanged hand-edited invalid preset does not block adding, editing, or deleting other presets', async () => {
  const f = await fixture();
  try {
    const path = join(f.agentDirectory, 'config.yml');
    await writeFile(
      path,
      'modelPresets:\n  broken:\n    modelRoles:\n      default: provider/old\n    defaultThinkingLevel: off\n  1bad:\n    notRoles: true\n  fast:\n    modelRoles:\n      default: provider/fast-model\n',
    );
    let state = await f.native.read('workspace_1', '0');
    let presets = state.settings.find((setting) => setting.id === 'modelPresets');
    const brokenEntry = { modelRoles: { default: 'provider/old' }, defaultThinkingLevel: 'off' };
    const badNameEntry = { notRoles: true };

    // Adding a valid preset and editing another valid preset succeed while invalid entries stay untouched.
    state = (await f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{
        id: 'modelPresets',
        value: {
          broken: brokenEntry,
          '1bad': badNameEntry,
          fast: { modelRoles: { default: 'provider/fast-v2' }, defaultThinkingLevel: 'low' },
          slow: { modelRoles: { default: 'provider/slow-model' } },
        },
        expectedValue: presets?.value,
      }],
    })).state;
    presets = state.settings.find((setting) => setting.id === 'modelPresets');
    expect(presets?.value).toEqual({
      broken: brokenEntry,
      '1bad': badNameEntry,
      fast: { modelRoles: { default: 'provider/fast-v2' }, defaultThinkingLevel: 'low' },
      slow: { modelRoles: { default: 'provider/slow-model' } },
    });

    // New or changed invalid entries are still rejected with 400 INVALID_REQUEST.
    await expect(f.native.write('workspace_1', '2', {
      expectedRevision: state.revision,
      changes: [{
        id: 'modelPresets',
        value: {
          broken: { modelRoles: { default: 'provider/old' }, defaultThinkingLevel: 'inherit' },
          '1bad': badNameEntry,
          fast: { modelRoles: { default: 'provider/fast-v2' }, defaultThinkingLevel: 'low' },
          slow: { modelRoles: { default: 'provider/slow-model' } },
        },
        expectedValue: presets?.value,
      }],
    })).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });

    await expect(f.native.write('workspace_1', '2', {
      expectedRevision: state.revision,
      changes: [{
        id: 'modelPresets',
        value: {
          broken: brokenEntry,
          '1bad': badNameEntry,
          fast: { modelRoles: { default: 'provider/fast-v2' }, defaultThinkingLevel: 'low' },
          slow: { modelRoles: { default: 'provider/slow-model' } },
          newInvalid: { modelRoles: { default: '' } },
        },
        expectedValue: presets?.value,
      }],
    })).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });

    // Deleting invalid entries works and persists.
    const deleted = (await f.native.write('workspace_1', '2', {
      expectedRevision: state.revision,
      changes: [{
        id: 'modelPresets',
        value: {
          fast: { modelRoles: { default: 'provider/fast-v2' }, defaultThinkingLevel: 'low' },
          slow: { modelRoles: { default: 'provider/slow-model' } },
        },
        expectedValue: presets?.value,
      }],
    })).state;
    expect(deleted.settings.find((setting) => setting.id === 'modelPresets')?.value).toEqual({
      fast: { modelRoles: { default: 'provider/fast-v2' }, defaultThinkingLevel: 'low' },
      slow: { modelRoles: { default: 'provider/slow-model' } },
    });
    const disk = readFileSync(path, 'utf8');
    expect(disk).not.toContain('broken');
    expect(disk).not.toContain('1bad');
  } finally { await f.close(); }
});

test('a non-object project preset entry still shadows that key against shared writes', async () => {
  const f = await fixture();
  try {
    const sharedPath = join(f.agentDirectory, 'config.yml');
    await writeFile(sharedPath, 'modelPresets:\n  fast:\n    modelRoles:\n      default: provider/shared-fast\n');
    await mkdir(join(f.cwd, '.omp'));
    await writeFile(join(f.cwd, '.omp', 'config.yml'), 'modelPresets:\n  local: invalid-scalar\n');
    const state = await f.native.read('workspace_1', '0');
    const presets = state.settings.find((setting) => setting.id === 'modelPresets');
    expect(presets?.value).toEqual({
      fast: { modelRoles: { default: 'provider/shared-fast' } },
      local: 'invalid-scalar',
    });

    // Trying to overwrite the project-shadowed scalar key must fail with CATALOG_CONFLICT, not INVALID_REQUEST.
    await expect(f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{
        id: 'modelPresets',
        value: {
          fast: { modelRoles: { default: 'provider/shared-fast' } },
          local: { modelRoles: { default: 'provider/hijack' } },
        },
        expectedValue: presets?.value,
      }],
    })).rejects.toMatchObject({ status: 409, code: 'CATALOG_CONFLICT' });

    // Saving other shared presets keeps the scalar project shadow untouched and out of shared config.
    const saved = (await f.native.write('workspace_1', '1', {
      expectedRevision: state.revision,
      changes: [{
        id: 'modelPresets',
        value: {
          fast: { modelRoles: { default: 'provider/shared-fast' } },
          local: 'invalid-scalar',
          extra: { modelRoles: { default: 'provider/extra' } },
        },
        expectedValue: presets?.value,
      }],
    })).state;
    expect(saved.settings.find((setting) => setting.id === 'modelPresets')?.value).toEqual({
      fast: { modelRoles: { default: 'provider/shared-fast' } },
      local: 'invalid-scalar',
      extra: { modelRoles: { default: 'provider/extra' } },
    });
    expect(readFileSync(sharedPath, 'utf8')).not.toContain('local');
  } finally { await f.close(); }
});

test('General power uses the native OMP sleep-prevention setting', async () => {
  const f = await fixture();
  try {
    const before = await f.native.read('workspace_1', '0');
    const power = before.settings.find(({ id }) => id === 'power.sleepPrevention');
    expect(power).toMatchObject({
      placement: { type: 'page', page: 'general', section: 'power' },
      value: 'idle',
    });
    const write = f.native.write('workspace_1', '1', {
      expectedRevision: before.revision,
      changes: [{ id: 'power.sleepPrevention', value: 'off' }],
    });
    const missingLinuxBus = process.platform === 'linux' && !process.env.DBUS_SYSTEM_BUS_ADDRESS
      && !statSync('/var/run/dbus/system_bus_socket', { throwIfNoEntry: false })?.isSocket();
    if (missingLinuxBus) {
      expect(power).toMatchObject({ condition: contract.OMP_POWER_CONDITIONS.backendAvailable, conditionActive: false });
      await expect(write).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
      expect((await f.native.read('workspace_1', '0')).settings.find(({ id }) => id === 'power.sleepPrevention')?.value).toBe('idle');
      return;
    }
    expect(power?.conditionActive).toBeUndefined();
    await write;
    const after = await f.native.read('workspace_1', '1');
    expect(after.settings.find(({ id }) => id === 'power.sleepPrevention')?.value).toBe('off');
  } finally { await f.close(); }
});

test('a project power override is readable but cannot change the global config', async () => {
  const f = await fixture();
  try {
    const globalPath = join(f.agentDirectory, 'config.yml');
    const globalConfig = 'power:\n  sleepPrevention: idle\n';
    await writeFile(globalPath, globalConfig);
    await mkdir(join(f.cwd, '.omp'));
    await writeFile(join(f.cwd, '.omp', 'config.yml'), 'power:\n  sleepPrevention: display\n');
    const before = await f.native.read('workspace_1', '0');
    expect(before.settings.find(({ id }) => id === 'power.sleepPrevention')).toMatchObject({
      value: 'display',
      condition: contract.OMP_POWER_CONDITIONS.usesSharedConfig,
      conditionActive: false,
    });
    await expect(f.native.write('workspace_1', '1', {
      expectedRevision: before.revision,
      changes: [{ id: 'power.sleepPrevention', value: 'off' }],
    })).rejects.toMatchObject({ code: 'CATALOG_CONFLICT' });
    expect(readFileSync(globalPath, 'utf8')).toBe(globalConfig);
  } finally { await f.close(); }
});

test('model compaction rules persist their native formats and reject invalid edits atomically', async () => {
  const f = await fixture();
  try {
    const rules = { 'example/*': '80%', 'example/reasoning': 'f90000', 'other/model': 80000 };
    const state = (await f.native.write('workspace_1', '1', {
      expectedRevision: '0',
      changes: [{ id: 'compaction.modelThresholds', value: rules }, { id: 'compaction.modelThresholdsEnabled', value: false }],
    })).state;
    expect(state.settings.find(({ id }) => id === 'compaction.modelThresholds')).toMatchObject({
      placement: { type: 'owned-by', owner: 'sessions.model-compaction' },
      value: rules,
    });
    expect(state.settings.find(({ id }) => id === 'compaction.modelThresholdsEnabled')?.value).toBe(false);
    await expect(f.native.write('workspace_1', '2', {
      expectedRevision: '1',
      changes: [{ id: 'compaction.modelThresholdsEnabled', value: true }, { id: 'compaction.modelThresholds', value: { 'example/*': '101%' } }],
    })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    const after = await f.native.read('workspace_1', '1');
    expect(after.settings.find(({ id }) => id === 'compaction.modelThresholds')?.value).toEqual(rules);
    expect(after.settings.find(({ id }) => id === 'compaction.modelThresholdsEnabled')?.value).toBe(false);
  } finally { await f.close(); }
});

test('a stale model compaction edit cannot overwrite newer settings on disk', async () => {
  const f = await fixture();
  try {
    const globalPath = join(f.agentDirectory, 'config.yml');
    const initialRules = { 'example/*': 90000 };
    await writeFile(globalPath, 'compaction:\n  modelThresholds:\n    example/*: 90000\n');
    const before = await f.native.read('workspace_1', '0');
    expect(before.settings.find(({ id }) => id === 'compaction.modelThresholds')?.value).toEqual(initialRules);
    const updatedConfig = 'compaction:\n  modelThresholds:\n    example/*: 90000\n    other/model: "80%"\n';
    await writeFile(globalPath, updatedConfig);
    await expect(f.native.write('workspace_1', '1', {
      expectedRevision: before.revision,
      changes: [{
        id: 'compaction.modelThresholds',
        value: { 'example/*': 85000 },
        expectedValue: initialRules,
      }],
    })).rejects.toMatchObject({ code: 'CATALOG_CONFLICT' });
    expect(readFileSync(globalPath, 'utf8')).toBe(updatedConfig);
  } finally { await f.close(); }
});

test('project model compaction rules are readable without writing them to shared config', async () => {
  const f = await fixture();
  try {
    const globalPath = join(f.agentDirectory, 'config.yml');
    const globalConfig = 'compaction:\n  modelThresholds:\n    example/*: 90000\n';
    await writeFile(globalPath, globalConfig);
    await mkdir(join(f.cwd, '.omp'));
    await writeFile(join(f.cwd, '.omp', 'config.yml'), 'compaction:\n  modelThresholds:\n    other/model: "80%"\n');
    const before = await f.native.read('workspace_1', '0');
    expect(before.settings.find(({ id }) => id === 'compaction.modelThresholds')).toMatchObject({
      value: { 'other/model': '80%' },
      conditionActive: false,
    });
    await expect(f.native.write('workspace_1', '1', {
      expectedRevision: '0',
      changes: [{ id: 'compaction.modelThresholds', value: {} }],
    })).rejects.toMatchObject({ code: 'CATALOG_CONFLICT' });
    expect(readFileSync(globalPath, 'utf8')).toBe(globalConfig);
  } finally { await f.close(); }
});

test('project resets cannot expose hidden shared model compaction rules to replacement', async () => {
  const f = await fixture();
  try {
    const globalPath = join(f.agentDirectory, 'config.yml');
    const globalConfig = 'compaction:\n  modelThresholds:\n    example/*: 90000\n  modelThresholdsEnabled: false\n';
    await writeFile(globalPath, globalConfig);
    await mkdir(join(f.cwd, '.omp'));
    await writeFile(join(f.cwd, '.omp', 'config.yml'), 'compaction:\n  modelThresholds: null\n  modelThresholdsEnabled: null\n');
    const before = await f.native.read('workspace_1', '0');
    for (const setting of before.settings.filter(({ id }) => id.startsWith('compaction.modelThresholds'))) {
      expect(setting.conditionActive).toBe(false);
      await expect(f.native.write('workspace_1', '1', {
        expectedRevision: before.revision,
        changes: [{ id: setting.id, value: setting.default, expectedValue: setting.value }],
      })).rejects.toMatchObject({ code: 'CATALOG_CONFLICT' });
    }
    expect(readFileSync(globalPath, 'utf8')).toBe(globalConfig);
  } finally { await f.close(); }
});

test('the auto thinking ceiling reports its condition against defaultThinkingLevel', async () => {
  const f = await fixture();
  try {
    // OMP's `autoThinkingActive` is `defaultThinkingLevel === "auto"`, so the
    // ceiling row only applies to the auto preset. The pinned default is
    // `high`, where the row has no effect and the page hides it.
    const read = await f.native.read('workspace_1', '0');
    const before = new Map(read.settings.map(setting => [setting.id, setting]));
    expect(before.get('providers.autoThinkingMaxEffort')).toMatchObject({
      condition: 'autoThinkingActive', conditionActive: false,
    });

    await f.native.write('workspace_1', '1', {
      expectedRevision: read.revision,
      changes: [{ id: 'defaultThinkingLevel', value: 'auto' }],
    });
    const after = new Map((await f.native.read('workspace_1', '2')).settings.map(setting => [setting.id, setting]));
    expect(after.get('providers.autoThinkingMaxEffort')).toMatchObject({ conditionActive: true });
  } finally { await f.close(); }
});

test('provider, agent, voice and OMP controls write through to native settings', async () => {
  const f = await fixture();
  try {
    const read = await f.native.read('workspace_1', '0');
    const byId = new Map(read.settings.map((setting) => [setting.id, setting]));

    const expectedPlacements = {
      'tier.openai': { type: 'page', page: 'providers', section: 'service-tier' },
      'tier.anthropic': { type: 'page', page: 'providers', section: 'service-tier' },
      'tier.google': { type: 'page', page: 'providers', section: 'service-tier' },
      'providers.fireworksTier': { type: 'page', page: 'providers', section: 'service-tier' },
      'providers.kimiApiFormat': { type: 'page', page: 'providers', section: 'protocol' },
      'providers.openaiWebsockets': { type: 'page', page: 'providers', section: 'protocol' },
      'providers.openaiResponsesWebsockets': { type: 'page', page: 'providers', section: 'protocol' },
      'providers.openaiLiveSteering': { type: 'page', page: 'providers', section: 'protocol' },
      'providers.openrouterVariant': { type: 'page', page: 'providers', section: 'protocol' },
      'tier.subagent': { type: 'page', page: 'agents', section: 'subagents' },
      'tier.advisor': { type: 'page', page: 'agents', section: 'advisor' },
      'tts.localVoice': { type: 'page', page: 'voice', section: 'agent-speech' },
      'tts.localSpeed': { type: 'page', page: 'voice', section: 'agent-speech' },
    } as const;

    for (const [id, placement] of Object.entries(expectedPlacements)) {
      expect(OMP_SETTING_EXPOSED_IDS.has(id), id).toBe(true);
      expect(byId.get(id)?.placement, id).toEqual(placement);
    }

    const changes = [
      { id: 'tier.openai', value: 'priority' },
      { id: 'tier.anthropic', value: 'priority' },
      { id: 'tier.google', value: 'flex' },
      { id: 'providers.fireworksTier', value: 'priority' },
      { id: 'providers.kimiApiFormat', value: 'anthropic' },
      { id: 'providers.openaiWebsockets', value: 'on' },
      { id: 'providers.openaiResponsesWebsockets', value: true },
      { id: 'providers.openaiLiveSteering', value: true },
      { id: 'providers.openrouterVariant', value: 'nitro' },
      { id: 'tier.subagent', value: 'priority' },
      { id: 'tier.advisor', value: 'flex' },
      { id: 'tts.localVoice', value: 'maeve' },
      { id: 'tts.localSpeed', value: 1.2 },
      { id: 'images.noAutoResize', value: true },
      { id: 'git.childRepoDiscovery', value: false },
      { id: 'thinkingProgressUpdates', value: true },
      { id: 'tier.devin', value: 'priority' },
      { id: 'providers.anthropic.cacheKeepalive', value: false },
      { id: 'usage.refreshInterval', value: 'off' },
      { id: 'exa.searchMode', value: 'full' },
      { id: 'compaction.handoffTimeoutSeconds', value: 300 },
      { id: 'compaction.spotlightTargetTokens', value: 32000 },
      { id: 'find.timeoutMs', value: 60000 },
      { id: 'task.pendingJobs', value: 'block' },
      { id: 'task.maxIdleAgents', value: 4 },
      { id: 'prewalk.escalateTimeoutMs', value: 2000 },
    ];
    await f.native.write('workspace_1', '1', {
      expectedRevision: read.revision,
      changes,
    });

    const after = await f.native.read('workspace_1', '2');
    const afterById = new Map(after.settings.map((setting) => [setting.id, setting]));
    for (const change of changes) {
      expect(afterById.get(change.id)?.value, change.id).toBe(change.value);
    }

    await expect(f.native.write('workspace_1', '3', {
      expectedRevision: after.revision,
      changes: [{ id: 'providers.kimiApiFormat', value: 'invalid-protocol' }],
    })).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
  } finally { await f.close(); }
});
test('tools.approvalMode is exposed on Sessions permissions with OMP mode options and writes through', async () => {
  const f = await fixture();
  try {
    const read = await f.native.read('workspace_1', '0');
    const row = read.settings.find((setting) => setting.id === 'tools.approvalMode');
    // The mode decides which tool tiers prompt. An unconfigured row shows the
    // fork's effective default `write` — the mode sessions actually run with —
    // not OMP's schema default `yolo`; nothing is persisted until the user picks.
    expect(row).toMatchObject({
      type: 'enum',
      placement: { type: 'page', page: 'sessions', section: 'permissions' },
      value: 'write',
      default: 'write',
      configured: false,
      enumValues: ['always-ask', 'always-ask-cached', 'write', 'yolo'],
      label: 'Tool Approval',
    });
    expect(row?.options?.map((option) => option.value)).toEqual(['always-ask', 'always-ask-cached', 'write', 'yolo']);
    for (const option of row?.options ?? []) {
      expect(option.label.length, option.value).toBeGreaterThan(0);
      expect(option.description?.length, option.value).toBeGreaterThan(0);
    }

    const written = (await f.native.write('workspace_1', '1', {
      expectedRevision: read.revision,
      changes: [{ id: 'tools.approvalMode', value: 'always-ask-cached' }],
    })).state;
    expect(written.settings.find((setting) => setting.id === 'tools.approvalMode')).toMatchObject({
      value: 'always-ask-cached', configured: true,
    });
    expect(YAML.parse(readFileSync(join(f.agentDirectory, 'config.yml'), 'utf8'))).toMatchObject({
      tools: { approvalMode: 'always-ask-cached' },
    });

    await expect(f.native.write('workspace_1', '2', {
      expectedRevision: written.revision,
      changes: [{ id: 'tools.approvalMode', value: 'sometimes' }],
    })).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
  } finally { await f.close(); }
});

test('a persisted tools.approvalMode wins over the fork default, and unset returns to write', async () => {
  const f = await fixture();
  try {
    // A user who explicitly persisted the schema default sees it as their
    // choice, not the fork default: `configured` distinguishes the two.
    await writeFile(join(f.agentDirectory, 'config.yml'), 'tools:\n  approvalMode: yolo\n');
    const read = await f.native.read('workspace_1', '0');
    expect(read.settings.find((setting) => setting.id === 'tools.approvalMode')).toMatchObject({
      value: 'yolo', default: 'write', configured: true,
    });

    // Unsetting the persisted value removes the key from config.yml: the row
    // returns to the fork default through the soft pin — runtime provenance,
    // `configured` false — and the file carries nothing, so the next session
    // reads the same unconfigured state instead of a persisted literal.
    const unset = (await f.native.write('workspace_1', '1', {
      expectedRevision: read.revision,
      changes: [{ id: 'tools.approvalMode', value: null }],
    })).state;
    expect(unset.settings.find((setting) => setting.id === 'tools.approvalMode')).toMatchObject({
      value: 'write', configured: false,
    });
    const persisted = readFileSync(join(f.agentDirectory, 'config.yml'), 'utf8');
    expect(YAML.parse(persisted)).not.toMatchObject({ tools: { approvalMode: expect.anything() } });
    expect(persisted).not.toContain('approvalMode');
  } finally { await f.close(); }
});

test('a legacy persisted literal write still reads as the unconfigured fork default', async () => {
  const f = await fixture();
  try {
    // Files written before the unset fix carry the literal fork default the
    // old write path persisted. The row must still report the unconfigured
    // fork default — never a user choice — so the deep-equal discrimination in
    // `userConfiguredSetting` keeps legacy files correct.
    await writeFile(join(f.agentDirectory, 'config.yml'), 'tools:\n  approvalMode: write\n');
    const read = await f.native.read('workspace_1', '0');
    expect(read.settings.find((setting) => setting.id === 'tools.approvalMode')).toMatchObject({
      value: 'write', default: 'write', configured: false,
    });
  } finally { await f.close(); }
});


test('tier.advisor conditionActive follows advisor.enabled', async () => {
  const f = await fixture();
  try {
    const before = await f.native.read('workspace_1', '0');
    expect(before.settings.find((setting) => setting.id === 'tier.advisor')).toMatchObject({
      condition: 'advisorEnabled',
      conditionActive: false,
    });

    await f.native.write('workspace_1', '1', {
      expectedRevision: before.revision,
      changes: [{ id: 'advisor.enabled', value: true }],
    });
    const after = await f.native.read('workspace_1', '2');
    expect(after.settings.find((setting) => setting.id === 'tier.advisor')).toMatchObject({
      condition: 'advisorEnabled',
      conditionActive: true,
    });
  } finally { await f.close(); }
});

test('muse-code, daybreak, stt, and speech settings stay unexposed and are refused on write', async () => {
  const f = await fixture();
  try {
    expect(OMP_SETTING_PLACEMENTS['providers.muse-code.storeResponses']).toEqual({ type: 'boundary' });
    expect(OMP_SETTING_PLACEMENTS['providers.openai-codex.daybreak']).toEqual({ type: 'boundary' });

    const state = await f.native.read('workspace_1', '0');
    const byId = new Map(state.settings.map((setting) => [setting.id, setting]));
    const refused: ReadonlyArray<readonly [id: string, value: string | number | boolean]> = [
      ['providers.muse-code.storeResponses', true],
      ['providers.openai-codex.daybreak', false],
      ['stt.enabled', true],
      ['stt.submitTrigger', 'release'],
      ['speech.enabled', true],
      ['speech.mode', 'yield'],
      ['speech.enhanced', true],
      ['speech.voice', 'maeve'],
      ['speech.speed', 1.1],
      ['live.voice', 'ember'],
    ];

    for (const [id, value] of refused) {
      expect(OMP_SETTING_EXPOSED_IDS.has(id), id).toBe(false);
      expect(byId.has(id), id).toBe(false);
      await expect(f.native.write('workspace_1', '1', {
        expectedRevision: state.revision,
        changes: [{ id, value }],
      }), id).rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    }
  } finally { await f.close(); }
});

test('every exposed page row is drawn by the section a GUI owner renders', () => {
  // A placement on a page section nobody draws makes the row writable but
  // invisible: the "hollow setting" this effort exists to remove. The section
  // names are read from the components that render them, so a deleted section
  // fails here instead of being excused by this test's own list.
  const placed = new Map<string, Set<string>>();
  for (const id of OMP_SETTING_EXPOSED_IDS) {
    const placement = OMP_SETTING_PLACEMENTS[id];
    if (placement?.type !== 'page') continue;
    const sections = placed.get(placement.page) ?? new Set<string>();
    sections.add(placement.section);
    placed.set(placement.page, sections);
  }

  // Fail closed. A page with exposed rows whose owner this test cannot read is
  // an unchecked page, not a clean one: that is how the Sessions page slipped
  // through while 57 of its rows went unverified.
  const unread: string[] = [];
  const unwritten: string[] = [];
  for (const [page, sections] of placed) {
    const rendered = renderedSections(page);
    if (rendered === undefined) {
      unread.push(page);
      continue;
    }
    for (const section of sections) {
      if (!rendered.has(section)) unwritten.push(`${page}:${section}`);
    }
  }
  expect(unread).toEqual([]);
  expect(unwritten).toEqual([]);
});

test('the placement table contains only live IDs and never silently drops a page row', () => {
  const registered = new Set(orderedSettings().map((setting) => setting.id));
  registered.add('suggestion.generator');
  const placements = Object.entries(OMP_SETTING_PLACEMENTS);
  expect(placements.filter(([id]) => !registered.has(id)).map(([id]) => id)).toEqual([]);
  expect(placements
    .filter(([id, placement]) => placement.type === 'page' && !OMP_SETTING_EXPOSED_IDS.has(id))
    .map(([id]) => id)).toEqual([]);
});

test('a value no generic row can draw is owned by the control that writes it, or config-only', () => {
  // A per-model record or a bare array has no option list, so an OmpRowControl
  // would draw an empty chip group. Those values either name the control that
  // writes them or stay in config.yml; none sits on a page as a hollow row.
  expect(OMP_SETTING_PLACEMENTS['retry.fallbackChains']).toEqual({ type: 'owned-by', owner: 'sessions.fallback-model' });
  expect(OMP_SETTING_EXPOSED_IDS.has('retry.fallbackChains')).toBe(true);
  for (const id of ['tools.approval', 'tools.restrictedFolders', 'compaction.methodOrder', 'compaction.idleMethodOrder', 'ttsr.disabledRules', 'bash.patterns', 'model.toolCallLoopGuard.exemptTools', 'task.perCallModelAllow', 'goal.continuationModes', 'tools.commandInline']) {
    expect(OMP_SETTING_PLACEMENTS[id], id).toEqual({ type: 'config-only' });
    expect(OMP_SETTING_EXPOSED_IDS.has(id), id).toBe(false);
  }
});

/**
 * The locale dictionaries in `omp-settings.i18n.ts`, read as text because the UI
 * package is not an import target for the worker: the file is the source the
 * page renders from, so a key missing there is missing in the app.
 */
function readDictionaries(): Map<string, Map<string, string>> {
  const source = readFileSync(
    String(new URL('../../../ui/src/lib/i18n/messages/omp-settings.i18n.ts', import.meta.url).pathname),
    'utf8',
  );
  const dictionaries = new Map<string, Map<string, string>>();
  for (const block of source.matchAll(/^ {2}'([^']+)': \{\n([\s\S]*?)^ {2}\},?$/gm)) {
    const entries = new Map<string, string>();
    for (const line of block[2].matchAll(/^ {4}'([^']+)': (?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"),$/gm)) {
      entries.set(line[1], line[2] ?? line[3] ?? '');
    }
    dictionaries.set(block[1], entries);
  }
  return dictionaries;
}

test('every exposed OMP row has a label and description in both locales', () => {
  // `OmpRowControl` renders the locale and falls back to OMP's English copy, so
  // a row without a translation shows English in a Chinese UI — and a row whose
  // OMP label is empty used to show its raw id (`modelRoles`). The ids come from
  // the placement table, not a hand list, so a newly exposed row cannot join the
  // page without copy.
  const dictionaries = readDictionaries();
  expect([...dictionaries.keys()].sort()).toEqual(['en', 'zh-CN']);

  // The rows a control draws: engine rows and page rows on a page the UI owns.
  // `owned-by` rows are drawn by their named control, which supplies its own
  // translated label.
  const drawn = [...OMP_SETTING_EXPOSED_IDS].filter((id) => OMP_SETTING_PLACEMENTS[id]?.type !== 'owned-by');
  const english = dictionaries.get('en')!;
  const missing: string[] = [];
  // A description identical to the English one is an untranslated row, not a
  // translation. Names are sometimes the same everywhere (`Glob`, `Bash`), so
  // only the description is compared.
  const untranslated: string[] = [];
  for (const [locale, entries] of dictionaries) {
    for (const id of drawn) {
      const label = `settings.omp.items.${id}.label`;
      const description = `settings.omp.items.${id}.description`;
      if (!entries.get(label)?.trim()) missing.push(`${locale}: ${label}`);
      if (!entries.get(description)?.trim()) missing.push(`${locale}: ${description}`);
      if (locale !== 'en' && entries.has(description) && entries.get(description) === english.get(description)) {
        untranslated.push(`${locale}: ${description}`);
      }
    }
  }
  expect(missing).toEqual([]);
  expect(untranslated).toEqual([]);
});

test('every page and engine option has a label and, where OMP describes it, a description in both locales', () => {
  // Enum chips and option selects on both Concept pages (`page`) and the OMP
  // page (`engine`) render OMP's raw English option label and description when
  // the slug key is missing, so a zh-CN user reads `prose-only`, `Prompt`, or
  // `Legacy reserve-based threshold`. Every value a page or engine control
  // offers needs copy in both locales, and an option OMP describes needs
  // its helper line translated too. The values come from OMP's own descriptors,
  // not a hand list. The slug rule mirrors `optionSlug` in
  // `packages/ui/src/components/sections/shared/ompRowHelpers.ts`, which this
  // package cannot import.
  const dictionaries = readDictionaries();
  const english = dictionaries.get('en')!;
  const byId = new Map(orderedSettings().map((setting) => [setting.id, setting]));
  // Keyed by i18n key so one missing option lists the locales still to write
  // instead of one line per locale.
  const missing = new Map<string, string[]>();
  const untranslated = new Map<string, string[]>();
  for (const [locale, entries] of dictionaries) {
    for (const id of OMP_SETTING_EXPOSED_IDS) {
      const placement = OMP_SETTING_PLACEMENTS[id];
      if (!placement || (placement.type !== 'engine' && placement.type !== 'page')) continue;
      const setting = byId.get(id);
      if (!setting) continue;
      const declared = setting.ui?.options;
      if (setting.type !== 'enum' && !Array.isArray(declared)) continue;
      const options: readonly { value: string; description?: string }[] = Array.isArray(declared)
        ? declared.map((option) => ({ value: String(option.value), description: option.description }))
        : (setting.enumValues ?? []).map((value) => ({ value: String(value) }));
      for (const option of options) {
        const value = String(option.value).trim();
        if (id === 'edit.mode' && value === 'magic') continue;
        // A number row's `default` sentinel uses the shared Default label,
        // unless OMP attaches an option description rendered under the label;
        // keeping both keys preserves the label+description key pairing.
        // `-1` means unlimited (or provider default) and reads as its own choice.
        if (setting.type === 'number' && value === 'default' && option.description === undefined) continue;
        const slug = setting.type === 'number' && value === '-1'
          ? 'unlimited'
          : value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        const keys = [`settings.omp.items.${id}.options.${slug}`];
        if (option.description !== undefined) keys.push(`${keys[0]}.description`);
        for (const key of keys) {
          if (!entries.get(key)?.trim()) {
            missing.set(key, [...(missing.get(key) ?? []), locale]);
            continue;
          }
          if (key.endsWith('.description') && locale !== 'en' && entries.get(key) === english.get(key)) {
            untranslated.set(key, [...(untranslated.get(key) ?? []), locale]);
          }
        }
      }
    }
  }
  const format = (found: Map<string, string[]>) =>
    [...found].map(([key, locales]) => `${key} :: ${locales.join(', ')}`);
  expect(format(missing)).toEqual([]);
  expect(format(untranslated)).toEqual([]);
});

test('every owned-by owner is an anchor a control emits', () => {
  // `owned-by` says a control writes this key instead of a generic row, so the
  // named anchor has to exist: otherwise search lands on the page and finds
  // nothing, and the setting is unowned in fact while looking owned in the
  // table. The anchors are read from the UI sources, not listed here.
  const sources = walk(String(new URL('../../../ui/src/components/sections', import.meta.url).pathname))
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  const missing = OMP_SETTING_OWNER_IDS.filter((owner) => !sources.includes(`settingsItem="${owner}"`));
  expect(missing).toEqual([]);
});

test('every page or engine placement can actually draw a control', () => {
  // The Audit reads placement type alone to decide whether the route exposes a
  // row, because it cannot see OMP's descriptors. That is only sound while a
  // value the generic row cannot draw is never placed on a page or `engine`.
  const byId = new Map(orderedSettings().map((setting) => [setting.id, setting]));
  const undrawable: string[] = [];
  for (const [id, placement] of Object.entries(OMP_SETTING_PLACEMENTS)) {
    if (placement.type !== 'page' && placement.type !== 'engine') continue;
    const setting = byId.get(id);
    if (!setting) continue; // a synthetic id the route resolves from OMP's own registry
    const type = setting.type;
    const choices = setting.ui?.options ?? setting.enumValues ?? [];
    const drawable = type === 'boolean' || type === 'number' || type === 'string' || choices.length > 0;
    if (!drawable) undrawable.push(`${id} (${type}) → ${placement.type}`);
  }
  expect(undrawable).toEqual([]);
});

/**
 * The page sections the UI draws, read from the components themselves: a page
 * section is rendered by `getSectionRows('<section>')` or
 * `getSectionSettings('<section>')`.
 *
 * A page's owner either takes the shared `useOmpPageSettings('<page>')` hook or
 * filters the snapshot itself, as `DefaultsSettings` does with its own state
 * and `placement.page === 'sessions'`. Both shapes are the page's own; gating
 * on the hook alone skipped every Sessions section. Returns `undefined` when no
 * component claims the page or claims it without pulling a section, so the
 * caller can fail closed rather than read silence as "all drawn".
 */
function renderedSections(page: string): ReadonlySet<string> | undefined {
  const root = new URL('../../../ui/src/components/sections', import.meta.url);
  const files = walk(String(root.pathname));
  const sections = new Set<string>();
  const ownPage = new RegExp(`placement\\??\\.page === '${page}'`);
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    if (!source.includes(`useOmpPageSettings('${page}')`) && !ownPage.test(source)) continue;
    for (const match of source.matchAll(/getSectionRows\('([^']+)'\)/g)) sections.add(match[1]);
    for (const match of source.matchAll(/getSectionSettings\('([^']+)'\)/g)) sections.add(match[1]);
    // A page that filters the snapshot inline (the OMP settings page reads its
    // own state rather than the shared hook) names each section it draws by
    // the literal comparison `placement.section === '<section>'`.
    if (ownPage.test(source)) {
      for (const match of source.matchAll(/placement\.section === '([^']+)'/g)) sections.add(match[1]);
    }
  }
  return sections.size > 0 ? sections : undefined;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = `${dir}/${entry}`;
    if (statSync(full).isDirectory()) return walk(full);
    return /\.tsx$/.test(entry) && !/\.test\.tsx$/.test(entry) ? [full] : [];
  });
}
