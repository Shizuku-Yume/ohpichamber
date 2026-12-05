import { z } from 'zod';
import { HostGitContributorWorktreeProvenanceSchema, HostGitFingerprintSchema, HostGitWorktreeBootstrapStatusSchema } from './host-git.ts';

export const HostGitCommitSummarySchema = z.strictObject({
  changes: z.number().int().safe().nonnegative(),
  insertions: z.number().int().safe().nonnegative(),
  deletions: z.number().int().safe().nonnegative(),
});
export type HostGitCommitSummary = z.infer<typeof HostGitCommitSummarySchema>;

export const HostGitCommitResultSchema = z.strictObject({
  success: z.boolean(),
  commit: z.string(),
  branch: z.string(),
  summary: HostGitCommitSummarySchema,
  changeId: z.string().regex(/^I[0-9a-f]{40}$/).optional(),
  notes: z.literal(true).optional(),
});
export type HostGitCommitResult = z.infer<typeof HostGitCommitResultSchema>;

export const HostGitSuccessResultSchema = z.strictObject({
  success: z.boolean(),
});
export type HostGitSuccessResult = z.infer<typeof HostGitSuccessResultSchema>;

export const HostGitBranchMutationResultSchema = z.strictObject({
  success: z.boolean(),
  branch: z.string(),
});
export type HostGitBranchMutationResult = z.infer<typeof HostGitBranchMutationResultSchema>;

export const HostGitSequencerResultSchema = z.strictObject({
  success: z.boolean(),
  conflict: z.boolean(),
  conflictFiles: z.array(z.string()).max(65536).optional(),
  parentRecordUnreadable: z.literal(true).optional(),
}).superRefine((result, context) => {
  if (result.conflictFiles !== undefined && !result.conflict) {
    context.addIssue({ code: 'custom', message: 'Conflicted files require a conflicted sequencer result' });
  }
});
export type HostGitSequencerResult = z.infer<typeof HostGitSequencerResultSchema>;

export const HostGitStashPushResultSchema = z.strictObject({
  success: z.boolean(),
  created: z.boolean(),
  message: z.string(),
  output: z.string(),
});
export type HostGitStashPushResult = z.infer<typeof HostGitStashPushResultSchema>;

export const HostGitStashRefResultSchema = z.strictObject({
  success: z.boolean(),
  ref: z.string(),
});
export type HostGitStashRefResult = z.infer<typeof HostGitStashRefResultSchema>;

export const HostGitStashEntrySchema = z.strictObject({
  ref: z.string().min(1),
  message: z.string(),
  relativeTime: z.string(),
  hash: z.string(),
});
export type HostGitStashEntry = z.infer<typeof HostGitStashEntrySchema>;

export const HostGitStashListSchema = z.strictObject({
  stashes: z.array(HostGitStashEntrySchema).max(4096),
});
export type HostGitStashList = z.infer<typeof HostGitStashListSchema>;

export const HostGitStashFileCountsSchema = z.strictObject({
  counts: z.record(z.string(), z.number().int().safe().nonnegative()),
});
export type HostGitStashFileCounts = z.infer<typeof HostGitStashFileCountsSchema>;

export const HostGitBranchPushStatusSchema = z.strictObject({
  counts: z.record(z.string(), z.number().int().safe().positive()),
});
export type HostGitBranchPushStatus = z.infer<typeof HostGitBranchPushStatusSchema>;

export const HostGitChangeIdResultSchema = z.strictObject({
  sha: z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/),
  changeId: z.string().regex(/^I[0-9a-f]{40}$/),
});
export type HostGitChangeIdResult = z.infer<typeof HostGitChangeIdResultSchema>;

export const HostGitConflictDetailsSchema = z.strictObject({
  statusPorcelain: z.string(),
  unmergedFiles: z.array(z.string()).max(65536),
  diff: z.string(),
  headInfo: z.string(),
  operation: z.enum(['merge', 'rebase']),
});
export type HostGitConflictDetails = z.infer<typeof HostGitConflictDetailsSchema>;

export const HostGitCommitFileDiffSchema = z.strictObject({
  original: z.string(),
  modified: z.string(),
  isBinary: z.boolean(),
});
export type HostGitCommitFileDiff = z.infer<typeof HostGitCommitFileDiffSchema>;

export const HostGitWorktreeValidationErrorSchema = z.strictObject({
  code: z.string().min(1),
  message: z.string(),
  setupFailed: z.literal(true).optional(),
});
export type HostGitWorktreeValidationError = z.infer<typeof HostGitWorktreeValidationErrorSchema>;

export const HostGitWorktreeValidationResultSchema = z.strictObject({
  ok: z.boolean(),
  errors: z.array(HostGitWorktreeValidationErrorSchema).max(256),
  resolved: z.strictObject({
    mode: z.enum(['new', 'existing']),
    localBranch: z.string().nullable(),
  }).optional(),
});
export type HostGitWorktreeValidationResult = z.infer<typeof HostGitWorktreeValidationResultSchema>;

export const HostGitWorktreePreviewResultSchema = z.strictObject({
  name: z.string(),
  branch: z.string(),
  path: z.string(),
});
export type HostGitWorktreePreviewResult = z.infer<typeof HostGitWorktreePreviewResultSchema>;

export const HostGitWorktreeCreateResultSchema = z.strictObject({
  head: z.string(),
  name: z.string(),
  branch: z.string(),
  path: z.string(),
  directoryCreated: z.literal(true),
  bootstrapStatus: HostGitWorktreeBootstrapStatusSchema,
  sourceFetchFailed: z.literal(true).optional(),
  sourceFetchReason: z.literal('access').optional(),
  branchBackup: z.string().min(1).optional(),
  provenance: HostGitContributorWorktreeProvenanceSchema.optional(),
});
export type HostGitWorktreeCreateResult = z.infer<typeof HostGitWorktreeCreateResultSchema>;

export const HostGitWorktreeTitleResultSchema = z.strictObject({
  applied: z.boolean(),
  title: z.string(),
  branch: z.string(),
  by: z.enum(['user', 'agent']),
});
export type HostGitWorktreeTitleResult = z.infer<typeof HostGitWorktreeTitleResultSchema>;

export const HostGitWorktreePinResultSchema = z.strictObject({
  pinned: z.boolean(),
  branch: z.string(),
});
export type HostGitWorktreePinResult = z.infer<typeof HostGitWorktreePinResultSchema>;

export const HostGitWorktreeSnapshotResultSchema = z.strictObject({
  ref: z.string().min(1),
  commit: z.string().min(1),
  head: z.string(),
});
export type HostGitWorktreeSnapshotResult = z.infer<typeof HostGitWorktreeSnapshotResultSchema>;

export const HostGitWorktreeArchiveSessionBindingSchema = z.strictObject({
  status: z.enum(['bound', 'verified-empty', 'unbound', 'ref-changed']),
  phase: z.string().optional(),
  revision: z.number().int().safe().optional(),
  recoveryHead: z.string().optional(),
});
export type HostGitWorktreeArchiveSessionBinding = z.infer<typeof HostGitWorktreeArchiveSessionBindingSchema>;

export const HostGitWorktreeArchiveSchema = z.strictObject({
  id: z.string().min(1),
  ref: z.string().min(1),
  commit: z.string().min(1),
  head: z.string(),
  path: z.string().min(1),
  branch: z.string(),
  branchExists: z.boolean(),
  title: z.string(),
  archivedAt: z.number().int().safe().nonnegative(),
  sessionIds: z.array(z.string()).max(4096),
  sessionBinding: HostGitWorktreeArchiveSessionBindingSchema,
});
export type HostGitWorktreeArchive = z.infer<typeof HostGitWorktreeArchiveSchema>;

export const HostGitWorktreeArchiveListSchema = z.strictObject({
  archives: z.array(HostGitWorktreeArchiveSchema).max(4096),
});
export type HostGitWorktreeArchiveList = z.infer<typeof HostGitWorktreeArchiveListSchema>;

export const HostGitWorktreeArchiveRestoreResultSchema = z.strictObject({
  id: z.string().min(1),
  conflicts: z.boolean(),
  sessionBinding: z.strictObject({
    status: z.enum(['bound', 'unbound']),
    phase: z.string().optional(),
  }),
});
export type HostGitWorktreeArchiveRestoreResult = z.infer<typeof HostGitWorktreeArchiveRestoreResultSchema>;

export const HostGitWorktreeArchiveDeleteResultSchema = z.strictObject({
  id: z.string().min(1),
  branchDeleted: z.boolean(),
  sessionBinding: z.strictObject({
    status: z.enum(['bound', 'unbound']),
  }),
});
export type HostGitWorktreeArchiveDeleteResult = z.infer<typeof HostGitWorktreeArchiveDeleteResultSchema>;

export const HostGitCheckoutTrustDecisionSchema = z.strictObject({
  state: z.literal('skipped'),
  digest: HostGitFingerprintSchema,
});
export type HostGitCheckoutTrustDecision = z.infer<typeof HostGitCheckoutTrustDecisionSchema>;

export const HostGitValidateDirectoryResultSchema = z.strictObject({
  valid: z.boolean(),
  insideWorktreeRoot: z.boolean(),
  resolvedWorktreeRoot: z.string().nullable(),
  resolvedCwd: z.string().nullable(),
});
export type HostGitValidateDirectoryResult = z.infer<typeof HostGitValidateDirectoryResultSchema>;

export const HostGitCanonicalWorktreeStateSchema = z.strictObject({
  worktreeRoot: z.string().nullable(),
  cwd: z.string().nullable(),
  branch: z.string().nullable(),
  headState: z.enum(['branch', 'detached', 'unborn']),
  worktreeStatus: z.enum(['pending', 'ready', 'missing', 'invalid', 'not-a-repo']),
  legacy: z.boolean(),
  degraded: z.boolean(),
  attentionReason: z.enum(['merge', 'rebase', 'cherry-pick', 'revert', 'bisect']).nullable(),
});
export type HostGitCanonicalWorktreeState = z.infer<typeof HostGitCanonicalWorktreeStateSchema>;
