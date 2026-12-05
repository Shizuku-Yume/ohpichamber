import { describe, expect, test } from 'bun:test';
import {
  HostGitBranchMutationResultSchema,
  HostGitBranchPushStatusSchema,
  HostGitCanonicalWorktreeStateSchema,
  HostGitChangeIdResultSchema,
  HostGitCheckoutTrustDecisionSchema,
  HostGitCommitFileDiffSchema,
  HostGitCommitResultSchema,
  HostGitConflictDetailsSchema,
  HostGitSequencerResultSchema,
  HostGitStashFileCountsSchema,
  HostGitStashListSchema,
  HostGitStashPushResultSchema,
  HostGitStashRefResultSchema,
  HostGitSuccessResultSchema,
  HostGitValidateDirectoryResultSchema,
  HostGitWorktreeArchiveDeleteResultSchema,
  HostGitWorktreeArchiveListSchema,
  HostGitWorktreeArchiveRestoreResultSchema,
  HostGitWorktreeArchiveSchema,
  HostGitWorktreeCreateResultSchema,
  HostGitWorktreePinResultSchema,
  HostGitWorktreePreviewResultSchema,
  HostGitWorktreeSnapshotResultSchema,
  HostGitWorktreeTitleResultSchema,
  HostGitWorktreeValidationResultSchema,
} from './host-git-mutations.ts';

const fingerprint = 'a'.repeat(43);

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
    test('accepts parentRecordUnreadable only as the literal true', () => {
      expect(HostGitSequencerResultSchema.parse({ success: true, conflict: false, parentRecordUnreadable: true }))
        .toEqual({ success: true, conflict: false, parentRecordUnreadable: true });
      expect(HostGitSequencerResultSchema.safeParse({ success: true, conflict: false, parentRecordUnreadable: false }).success).toBe(false);
      expect(HostGitSequencerResultSchema.safeParse({ success: true, conflict: false, parentRecordUnreadable: 'yes' }).success).toBe(false);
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
