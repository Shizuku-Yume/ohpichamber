import { describe, expect, it } from 'vitest';
import { allowsTopLevelProjects, joinProjectPath, splitProjectPath } from './project-path.js';

describe('project paths', () => {
  it('splits on the last slash and joins back', () => {
    expect(splitProjectPath('team/app/sub')).toEqual({ owner: 'team/app', name: 'sub' });
    expect(splitProjectPath('demo')).toEqual({ owner: '', name: 'demo' });
    expect(joinProjectPath('team/app', 'sub')).toBe('team/app/sub');
    expect(joinProjectPath('', 'demo')).toBe('demo');
    // Only a path-form provider hosts top-level projects; owner/name and
    // namespace/name forms keep requiring an owner.
    expect(allowsTopLevelProjects({ repositoryPath: 'path' })).toBe(true);
    for (const form of ['owner/name', 'namespace/name']) expect(allowsTopLevelProjects({ repositoryPath: form })).toBe(false);
    expect(allowsTopLevelProjects(null)).toBe(false);
  });
});
