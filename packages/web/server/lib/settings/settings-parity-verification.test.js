// UNCOMMITTED-ORACLE parity verification: the base sanitizer (extracted to the
// evidence directory, outside the repo) versus the registry-driven rewrite.
// Every persistable key is probed with whitespace/case/type/boundary inputs;
// the outputs must be deep-equal except for the keys the task deliberately
// dropped. This file stays in the repo as the permanent parity harness; the
// oracle itself does not.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createSettingsHelpers } from './settings-helpers.js';
import { createSettingsNormalizationRuntime } from './settings-normalization-runtime.js';

const ORACLE_DIR = process.env.SETTINGS_ORACLE_DIR
  ?? '/home/shizuku/Project/ohpichamber-omp-artifacts/codebase-cleanup-07-2026-12-03/oracle';

const DELETED_KEYS = new Set([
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
    result[key] = output[key] === undefined ? '__undefined__' : output[key];
  }
  return result;
};

const documentsEqual = (left, right) => (
  JSON.stringify(comparable(left)) === JSON.stringify(comparable(right))
);

const differenceLines = (input, left, right) => {
  const keys = new Set([...Object.keys(comparable(left)), ...Object.keys(comparable(right))]);
  const lines = [];
  for (const key of [...keys].sort()) {
    const a = JSON.stringify(comparable(left)[key]);
    const b = JSON.stringify(comparable(right)[key]);
    if (a !== b) {
      const shown = typeof input[key] === 'string' && input[key].length > 60 ? `str(${input[key].length})` : JSON.stringify(input[key]);
      lines.push(`  key ${key}: oracle=${a} new=${b} input=${shown}`);
    }
  }
  return lines;
};

const registryPath = join(dirname(fileURLToPath(import.meta.url)), 'settings-registry.json');
const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
const persistableKeys = Object.entries(registry.fields)
  .filter(([, field]) => !field.computed && !field.local && field.owner !== 'desktop-shell')
  .map(([key]) => key);

// Input matrix applied to every key: whitespace wrapping/inner, case variants,
// numeric strings, numbers-for-strings and strings-for-numbers, -0, floats,
// over-cap lengths, empty containers, duplicates, wrong-shape containers.
const matrix = () => {
  const base = [
    undefined, null, true, false, 0, 1, -1, -0, 0.5, 1.5, 42, 200, 8443, 65535,
    Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER, 2 ** 31,
    '', ' ', '  ', '\t', '\n', 'x', ' x ', 'x  x', 'X', 'ZSH', ' zsh ',
    'true', 'false', 'null', '0', '1', '42', '4.5', 'auto', 'AUTO', ' Auto',
    'delete', ' delete ', 'DELETE', 'archive', 'ask', 'queue', 'steer', 'immediate',
    'session', 'global', 'global ', ' global', 'en', 'EN', 'de', 'zh-CN', 'xx',
    'light', 'dark', 'LIGHT ', 'system', 'portrait', 'landscape', ' resize-content ',
    'native', 'main', 'plan', 'vibe', 'goal', 'summary', 'raw', 'formatted', 'collapsed',
    'text', 'grouped', 'local', 'openai-compatible', 'server', 'browser', 'wasm',
    'usage', 'remaining', 'classifier', 'small-model', 'safety', '12h', '24h',
    'sunday', 'monday', 'svg', 'ascii', 'markdown', 'plain', 'flat', 'tree',
    'inline', 'side-by-side', 'dynamic', 'manual', 'a-z', 'z-a', 'date-added',
    'recent', 'all', 'single', 'project', 'time', 'vim', 'default', 'save', 'convert',
    'attach', 'inline-double-paste', 'classic', 'traffic-lights', 'left', 'right',
    'balanced', 'strong', 'regular', 'concise', 'custom', 'warmPeer', 'wider', 'full',
    'always', 'hidden-only', 'quick', 'cloudflare', 'sorted', 'live', 'ws', 'sse',
    'stable', 'canary', 'projects', 'timeline',
    'x'.repeat(65), 'x'.repeat(101), 'x'.repeat(257), 'x'.repeat(513), 'x'.repeat(1025),
    'x'.repeat(2049), 'x'.repeat(4097), 'x'.repeat(10001), 'x'.repeat(50001), 'x'.repeat(100001),
    '/home/testuser/project', '~/project', ' anthropic/claude ', 'high', 'mod+enter',
    'emoji-\uD83D\uDE00', 'null-byte',
    [], [null], [undefined], [''], [' '], [0], [1], [true], [{}], [[]],
    ['a'], ['a', 'a'], ['a', 'b', 'a'], ['a', '', ' ', null, 5, 'b'],
    ['zsh', ' ZSH ', 'bash', '/bin/fish', 42], new Array(30).fill('s'),
    [['nested']], ['nested', ['x']],
    {}, { a: 1 }, { '': 1 }, { a: null }, { a: [] }, { a: ['x'] }, { a: ['x', 'x', ''] },
    { sessions: {}, revision: 0 }, { sessions: { s: 'ask' }, revision: 2.5 },
    [{ id: 'x', name: 'n' }], [{ id: 'x' }], [{ type: 'command', name: 'c' }],
    [{ kind: 'builtin', id: 'work' }], { completion: { title: 't', message: 'm' } },
    { ' k ': ['high'] }, { k: null }, { k: 'high' },
  ];
  return base;
};

describe('comprehensive parity with the base sanitizer', () => {
  it('the oracle module exists outside the repo', async () => {
    const oracleModule = await import(`${ORACLE_DIR}/settings-helpers.ts`).catch(() => null);
    expect(oracleModule).not.toBeNull();
  });

  it('matches the oracle for every key over the full input matrix', async () => {
    const oracleModule = await import(`${ORACLE_DIR}/settings-helpers.ts`);
    const oracle = oracleModule.createSettingsHelpers(dependencies);
    const inputs = matrix();
    const mismatches = [];
    let caseCount = 0;
    for (const key of persistableKeys) {
      for (const value of inputs) {
        caseCount += 1;
        const input = { [key]: value };
        const a = oracle.sanitizeSettingsUpdate(input);
        const b = rewritten.sanitizeSettingsUpdate(stripDeleted(input));
        if (!documentsEqual(a, b)) {
          mismatches.push(...differenceLines(input, a, b));
          if (mismatches.length > 80) break;
        }
      }
      if (mismatches.length > 80) break;
    }
    console.log(`parity cases: ${caseCount} (${persistableKeys.length} keys × ${inputs.length} inputs)`);
    expect(mismatches).toEqual([]);
  }, 120_000);

  it('matches the oracle on cross-key interaction documents', async () => {
    const oracleModule = await import(`${ORACLE_DIR}/settings-helpers.ts`);
    const oracle = oracleModule.createSettingsHelpers(dependencies);
    const mismatches = [];
    // cost threshold ordering interaction
    for (const warn of [undefined, 2.5, 10, 'x', null]) {
      for (const critical of [undefined, 2.5, 10, 'x', null]) {
        const input = { sessionCostWarnThreshold: warn, sessionCostCriticalThreshold: critical };
        const a = oracle.sanitizeSettingsUpdate(input);
        const b = rewritten.sanitizeSettingsUpdate(input);
        if (!documentsEqual(a, b)) mismatches.push(...differenceLines(input, a, b));
      }
    }
    // followUpBehavior x queueModeEnabled
    for (const fb of [undefined, 'steer', 'queue', 'immediate', 'bogus', ' steer ', null, 5]) {
      for (const qm of [undefined, true, false, null, 'true']) {
        const input = {};
        if (fb !== undefined) input.followUpBehavior = fb;
        if (qm !== undefined) input.queueModeEnabled = qm;
        const a = oracle.sanitizeSettingsUpdate(input);
        const b = rewritten.sanitizeSettingsUpdate(input);
        if (!documentsEqual(a, b)) mismatches.push(...differenceLines(input, a, b));
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('matches the oracle on a seeded random corpus of mixed documents', async () => {
    const oracleModule = await import(`${ORACLE_DIR}/settings-helpers.ts`);
    const oracle = oracleModule.createSettingsHelpers(dependencies);
    const mulberry32 = (seed) => () => {
      seed |= 0;
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const rand = mulberry32(20261203);
    const inputs = matrix();
    const keyPool = [...persistableKeys, ...DELETED_KEYS];
    const mismatches = [];
    const CASES = 10000;
    for (let i = 0; i < CASES; i += 1) {
      const doc = {};
      const keyCount = 1 + Math.floor(rand() * 6);
      for (let j = 0; j < keyCount; j += 1) {
        const key = keyPool[Math.floor(rand() * keyPool.length)];
        doc[key] = inputs[Math.floor(rand() * inputs.length)];
      }
      const a = oracle.sanitizeSettingsUpdate(doc);
      const b = rewritten.sanitizeSettingsUpdate(stripDeleted(doc));
      if (!documentsEqual(a, b)) {
        mismatches.push(`case ${i} input=${JSON.stringify(doc).slice(0, 200)}`);
        mismatches.push(...differenceLines(doc, a, b));
        if (mismatches.length > 60) break;
      }
    }
    expect(mismatches).toEqual([]);
  }, 120_000);
});
