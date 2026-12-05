import { describe, expect, test } from 'bun:test';
import {
  HostGitBranchListSchema,
  HostGitBranchMutationResultSchema,
  HostGitBranchPushStatusSchema,
  HostGitCanonicalWorktreeStateSchema,
  HostGitChangeIdResultSchema,
  HostGitCheckoutTrustDecisionSchema,
  HostGitCheckoutTrustSchema,
  HostGitCommitFileDiffSchema,
  HostGitCommitResultSchema,
  HostGitConflictDetailsSchema,
  HostGitContributorDestinationCandidatesSchema,
  HostGitContributorDestinationSchema,
  HostGitHydrationSchema,
  HostGitNetworkOperationPlanSchema,
  HostGitNetworkOperationSnapshotSchema,
  HostGitSequencerResultSchema,
  HostGitStashFileCountsSchema,
  HostGitStashListSchema,
  HostGitStashPushResultSchema,
  HostGitStashRefResultSchema,
  HostGitStatusBatchEntrySchema,
  HostGitStatusSchema,
  HostGitSuccessResultSchema,
  HostGitValidateDirectoryResultSchema,
  HostGitWorktreeArchiveDeleteResultSchema,
  HostGitWorktreeArchiveListSchema,
  HostGitWorktreeArchiveRestoreResultSchema,
  HostGitWorktreeArchiveSchema,
  HostGitWorktreeBootstrapStatusSchema,
  HostGitWorktreeCreateResultSchema,
  HostGitWorktreeInfoSchema,
  HostGitWorktreeListSchema,
  HostGitWorktreePinResultSchema,
  HostGitWorktreePreviewResultSchema,
  HostGitWorktreeSnapshotResultSchema,
  HostGitWorktreeTitleResultSchema,
  HostGitWorktreeValidationResultSchema,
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

describe('host git mutation response schemas', () => {
  const bootstrapPending = {
    status: 'pending',
    phase: 'directory-created',
    error: null,
    updatedAt: 1774201002000,
  };

  describe('HostGitCommitResultSchema', () => {
    const result = {
      success: true,
      commit: 'a'.repeat(40),
      branch: 'main',
      summary: { changes: 3, insertions: 10, deletions: 2 },
    };
    test('accepts a full commit result', () => {
      expect(HostGitCommitResultSchema.parse(result)).toEqual(result);
      expect(HostGitCommitResultSchema.parse({ ...result, changeId: `I${'b'.repeat(40)}`, notes: true })).toBeTruthy();
      expect(HostGitCommitResultSchema.parse({ ...result, summary: { changes: 0, insertions: 0, deletions: 0 } })).toBeTruthy();
    });
    test('rejects missing summary, renamed fields, extra keys and malformed changeId', () => {
      const { summary: _summary, ...withoutSummary } = result;
      expect(HostGitCommitResultSchema.safeParse(withoutSummary).success).toBe(false);
      const { branch: _branch, ...withoutBranch } = result;
      expect(HostGitCommitResultSchema.safeParse({ ...withoutBranch, branchName: 'main' }).success).toBe(false);
      expect(HostGitCommitResultSchema.safeParse({ ...result, extras: [] }).success).toBe(false);
      expect(HostGitCommitResultSchema.safeParse({ ...result, changeId: 'not-a-change-id' }).success).toBe(false);
      expect(HostGitCommitResultSchema.safeParse({ ...result, summary: { changes: '3', insertions: 10, deletions: 2 } }).success).toBe(false);
      expect(HostGitCommitResultSchema.safeParse({ ...result, notes: false }).success).toBe(false);
    });
  });

  describe('HostGitSuccessResultSchema', () => {
    test('accepts a success result and rejects malformed payloads', () => {
      expect(HostGitSuccessResultSchema.parse({ success: true })).toEqual({ success: true });
      expect(HostGitSuccessResultSchema.safeParse({ success: 'true' }).success).toBe(false);
      expect(HostGitSuccessResultSchema.safeParse({}).success).toBe(false);
      expect(HostGitSuccessResultSchema.safeParse({ success: true, branch: 'main' }).success).toBe(false);
    });
  });

  describe('HostGitBranchMutationResultSchema', () => {
    test('accepts branch mutation results and rejects malformed payloads', () => {
      expect(HostGitBranchMutationResultSchema.parse({ success: true, branch: 'feature' })).toEqual({ success: true, branch: 'feature' });
      expect(HostGitBranchMutationResultSchema.safeParse({ success: true }).success).toBe(false);
      expect(HostGitBranchMutationResultSchema.safeParse({ success: true, branch: 42 }).success).toBe(false);
      expect(HostGitBranchMutationResultSchema.safeParse({ success: true, branch: 'feature', oldName: 'x' }).success).toBe(false);
    });
  });

  describe('HostGitSequencerResultSchema', () => {
    test('accepts success and conflict shapes', () => {
      expect(HostGitSequencerResultSchema.parse({ success: true, conflict: false })).toEqual({ success: true, conflict: false });
      expect(HostGitSequencerResultSchema.parse({ success: false, conflict: true, conflictFiles: ['a.ts'] })).toBeTruthy();
      expect(HostGitSequencerResultSchema.parse({ success: false, conflict: true, conflictFiles: [] })).toBeTruthy();
    });
    test('rejects missing conflict, conflictFiles without conflict, and wrong types', () => {
      expect(HostGitSequencerResultSchema.safeParse({ success: true }).success).toBe(false);
      expect(HostGitSequencerResultSchema.safeParse({ success: true, conflict: false, conflictFiles: ['a.ts'] }).success).toBe(false);
      expect(HostGitSequencerResultSchema.safeParse({ success: 'yes', conflict: false }).success).toBe(false);
      expect(HostGitSequencerResultSchema.safeParse({ success: false, conflict: true, conflictFiles: 'a.ts' }).success).toBe(false);
      expect(HostGitSequencerResultSchema.safeParse({ success: true, conflict: false, output: 'x' }).success).toBe(false);
    });
  });

  describe('HostGitStashPushResultSchema', () => {
    const result = { success: true, created: true, message: 'stash message', output: 'Saved working directory' };
    test('accepts a stash push result and rejects malformed payloads', () => {
      expect(HostGitStashPushResultSchema.parse(result)).toEqual(result);
      expect(HostGitStashPushResultSchema.parse({ ...result, created: false, output: '' })).toBeTruthy();
      const { output: _output, ...withoutOutput } = result;
      expect(HostGitStashPushResultSchema.safeParse(withoutOutput).success).toBe(false);
      expect(HostGitStashPushResultSchema.safeParse({ ...result, created: 'yes' }).success).toBe(false);
      expect(HostGitStashPushResultSchema.safeParse({ ...result, ref: 'stash@{0}' }).success).toBe(false);
    });
  });

  describe('HostGitStashRefResultSchema', () => {
    test('accepts a stash ref result and rejects malformed payloads', () => {
      expect(HostGitStashRefResultSchema.parse({ success: true, ref: 'stash@{0}' })).toEqual({ success: true, ref: 'stash@{0}' });
      expect(HostGitStashRefResultSchema.safeParse({ success: true }).success).toBe(false);
      expect(HostGitStashRefResultSchema.safeParse({ success: true, ref: 0 }).success).toBe(false);
      expect(HostGitStashRefResultSchema.safeParse({ success: true, ref: 'stash@{0}', dropped: true }).success).toBe(false);
    });
  });

  describe('HostGitStashListSchema', () => {
    const entry = { ref: 'stash@{0}', message: 'wip', relativeTime: '2 hours ago', hash: 'a'.repeat(40) };
    test('accepts a stash list and rejects malformed payloads', () => {
      expect(HostGitStashListSchema.parse({ stashes: [entry] })).toEqual({ stashes: [entry] });
      expect(HostGitStashListSchema.parse({ stashes: [] })).toEqual({ stashes: [] });
      expect(HostGitStashListSchema.safeParse({ stashes: [{ ...entry, relativeTime: 3 }] }).success).toBe(false);
      expect(HostGitStashListSchema.safeParse({ stashes: [{ ...entry, ref: '' }] }).success).toBe(false);
      const { hash: _hash, ...withoutHash } = entry;
      expect(HostGitStashListSchema.safeParse({ stashes: [withoutHash] }).success).toBe(false);
      expect(HostGitStashListSchema.safeParse({ stashes: [{ ...entry, extra: 1 }] }).success).toBe(false);
    });
  });

  describe('HostGitStashFileCountsSchema', () => {
    test('accepts file counts and rejects malformed payloads', () => {
      expect(HostGitStashFileCountsSchema.parse({ counts: { 'stash@{0}': 3 } })).toEqual({ counts: { 'stash@{0}': 3 } });
      expect(HostGitStashFileCountsSchema.parse({ counts: {} })).toEqual({ counts: {} });
      expect(HostGitStashFileCountsSchema.safeParse({ counts: { 'stash@{0}': '3' } }).success).toBe(false);
      expect(HostGitStashFileCountsSchema.safeParse({}).success).toBe(false);
    });
  });

  describe('HostGitBranchPushStatusSchema', () => {
    test('accepts branch push status counts and rejects malformed payloads', () => {
      expect(HostGitBranchPushStatusSchema.parse({ counts: { main: 2 } })).toEqual({ counts: { main: 2 } });
      expect(HostGitBranchPushStatusSchema.safeParse({ counts: { main: 0 } }).success).toBe(false);
      expect(HostGitBranchPushStatusSchema.safeParse({ counts: { main: 'ahead' } }).success).toBe(false);
      expect(HostGitBranchPushStatusSchema.safeParse({ counts: { main: 2 }, branches: [] }).success).toBe(false);
    });
  });

  describe('HostGitChangeIdResultSchema', () => {
    const result = { sha: 'a'.repeat(40), changeId: `I${'b'.repeat(40)}` };
    test('accepts a change-id result and rejects malformed payloads', () => {
      expect(HostGitChangeIdResultSchema.parse(result)).toEqual(result);
      expect(HostGitChangeIdResultSchema.safeParse({ ...result, sha: result.sha.toUpperCase() }).success).toBe(false);
      expect(HostGitChangeIdResultSchema.safeParse({ ...result, sha: 'abc123' }).success).toBe(false);
      expect(HostGitChangeIdResultSchema.safeParse({ ...result, changeId: 'b'.repeat(40) }).success).toBe(false);
      const { changeId: _changeId, ...withoutChangeId } = result;
      expect(HostGitChangeIdResultSchema.safeParse(withoutChangeId).success).toBe(false);
      expect(HostGitChangeIdResultSchema.safeParse({ ...result, branch: 'main' }).success).toBe(false);
    });
  });

  describe('HostGitConflictDetailsSchema', () => {
    const result = {
      statusPorcelain: 'UU a.ts',
      unmergedFiles: ['a.ts'],
      diff: 'diff --git a/a.ts b/a.ts',
      headInfo: 'MERGE_HEAD: abc',
      operation: 'merge',
    };
    test('accepts conflict details and rejects malformed payloads', () => {
      expect(HostGitConflictDetailsSchema.parse(result)).toEqual(result);
      expect(HostGitConflictDetailsSchema.parse({ ...result, operation: 'rebase', unmergedFiles: [] })).toBeTruthy();
      const { operation: _operation, ...withoutOperation } = result;
      expect(HostGitConflictDetailsSchema.safeParse(withoutOperation).success).toBe(false);
      expect(HostGitConflictDetailsSchema.safeParse({ ...result, unmergedFiles: 'a.ts' }).success).toBe(false);
      expect(HostGitConflictDetailsSchema.safeParse({ ...result, operation: 'cherry-pick' }).success).toBe(false);
      expect(HostGitConflictDetailsSchema.safeParse({ ...result, isBinary: false }).success).toBe(false);
    });
  });

  describe('HostGitCommitFileDiffSchema', () => {
    test('accepts a commit file diff and rejects malformed payloads', () => {
      const result = { original: 'before', modified: 'after', isBinary: false };
      expect(HostGitCommitFileDiffSchema.parse(result)).toEqual(result);
      expect(HostGitCommitFileDiffSchema.parse({ original: '', modified: '', isBinary: true })).toBeTruthy();
      expect(HostGitCommitFileDiffSchema.safeParse({ original: 'before', modified: 'after' }).success).toBe(false);
      expect(HostGitCommitFileDiffSchema.safeParse({ ...result, isBinary: 'no' }).success).toBe(false);
      expect(HostGitCommitFileDiffSchema.safeParse({ ...result, diff: 'x' }).success).toBe(false);
    });
  });

  describe('HostGitWorktreeValidationResultSchema', () => {
    test('accepts both validation shapes', () => {
      const withResolved = {
        ok: true,
        errors: [],
        resolved: { mode: 'new', localBranch: 'feature' },
      };
      expect(HostGitWorktreeValidationResultSchema.parse(withResolved)).toEqual(withResolved);
      expect(HostGitWorktreeValidationResultSchema.parse({ ...withResolved, resolved: { mode: 'existing', localBranch: null } })).toBeTruthy();
      const failure = { ok: false, errors: [{ code: 'validation_failed', message: 'boom' }] };
      expect(HostGitWorktreeValidationResultSchema.parse(failure)).toEqual(failure);
      expect(HostGitWorktreeValidationResultSchema.parse({ ok: false, errors: [{ code: 'branch_in_use', message: 'x', setupFailed: true }] })).toBeTruthy();
    });
    test('rejects malformed payloads', () => {
      expect(HostGitWorktreeValidationResultSchema.safeParse({ ok: 'yes', errors: [] }).success).toBe(false);
      expect(HostGitWorktreeValidationResultSchema.safeParse({ ok: false }).success).toBe(false);
      expect(HostGitWorktreeValidationResultSchema.safeParse({ ok: false, errors: [{ code: 'x' }] }).success).toBe(false);
      expect(HostGitWorktreeValidationResultSchema.safeParse({ ok: true, errors: [], resolved: { mode: 'unknown', localBranch: null } }).success).toBe(false);
      expect(HostGitWorktreeValidationResultSchema.safeParse({ ok: true, errors: [], valid: true }).success).toBe(false);
    });
  });

  describe('HostGitWorktreePreviewResultSchema', () => {
    test('accepts a preview result and rejects malformed payloads', () => {
      const result = { name: 'feature-x', branch: 'feature-x', path: '/tmp/wt/feature-x' };
      expect(HostGitWorktreePreviewResultSchema.parse(result)).toEqual(result);
      expect(HostGitWorktreePreviewResultSchema.parse({ ...result, branch: '' })).toBeTruthy();
      expect(HostGitWorktreePreviewResultSchema.safeParse({ name: 'x', branch: 'x' }).success).toBe(false);
      expect(HostGitWorktreePreviewResultSchema.safeParse({ ...result, head: 'abc' }).success).toBe(false);
    });
  });

  describe('HostGitWorktreeCreateResultSchema', () => {
    const result = {
      head: 'a'.repeat(40),
      name: 'feature-x',
      branch: 'feature-x',
      path: '/tmp/wt/feature-x',
      directoryCreated: true,
      bootstrapStatus: bootstrapPending,
    };
    test('accepts create results with optional fields', () => {
      expect(HostGitWorktreeCreateResultSchema.parse(result)).toEqual(result);
      expect(HostGitWorktreeCreateResultSchema.parse({ ...result, head: '' })).toBeTruthy();
      expect(HostGitWorktreeCreateResultSchema.parse({ ...result, sourceFetchFailed: true, sourceFetchReason: 'access' })).toBeTruthy();
      expect(HostGitWorktreeCreateResultSchema.parse({ ...result, branchBackup: 'backup/main' })).toBeTruthy();
      expect(HostGitWorktreeCreateResultSchema.parse({
        ...result,
        provenance: { kind: 'contributor-fork', revision: 1, trust: 'untrusted', push: 'destination-selection-required' },
      })).toBeTruthy();
    });
    test('rejects malformed payloads', () => {
      const { bootstrapStatus: _bootstrapStatus, ...withoutBootstrap } = result;
      expect(HostGitWorktreeCreateResultSchema.safeParse(withoutBootstrap).success).toBe(false);
      expect(HostGitWorktreeCreateResultSchema.safeParse({ ...result, directoryCreated: false }).success).toBe(false);
      const { directoryCreated: _directoryCreated, ...withoutDirectoryCreated } = result;
      expect(HostGitWorktreeCreateResultSchema.safeParse(withoutDirectoryCreated).success).toBe(false);
      expect(HostGitWorktreeCreateResultSchema.safeParse({ ...result, sourceFetchReason: 'network' }).success).toBe(false);
      expect(HostGitWorktreeCreateResultSchema.safeParse({ ...result, bootstrapStatus: { status: 'pending' } }).success).toBe(false);
      expect(HostGitWorktreeCreateResultSchema.safeParse({ ...result, bootstrap: bootstrapPending }).success).toBe(false);
    });
  });

  describe('HostGitWorktreeTitleResultSchema', () => {
    const result = { applied: true, title: 'My task', branch: 'feature-x', by: 'user' };
    test('accepts a title result and rejects malformed payloads', () => {
      expect(HostGitWorktreeTitleResultSchema.parse(result)).toEqual(result);
      expect(HostGitWorktreeTitleResultSchema.parse({ ...result, applied: false, by: 'agent' })).toBeTruthy();
      const { applied: _applied, ...withoutApplied } = result;
      expect(HostGitWorktreeTitleResultSchema.safeParse(withoutApplied).success).toBe(false);
      expect(HostGitWorktreeTitleResultSchema.safeParse({ ...result, by: 'system' }).success).toBe(false);
      expect(HostGitWorktreeTitleResultSchema.safeParse({ ...result, written: true }).success).toBe(false);
    });
  });

  describe('HostGitWorktreePinResultSchema', () => {
    test('accepts a pin result and rejects malformed payloads', () => {
      expect(HostGitWorktreePinResultSchema.parse({ pinned: true, branch: 'feature-x' })).toEqual({ pinned: true, branch: 'feature-x' });
      expect(HostGitWorktreePinResultSchema.safeParse({ pinned: 'yes', branch: 'feature-x' }).success).toBe(false);
      expect(HostGitWorktreePinResultSchema.safeParse({ pinned: true }).success).toBe(false);
      expect(HostGitWorktreePinResultSchema.safeParse({ pinned: true, branch: 'x', list: 'l' }).success).toBe(false);
    });
  });

  describe('HostGitWorktreeSnapshotResultSchema', () => {
    const result = { ref: 'refs/ohpichamber/runs/a/b', commit: 'a'.repeat(40), head: 'b'.repeat(40) };
    test('accepts a snapshot result and rejects malformed payloads', () => {
      expect(HostGitWorktreeSnapshotResultSchema.parse(result)).toEqual(result);
      expect(HostGitWorktreeSnapshotResultSchema.parse({ ...result, head: '' })).toBeTruthy();
      const { commit: _commit, ...withoutCommit } = result;
      expect(HostGitWorktreeSnapshotResultSchema.safeParse(withoutCommit).success).toBe(false);
      expect(HostGitWorktreeSnapshotResultSchema.safeParse({ ...result, tree: 'x' }).success).toBe(false);
    });
  });

  describe('HostGitWorktreeArchiveSchema and list', () => {
    const archive = {
      id: 'archive-1',
      ref: 'refs/ohpichamber/worktree-archives/archive-1',
      commit: 'a'.repeat(40),
      head: 'b'.repeat(40),
      path: '/tmp/wt/feature-x',
      branch: 'feature-x',
      branchExists: true,
      title: 'My task',
      archivedAt: 1774201002000,
      sessionIds: [],
      sessionBinding: { status: 'bound', phase: 'finalizing' },
    };
    test('accepts archive entries and rejects a missing session binding', () => {
      expect(HostGitWorktreeArchiveSchema.parse(archive)).toEqual(archive);
      const { sessionBinding: _sessionBinding, ...withoutBinding } = archive;
      expect(HostGitWorktreeArchiveSchema.safeParse(withoutBinding).success).toBe(false);
      expect(HostGitWorktreeArchiveSchema.parse({ ...archive, sessionIds: ['s-1'], sessionBinding: { status: 'unbound' } })).toBeTruthy();
      expect(HostGitWorktreeArchiveListSchema.parse({ archives: [archive] })).toEqual({ archives: [archive] });
    });
    test('rejects malformed archive payloads', () => {
      const { archivedAt: _archivedAt, ...withoutArchivedAt } = archive;
      expect(HostGitWorktreeArchiveSchema.safeParse(withoutArchivedAt).success).toBe(false);
      expect(HostGitWorktreeArchiveSchema.safeParse({ ...archive, branchExists: 'yes' }).success).toBe(false);
      expect(HostGitWorktreeArchiveSchema.safeParse({ ...archive, sessionBinding: { status: 'unknown' } }).success).toBe(false);
      expect(HostGitWorktreeArchiveSchema.safeParse({ ...archive, digest: 'x' }).success).toBe(false);
    });
  });

  describe('HostGitWorktreeArchiveRestoreResultSchema', () => {
    test('accepts restore results and rejects malformed payloads', () => {
      const bound = { id: 'archive-1', conflicts: false, sessionBinding: { status: 'bound', phase: 'finalizing' } };
      expect(HostGitWorktreeArchiveRestoreResultSchema.parse(bound)).toEqual(bound);
      expect(HostGitWorktreeArchiveRestoreResultSchema.parse({ id: 'archive-1', conflicts: true, sessionBinding: { status: 'unbound' } })).toBeTruthy();
      expect(HostGitWorktreeArchiveRestoreResultSchema.safeParse({ id: 'archive-1', conflicts: false }).success).toBe(false);
      expect(HostGitWorktreeArchiveRestoreResultSchema.safeParse({ ...bound, conflicts: 'no' }).success).toBe(false);
      expect(HostGitWorktreeArchiveRestoreResultSchema.safeParse({ ...bound, sessionBinding: { status: 'verified-empty' } }).success).toBe(false);
    });
  });

  describe('HostGitWorktreeArchiveDeleteResultSchema', () => {
    test('accepts delete results and rejects malformed payloads', () => {
      const result = { id: 'archive-1', branchDeleted: true, sessionBinding: { status: 'unbound' } };
      expect(HostGitWorktreeArchiveDeleteResultSchema.parse(result)).toEqual(result);
      expect(HostGitWorktreeArchiveDeleteResultSchema.parse({ ...result, branchDeleted: false, sessionBinding: { status: 'bound' } })).toBeTruthy();
      expect(HostGitWorktreeArchiveDeleteResultSchema.safeParse({ id: 'archive-1', branchDeleted: true }).success).toBe(false);
      expect(HostGitWorktreeArchiveDeleteResultSchema.safeParse({ ...result, sessionBinding: { status: 'ref-changed' } }).success).toBe(false);
      expect(HostGitWorktreeArchiveDeleteResultSchema.safeParse({ ...result, success: true }).success).toBe(false);
    });
  });

  describe('HostGitCheckoutTrustDecisionSchema', () => {
    test('accepts the skip decision and rejects malformed payloads', () => {
      const result = { state: 'skipped', digest: fingerprint };
      expect(HostGitCheckoutTrustDecisionSchema.parse(result)).toEqual(result);
      expect(HostGitCheckoutTrustDecisionSchema.safeParse({ state: 'run', digest: fingerprint }).success).toBe(false);
      expect(HostGitCheckoutTrustDecisionSchema.safeParse({ state: 'skipped' }).success).toBe(false);
      expect(HostGitCheckoutTrustDecisionSchema.safeParse({ ...result, operationId: 'x' }).success).toBe(false);
    });
  });

  describe('HostGitValidateDirectoryResultSchema', () => {
    test('accepts both validation outcomes and rejects malformed payloads', () => {
      const valid = { valid: true, insideWorktreeRoot: true, resolvedWorktreeRoot: '/tmp/root', resolvedCwd: '/tmp/root/wt' };
      expect(HostGitValidateDirectoryResultSchema.parse(valid)).toEqual(valid);
      expect(HostGitValidateDirectoryResultSchema.parse({ valid: false, insideWorktreeRoot: false, resolvedWorktreeRoot: null, resolvedCwd: null })).toBeTruthy();
      const { resolvedCwd: _resolvedCwd, ...withoutCwd } = valid;
      expect(HostGitValidateDirectoryResultSchema.safeParse(withoutCwd).success).toBe(false);
      expect(HostGitValidateDirectoryResultSchema.safeParse({ ...valid, resolvedCwd: 42 }).success).toBe(false);
      expect(HostGitValidateDirectoryResultSchema.safeParse({ ...valid, error: 'x' }).success).toBe(false);
    });
  });

  describe('HostGitCanonicalWorktreeStateSchema', () => {
    const state = {
      worktreeRoot: '/tmp/root',
      cwd: '/tmp/root/wt',
      branch: 'feature-x',
      headState: 'branch',
      worktreeStatus: 'ready',
      legacy: false,
      degraded: false,
      attentionReason: null,
    };
    test('accepts canonical worktree states', () => {
      expect(HostGitCanonicalWorktreeStateSchema.parse(state)).toEqual(state);
      expect(HostGitCanonicalWorktreeStateSchema.parse({
        ...state, worktreeRoot: null, cwd: null, branch: null, headState: 'detached', worktreeStatus: 'not-a-repo',
      })).toBeTruthy();
      expect(HostGitCanonicalWorktreeStateSchema.parse({ ...state, attentionReason: 'rebase', headState: 'unborn', worktreeStatus: 'invalid' })).toBeTruthy();
      expect(HostGitCanonicalWorktreeStateSchema.parse({ ...state, attentionReason: 'bisect', worktreeStatus: 'pending' })).toBeTruthy();
    });
    test('rejects malformed payloads', () => {
      const { attentionReason: _attentionReason, ...withoutAttention } = state;
      expect(HostGitCanonicalWorktreeStateSchema.safeParse(withoutAttention).success).toBe(false);
      expect(HostGitCanonicalWorktreeStateSchema.safeParse({ ...state, headState: 'unborn-branch' }).success).toBe(false);
      expect(HostGitCanonicalWorktreeStateSchema.safeParse({ ...state, worktreeStatus: 'unknown' }).success).toBe(false);
      expect(HostGitCanonicalWorktreeStateSchema.safeParse({ ...state, legacy: 'no' }).success).toBe(false);
      expect(HostGitCanonicalWorktreeStateSchema.safeParse({ ...state, extra: 1 }).success).toBe(false);
    });
  });
});
