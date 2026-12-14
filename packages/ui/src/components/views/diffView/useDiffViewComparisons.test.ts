import { expect, test } from 'bun:test';
import { hasComparisonBaseChoice } from './useDiffViewComparisons';

test('Branch can stay open without a detected base only when another usable base exists', () => {
    expect(hasComparisonBaseChoice('topic', ['topic', 'stable'])).toBe(true);
    expect(hasComparisonBaseChoice('topic', ['remotes/origin/main'], 'origin')).toBe(true);
    expect(hasComparisonBaseChoice('topic', ['remotes/team/main'], 'origin')).toBe(false);
    expect(hasComparisonBaseChoice('topic', ['topic', 'remotes/origin/topic', 'remotes/origin/HEAD'], 'origin')).toBe(false);
    expect(hasComparisonBaseChoice(null, ['stable'])).toBe(false);
    expect(hasComparisonBaseChoice('HEAD', ['stable'])).toBe(false);
});
