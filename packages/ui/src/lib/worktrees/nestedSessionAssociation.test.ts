import { describe, expect, test } from 'bun:test';
import {
  findNestedSessionCandidates,
  listedLinkedWorktrees,
  NestedSessionAssociationDiscovery,
  resolveNestedAssociationOwner,
} from './nestedSessionAssociation';

const projects = [
  { id: 'app', path: '/projects/app' },
  { id: 'admin', path: '/projects/app/packages/admin' },
];

const candidateInput = (
  sessionId: string,
  directory: string,
  repository: string | null,
  options: { parentSessionId?: string; archivedAt?: number } = {},
) => ({
  session: { sessionId, parentSessionId: options.parentSessionId, archivedAt: options.archivedAt },
  directory,
  repository,
});

describe('resolveNestedAssociationOwner', () => {
  test('picks the deepest strictly-containing project and rejects the repository being the root itself', () => {
    expect(resolveNestedAssociationOwner(projects, '/projects/app/vendor/lib')).toEqual({
      projectId: 'app',
      projectRoot: '/projects/app',
    });
    expect(resolveNestedAssociationOwner(projects, '/projects/app/packages/admin/vendor/lib')).toEqual({
      projectId: 'admin',
      projectRoot: '/projects/app/packages/admin',
    });
    expect(resolveNestedAssociationOwner(projects, '/projects/app')).toBeNull();
    expect(resolveNestedAssociationOwner(projects, '/elsewhere/lib')).toBeNull();
  });
});

describe('findNestedSessionCandidates', () => {
  const known = new Set(['/projects/app', '/worktrees/app-feature']);

  test('selects root sessions in external checkouts of nested repositories', () => {
    const candidates = findNestedSessionCandidates([
      candidateInput('nested', '/tmp/lib-worktrees/feature', '/projects/app/vendor/lib'),
    ], projects, known);
    expect(candidates).toEqual([
      { id: 'nested', directory: '/tmp/lib-worktrees/feature', repository: '/projects/app/vendor/lib' },
    ]);
  });

  test('excludes sessions in the nested repository itself, admitted directories, children and archived rows', () => {
    expect(findNestedSessionCandidates([
      candidateInput('inside-repo', '/projects/app/vendor/lib', '/projects/app/vendor/lib'),
      candidateInput('inside-project', '/projects/app/other', null),
      candidateInput('in-worktree', '/worktrees/app-feature/src', null),
      candidateInput('child', '/tmp/lib-worktrees/feature', '/projects/app/vendor/lib', { parentSessionId: 'nested' }),
      candidateInput('archived', '/tmp/lib-worktrees/feature', '/projects/app/vendor/lib', { archivedAt: 1 }),
      candidateInput('no-repository', '/tmp/lib-worktrees/feature', null),
    ], projects, known)).toEqual([]);
  });

  test('excludes repositories that are a project root or outside every project', () => {
    expect(findNestedSessionCandidates([
      candidateInput('project-repo', '/tmp/wt', '/projects/app'),
      candidateInput('foreign', '/tmp/wt', '/unrelated/repo'),
    ], projects, known)).toEqual([]);
  });
});

describe('listedLinkedWorktrees', () => {
  test('reads non-prunable linked rows only when the primary row leads and matches', () => {
    expect([...listedLinkedWorktrees('/projects/app/vendor/lib', [
      { path: '/projects/app/vendor/lib' },
      { path: '/tmp/lib-worktrees/feature' },
      { path: '/tmp/lib-worktrees/pruned', prunable: true },
    ])]).toEqual(['/tmp/lib-worktrees/feature']);
  });

  test('proves nothing when the first row is prunable, missing, or a different checkout', () => {
    expect(listedLinkedWorktrees('/projects/app/vendor/lib', [
      { path: '/projects/app/vendor/lib', prunable: true },
      { path: '/tmp/lib-worktrees/feature' },
    ]).size).toBe(0);
    expect(listedLinkedWorktrees('/projects/app/vendor/lib', []).size).toBe(0);
    expect(listedLinkedWorktrees('/projects/app/vendor/lib', [
      { path: '/tmp/lib-worktrees/feature' },
      { path: '/projects/app/vendor/lib' },
    ]).size).toBe(0);
  });
});

type ListedRow = { path?: string; prunable?: boolean };

/** Awaits the discovery's own transition signals instead of the wall clock. */
const trackDiscovery = (
  list: (repository: string) => Promise<readonly ListedRow[]>,
) => {
  let waiter: (() => void) | null = null;
  const changed = () => {
    const current = waiter;
    waiter = null;
    current?.();
  };
  const nextChange = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    waiter = resolve;
    return promise;
  };
  const discovery = new NestedSessionAssociationDiscovery(list, changed);
  return { discovery, nextChange };
};

describe('NestedSessionAssociationDiscovery', () => {
  test('confirms candidates a successful listing proves and publishes their owner', async () => {
    const { discovery, nextChange } = trackDiscovery(async (repository) => (
      repository === '/projects/app/vendor/lib'
        ? [{ path: '/projects/app/vendor/lib' }, { path: '/tmp/lib-worktrees/feature' }]
        : []
    ));
    const candidates = [
      { id: 'nested', directory: '/tmp/lib-worktrees/feature', repository: '/projects/app/vendor/lib' },
      { id: 'stranger', directory: '/tmp/elsewhere', repository: '/projects/app/vendor/lib' },
    ];

    const settled = nextChange();
    discovery.reconcile(candidates, projects);
    await settled;

    const associations = discovery.associations(candidates, projects);
    expect(associations.get('nested')).toEqual({
      projectId: 'app',
      projectRoot: '/projects/app',
      directory: '/tmp/lib-worktrees/feature',
    });
    expect(associations.has('stranger')).toBe(false);
  });

  test('keeps confirmations of a failed reread and drops them when a success omits the checkout', async () => {
    let rows: readonly ListedRow[] = [
      { path: '/projects/app/vendor/lib' },
      { path: '/tmp/lib-worktrees/feature' },
    ];
    let fail = false;
    const { discovery, nextChange } = trackDiscovery(async () => {
      if (fail) throw new Error('git unavailable');
      return rows;
    });
    const candidates = [
      { id: 'nested', directory: '/tmp/lib-worktrees/feature', repository: '/projects/app/vendor/lib' },
    ];

    let settled = nextChange();
    discovery.reconcile(candidates, projects);
    await settled;
    expect(discovery.associations(candidates, projects).has('nested')).toBe(true);

    fail = true;
    settled = nextChange();
    discovery.invalidate(new Set(['/projects/app/vendor/lib']), candidates, projects);
    await settled;
    expect(discovery.associations(candidates, projects).has('nested')).toBe(true);

    fail = false;
    rows = [{ path: '/projects/app/vendor/lib' }];
    settled = nextChange();
    discovery.invalidate(new Set(['/projects/app/vendor/lib']), candidates, projects);
    await settled;
    expect(discovery.associations(candidates, projects).has('nested')).toBe(false);
  });

  test('drops the association when the owning project is removed', async () => {
    const { discovery, nextChange } = trackDiscovery(async () => [
      { path: '/projects/app/vendor/lib' },
      { path: '/tmp/lib-worktrees/feature' },
    ]);
    const candidates = [
      { id: 'nested', directory: '/tmp/lib-worktrees/feature', repository: '/projects/app/vendor/lib' },
    ];

    const settled = nextChange();
    discovery.reconcile(candidates, projects);
    await settled;
    expect(discovery.associations(candidates, projects).has('nested')).toBe(true);
    expect(discovery.associations(candidates, []).has('nested')).toBe(false);
  });

  test('stops publishing after disposal even when the read resolves late', async () => {
    const { promise, resolve } = Promise.withResolvers<readonly ListedRow[]>();
    const { discovery } = trackDiscovery(() => promise);
    const candidates = [
      { id: 'nested', directory: '/tmp/lib-worktrees/feature', repository: '/projects/app/vendor/lib' },
    ];
    discovery.reconcile(candidates, projects);
    discovery.dispose();
    resolve([{ path: '/projects/app/vendor/lib' }, { path: '/tmp/lib-worktrees/feature' }]);
    await promise;
    expect(discovery.associations(candidates, projects).has('nested')).toBe(false);
  });
});
