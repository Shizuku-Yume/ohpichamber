import { expect, test } from 'bun:test';
import { catalogModelInfo, writableEffortMap } from './catalog-model-info.ts';

test('a bundled provider row resolves from that provider list', () => {
  expect(catalogModelInfo('gpt-5.6', 'openai')).toMatchObject({
    source: 'omp-catalog', input: ['text', 'image'], contextWindow: 1050000, maxTokens: 128000,
    cost: { input: 5, output: 30, cacheRead: 0.5, cacheWrite: 6.25 }, reasoning: true, family: 'gpt',
  });
});

test('a reseller-affixed id falls back to proxy reference matching', () => {
  const info = catalogModelInfo('[Kiro] claude-opus-4-6');
  expect(info).toMatchObject({ source: 'omp-catalog', family: 'opus', reasoning: true });
  expect(info?.contextWindow).toBeGreaterThan(0);
  expect(info?.maxTokens).toBeGreaterThan(0);
});

test('an unknown id resolves to nothing rather than an invented row', () => {
  expect(catalogModelInfo('not-a-catalogued-model')).toBeUndefined();
  expect(catalogModelInfo('not-a-catalogued-model', 'openai')).toBeUndefined();
});

test('catalog auto-fill retains persistent but never writes runtime-only effort mappings', () => {
  const thinking = catalogModelInfo('gpt-6.3-astra', 'openai-codex')?.thinking;
  expect(thinking?.efforts).toContain('persistent');
  expect(thinking?.effortMap).toBeUndefined();
  const mixed = { high: 'high', max: 'xhigh', persistent: 'disabled', other: 'not-writable' };
  expect(writableEffortMap(mixed)).toEqual({ high: 'high', max: 'xhigh' });
});
