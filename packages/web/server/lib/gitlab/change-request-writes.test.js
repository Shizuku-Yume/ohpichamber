import { describe, expect, it } from 'vitest';

import { gitlabBranchFlags } from './change-request-writes.js';

const project = (projectLevel, groupLevel) => ({
  permissions: {
    project_access: projectLevel === undefined ? null : { access_level: projectLevel },
    group_access: groupLevel === undefined ? null : { access_level: groupLevel },
  },
});

describe('GitLab branch write flags', () => {
  it.each([
    ['Planner', project(15), false],
    ['Reporter', project(20), false],
    ['Developer', project(30), true],
    ['Maintainer through the group', project(undefined, 40), true],
    ['Guest with a Developer group', project(10, 30), true],
  ])('grants branchWriteAccess for %s only from Developer up', (_role, raw, branchWriteAccess) => {
    expect(gitlabBranchFlags({}, raw).branchWriteAccess).toBe(branchWriteAccess);
  });

  it('leaves branchWriteAccess unknown when GitLab names no access level', () => {
    expect(gitlabBranchFlags({ number: 1 }, {})).toEqual({ number: 1 });
    expect(gitlabBranchFlags({ number: 1 }, project())).toEqual({ number: 1 });
  });
});
