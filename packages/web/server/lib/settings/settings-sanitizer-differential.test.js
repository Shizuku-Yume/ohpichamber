// Differential test: the registry-driven `sanitizeSettingsUpdate` must produce
// exactly the output the hand-written sanitizer it replaces produced, for every
// key and every shape of input. The oracle is a frozen copy of the pre-rewrite
// implementation (base commit 2e40ea2050); both this test and the oracle are
// deleted in the final commit of the rewrite, with the green run recorded as
// the receipt.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createSettingsHelpers as createOracleHelpers } from './settings-sanitizer-oracle.ts';
import { createSettingsHelpers } from './settings-helpers.js';
import { createSettingsNormalizationRuntime } from './settings-normalization-runtime.js';

const DELETED_KEYS = new Set([
  // Keys absent from the settings registry: the rewrite drops their branches
  // on purpose (decision 2026-12-03 - The server settings sanitizer derives
  // from the registry), so their old outputs are exempt from comparison.
  'accountSwitchProviders',
  'desktopUpdateChannel',
  'serverUpdateChannel',
  'globalBehaviorPrompt',
  'managedRemoteTunnelSelectedPresetId',
  'messageStreamTransport',
  'reportUsage',
  'securityScopedBookmarks',
  'sidebarViewMode',
  'splashBgLight',
  'splashFgLight',
  'splashBgDark',
  'splashFgDark',
]);

const normalization = createSettingsNormalizationRuntime({
  os: { homedir: () => '/home/testuser' },
  path: {
    resolve: (...args) => args[args.length - 1],
    join: (...args) => args.join('/'),
    delimiter: ':',
  },
  processLike: { platform: 'linux' },
  tunnelBootstrapTtlDefaultMs: 600000,
  tunnelBootstrapTtlMinMs: 60000,
  tunnelBootstrapTtlMaxMs: 3600000,
  tunnelSessionTtlDefaultMs: 86400000,
  tunnelSessionTtlMinMs: 3600000,
  tunnelSessionTtlMaxMs: 604800000,
});

const dependencies = {
  normalizePathForPersistence: normalization.normalizePathForPersistence,
  normalizeTunnelBootstrapTtlMs: normalization.normalizeTunnelBootstrapTtlMs,
  normalizeTunnelSessionTtlMs: normalization.normalizeTunnelSessionTtlMs,
  normalizeTunnelProvider: (value) => value,
  normalizeTunnelMode: (value) => value,
  normalizeOptionalPath: (value) => value,
  normalizeManagedRemoteTunnelHostname: normalization.normalizeManagedRemoteTunnelHostname,
  normalizeManagedRemoteTunnelPresets: normalization.normalizeManagedRemoteTunnelPresets,
  normalizeManagedRemoteTunnelPresetTokens: normalization.normalizeManagedRemoteTunnelPresetTokens,
  normalizeStringArray: normalization.normalizeStringArray,
  sanitizeModelRefs: normalization.sanitizeModelRefs,
  sanitizeSkillCatalogs: normalization.sanitizeSkillCatalogs,
  sanitizeProjects: normalization.sanitizeProjects,
};

const oracle = createOracleHelpers(dependencies);
const rewritten = createSettingsHelpers(dependencies);

const stripDeleted = (input) => {
  const result = {};
  for (const [key, value] of Object.entries(input)) {
    if (!DELETED_KEYS.has(key)) result[key] = value;
  }
  return result;
};

const comparable = (output) => {
  const result = {};
  for (const key of Object.keys(output).sort()) {
    if (DELETED_KEYS.has(key)) continue;
    if (output[key] === undefined) {
      // `undefined` values are clearing markers; they serialize identically to
      // absent keys in JSON but mergePersistedSettings treats them as a wipe,
      // so they are significant and compared as the string sentinel below.
      result[key] = '__undefined__';
    } else {
      result[key] = output[key];
    }
  }
  return result;
};

const documentsEqual = (left, right) => (
  JSON.stringify(comparable(left)) === JSON.stringify(comparable(right))
);

const differenceLines = (label, input, left, right) => {
  const keys = new Set([...Object.keys(comparable(left)), ...Object.keys(comparable(right))]);
  const lines = [];
  for (const key of [...keys].sort()) {
    const a = JSON.stringify(comparable(left)[key]);
    const b = JSON.stringify(comparable(right)[key]);
    if (a !== b) lines.push(`  ${label} key ${key}: oracle=${a} new=${b} input=${JSON.stringify(input[key])}`);
  }
  return lines;
};

// Seeded deterministic PRNG (mulberry32) so the corpus is stable across runs.
const mulberry32 = (seed) => () => {
  seed |= 0;
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const interestingScalars = (rand) => {
  const pool = [
    true, false, null, undefined, 0, 1, -1, 0.5, 1.5, 42, 100, 200, 8443, 65535, 65536,
    Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_SAFE_INTEGER,
    '', ' ', '  ', 'x', 'zsh', ' ZSH ', 'auto', 'ask', 'auto ', 'dark', 'light', 'de', 'xx',
    'session', 'global', 'queue', 'steer', 'immediate', 'archive', 'delete', 'quick', 'cloudflare',
    'main', 'plan', 'vibe', 'goal', 'summary', 'raw', 'formatted', 'native', 'resize-content',
    'system', 'portrait', 'landscape', 'default', 'wider', 'full', 'concise', 'custom',
    '/home/testuser/project', '~/project', 'anthropic/claude', 'high', 'mod+enter', 'local',
    'openai-compatible', 'server', 'browser', 'wasm', 'collapsed', 'text', 'grouped',
    'always', 'hidden-only', 'usage', 'remaining', 'classifier', 'small-model', '12h', '24h',
    'sunday', 'monday', 'svg', 'ascii', 'markdown', 'plain', 'flat', 'tree', 'inline',
    'side-by-side', 'dynamic', 'manual', 'a-z', 'z-a', 'date-added', 'recent', 'all', 'single',
    'project', 'time', 'vim', 'save', 'convert', 'attach', 'inline-double-paste',
    'classic', 'traffic-lights', 'left', 'right', 'balanced', 'strong', 'regular',
    [], [1, 2], ['a'], ['zsh', 'bash'], {}, { sessions: {}, revision: 0 }, ['nested', ['x']],
    [{ id: 'x', name: 'n' }], [{ id: 'x' }], [{ type: 'command', name: 'c' }], { x: 'cloud', bad: 'rocket' },
    { k: ['high', 'high', ' '] }, { k: null, '': 'ask' }, { a: ['m'] }, { p: [] },
    [{ kind: 'builtin', id: 'work' }], { completion: { title: 't', message: 'm' } }, [['a', 'b']],
    Array.from({ length: 30 }, (_, i) => ({ id: `id${i}`, name: 'n' })),
    { ' anthropic/claude ': 'high' }, 'x'.repeat(600), 'x'.repeat(12000),
  ];
  return pool[Math.floor(rand() * pool.length)];
};

const registryPath = join(dirname(fileURLToPath(import.meta.url)), 'settings-registry.json');
const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
const persistableKeys = Object.entries(registry.fields)
  .filter(([, field]) => !field.computed && !field.local && field.owner !== 'desktop-shell')
  .map(([key]) => key);

// Keys the old sanitizer accepted that are not in the registry (deleted on purpose).
const legacyOnlyKeys = [...DELETED_KEYS];

describe('registry-driven sanitizer parity with the frozen hand-written oracle', () => {
  it('matches the oracle for valid-shaped values of every key', () => {
    const mismatches = [];
    const validValues = {
      themeId: 'ohpichamber-dark', useSystemTheme: true, themeVariant: 'dark', lightThemeId: 'l', darkThemeId: 'd',
      inputHistoryScope: 'global', inputHistoryLimit: 40, locale: 'uk',
      liveBrowserTabLimit: 4, fontSize: 100, chatFontSize: 110.6, terminalFontSize: 14, editorFontSize: 14,
      padding: 100, cornerRadius: 8, inputBarOffset: 10, autoDeleteAfterDays: 30, summaryThreshold: 5,
      summaryLength: 60, maxLastMessageLength: 200, sessionGoalMaxAutoTurns: 20, sessionGoalDefaultBudget: 5,
      sidebarSessionBatchSize: 20, tunnelHttpsPort: 8443, sessionCostWarnThreshold: 2.5, sessionCostCriticalThreshold: 10,
      permissionDefaultMode: 'safety', permissionAutoAccept: { sessions: { ses_a: 'safety', ses_b: true }, revision: 3 },
      followUpBehavior: 'immediate', queueModeEnabled: true,
      lastDirectory: '/x', homeDirectory: '/y', projects: [{ id: 'p', path: '/x' }], pinnedDirectories: ['/z'],
      terminalShell: ' ZSH ', terminalLoginShells: [' ZSH ', 'bash', 42],
      chatsDefaultModel: ' a/b ', chatsDefaultVariant: ' ', zenModel: 'z/m', defaultGitIdentityId: '',
      sttProvider: 'server', activityRenderMode: 'text', desktopWindowControlsPosition: 'auto',
      tunnelProvider: 'cloudflare', tunnelMode: 'quick', tunnelBootstrapTtlMs: null, tunnelSessionTtlMs: 86400000,
      managedLocalTunnelConfigPath: '  ', managedRemoteTunnelHostname: 'x.example', managedRemoteTunnelToken: null,
      pwaAppName: '  spaced   out  ', mobileKeyboardMode: ' resize-content ',
      sidebarSections: [{ kind: 'builtin', id: 'work' }], sidebarPinLists: [{ id: 'pl', name: 'Pin' }],
      sidebarHiddenSections: ['a', 'a'], sidebarPageOrder: ['stats', 'stats'], sidebarHiddenPages: [],
      workStatusHiddenSections: ['mcp', 'mcp', '', 3], workStatusSectionOrder: [],
      usageDropdownProviders: ['a', 'a', ''], usageSelectedModels: { p: ['m'], q: 'bad', r: [] },
      usageExpandedFamilies: {}, recentEfforts: { k: ['high'] }, lastUsedEfforts: { k: null },
      shortcutOverrides: {}, favoriteModels: [], recentModels: [], hiddenModels: [],
      customProviderIcons: { x: 'cloud', bad: 'rocket' }, skillCatalogs: [], notificationTemplates: { completion: { title: 't' } },
      draftStarters: [{ type: 'command', name: 'x' }, { type: 'bad' }, { type: 'skill', name: 's' }],
    };
    for (const key of Object.keys(validValues)) {
      const input = { [key]: validValues[key] };
      const a = oracle.sanitizeSettingsUpdate(input);
      const b = rewritten.sanitizeSettingsUpdate(stripDeleted(input));
      if (!documentsEqual(a, b)) {
        mismatches.push(...differenceLines('valid', input, a, b));
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('matches the oracle on a seeded random corpus of mixed documents', () => {
    const rand = mulberry32(20261203);
    const keyPool = [...persistableKeys, ...legacyOnlyKeys];
    const mismatches = [];
    const CASES = 4000;
    for (let i = 0; i < CASES; i += 1) {
      const doc = {};
      const keyCount = 1 + Math.floor(rand() * 6);
      for (let j = 0; j < keyCount; j += 1) {
        const key = keyPool[Math.floor(rand() * keyPool.length)];
        doc[key] = interestingScalars(rand);
      }
      const a = oracle.sanitizeSettingsUpdate(doc);
      const b = rewritten.sanitizeSettingsUpdate(stripDeleted(doc));
      if (!documentsEqual(a, b)) {
        mismatches.push(`case ${i} input=${JSON.stringify(doc)}`);
        mismatches.push(...differenceLines('random', doc, a, b));
        if (mismatches.length > 60) break;
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('matches the oracle on boundary values for ranged and enum keys', () => {
    const mismatches = [];
    const rangedKeys = {
      liveBrowserTabLimit: [0, 1, 2, 19, 20, 21, 4.5, -3],
      inputHistoryLimit: [0, 1, 2, 99, 100, 101, 40.5],
      sessionGoalMaxAutoTurns: [0, 1, 2, 199, 200, 201, 20.7],
      sidebarSessionBatchSize: [2, 3, 4, 49, 50, 51, 20.4],
      fontSize: [49, 50, 51, 199, 200, 201, 100.5],
      chatFontSize: [49, 50, 51, 199, 200, 201, 110.6],
      terminalFontSize: [8, 9, 10, 51, 52, 53, 14.5],
      editorFontSize: [8, 9, 10, 31, 32, 33, 20.6],
      padding: [49, 50, 51, 199, 200, 201],
      cornerRadius: [-1, 0, 1, 31, 32, 33],
      inputBarOffset: [-1, 0, 1, 99, 100, 101],
      autoDeleteAfterDays: [0, 1, 2, 364, 365, 366, 30.3],
      summaryThreshold: [-1, 0, 1, 5.5],
      summaryLength: [9, 10, 11, 60.5],
      maxLastMessageLength: [9, 10, 11, 200.5],
      sessionGoalDefaultBudget: [0, 0.5, 1, 5.8, -2],
      sessionCostWarnThreshold: [0, -1, 0.5, 2.5],
      sessionCostCriticalThreshold: [0, -1, 0.5, 10],
      tunnelHttpsPort: [0, 1, 2, 65534, 65535, 65536, 8443.5],
    };
    for (const [key, values] of Object.entries(rangedKeys)) {
      for (const value of values) {
        const input = { [key]: value };
        const a = oracle.sanitizeSettingsUpdate(input);
        const b = rewritten.sanitizeSettingsUpdate(input);
        if (!documentsEqual(a, b)) {
          mismatches.push(...differenceLines('boundary', input, a, b));
        }
      }
    }
    // cost threshold interaction: both present in one document
    for (const warn of [undefined, 2.5, 10]) {
      for (const critical of [undefined, 2.5, 10]) {
        const input = { sessionCostWarnThreshold: warn, sessionCostCriticalThreshold: critical };
        const a = oracle.sanitizeSettingsUpdate(input);
        const b = rewritten.sanitizeSettingsUpdate(input);
        if (!documentsEqual(a, b)) {
          mismatches.push(...differenceLines('cost-pair', input, a, b));
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('matches the oracle on the enum keys with member and non-member values', () => {
    const mismatches = [];
    const enumKeys = [
      'themeVariant', 'inputHistoryScope', 'locale', 'desktopWindowControlsPosition', 'desktopWindowControlsStyle',
      'sidebarProjectDisplayMode', 'sidebarListSessionGrouping', 'sidebarGrouping', 'sidebarProjectSortOrder',
      'largeTextPasteBehavior', 'fileEditorKeymap', 'documentAttachBehavior', 'suggestionGenerator', 'sessionGoalChecker',
      'notificationMode', 'usageDisplayMode', 'sessionRetentionAction', 'defaultSessionMode', 'timeFormatPreference',
      'weekStartPreference', 'chatRenderMode', 'mermaidRenderingMode', 'userMessageRenderingMode', 'chatWidth',
      'diffLayoutPreference', 'gitChangesViewMode', 'toolJsonViewMode', 'activityRenderMode', 'uiFontWeight',
      'responseStylePreset', 'pwaOrientation', 'mobileKeyboardMode', 'sttProvider', 'terminalShell', 'permissionDefaultMode',
    ];
    const probes = ['text', 'grouped', 'auto', 'left', 'right', 'safety', 'ask', ' bad ', '', 'x', 5, null, true, [], {}];
    for (const key of enumKeys) {
      for (const value of probes) {
        const input = { [key]: value };
        const a = oracle.sanitizeSettingsUpdate(input);
        const b = rewritten.sanitizeSettingsUpdate(input);
        if (!documentsEqual(a, b)) {
          mismatches.push(...differenceLines('enum', input, a, b));
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('matches the oracle on string and collection shaped inputs', () => {
    const mismatches = [];
    const probes = [
      '', ' ', '  padded  ', 'x'.repeat(2000), 'line\nbreak', 0, 1, -1, 42.5, true, false, null, undefined,
      Number.NaN, [], ['a', ' ', '', 5, null, 'b'], ['a', 'a', 'b'], {}, { a: 1 }, [['nested']],
    ];
    const stringKeys = [
      'themeId', 'lightThemeId', 'darkThemeId', 'uiFont', 'monoFont', 'customUiFont', 'customMonoFont',
      'githubClientId', 'githubScopes', 'gitlabClientId', 'activeProjectId', 'lastSelectedModel',
      'chatsDefaultModel', 'chatsDefaultVariant', 'zenModel', 'defaultGitIdentityId', 'openInAppId',
      'browserProvider', 'selectionApprovalText', 'fileEditorVimMappings', 'responseStyleInstruction',
      'responseStyleCustomInstructions', 'sttServerUrl', 'sttModel', 'sttEndpointPath', 'sttLocalModel',
      'sttLanguage', 'sttPrompt', 'desktopUiPassword', 'lastDirectory', 'homeDirectory', 'pwaAppName',
      'managedRemoteTunnelHostname', 'managedRemoteTunnelToken', 'managedLocalTunnelConfigPath',
    ];
    const collectionKeys = [
      'workStatusHiddenSections', 'workStatusSectionOrder', 'usageDropdownProviders', 'collapsedModelProviders',
      'recentAgents', 'favoriteAgents', 'providerOrder', 'pinnedDirectories', 'terminalLoginShells',
      'sidebarHiddenSections', 'sidebarPageOrder', 'sidebarHiddenPages', 'usageSelectedModels', 'usageExpandedFamilies',
      'recentEfforts', 'lastUsedEfforts', 'shortcutOverrides', 'draftStarters', 'projects', 'sidebarSections',
      'sidebarPinLists', 'permissionAutoAccept', 'notificationTemplates', 'favoriteModels', 'hiddenModels',
      'recentModels', 'customProviderIcons', 'customProviderLogos', 'skillCatalogs',
    ];
    for (const key of [...stringKeys, ...collectionKeys]) {
      for (const value of probes) {
        const input = { [key]: value };
        const a = oracle.sanitizeSettingsUpdate(input);
        const b = rewritten.sanitizeSettingsUpdate(input);
        if (!documentsEqual(a, b)) {
          mismatches.push(...differenceLines('shaped', input, a, b));
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('matches the oracle on vicious single-key probes', () => {
    const mismatches = [];
    const vicious = [
      'x'.repeat(100001), 'x'.repeat(50001), 'x'.repeat(1025), 'x'.repeat(65), 'x'.repeat(4097), 'x'.repeat(2049),
      '\\u0000null-byte', 'emoji-\\uD83D\\uDE00', ' tab\\tbed ', '\\n',
      2 ** 31, -(2 ** 31), 0.1 + 0.2, Number.EPSILON, Number.MAX_VALUE, Number.MIN_VALUE,
      [null], [undefined], [''], [' '], [{}], [{ type: 'command' }], { '': ['x'] }, { ' ': ['x'] },
      { a: 'not-array' }, { a: null }, new Array(200).fill('s'),
    ];
    for (const key of persistableKeys) {
      for (const value of vicious) {
        const input = { [key]: value };
        const a = oracle.sanitizeSettingsUpdate(input);
        const b = rewritten.sanitizeSettingsUpdate(stripDeleted(input));
        if (!documentsEqual(a, b)) {
          mismatches.push(...differenceLines('vicious', { [key]: typeof value === 'string' && value.length > 80 ? `str(${value.length})` : value }, a, b));
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('matches the oracle on followUpBehavior and queueModeEnabled interactions', () => {
    const mismatches = [];
    for (const fb of [undefined, 'steer', 'queue', 'immediate', 'bogus', null, 5]) {
      for (const qm of [undefined, true, false, null, 'true']) {
        const input = {};
        if (fb !== undefined) input.followUpBehavior = fb;
        if (qm !== undefined) input.queueModeEnabled = qm;
        const a = oracle.sanitizeSettingsUpdate(input);
        const b = rewritten.sanitizeSettingsUpdate(input);
        if (!documentsEqual(a, b)) {
          mismatches.push(...differenceLines('followup', input, a, b));
        }
      }
    }
    expect(mismatches).toEqual([]);
  });
});
