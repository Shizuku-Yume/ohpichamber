import { describe, expect, test } from 'bun:test';
import { parseChangeRequestReference } from './changeRequestReference';

describe('change-request references', () => {
  test('accepts GitHub change-request references', () => {
    expect(parseChangeRequestReference('#12')).toEqual({ number: 12 });
    expect(parseChangeRequestReference('!13')).toEqual({ number: 13 });
    expect(parseChangeRequestReference('https://github.com/ohpichamber/ohpichamber/pull/14')).toEqual({
      number: 14,
      identity: { provider: 'github', instance: 'github.com' },
      project: { owner: 'ohpichamber', name: 'ohpichamber' },
    });
  });

  test('rejects invalid and unrelated references', () => {
    expect(parseChangeRequestReference('0')).toBeNull();
    expect(parseChangeRequestReference('issue #12')).toBeNull();
    expect(parseChangeRequestReference('https://merge.example.com/platform/tools/project/-/merge_requests/15')).toBeNull();
    expect(parseChangeRequestReference('https://merge.example.com/group/project/-/issues/15')).toBeNull();
  });
});
