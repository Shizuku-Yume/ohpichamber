import { describe, expect, test } from 'bun:test';

import { getAllModelFamilies, getDefaultModels, groupModelsByFamilyWithGetter } from './model-families';

describe('getDefaultModels', () => {
  test('keeps every Claude model the provider reports a limit for', () => {
    const models = ['claude-opus-4-6', 'claude-sonnet-4-6'];

    expect(getDefaultModels('claude', models)).toEqual(models);
  });

  test('selects Gemini 3.x and Claude model names without requiring a Google quota provider', () => {
    const models = [
      'gemini-3.8-flash',
      'gemini-3-1-pro',
      'claude-sonnet-5-5-low',
      'gemini-2.5-flash',
      'gpt-5.2-codex',
    ];

    expect(getDefaultModels('ext-custom', models)).toEqual([
      'gemini-3.8-flash',
      'gemini-3-1-pro',
      'claude-sonnet-5-5-low',
    ]);
  });

  test('matches model names behind a provider/model prefix generically', () => {
    expect(getDefaultModels('ext-custom', ['vendor/gemini-3.8-flash'])).toEqual(['vendor/gemini-3.8-flash']);
    expect(getDefaultModels('ext-custom', ['vendor/claude-sonnet-4-6'])).toEqual(['vendor/claude-sonnet-4-6']);
    expect(getDefaultModels('ext-custom', ['vendor/gemini-2.5-flash'])).toEqual([]);
  });
});

describe('model families after the Google quota removal', () => {
  test('no built-in provider retains a grouping family', () => {
    expect(getAllModelFamilies('claude')).toEqual([]);
    expect(getAllModelFamilies('codex')).toEqual([]);
  });

  test('models group under the generic other bucket', () => {
    const grouped = groupModelsByFamilyWithGetter(['alpha', 'beta'], (model) => model, 'claude');

    expect(grouped.get(null)).toEqual(['alpha', 'beta']);
    expect([...grouped.keys()]).toEqual([null]);
  });
});
