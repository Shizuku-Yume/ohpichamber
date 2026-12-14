import { expect, it, vi } from 'vitest';
import { createGitHubMutations } from './mutations.js';
import { githubDescriptor } from './descriptor.js';

it('uses each session’s current client for writes, reconciliation and cache invalidation', async () => {
  const project = { owner: 'acme', name: 'app' };
  const target = { project, number: 7 };
  const resolved = { target, providerTarget: {} };
  const alice = { accountId: 'alice' };
  const bob = { accountId: 'bob' };
  const update = vi.fn(async () => ({ data: { number: 7, title: 'Fixed' } }));
  const createReview = vi.fn(async () => ({ data: { state: 'APPROVED' } }));
  const clients = new Map([
    [alice, { rest: { issues: { update } } }],
    [bob, { rest: { pulls: { createReview } } }],
  ]);
  const invalidatePulls = vi.fn();
  const mutations = createGitHubMutations({
    descriptor: githubDescriptor, octokitOf: (session) => clients.get(session), invalidatePulls, onSucceeded: vi.fn(),
  });
  const issue = { session: alice, kind: 'issue-update', resolved, input: { title: 'Fixed' } };
  const headSha = 'b'.repeat(40);
  await Promise.all([
    mutations.perform(issue),
    mutations.perform({
      session: bob, kind: 'change-request-review', input: { verdict: 'approve' },
      resolved: { ...resolved, target: { ...target, headSha } },
    }),
  ]);
  expect(update).toHaveBeenCalledWith({ owner: 'acme', repo: 'app', issue_number: 7, title: 'Fixed' });
  expect(createReview).toHaveBeenCalledWith({
    owner: 'acme', repo: 'app', pull_number: 7, commit_id: headSha, event: 'APPROVE',
  });

  const refreshed = { rest: { issues: { get: vi.fn(async () => ({ data: { title: 'Fixed' } })) } } };
  clients.set(alice, refreshed);
  await expect(mutations.reconcile(issue)).resolves.toEqual({ state: 'succeeded', result: {} });
  await mutations.afterSuccess({ session: alice, target });
  expect(invalidatePulls).toHaveBeenCalledWith('acme', 'app', refreshed);
  expect(update).toHaveBeenCalledTimes(1);
  expect(createReview).toHaveBeenCalledTimes(1);
});
