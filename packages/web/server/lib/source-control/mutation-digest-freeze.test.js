import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createMutationExecutor, digestMutationInput } from './mutation-executor.js';
import { registerProviderRoutes } from './provider-routes.js';
import { createProviderDescriptors } from './provider-descriptors.js';
import { createSourceControlProviders } from './provider-registry.js';
import { githubDescriptor } from '../github/descriptor.js';
import { createGitHubMutations } from '../github/mutations.js';

/**
 * `source-control-mutations.json` keeps `running` and `outcome-unknown`
 * records forever, and a retry with the same idempotency key must replay
 * them, not conflict. These records were written before the route shell
 * existed; their kinds and digests are frozen here as literal values, so a
 * provider moving onto the shell, or a change to how a digest is computed,
 * cannot quietly turn every retained record into a conflict.
 */
const FROZEN = {
  githubCreate: 'f6632b40999c900bee81a07d43db8ec10dca09c751974ae16fd828119dd5fc0e',
  githubReviewApprove: '28deb8fd6560413fe85aaf7bc82fb69542b6190ac2d60c09721c68d277fa5a13',
  githubReviewRequestChanges: 'f0ebd3fb413a7e9c1d2c7baab40668eb17f3f5ac3ec8cfeee68fb6505debd762',
  githubReviewApproveNoBody: '10545115bfda6624c3262370ed9f67535b2cc0166d35141fc155a89a57dcc451',
};

const ghAccount = 'occred:v1:github:one:r1';
const ghActor = { provider: 'github', instance: 'github.com', accountId: ghAccount };
const ghTarget = {
  repositoryId: 'repo-one', bindingRevision: 3, primaryRemote: 'origin',
  project: { id: 'acme/app', owner: 'acme', name: 'app' }, head: 'feature', base: 'main',
};

const persisted = [
  {
    key: 'github-create', kind: 'change-request-create', actor: ghActor, target: ghTarget,
    inputDigest: FROZEN.githubCreate, state: 'succeeded', result: { number: 12 },
  },
];

const mutationStore = () => {
  const records = new Map(persisted.map((record) => [record.key, structuredClone(record)]));
  return {
    withExecutionLock: async (_key, operation) => operation(),
    read: async (key) => records.get(key) ?? null,
    claim: async (record) => {
      const existing = records.get(record.key);
      if (existing) return { status: existing.inputDigest === record.inputDigest ? 'existing' : 'conflict', record: existing };
      records.set(record.key, { ...record, state: 'running' });
      return { status: 'claimed', record: records.get(record.key) };
    },
    complete: async () => { throw new Error('a replay never completes a record'); },
  };
};

const appWith = () => {
  // GitHub's account resolves to an Octokit that must never be called: a replay is not a write.
  const octokit = new Proxy({ ohPiChamberHost: 'github.com' }, {
    get: (target, key) => {
      if (key in target) return target[key];
      throw new Error('a replay never calls GitHub');
    },
  });
  const github = {
    getOctokitForAccountId: vi.fn(async (id) => (id === ghAccount
      ? { credentialRevision: 1, providerUserId: 'github.com#7', source: 'oauth', user: { id: 7, login: 'octo' }, octokit }
      : null)),
  };
  const providers = createSourceControlProviders({
    descriptors: createProviderDescriptors([githubDescriptor]),
    hostServices: {
      github: { modules: async () => ({ octokit: github }) },
    },
  });
  const app = express();
  app.use(express.json());
  registerProviderRoutes(app, {
    providers,
    validateMutationContext: async (body) => ({
      directory: '/repo', repositoryId: 'repo-one', provider: 'github', instance: 'github.com', accountId: ghAccount,
      bindingRevision: 3, primaryRemote: 'origin', idempotencyKey: body.idempotencyKey, target: body.target,
    }),
    mutationExecutor: createMutationExecutor({ store: mutationStore() }),
  });
  return { app, github };
};

describe('persisted mutation digests', () => {
  it('computes the frozen digests from the fields the provider has always covered', () => {
    // GitHub digests its short kind (`create`) while the record keeps `change-request-create`.
    expect(digestMutationInput({
      kind: 'create',
      actor: ghActor,
      credential: { accountId: ghAccount, credentialRevision: 1 },
      target: ghTarget,
      title: 'Title',
      headRemote: 'origin',
    })).toBe(FROZEN.githubCreate);
  });

  it('keeps the review kind and digest, which a retried review replays by', () => {
    const reviewOf = (prepare, input, target, actor, credential) => {
      const prepared = prepare({ route: '/pr/review', input, context: { primaryRemote: 'origin', target }, actor, credential });
      return { kind: prepared.kind, digest: prepared.digest(target) };
    };
    const review = (digest) => ({ kind: 'change-request-review', digest });

    const ghReviewTarget = { ...ghTarget, number: 12, headSha: 'b'.repeat(40) };
    delete ghReviewTarget.head;
    delete ghReviewTarget.base;
    const ghCredential = { accountId: ghAccount, credentialRevision: 1 };
    const github = createGitHubMutations({ descriptor: githubDescriptor }).prepare;
    expect(reviewOf(github, { verdict: 'approve', body: 'Looks good' }, ghReviewTarget, ghActor, ghCredential))
      .toEqual(review(FROZEN.githubReviewApprove));
    expect(reviewOf(github, { verdict: 'request-changes', body: 'Please fix' }, ghReviewTarget, ghActor, ghCredential))
      .toEqual(review(FROZEN.githubReviewRequestChanges));
    expect(reviewOf(github, { verdict: 'approve' }, ghReviewTarget, ghActor, ghCredential))
      .toEqual(review(FROZEN.githubReviewApproveNoBody));
  });

  it('replays a GitHub record written before the shell, without GitHub calls, naming the created pull request', async () => {
    const { app, github } = appWith();
    const create = await request(app).post('/api/source-control/github/pr/create').send({
      provider: 'github', idempotencyKey: 'github-create', title: 'Title',
      target: { project: { owner: 'acme', name: 'app' }, head: 'feature', base: 'main' },
    }).expect(200);
    expect(create.body).toEqual({
      status: 'succeeded',
      actor: { provider: 'github', instance: 'github.com', providerAccountId: 'github.com#7' },
      target: { ...ghTarget, number: 12 },
      replayed: true,
      result: {},
    });
    expect(github.getOctokitForAccountId).toHaveBeenCalledWith(ghAccount, expect.any(Object));

    const changed = await request(app).post('/api/source-control/github/pr/create').send({
      provider: 'github', idempotencyKey: 'github-create', title: 'Another title',
      target: { project: { owner: 'acme', name: 'app' }, head: 'feature', base: 'main' },
    }).expect(409);
    expect(changed.body.details?.reason).toBe('SOURCE_CONTROL_MUTATION_CONFLICT');
  });
});
