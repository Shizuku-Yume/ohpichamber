import { describe, expect, test } from 'bun:test';
import {
  PRESET_THINKING_LEVELS,
  applyPresetChanges,
  deletePresetFromRecord,
  effectiveRoleAssignments,
  findActivePresetName,
  isValidPresetThinkingLevel,
  parseModelPresetsRecord,
  presetDraftFromCurrentRoles,
  presetRecordChanges,
  savePresetInRecord,
  validatePresetName,
} from './modelPresetLayout';

describe('modelPresetLayout', () => {
  test('isValidPresetThinkingLevel accepts auto and effort levels, rejecting off and inherit', () => {
    for (const level of PRESET_THINKING_LEVELS) {
      expect(isValidPresetThinkingLevel(level)).toBe(true);
    }
    expect(isValidPresetThinkingLevel('off')).toBe(false);
    expect(isValidPresetThinkingLevel('inherit')).toBe(false);
    expect(isValidPresetThinkingLevel('unknown')).toBe(false);
  });

  test('parseModelPresetsRecord keeps invalid hand-edited entries listed while validating valid ones', () => {
    const parsed = parseModelPresetsRecord({
      fast: {
        modelRoles: { default: 'anthropic/claude-haiku', smol: 'openai/gpt-5-mini' },
        defaultThinkingLevel: 'hi',
      },
      bare: {
        modelRoles: { default: 'openai/gpt-5' },
      },
      invalidSingleChar: {
        modelRoles: { default: 'openai/gpt-5' },
        defaultThinkingLevel: 'h',
      },
      invalidOff: {
        modelRoles: { default: 'openai/gpt-5' },
        defaultThinkingLevel: 'off',
      },
      invalidInherit: {
        modelRoles: { default: 'openai/gpt-5' },
        defaultThinkingLevel: 'inherit',
      },
      invalidBlankSelector: {
        modelRoles: { default: '   ' },
      },
      notAnObject: 'bad',
    });

    expect(parsed.fast).toEqual({
      kind: 'valid',
      preset: {
        modelRoles: { default: 'anthropic/claude-haiku', smol: 'openai/gpt-5-mini' },
        defaultThinkingLevel: 'high',
      },
    });
    expect(parsed.bare).toEqual({
      kind: 'valid',
      preset: { modelRoles: { default: 'openai/gpt-5' } },
    });
    expect(parsed.invalidSingleChar).toEqual({ kind: 'invalid' });
    expect(parsed.invalidOff).toEqual({ kind: 'invalid' });
    expect(parsed.invalidInherit).toEqual({ kind: 'invalid' });
    expect(parsed.notAnObject).toEqual({ kind: 'invalid' });
  });

  test('validatePresetName enforces OMP letter-first slug format and uniqueness', () => {
    expect(validatePresetName('   ', [])).toEqual({ valid: false, reason: 'required' });
    expect(validatePresetName('1fast', [])).toEqual({ valid: false, reason: 'invalidFormat' });
    expect(validatePresetName('-fast', [])).toEqual({ valid: false, reason: 'invalidFormat' });
    expect(validatePresetName('has space', [])).toEqual({ valid: false, reason: 'invalidFormat' });
    expect(validatePresetName('fast', ['fast'])).toEqual({ valid: false, reason: 'duplicate' });
    expect(validatePresetName('fast', ['fast'], 'fast')).toEqual({ valid: true, name: 'fast' });
    expect(validatePresetName(' Fast_Review-2 ', ['fast'])).toEqual({ valid: true, name: 'Fast_Review-2' });
  });

  test('only the configured name identifies the default, not equal roles or alphabetical order', () => {
    const roles = { default: 'provider/main', task: ['provider/a', 'provider/b'], smol: '' };
    expect(effectiveRoleAssignments(roles)).toEqual({ default: 'provider/main', task: 'provider/a,provider/b' });
    const same = { modelRoles: effectiveRoleAssignments(roles) };
    const presets = parseModelPresetsRecord({ alpha: same, zeta: same, broken: { modelRoles: { plan: false } } });
    expect(findActivePresetName(presets, 'zeta')).toBe('zeta');
    for (const name of [null, 'missing', 'broken']) expect(findActivePresetName(presets, name)).toBeUndefined();
  });

  test('selection and clear change only the named default; rename and delete update both records with CAS', () => {
    const a = { modelRoles: { plan: null } };
    const previous = { A: a };
    expect(applyPresetChanges('A', null)).toEqual([{ id: 'modelPreset', value: 'A', expectedValue: null }]);
    expect(applyPresetChanges(null, 'A')).toEqual([{ id: 'modelPreset', value: null, expectedValue: 'A' }]);
    expect(presetRecordChanges(previous, { B: a }, 'A', 'A', 'B')).toEqual([
      { id: 'modelPresets', value: { B: a }, expectedValue: previous },
      { id: 'modelPreset', value: 'B', expectedValue: 'A' },
    ]);
    expect(presetRecordChanges(previous, {}, 'A', 'A')).toEqual([
      { id: 'modelPresets', value: {}, expectedValue: previous },
      { id: 'modelPreset', value: null, expectedValue: 'A' },
    ]);
    expect(presetRecordChanges(previous, {}, null, 'A')).toEqual([{ id: 'modelPresets', value: {}, expectedValue: previous }]);
    expect(presetRecordChanges(previous, {}, null, 'A', undefined, 'A')).toEqual([
      { id: 'modelPresets', value: {}, expectedValue: previous },
      { id: 'modelPreset', value: null, expectedValue: null },
    ]);
  });

  test('null unsets a role, omission inherits it, and invalid selectors cannot be silently normalized', () => {
    const preset = { modelRoles: { default: 'provider/main', plan: null }, defaultThinkingLevel: 'persistent' };
    const saved = savePresetInRecord({}, 'coding', { ...preset, modelRoles: { ...preset.modelRoles, smol: '  ' } });
    expect(saved).toEqual({ coding: preset });
    expect(parseModelPresetsRecord(saved).coding).toEqual({ kind: 'valid', preset });
    for (const value of [false, 1, ' ', ['provider/main']]) {
      expect(parseModelPresetsRecord({ broken: { modelRoles: { plan: value } } }).broken).toEqual({ kind: 'invalid' });
    }
    expect(parseModelPresetsRecord({ '1bad': preset })['1bad']).toEqual({ kind: 'invalid' });
  });

  test('presetDraftFromCurrentRoles snapshots effective roles and omits non-preset thinking levels', () => {
    expect(presetDraftFromCurrentRoles({ default: 'openai/gpt-5', empty: '  ' }, 'medium')).toEqual({
      modelRoles: { default: 'openai/gpt-5' },
      defaultThinkingLevel: 'medium',
    });
    expect(presetDraftFromCurrentRoles({ default: 'openai/gpt-5' }, 'off')).toEqual({
      modelRoles: { default: 'openai/gpt-5' },
    });
  });

  test('savePresetInRecord and deletePresetFromRecord preserve key order on rename and keep unrelated entries', () => {
    const initial = {
      first: { modelRoles: { default: 'a/1' } },
      second: { modelRoles: { default: 'b/2' }, defaultThinkingLevel: 'low' },
      third: { modelRoles: { default: 'c/3' }, defaultThinkingLevel: 'off' },
    };

    const renamed = savePresetInRecord(
      initial,
      'renamed-second',
      { modelRoles: { default: 'b/3', smol: '  ' }, defaultThinkingLevel: 'xhigh' },
      'second',
    );
    expect(Object.keys(renamed)).toEqual(['first', 'renamed-second', 'third']);
    expect(renamed['renamed-second']).toEqual({
      modelRoles: { default: 'b/3' },
      defaultThinkingLevel: 'xhigh',
    });
    expect(renamed.third).toEqual(initial.third);

    const deleted = deletePresetFromRecord(renamed, 'third');
    expect(Object.keys(deleted)).toEqual(['first', 'renamed-second']);
  });
});
