import { describe, expect, test } from 'bun:test';
import {
  HostGitBranchListSchema,
  HostGitCheckoutTrustSchema,
  HostGitContributorDestinationCandidatesSchema,
  HostGitContributorDestinationSchema,
  HostGitHydrationSchema,
  HostGitRedactedEndpointSchema,
  HostGitNetworkOperationPlanSchema,
  HostGitNetworkOperationSnapshotSchema,
  HostGitStatusBatchEntrySchema,
  HostGitStatusSchema,
  HostGitWorktreeBootstrapStatusSchema,
  HostGitWorktreeInfoSchema,
  HostGitWorktreeListSchema,
} from './host-git.ts';

const fingerprint = 'a'.repeat(43);
const sshFingerprint = `SHA256:${'A'.repeat(43)}`;
const sha = 'a'.repeat(40);
const endpoint = { displayUrl: 'https://example.com/owner/repo.git', fingerprint };
const remote = { name: 'origin', endpoint };
const authority = { repositoryId: 'repo-1', bindingRevision: 3, configRevision: 'cfg-1' };
const runtimeIdentity = { id: 'runtime-1', platform: 'web' };
const transport = { mode: 'managed', verification: { status: 'verified', method: 'credential' } };

const pushTarget = {
  operation: 'push',
  ...authority,
  remote,
  sourceRef: 'refs/heads/main',
  destinationRef: 'refs/heads/main',
};

const plannedOperation = {
  operationId: 'git_op-1',
  runtimeIdentity,
  transport,
  target: pushTarget,
  completedSteps: [],
  state: 'planned',
};

const statusPayload = {
  current: 'main',
  tracking: 'origin/main',
  unborn: false,
  ahead: 2,
  behind: 1,
  aheadBase: null,
  files: [{ path: 'src/a.ts', index: 'M', working_dir: ' ' }],
  isClean: false,
  diffStats: {
    staged: { 'src/a.ts': { insertions: 3, deletions: 1 } },
    working: {},
  },
  mergeInProgress: null,
  rebaseInProgress: null,
};

describe('host git status wire schema', () => {
  test('round-trips a full status payload', () => {
    expect(HostGitStatusSchema.parse(statusPayload)).toEqual(statusPayload);
    expect(HostGitStatusSchema.parse({
      ...statusPayload,
      aheadBase: 'origin/main',
      upstreamComparison: { remote: 'upstream', branch: 'main', ahead: 4, behind: 0 },
      mergeInProgress: { head: 'abc1234', message: 'Merge branch x' },
      rebaseInProgress: { headName: 'main', onto: 'abc1234' },
    })).toBeTruthy();
  });

  test('round-trips detached and unborn representations', () => {
    expect(HostGitStatusSchema.parse({ ...statusPayload, current: 'HEAD' })).toBeTruthy();
    expect(HostGitStatusSchema.parse({ ...statusPayload, current: null, tracking: null })).toBeTruthy();
    expect(HostGitStatusSchema.parse({ ...statusPayload, unborn: true })).toBeTruthy();
  });

  test('rejects a missing aheadBase or non-string current', () => {
    const { aheadBase: _aheadBase, ...withoutAheadBase } = statusPayload;
    expect(HostGitStatusSchema.safeParse(withoutAheadBase).success).toBe(false);
    expect(HostGitStatusSchema.safeParse({ ...statusPayload, current: 0 }).success).toBe(false);
    expect(HostGitStatusSchema.safeParse({ ...statusPayload, aheadBase: undefined }).success).toBe(false);
  });

  test('round-trips a light-mode status payload without diff stats', () => {
    const { diffStats: _diffStats, ...light } = statusPayload;
    expect(HostGitStatusSchema.parse(light)).toEqual(light);
  });

  test('rejects a payload with a renamed field', () => {
    const { tracking: _tracking, ...withoutTracking } = statusPayload;
    const renamed = { ...withoutTracking, upstream: 'origin/main' };
    const result = HostGitStatusSchema.safeParse(renamed);
    expect(result.success).toBe(false);
  });

  test('rejects a renamed file entry field and unknown extra keys', () => {
    const renamedFile = {
      ...statusPayload,
      files: [{ path: 'src/a.ts', index: 'M', workingDir: ' ' }],
    };
    expect(HostGitStatusSchema.safeParse(renamedFile).success).toBe(false);
    expect(HostGitStatusSchema.safeParse({ ...statusPayload, extra: true }).success).toBe(false);
    expect(HostGitStatusSchema.safeParse({
      ...statusPayload,
      files: [{ path: 'src/a.ts', index: 'M', working_dir: ' ', previousPath: 'src/b.ts' }],
    }).success).toBe(true);
  });

  test('rejects wrong primitive types on hot fields', () => {
    expect(HostGitStatusSchema.safeParse({ ...statusPayload, ahead: '2' }).success).toBe(false);
    expect(HostGitStatusSchema.safeParse({ ...statusPayload, isClean: 'false' }).success).toBe(false);
    expect(HostGitStatusSchema.safeParse({ ...statusPayload, tracking: undefined }).success).toBe(false);
    expect(HostGitStatusSchema.safeParse({ ...statusPayload, ahead: -1 }).success).toBe(false);
  });

  test('status batch entries accept success and error rows and reject malformed ones', () => {
    expect(HostGitStatusBatchEntrySchema.safeParse({
      directory: '/repo', status: statusPayload, isGitRepository: true,
    }).success).toBe(true);
    expect(HostGitStatusBatchEntrySchema.safeParse({
      directory: '/repo', error: 'fatal: not a git repository', code: null,
    }).success).toBe(true);
    expect(HostGitStatusBatchEntrySchema.safeParse({
      directory: '/repo', status: statusPayload, isGitRepository: true, extra: 1,
    }).success).toBe(false);
    expect(HostGitStatusBatchEntrySchema.safeParse({
      directory: '/repo', error: 'x', code: null, trailing: true,
    }).success).toBe(false);
  });
});

describe('host git branches wire schema', () => {
  test('round-trips the branches payload', () => {
    const branches = {
      all: ['main', 'remotes/origin/main'],
      current: 'main',
      branches: {
        main: { current: true, name: 'main', commit: sha, label: 'main' },
        'remotes/origin/main': { current: false, name: 'remotes/origin/main', commit: sha, label: 'remotes/origin/main' },
      },
      defaultBranches: { origin: 'main' },
    };
    expect(HostGitBranchListSchema.parse(branches)).toEqual(branches);
    expect(HostGitBranchListSchema.safeParse({ ...branches, extra: true }).success).toBe(false);
    const { current: _current, ...missing } = branches;
    expect(HostGitBranchListSchema.safeParse(missing).success).toBe(false);
  });
});

describe('host git worktree wire schema', () => {
  test('round-trips plain, pinned and contributor worktrees', () => {
    const plain = { head: sha, name: 'repo', branch: 'main', path: '/repos/repo' };
    expect(HostGitWorktreeInfoSchema.parse(plain)).toEqual(plain);
    const pinned = {
      ...plain,
      prunable: true,
      title: 'Task',
      pinnedAt: 1774201002000,
      pinList: 'team-a',
      integrateCheckout: true,
    };
    expect(HostGitWorktreeInfoSchema.parse(pinned)).toEqual(pinned);
    const contributor = {
      ...plain,
      provenance: {
        kind: 'contributor-fork',
        revision: 2,
        trust: 'untrusted',
        push: 'destination-selection-required',
      },
    };
    expect(HostGitWorktreeInfoSchema.parse(contributor)).toEqual(contributor);
    expect(HostGitWorktreeListSchema.parse([plain, contributor])).toHaveLength(2);
  });

  test('rejects renamed and malformed worktree fields', () => {
    const plain = { head: sha, name: 'repo', branch: 'main', path: '/repos/repo' };
    expect(HostGitWorktreeInfoSchema.safeParse({ ...plain, pinList: 'has spaces' }).success).toBe(false);
    expect(HostGitWorktreeInfoSchema.safeParse({ ...plain, pinnedAt: 0 }).success).toBe(false);
    expect(HostGitWorktreeInfoSchema.safeParse({ ...plain, extra: true }).success).toBe(false);
    const renamed = { head: sha, name: 'repo', branch: 'main', worktree: '/repos/repo' };
    expect(HostGitWorktreeInfoSchema.safeParse(renamed).success).toBe(false);
  });
});

describe('host git network operation schemas', () => {
  test('round-trips a planned push operation', () => {
    expect(HostGitNetworkOperationSnapshotSchema.parse(plannedOperation)).toEqual(plannedOperation);
    expect(HostGitNetworkOperationPlanSchema.parse(plannedOperation)).toEqual(plannedOperation);
  });

  test('plan schema rejects terminal state and extra keys', () => {
    expect(HostGitNetworkOperationPlanSchema.safeParse({ ...plannedOperation, state: 'running' }).success).toBe(false);
    expect(HostGitNetworkOperationPlanSchema.safeParse({ ...plannedOperation, createdAt: 1 }).success).toBe(false);
  });

  test('snapshot rejects server-internal bookkeeping fields', () => {
    expect(HostGitNetworkOperationSnapshotSchema.safeParse({ ...plannedOperation, createdAt: 1 }).success).toBe(false);
    expect(HostGitNetworkOperationSnapshotSchema.safeParse({ ...plannedOperation, finishedAt: null }).success).toBe(false);
  });

  test('enforces per-state error code allowlists', () => {
    const failed = { ...plannedOperation, state: 'failed', error: { code: 'TRANSPORT_FAILED', message: 'broken' } };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(failed).success).toBe(true);
    expect(HostGitNetworkOperationSnapshotSchema.safeParse({
      ...failed, error: { code: 'CONFLICT', message: 'x' },
    }).success).toBe(false);
    const cancelled = { ...plannedOperation, state: 'cancelled', error: { code: 'CANCELLED', message: 'x' } };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(cancelled).success).toBe(true);
    expect(HostGitNetworkOperationSnapshotSchema.safeParse({
      ...cancelled, error: { code: 'UNKNOWN', message: 'x' },
    }).success).toBe(false);
    expect(HostGitNetworkOperationSnapshotSchema.safeParse({
      ...plannedOperation, state: 'outcome-unknown', error: { code: 'OUTCOME_UNKNOWN', message: 'x' },
    }).success).toBe(true);
    expect(HostGitNetworkOperationSnapshotSchema.safeParse({
      ...plannedOperation, state: 'conflicted', error: { code: 'STALE_CONFIG', message: 'x' },
    }).success).toBe(true);
  });

  test('round-trips every target variant', () => {
    const targets = [
      pushTarget,
      { ...pushTarget, forceWithLease: { expectedRemoteSha: sha }, configureUpstream: true },
      { operation: 'fetch', ...authority, remote, sourceRef: 'refs/heads/main', destinationRef: 'refs/remotes/origin/main' },
      { operation: 'fetch', fetchScope: 'ref', ...authority, remote, sourceRef: 'refs/heads/main', destinationRef: 'refs/remotes/origin/main' },
      { operation: 'fetch', fetchScope: 'remote', ...authority, remote, force: false },
      { operation: 'pull', ...authority, remote, sourceRef: 'refs/heads/main', destinationRef: 'refs/heads/main' },
      { operation: 'delete-remote-branch', ...authority, remote, destinationRef: 'refs/heads/topic' },
      {
        operation: 'checkout-hydration',
        ...authority,
        remote,
        requirements: [{ kind: 'submodule', path: 'vendor/lib', endpoint }],
      },
      {
        operation: 'sync',
        ...authority,
        fetch: { name: 'origin', endpoint, sourceRef: 'refs/heads/main', destinationRef: 'refs/remotes/origin/main' },
        pull: { destinationRef: 'refs/heads/main' },
        push: { name: 'origin', endpoint, sourceRef: 'refs/heads/main', destinationRef: 'refs/heads/main' },
      },
      {
        operation: 'clone',
        remote: endpoint,
        destination: { displayName: 'repo', fingerprint },
      },
    ];
    for (const target of targets) {
      const syncTransport = target.operation === 'sync'
        ? { fetch: transport, push: transport }
        : transport;
      const operation = { ...plannedOperation, target, transport: syncTransport };
      expect(HostGitNetworkOperationSnapshotSchema.safeParse(operation).success).toBe(true);
    }
  });

  test('rejects transport and target mismatches', () => {
    const syncTarget = {
      operation: 'sync',
      ...authority,
      fetch: { name: 'origin', endpoint, sourceRef: 'refs/heads/main', destinationRef: 'refs/remotes/origin/main' },
      pull: { destinationRef: 'refs/heads/main' },
      push: { name: 'origin', endpoint, sourceRef: 'refs/heads/main', destinationRef: 'refs/heads/main' },
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse({ ...plannedOperation, target: syncTarget }).success).toBe(false);
    expect(HostGitNetworkOperationSnapshotSchema.safeParse({
      ...plannedOperation, transport: { fetch: transport, push: transport },
    }).success).toBe(false);
  });

  test('sync terminal operations require step results with matching errors', () => {
    const syncTarget = {
      operation: 'sync',
      ...authority,
      fetch: { name: 'origin', endpoint, sourceRef: 'refs/heads/main', destinationRef: 'refs/remotes/origin/main' },
      pull: { destinationRef: 'refs/heads/main' },
      push: { name: 'origin', endpoint, sourceRef: 'refs/heads/main', destinationRef: 'refs/heads/main' },
    };
    const syncBase = {
      ...plannedOperation,
      target: syncTarget,
      transport: { fetch: transport, push: transport },
    };
    const missing = { ...syncBase, state: 'succeeded' };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(missing).success).toBe(false);
    const withSteps = {
      ...missing,
      stepResults: [
        { step: 'fetch', status: 'succeeded' },
        { step: 'pull', status: 'failed', error: { code: 'TRANSPORT_FAILED', message: 'x' } },
        { step: 'push', status: 'skipped' },
      ],
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(withSteps).success).toBe(true);
    const brokenStep = {
      ...missing,
      stepResults: [
        { step: 'fetch', status: 'succeeded' },
        { step: 'pull', status: 'failed' },
        { step: 'push', status: 'skipped' },
      ],
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(brokenStep).success).toBe(false);
    const nonSync = { ...plannedOperation, stepResults: withSteps.stepResults };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(nonSync).success).toBe(false);
    const reordered = {
      ...missing,
      stepResults: [
        { step: 'pull', status: 'succeeded' },
        { step: 'fetch', status: 'succeeded' },
        { step: 'push', status: 'skipped' },
      ],
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(reordered).success).toBe(false);
  });

  test('enforces hydration summary consistency', () => {
    const hydration = {
      status: 'failed',
      submodules: [{ path: 'vendor/lib', status: 'failed', endpoint, error: { code: 'TRANSPORT_FAILED', message: 'x' } }],
      lfs: [],
    };
    expect(HostGitHydrationSchema.safeParse(hydration).success).toBe(true);
    expect(HostGitHydrationSchema.safeParse({ ...hydration, status: 'succeeded' }).success).toBe(false);
    expect(HostGitHydrationSchema.safeParse({
      ...hydration,
      submodules: [{ path: 'vendor/lib', status: 'failed', endpoint }],
    }).success).toBe(false);
    const notNeeded = { status: 'not-needed', submodules: [], lfs: [] };
    expect(HostGitHydrationSchema.safeParse(notNeeded).success).toBe(true);
  });

  test('accepts local checkout transport reasons and ssh-key actors', () => {
    const actionsOperation = {
      ...plannedOperation,
      target: { operation: 'checkout-hydration', ...authority, remote, requirements: [] },
      transport: { mode: 'system', verification: { status: 'unverified', reason: 'local-checkout-actions' } },
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(actionsOperation).success).toBe(true);
    const actorOperation = {
      ...plannedOperation,
      transport: {
        mode: 'managed',
        verification: { status: 'verified', method: 'credential' },
        actor: { kind: 'ssh-key', fingerprint: sshFingerprint },
      },
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(actorOperation).success).toBe(true);
    const providerActor = {
      ...plannedOperation,
      transport: {
        mode: 'managed',
        verification: { status: 'verified', method: 'credential' },
        actor: { kind: 'provider', provider: 'github', instance: 'https://github.com', accountId: 'acct-1', login: 'user' },
      },
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(providerActor).success).toBe(true);
  });

  test('round-trips server-side checkout-actions and contributor-fetch targets', () => {
    const checkoutActions = {
      ...plannedOperation,
      target: { operation: 'checkout-actions' },
      transport: { mode: 'system', verification: { status: 'unverified', reason: 'local-checkout-actions' } },
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(checkoutActions).success).toBe(true);
    const contributorFetch = {
      ...plannedOperation,
      target: {
        operation: 'contributor-fetch',
        remote,
        sourceRef: 'refs/heads/main',
        destinationRef: 'refs/heads/contrib/main',
      },
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(contributorFetch).success).toBe(true);
  });

  test('round-trips a null transport internal hydration snapshot', () => {
    const internal = {
      ...plannedOperation,
      transport: null,
      target: { operation: 'checkout-hydration' },
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(internal).success).toBe(true);
    expect(HostGitNetworkOperationSnapshotSchema.safeParse({
      ...internal,
      target: { operation: 'checkout-hydration', ...authority, remote, requirements: [] },
    }).success).toBe(false);
  });

  test('rejects malformed operation identifiers and endpoints', () => {
    expect(HostGitNetworkOperationSnapshotSchema.safeParse({ ...plannedOperation, operationId: 'bad id' }).success).toBe(false);
    const credentialed = {
      ...plannedOperation,
      target: {
        ...pushTarget,
        remote: { name: 'origin', endpoint: { displayUrl: 'https://user:pw@example.com/x.git', fingerprint } },
      },
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(credentialed).success).toBe(false);
  });

  test('accepts loopback http display endpoints and rejects non-loopback http', () => {
    const withDisplayUrl = (displayUrl: string) => ({
      ...plannedOperation,
      target: {
        ...pushTarget,
        remote: { name: 'origin', endpoint: { displayUrl, fingerprint } },
      },
    });
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(withDisplayUrl('http://127.0.0.1:3000/owner/repo.git')).success).toBe(true);
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(withDisplayUrl('http://localhost:3000/owner/repo.git')).success).toBe(true);
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(withDisplayUrl('http://[::1]:3000/owner/repo.git')).success).toBe(true);
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(withDisplayUrl('http://example.com/owner/repo.git')).success).toBe(false);
  });

  test('parse output never transforms bounded strings', () => {
    const parsed = HostGitNetworkOperationSnapshotSchema.parse(plannedOperation);
    expect(parsed).toEqual(plannedOperation);
    const padded = {
      ...plannedOperation,
      target: { ...pushTarget, remote: { name: ' origin ', endpoint } },
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(padded).success).toBe(false);
  });

  test('accepts a conflicted snapshot carrying STALE_BINDING with its hydration part', () => {
    const conflicted = {
      ...plannedOperation,
      state: 'conflicted',
      error: { code: 'STALE_BINDING', message: 'Source control binding changed' },
      hydration: {
        status: 'failed',
        submodules: [],
        lfs: [{ path: '.', status: 'failed', endpoint, error: { code: 'STALE_BINDING', message: 'Source control binding changed' } }],
      },
    };
    expect(HostGitNetworkOperationSnapshotSchema.safeParse(conflicted).success).toBe(true);
    expect(HostGitNetworkOperationSnapshotSchema.safeParse({
      ...conflicted, state: 'failed',
    }).success).toBe(false);
  });
});

describe('host git contributor destination schemas', () => {
  test('round-trips the selection and candidate payloads', () => {
    const selection = {
      selectionId: 'sel-1',
      provenanceRevision: 2,
      sourceSha: sha,
      expiresInMs: 15 * 60 * 1000,
    };
    expect(HostGitContributorDestinationSchema.parse(selection)).toEqual(selection);
    expect(HostGitContributorDestinationSchema.safeParse({ ...selection, expiresInMs: 15 * 60 * 1000 + 1 }).success).toBe(false);

    expect(HostGitContributorDestinationCandidatesSchema.parse({ kind: 'ordinary' })).toEqual({ kind: 'ordinary' });
    const contributor = {
      kind: 'contributor',
      repositoryId: 'repo-1',
      bindingRevision: 1,
      configRevision: 'cfg-1',
      provenanceRevision: 2,
      candidates: [{
        remote: { name: 'origin', endpoint: { displayUrl: 'https://example.com/o/r.git', fingerprint } },
        transportMode: 'managed',
        classification: 'contributor-fork',
      }],
    };
    expect(HostGitContributorDestinationCandidatesSchema.parse(contributor)).toEqual(contributor);
    expect(HostGitContributorDestinationCandidatesSchema.safeParse({ ...contributor, extra: 1 }).success).toBe(false);
  });
});

describe('host git checkout trust and bootstrap schemas', () => {
  test('round-trips the checkout trust inspection payload', () => {
    const trust = {
      state: 'awaiting-trust',
      digest: fingerprint,
      actions: [
        { kind: 'post-checkout-hook', label: 'post-checkout' },
        { kind: 'project-start-command', label: 'npm run dev' },
      ],
    };
    expect(HostGitCheckoutTrustSchema.parse(trust)).toEqual(trust);
    expect(HostGitCheckoutTrustSchema.safeParse({ ...trust, state: 'trusted' }).success).toBe(false);
  });

  test('enforces bootstrap failure detail pairing', () => {
    const ready = {
      status: 'ready',
      phase: 'setup-ready',
      error: null,
      updatedAt: 1774201002000,
    };
    expect(HostGitWorktreeBootstrapStatusSchema.parse(ready)).toEqual(ready);
    const failed = {
      status: 'failed',
      error: 'setup failed',
      errorCode: 'TIMEOUT',
      updatedAt: 1774201002000,
      hydration: { status: 'not-needed', submodules: [], lfs: [] },
    };
    expect(HostGitWorktreeBootstrapStatusSchema.parse(failed)).toEqual(failed);
    expect(HostGitWorktreeBootstrapStatusSchema.safeParse({ ...ready, errorCode: 'TIMEOUT' }).success).toBe(false);
    expect(HostGitWorktreeBootstrapStatusSchema.safeParse({ ...ready, hydration: failed.hydration }).success).toBe(false);
  });
});


test('accepts only interior underscores in SCP aliases without relaxing path or credential guards', () => {
  const accepts = (displayUrl: string) => HostGitRedactedEndpointSchema.safeParse({ displayUrl, fingerprint }).success;
  expect(accepts('git@mirror_1:org/repo.git')).toBe(true);
  for (const value of ['_mirror:org/repo', 'mirror_:org/repo', 'mirror_1:-option', 'mirror_1:../repo',
    'mirror_1:org/repo?token=unsafe', 'https://user:password@example.com/repo']) {
    expect(accepts(value)).toBe(false);
  }
});
