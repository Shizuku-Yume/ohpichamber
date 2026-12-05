import { z } from 'zod';

const HOST_GIT_OPERATION_ID_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;
const HOST_GIT_SHA_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;
const HOST_GIT_FINGERPRINT_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HOST_GIT_SSH_FINGERPRINT_PATTERN = /^SHA256:[A-Za-z0-9+/]{43}=?$/;
export const HOST_GIT_NETWORK_ERROR_MESSAGE_MAX_CHARS = 8192;

const boundedString = (max: number) => z.string().min(1).max(max).refine((value) => value.trim() === value);

export const HostGitOperationIdSchema = z.string().regex(HOST_GIT_OPERATION_ID_PATTERN);
export type HostGitOperationId = z.infer<typeof HostGitOperationIdSchema>;

export const HostGitShaSchema = z.string().regex(HOST_GIT_SHA_PATTERN);
export type HostGitSha = z.infer<typeof HostGitShaSchema>;

export const HostGitFingerprintSchema = z.string().regex(HOST_GIT_FINGERPRINT_PATTERN);
export type HostGitFingerprint = z.infer<typeof HostGitFingerprintSchema>;

export const HostGitRefSchema = boundedString(1024);
export type HostGitRef = z.infer<typeof HostGitRefSchema>;

const endpointStringSchema = boundedString(4096);
const identityStringSchema = boundedString(512);

export const HostGitCheckoutPathSchema = z.string().min(1).max(4096).refine((value) => value.trim() === value
  && !Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) && value !== '..'
  && !value.startsWith('/') && !value.startsWith('../') && !value.includes('/../')
  && !value.includes('\\') && !/^[A-Za-z]:\//.test(value), 'Checkout path must be repository-relative');
export type HostGitCheckoutPath = z.infer<typeof HostGitCheckoutPathSchema>;

const LOOPBACK_V4 = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const isLoopbackHost = (host: string): boolean => {
  const value = host.toLowerCase();
  return value === 'localhost' || value === '::1' || value === '[::1]' || LOOPBACK_V4.test(value);
};

const isSafeDisplayEndpoint = (value: string): boolean => {
  if (!value.includes('://')) {
    const match = value.match(/^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?:([^\s:\\]+)$/);
    return Boolean(match && !/[?#]/.test(value) && !match[1].startsWith('-')
      && match[1].split('/').every((part) => part && part !== '.' && part !== '..'));
  }
  try {
    const url = new URL(value);
    const pathname = decodeURIComponent(url.pathname);
    return (url.protocol === 'https:' || url.protocol === 'ssh:'
      || (url.protocol === 'http:' && isLoopbackHost(url.hostname)))
      && !url.username && !url.password && !url.search && !url.hash
      && Boolean(url.hostname && url.pathname && url.pathname !== '/')
      && /^[\x20-\x5b\x5d-\x7e\u0080-\uffff]*$/.test(pathname)
      && pathname.split('/').slice(1).every((part) => part && part !== '.' && part !== '..');
  } catch {
    return false;
  }
};

export const HostGitRedactedEndpointSchema = z.strictObject({
  displayUrl: endpointStringSchema.refine(isSafeDisplayEndpoint),
  fingerprint: HostGitFingerprintSchema,
});
export type HostGitRedactedEndpoint = z.infer<typeof HostGitRedactedEndpointSchema>;

export const HostGitRedactedDestinationSchema = z.strictObject({
  displayName: boundedString(1024),
  fingerprint: HostGitFingerprintSchema,
});
export type HostGitRedactedDestination = z.infer<typeof HostGitRedactedDestinationSchema>;

export const HostGitRemoteTargetSchema = z.strictObject({
  name: identityStringSchema,
  endpoint: HostGitRedactedEndpointSchema,
});
export type HostGitRemoteTarget = z.infer<typeof HostGitRemoteTargetSchema>;

export const HostGitRuntimePlatformSchema = z.enum(['web', 'desktop']);
export type HostGitRuntimePlatform = z.infer<typeof HostGitRuntimePlatformSchema>;

export const HostGitRuntimeIdentitySchema = z.strictObject({
  id: identityStringSchema,
  platform: HostGitRuntimePlatformSchema,
  label: boundedString(512).optional(),
});
export type HostGitRuntimeIdentity = z.infer<typeof HostGitRuntimeIdentitySchema>;

export const HostGitTransportActorSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('provider'),
    provider: identityStringSchema,
    instance: endpointStringSchema,
    accountId: identityStringSchema,
    login: identityStringSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('ssh-key'),
    fingerprint: z.string().regex(HOST_GIT_SSH_FINGERPRINT_PATTERN),
  }),
]);
export type HostGitTransportActor = z.infer<typeof HostGitTransportActorSchema>;

export const HostGitTransportVerificationSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('anonymous') }),
  z.strictObject({ status: z.literal('verified'), method: z.enum(['credential', 'git-identity']) }),
  z.strictObject({ status: z.literal('unverified'), reason: z.enum(['system-credentials', 'local-checkout-actions']) }),
]);
export type HostGitTransportVerification = z.infer<typeof HostGitTransportVerificationSchema>;

export const HostGitTransportSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('anonymous'),
    verification: z.strictObject({ status: z.literal('anonymous') }),
  }),
  z.strictObject({
    mode: z.literal('managed'),
    verification: z.strictObject({
      status: z.literal('verified'),
      method: z.enum(['credential', 'git-identity']),
    }),
    actor: HostGitTransportActorSchema.optional(),
  }),
  z.strictObject({
    mode: z.literal('system'),
    verification: z.strictObject({
      status: z.literal('unverified'),
      reason: z.enum(['system-credentials', 'local-checkout-actions']),
    }),
  }),
]);
export type HostGitTransport = z.infer<typeof HostGitTransportSchema>;

export const HostGitOperationTransportSchema = z.union([
  HostGitTransportSchema,
  z.strictObject({ fetch: HostGitTransportSchema, push: HostGitTransportSchema }),
  z.null(),
]);
export type HostGitOperationTransport = z.infer<typeof HostGitOperationTransportSchema>;

export const HostGitForceWithLeaseSchema = z.strictObject({ expectedRemoteSha: HostGitShaSchema });
export type HostGitForceWithLease = z.infer<typeof HostGitForceWithLeaseSchema>;

const existingTargetFields = {
  repositoryId: identityStringSchema,
  bindingRevision: z.number().int().safe().nonnegative(),
  configRevision: identityStringSchema,
  remote: HostGitRemoteTargetSchema,
  sourceRef: HostGitRefSchema,
  destinationRef: HostGitRefSchema,
};

export const HostGitPushTargetSchema = z.strictObject({
  operation: z.literal('push'),
  ...existingTargetFields,
  forceWithLease: HostGitForceWithLeaseSchema.optional(),
  configureUpstream: z.boolean().optional(),
});
export type HostGitPushTarget = z.infer<typeof HostGitPushTargetSchema>;

export const HostGitFetchRefTargetSchema = z.strictObject({
  operation: z.literal('fetch'),
  fetchScope: z.literal('ref').optional(),
  ...existingTargetFields,
});
export type HostGitFetchRefTarget = z.infer<typeof HostGitFetchRefTargetSchema>;

export const HostGitFetchRemoteTargetSchema = z.strictObject({
  operation: z.literal('fetch'),
  fetchScope: z.literal('remote'),
  repositoryId: identityStringSchema,
  bindingRevision: z.number().int().safe().nonnegative(),
  configRevision: identityStringSchema,
  remote: HostGitRemoteTargetSchema,
  force: z.boolean(),
});
export type HostGitFetchRemoteTarget = z.infer<typeof HostGitFetchRemoteTargetSchema>;

export const HostGitFetchTargetSchema = z.discriminatedUnion('fetchScope', [
  HostGitFetchRefTargetSchema,
  HostGitFetchRemoteTargetSchema,
]);
export type HostGitFetchTarget = z.infer<typeof HostGitFetchTargetSchema>;

export const HostGitPullTargetSchema = z.strictObject({
  operation: z.literal('pull'),
  ...existingTargetFields,
});
export type HostGitPullTarget = z.infer<typeof HostGitPullTargetSchema>;

export const HostGitDeleteRemoteBranchTargetSchema = z.strictObject({
  operation: z.literal('delete-remote-branch'),
  repositoryId: identityStringSchema,
  bindingRevision: z.number().int().safe().nonnegative(),
  configRevision: identityStringSchema,
  remote: HostGitRemoteTargetSchema,
  destinationRef: HostGitRefSchema,
});
export type HostGitDeleteRemoteBranchTarget = z.infer<typeof HostGitDeleteRemoteBranchTargetSchema>;

export const HostGitHydrationRequirementSchema = z.strictObject({
  kind: z.enum(['submodule', 'lfs']),
  path: HostGitCheckoutPathSchema,
  endpoint: HostGitRedactedEndpointSchema,
});
export type HostGitHydrationRequirement = z.infer<typeof HostGitHydrationRequirementSchema>;

export const HostGitCheckoutHydrationTargetSchema = z.strictObject({
  operation: z.literal('checkout-hydration'),
  repositoryId: identityStringSchema.optional(),
  bindingRevision: z.number().int().safe().nonnegative().optional(),
  configRevision: identityStringSchema.optional(),
  remote: HostGitRemoteTargetSchema.optional(),
  requirements: z.array(HostGitHydrationRequirementSchema).max(256).optional(),
}).superRefine((target, context) => {
  const boundKeys = ['repositoryId', 'bindingRevision', 'configRevision', 'remote', 'requirements'] as const;
  const present = boundKeys.filter((key) => target[key] !== undefined);
  if (present.length !== 0 && present.length !== boundKeys.length) {
    context.addIssue({ code: 'custom', message: 'Checkout hydration target is neither bound nor internal' });
  }
});
export type HostGitCheckoutHydrationTarget = z.infer<typeof HostGitCheckoutHydrationTargetSchema>;

export const HostGitSyncTargetSchema = z.strictObject({
  operation: z.literal('sync'),
  repositoryId: identityStringSchema,
  bindingRevision: z.number().int().safe().nonnegative(),
  configRevision: identityStringSchema,
  fetch: z.strictObject({
    name: identityStringSchema,
    endpoint: HostGitRedactedEndpointSchema,
    sourceRef: HostGitRefSchema,
    destinationRef: HostGitRefSchema,
  }),
  pull: z.strictObject({ destinationRef: HostGitRefSchema }),
  push: z.strictObject({
    name: identityStringSchema,
    endpoint: HostGitRedactedEndpointSchema,
    sourceRef: HostGitRefSchema,
    destinationRef: HostGitRefSchema,
    forceWithLease: HostGitForceWithLeaseSchema.optional(),
  }),
});
export type HostGitSyncTarget = z.infer<typeof HostGitSyncTargetSchema>;

export const HostGitCloneTargetSchema = z.strictObject({
  operation: z.literal('clone'),
  remote: HostGitRedactedEndpointSchema,
  destination: HostGitRedactedDestinationSchema,
});
export type HostGitCloneTarget = z.infer<typeof HostGitCloneTargetSchema>;

export const HostGitCheckoutActionsTargetSchema = z.strictObject({
  operation: z.literal('checkout-actions'),
});
export type HostGitCheckoutActionsTarget = z.infer<typeof HostGitCheckoutActionsTargetSchema>;

export const HostGitContributorFetchTargetSchema = z.strictObject({
  operation: z.literal('contributor-fetch'),
  remote: HostGitRemoteTargetSchema,
  sourceRef: HostGitRefSchema,
  destinationRef: HostGitRefSchema,
});
export type HostGitContributorFetchTarget = z.infer<typeof HostGitContributorFetchTargetSchema>;

export const HostGitOperationTargetSchema = z.discriminatedUnion('operation', [
  HostGitPushTargetSchema,
  HostGitFetchTargetSchema,
  HostGitPullTargetSchema,
  HostGitDeleteRemoteBranchTargetSchema,
  HostGitCheckoutHydrationTargetSchema,
  HostGitSyncTargetSchema,
  HostGitCloneTargetSchema,
  HostGitCheckoutActionsTargetSchema,
  HostGitContributorFetchTargetSchema,
]);
export type HostGitOperationTarget = z.infer<typeof HostGitOperationTargetSchema>;

export const HostGitCompletedStepSchema = z.enum([
  'validated',
  'authenticated',
  'transferred',
  'updated-local-repository',
  'checked-out',
  'cleaned-up',
]);
export type HostGitCompletedStep = z.infer<typeof HostGitCompletedStepSchema>;

export const HostGitNetworkErrorCodeSchema = z.enum([
  'INVALID_REQUEST',
  'NOT_FOUND',
  'STALE_REPOSITORY',
  'STALE_BINDING',
  'STALE_CONFIG',
  'REMOTE_CHANGED',
  'REMOTE_URL_USERINFO',
  'AUTHENTICATION_REQUIRED',
  'DESTINATION_SELECTION_REQUIRED',
  'CONTRIBUTOR_MANAGED_TRANSPORT_REQUIRED',
  'AUTHENTICATION_FAILED',
  'TRANSPORT_FAILED',
  'CONFLICT',
  'CANCELLED',
  'TIMEOUT',
  'OUTCOME_UNKNOWN',
  'RUNTIME_UNSUPPORTED',
  'GIT_LFS_CLIENT_MISSING',
  'CHECKOUT_TOO_LARGE',
  'PATH_LENGTH_LIMIT',
  'BRANCH_NAME_CONFLICT',
  'SUBMODULE_SOURCE_LOCAL',
  'LFS_SOURCE_LOCAL',
  'UNKNOWN',
]);
export type HostGitNetworkErrorCode = z.infer<typeof HostGitNetworkErrorCodeSchema>;

const hostGitNetworkErrorSchema = <const Code extends readonly [string, ...string[]]>(codes: Code) => z.strictObject({
  code: z.enum(codes),
  message: boundedString(HOST_GIT_NETWORK_ERROR_MESSAGE_MAX_CHARS),
});

export const HostGitNetworkErrorSchema = z.strictObject({
  code: HostGitNetworkErrorCodeSchema,
  message: boundedString(HOST_GIT_NETWORK_ERROR_MESSAGE_MAX_CHARS),
});
export type HostGitNetworkError = z.infer<typeof HostGitNetworkErrorSchema>;

export const HOST_GIT_NETWORK_OPERATION_FAILURE_ERROR_CODES = Object.freeze([
  'INVALID_REQUEST', 'AUTHENTICATION_REQUIRED', 'AUTHENTICATION_FAILED', 'TRANSPORT_FAILED',
  'RUNTIME_UNSUPPORTED', 'GIT_LFS_CLIENT_MISSING', 'CHECKOUT_TOO_LARGE', 'UNKNOWN',
] as const);
export const HOST_GIT_NETWORK_OPERATION_CANCELLED_ERROR_CODES = Object.freeze(['CANCELLED', 'TIMEOUT'] as const);
export const HOST_GIT_NETWORK_OPERATION_OUTCOME_UNKNOWN_ERROR_CODES = Object.freeze(['OUTCOME_UNKNOWN'] as const);
export const HOST_GIT_NETWORK_OPERATION_CONFLICTED_ERROR_CODES = Object.freeze([
  'STALE_REPOSITORY', 'STALE_BINDING', 'STALE_CONFIG', 'REMOTE_CHANGED', 'CONFLICT',
] as const);

export const HOST_GIT_NETWORK_OPERATION_STATE_ERROR_CODES = Object.freeze({
  partial: HOST_GIT_NETWORK_OPERATION_FAILURE_ERROR_CODES,
  failed: HOST_GIT_NETWORK_OPERATION_FAILURE_ERROR_CODES,
  cancelled: HOST_GIT_NETWORK_OPERATION_CANCELLED_ERROR_CODES,
  'outcome-unknown': HOST_GIT_NETWORK_OPERATION_OUTCOME_UNKNOWN_ERROR_CODES,
  conflicted: HOST_GIT_NETWORK_OPERATION_CONFLICTED_ERROR_CODES,
});

const HostGitNetworkOperationFailureErrorSchema = hostGitNetworkErrorSchema(HOST_GIT_NETWORK_OPERATION_FAILURE_ERROR_CODES);
const HostGitNetworkOperationCancelledErrorSchema = hostGitNetworkErrorSchema(HOST_GIT_NETWORK_OPERATION_CANCELLED_ERROR_CODES);
const HostGitNetworkOperationOutcomeUnknownErrorSchema = hostGitNetworkErrorSchema(HOST_GIT_NETWORK_OPERATION_OUTCOME_UNKNOWN_ERROR_CODES);
const HostGitNetworkOperationConflictedErrorSchema = hostGitNetworkErrorSchema(HOST_GIT_NETWORK_OPERATION_CONFLICTED_ERROR_CODES);

export const HostGitNetworkOperationStateErrorSchemas = Object.freeze({
  partial: HostGitNetworkOperationFailureErrorSchema,
  failed: HostGitNetworkOperationFailureErrorSchema,
  cancelled: HostGitNetworkOperationCancelledErrorSchema,
  'outcome-unknown': HostGitNetworkOperationOutcomeUnknownErrorSchema,
  conflicted: HostGitNetworkOperationConflictedErrorSchema,
});


export const HostGitSyncStepSchema = z.enum(['fetch', 'pull', 'push']);
export type HostGitSyncStep = z.infer<typeof HostGitSyncStepSchema>;

export const HostGitSyncStepStatusSchema = z.enum(['succeeded', 'skipped', 'conflicted', 'failed', 'cancelled']);
export type HostGitSyncStepStatus = z.infer<typeof HostGitSyncStepStatusSchema>;

export const HostGitSyncStepResultSchema = z.strictObject({
  step: HostGitSyncStepSchema,
  status: HostGitSyncStepStatusSchema,
  error: z.strictObject({
    code: HostGitNetworkErrorCodeSchema,
    message: boundedString(HOST_GIT_NETWORK_ERROR_MESSAGE_MAX_CHARS),
  }).optional(),
});
export type HostGitSyncStepResult = z.infer<typeof HostGitSyncStepResultSchema>;

const syncStepOrdering: readonly HostGitSyncStep[] = ['fetch', 'pull', 'push'];

export const HostGitSyncStepResultsSchema = z.array(HostGitSyncStepResultSchema).length(3)
  .superRefine((results, context) => {
    for (const [index, result] of results.entries()) {
      if (result.step !== syncStepOrdering[index]) {
        context.addIssue({ code: 'custom', message: 'Git sync step results are out of order' });
        break;
      }
      const needsError = result.status !== 'succeeded' && result.status !== 'skipped';
      if (needsError !== (result.error !== undefined)) {
        context.addIssue({ code: 'custom', message: 'Git sync step status and error do not match' });
      }
    }
  });
export type HostGitSyncStepResults = z.infer<typeof HostGitSyncStepResultsSchema>;

export const HostGitHydrationStatusSchema = z.enum([
  'succeeded', 'authorization-required', 'invalid', 'client-missing', 'failed', 'cancelled', 'not-needed',
]);
export type HostGitHydrationStatus = z.infer<typeof HostGitHydrationStatusSchema>;

const hydrationFailurePriority: readonly HostGitHydrationStatus[] = [
  'cancelled', 'invalid', 'client-missing', 'authorization-required', 'failed',
];

export const HostGitHydrationPartSchema = z.strictObject({
  path: HostGitCheckoutPathSchema,
  status: HostGitHydrationStatusSchema,
  endpoint: HostGitRedactedEndpointSchema.optional(),
  error: z.strictObject({
    code: HostGitNetworkErrorCodeSchema,
    message: boundedString(HOST_GIT_NETWORK_ERROR_MESSAGE_MAX_CHARS),
  }).optional(),
}).superRefine((part, context) => {
  const needsError = part.status !== 'succeeded' && part.status !== 'not-needed';
  if (needsError !== (part.error !== undefined)) {
    context.addIssue({ code: 'custom', message: 'Git hydration status and error do not match' });
  }
});
export type HostGitHydrationPart = z.infer<typeof HostGitHydrationPartSchema>;

export const HostGitHydrationSchema = z.strictObject({
  status: HostGitHydrationStatusSchema,
  submodules: z.array(HostGitHydrationPartSchema).max(256),
  lfs: z.array(HostGitHydrationPartSchema).max(256),
}).superRefine((hydration, context) => {
  const statuses = [...hydration.submodules, ...hydration.lfs].map((part) => part.status);
  let expected: HostGitHydrationStatus = 'succeeded';
  if (!statuses.length || statuses.every((status) => status === 'not-needed')) expected = 'not-needed';
  else {
    expected = hydrationFailurePriority.find((status) => statuses.includes(status)) ?? 'succeeded';
  }
  if (hydration.status !== expected) {
    context.addIssue({ code: 'custom', message: 'Git hydration summary does not match its results' });
  }
});
export type HostGitHydration = z.infer<typeof HostGitHydrationSchema>;

export const HostGitWorktreeBootstrapStatusSchema = z.strictObject({
  status: z.enum(['pending', 'ready', 'failed']),
  phase: z.enum(['directory-created', 'git-ready', 'setup-ready']).optional(),
  error: boundedString(HOST_GIT_NETWORK_ERROR_MESSAGE_MAX_CHARS).nullable(),
  errorCode: HostGitNetworkErrorCodeSchema.optional(),
  updatedAt: z.number().int().safe().nonnegative(),
  hydration: HostGitHydrationSchema.optional(),
}).superRefine((status, context) => {
  if (status.status !== 'failed' && (status.errorCode || status.hydration)) {
    context.addIssue({ code: 'custom', message: 'Only failed worktree bootstrap status may include failure details' });
  }
});
export type HostGitWorktreeBootstrapStatus = z.infer<typeof HostGitWorktreeBootstrapStatusSchema>;

const operationBaseFields = {
  operationId: HostGitOperationIdSchema,
  runtimeIdentity: HostGitRuntimeIdentitySchema,
  transport: HostGitOperationTransportSchema,
  target: HostGitOperationTargetSchema,
  completedSteps: z.array(HostGitCompletedStepSchema),
  stepResults: HostGitSyncStepResultsSchema.optional(),
  hydration: HostGitHydrationSchema.optional(),
};

const operationRefinements = (operation: {
  target: HostGitOperationTarget;
  transport: HostGitOperationTransport;
  state: string;
  completedSteps: HostGitCompletedStep[];
  stepResults?: HostGitSyncStepResult[];
  hydration?: HostGitHydration;
}, context: z.RefinementCtx): void => {
  if (operation.target.operation === 'clone' && operation.state === 'partial'
    && !operation.completedSteps.includes('checked-out')) {
    context.addIssue({ code: 'custom', message: 'Partial clone must retain a completed checkout' });
  }
  const isSync = operation.target.operation === 'sync';
  const isTerminal = operation.state !== 'planned' && operation.state !== 'running';
  if (isSync && isTerminal && operation.stepResults === undefined) {
    context.addIssue({ code: 'custom', message: 'Sync operation result is missing step results' });
  }
  if (!isSync && operation.stepResults !== undefined) {
    context.addIssue({ code: 'custom', message: 'Non-sync operation contains sync step results' });
  }
  if (operation.state === 'succeeded' && operation.hydration
    && operation.hydration.status !== 'succeeded' && operation.hydration.status !== 'not-needed') {
    context.addIssue({ code: 'custom', message: 'Successful Git operation contains incomplete hydration' });
  }
  const isServerInternalTarget = operation.target.operation === 'checkout-actions'
    || operation.target.operation === 'contributor-fetch'
    || (operation.target.operation === 'checkout-hydration' && !('remote' in operation.target));
  if (operation.transport === null) {
    if (!isServerInternalTarget) {
      context.addIssue({ code: 'custom', message: 'Only server-internal Git operations carry no transport' });
    }
  } else if (isSync !== ('fetch' in operation.transport)) {
    context.addIssue({ code: 'custom', message: 'Git operation transport does not match its target' });
  }
};

export const HostGitNetworkOperationStateSchema = z.enum([
  'planned', 'running', 'succeeded', 'partial', 'failed', 'cancelled', 'outcome-unknown', 'conflicted',
]);
export type HostGitNetworkOperationState = z.infer<typeof HostGitNetworkOperationStateSchema>;

export const HostGitNetworkOperationSnapshotSchema = z.discriminatedUnion('state', [
  z.strictObject({ ...operationBaseFields, state: z.literal('planned') }),
  z.strictObject({ ...operationBaseFields, state: z.literal('running') }),
  z.strictObject({ ...operationBaseFields, state: z.literal('succeeded') }),
  z.strictObject({
    ...operationBaseFields,
    state: z.literal('partial'),
    error: HostGitNetworkOperationFailureErrorSchema,
  }),
  z.strictObject({
    ...operationBaseFields,
    state: z.literal('failed'),
    error: HostGitNetworkOperationFailureErrorSchema,
  }),
  z.strictObject({
    ...operationBaseFields,
    state: z.literal('cancelled'),
    error: HostGitNetworkOperationCancelledErrorSchema,
  }),
  z.strictObject({
    ...operationBaseFields,
    state: z.literal('outcome-unknown'),
    error: HostGitNetworkOperationOutcomeUnknownErrorSchema,
  }),
  z.strictObject({
    ...operationBaseFields,
    state: z.literal('conflicted'),
    error: HostGitNetworkOperationConflictedErrorSchema,
  }),
]).superRefine(operationRefinements);
export type HostGitNetworkOperation = z.infer<typeof HostGitNetworkOperationSnapshotSchema>;

export const HostGitNetworkOperationPlanSchema = z.strictObject({
  ...operationBaseFields,
  state: z.literal('planned'),
}).superRefine((operation, context) => {
  if (operation.transport === null || (operation.target.operation === 'sync') !== ('fetch' in operation.transport)) {
    context.addIssue({ code: 'custom', message: 'Git operation transport does not match its target' });
  }
  if (operation.target.operation !== 'sync' && operation.stepResults !== undefined) {
    context.addIssue({ code: 'custom', message: 'Non-sync operation contains sync step results' });
  }
});
export type HostGitNetworkOperationPlan = z.infer<typeof HostGitNetworkOperationPlanSchema>;

export const HostGitStatusFileSchema = z.strictObject({
  path: z.string(),
  index: z.string(),
  working_dir: z.string(),
  previousPath: z.string().optional(),
});
export type HostGitStatusFile = z.infer<typeof HostGitStatusFileSchema>;

export const HostGitLineStatsSchema = z.strictObject({
  insertions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});
export type HostGitLineStats = z.infer<typeof HostGitLineStatsSchema>;

export const HostGitDiffStatsSchema = z.strictObject({
  staged: z.record(z.string(), HostGitLineStatsSchema),
  working: z.record(z.string(), HostGitLineStatsSchema),
});
export type HostGitDiffStats = z.infer<typeof HostGitDiffStatsSchema>;

export const HostGitRemoteComparisonSchema = z.strictObject({
  remote: z.string(),
  branch: z.string(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
});
export type HostGitRemoteComparison = z.infer<typeof HostGitRemoteComparisonSchema>;

export const HostGitMergeInProgressSchema = z.strictObject({
  head: z.string(),
  message: z.string(),
});
export type HostGitMergeInProgress = z.infer<typeof HostGitMergeInProgressSchema>;

export const HostGitRebaseInProgressSchema = z.strictObject({
  headName: z.string(),
  onto: z.string(),
});
export type HostGitRebaseInProgress = z.infer<typeof HostGitRebaseInProgressSchema>;

export const HostGitStatusSchema = z.strictObject({
  current: z.string().nullable(),
  tracking: z.string().nullable(),
  unborn: z.boolean(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  aheadBase: z.string().nullable(),
  upstreamComparison: HostGitRemoteComparisonSchema.nullable().optional(),
  files: z.array(HostGitStatusFileSchema),
  isClean: z.boolean(),
  diffStats: HostGitDiffStatsSchema.optional(),
  mergeInProgress: HostGitMergeInProgressSchema.nullable().optional(),
  rebaseInProgress: HostGitRebaseInProgressSchema.nullable().optional(),
});
export type HostGitStatus = z.infer<typeof HostGitStatusSchema>;

export const HostGitStatusBatchSuccessEntrySchema = z.strictObject({
  directory: z.string(),
  status: HostGitStatusSchema,
  isGitRepository: z.boolean(),
});
export type HostGitStatusBatchSuccessEntry = z.infer<typeof HostGitStatusBatchSuccessEntrySchema>;

export const HostGitStatusBatchErrorEntrySchema = z.strictObject({
  directory: z.string(),
  error: z.string(),
  code: z.string().nullable().optional(),
});
export type HostGitStatusBatchErrorEntry = z.infer<typeof HostGitStatusBatchErrorEntrySchema>;

export const HostGitStatusBatchEntrySchema = z.union([
  HostGitStatusBatchSuccessEntrySchema,
  HostGitStatusBatchErrorEntrySchema,
]);
export type HostGitStatusBatchEntry = z.infer<typeof HostGitStatusBatchEntrySchema>;

export const HostGitBranchDetailsSchema = z.strictObject({
  current: z.boolean(),
  name: z.string(),
  commit: z.string(),
  label: z.string(),
  linkedWorkTree: z.boolean().optional(),
});
export type HostGitBranchDetails = z.infer<typeof HostGitBranchDetailsSchema>;

export const HostGitBranchListSchema = z.strictObject({
  all: z.array(z.string()),
  current: z.string(),
  branches: z.record(z.string(), HostGitBranchDetailsSchema),
  defaultBranches: z.record(z.string(), z.string()).optional(),
});
export type HostGitBranchList = z.infer<typeof HostGitBranchListSchema>;

export const HostGitContributorWorktreeProvenanceSchema = z.strictObject({
  kind: z.literal('contributor-fork'),
  revision: z.number().int().safe().positive(),
  trust: z.literal('untrusted'),
  push: z.literal('destination-selection-required'),
  prunable: z.boolean().optional(),
});
export type HostGitContributorWorktreeProvenance = z.infer<typeof HostGitContributorWorktreeProvenanceSchema>;

export const HostGitWorktreeInfoSchema = z.strictObject({
  head: z.string(),
  name: z.string(),
  branch: z.string(),
  path: z.string(),
  prunable: z.boolean().optional(),
  title: z.string().optional(),
  pinnedAt: z.number().int().safe().positive().optional(),
  pinList: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  integrateCheckout: z.literal(true).optional(),
  provenance: HostGitContributorWorktreeProvenanceSchema.optional(),
});
export type HostGitWorktreeInfo = z.infer<typeof HostGitWorktreeInfoSchema>;

export const HostGitWorktreeListSchema = z.array(HostGitWorktreeInfoSchema);
export type HostGitWorktreeList = z.infer<typeof HostGitWorktreeListSchema>;

export const HostGitContributorDestinationSchema = z.strictObject({
  selectionId: HostGitOperationIdSchema,
  provenanceRevision: z.number().int().safe().positive(),
  sourceSha: HostGitShaSchema,
  expiresInMs: z.number().int().safe().positive().max(15 * 60 * 1000),
});
export type HostGitContributorDestination = z.infer<typeof HostGitContributorDestinationSchema>;

export const HostGitContributorDestinationCandidateSchema = z.strictObject({
  remote: z.strictObject({
    name: identityStringSchema,
    endpoint: z.strictObject({
      displayUrl: endpointStringSchema,
      fingerprint: HostGitFingerprintSchema,
    }),
  }),
  transportMode: z.literal('managed'),
  classification: z.enum(['contributor-fork', 'own-fork', 'bound-repository', 'other']),
});
export type HostGitContributorDestinationCandidate = z.infer<typeof HostGitContributorDestinationCandidateSchema>;

export const HostGitContributorDestinationCandidatesSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ordinary') }),
  z.strictObject({
    kind: z.literal('contributor'),
    repositoryId: identityStringSchema,
    bindingRevision: z.number().int().safe().nonnegative(),
    configRevision: identityStringSchema,
    provenanceRevision: z.number().int().safe().positive(),
    candidates: z.array(HostGitContributorDestinationCandidateSchema).max(128),
  }),
]);
export type HostGitContributorDestinationCandidates = z.infer<typeof HostGitContributorDestinationCandidatesSchema>;

export const HostGitCheckoutTrustActionSchema = z.strictObject({
  kind: z.enum(['post-checkout-hook', 'project-start-command', 'setup-command']),
  label: z.string().max(65536),
});
export type HostGitCheckoutTrustAction = z.infer<typeof HostGitCheckoutTrustActionSchema>;

export const HostGitCheckoutTrustSchema = z.strictObject({
  state: z.literal('awaiting-trust'),
  digest: HostGitFingerprintSchema,
  actions: z.array(HostGitCheckoutTrustActionSchema).max(3),
});
export type HostGitCheckoutTrust = z.infer<typeof HostGitCheckoutTrustSchema>;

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
