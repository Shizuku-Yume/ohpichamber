import { z } from 'zod';
import {
  HostGitBranchListSchema,
  HostGitCheckoutTrustSchema,
  HostGitContributorDestinationCandidatesSchema,
  HostGitContributorDestinationSchema,
  HostGitNetworkOperationPlanSchema,
  HostGitNetworkOperationSnapshotSchema,
  HostGitStatusSchema,
  HostGitWorktreeListSchema,
} from '@ohpichamber/agent-contract';
import { registerGitStatusBatchRoute } from './status-batch.js';
import { whileReachable } from '../directory-reachability/while-reachable.js';
import { DIRECTORY_UNREACHABLE } from '../directory-reachability/index.js';
import { readProjects } from './project-batch.js';
import { registerGitRangeRoutes } from './range-routes.js';
import { isPlainObject, isString, isNonNullObject } from '../shared/guards.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import { createGitRedactor, redactGitText } from './redaction.js';
import { runAsUserAction } from '../environment/refresh-scope.js';
import { isDiskPathRemoteUrl, redactRemoteUrl } from '../source-control/url-redaction.js';
import { parsePublicGitIdentityProfile, toPublicGitIdentityProfile } from './identity-storage.js';
import { WorktreeCreationError, createWorktreeCreation, hasClientContributorAuthority, worktreeCreationProblemDetail } from './worktree-creation.js';
import type { Application, NextFunction, Request, Response } from '../shared/http-contracts.js';
import type { JsonObject as ContractJsonObject, JsonValue as ContractJsonValue } from '@ohpichamber/agent-contract';
import type { registerSourceControlRoutes } from '../source-control/routes.js';
import type { createBindingService } from '../source-control/binding-service.js';
import type { ContributorProvenance, createContributorProvenanceStore } from './contributor-provenance-storage.js';
import type { createManagedSshInventory } from './credentials.js';
import type { createHttpsCredentialReference } from './credential-resolver.js';
import type { createNetworkOperations } from './network-operations.js';
import * as gitBranches from './branches.js';
import * as gitCommit from './commit.js';
import * as gitDiff from './diff.js';
import * as gitDiffFile from './diff-file.js';
import * as gitFileMutations from './file-mutations.js';
import * as gitIdentity from './identity.js';
import * as gitIdentityStorage from './identity-storage.js';
import * as gitIntegrateService from './integrate-service.js';
import * as gitLog from './log.js';
import * as gitRepositoryProbe from './repository-probe.js';
import * as gitRepositoryReads from './repository-reads.js';
import * as gitSequencer from './sequencer.js';
import * as gitStash from './stash.js';
import * as gitStatus from './status.js';
import * as gitWorktreeArchive from './worktree-archive.js';
import * as gitWorktreeBootstrapStatus from './worktree-bootstrap-status.js';
import * as gitWorktreeCreate from './worktree-create.js';
import * as gitWorktreeCreateValidation from './worktree-create-validation.js';
import * as gitWorktreeMetadata from './worktree-metadata.js';
import * as gitWorktreeObservation from './worktree-observation.js';
import * as gitWorktreePopulate from './worktree-populate.js';
import * as gitWorktreeRemoval from './worktree-removal.js';
import * as gitWorktreeSnapshot from './worktree-snapshot.js';
import * as gitWorktreeTopology from './worktree-topology.js';
import type { WorktreeArchiveSessionService, WorktreeLeaseControl } from './service-contracts.js';
import type { createWorktreeBootstrapStore } from './worktree-bootstrap-storage.js';

type BindingRoutes = ReturnType<typeof registerSourceControlRoutes>;

export interface GitRouteDependencies {
  gitLibraries?: Partial<GitLibraries>;
  networkOperations?: ReturnType<typeof createNetworkOperations>;
  managedSshInventory?: ReturnType<typeof createManagedSshInventory>;
  contributorProvenance?: ReturnType<typeof createContributorProvenanceStore>;
  getSourceControlBinding?: ReturnType<typeof createBindingService>['get'];
  resolveChangeRequestSource?: BindingRoutes['resolveChangeRequestSource'];
  backfillIdentities?: BindingRoutes['backfillConnectedIdentities'];
  createHttpsCredentialReference?: typeof createHttpsCredentialReference;
  resolveSourceControlAccount?: NonNullable<Parameters<typeof createNetworkOperations>[0]>['resolveSourceControlAccount'];
  errorRedactionSecrets?: NonNullable<Parameters<typeof createGitRedactor>[0]>['secrets'];
  worktreeBootstrapStore?: ReturnType<typeof createWorktreeBootstrapStore>;
  emitWorktreeChanged?: Parameters<typeof gitWorktreeTopology.subscribeWorktreeTopologyChanges>[0];
  worktreeLeaseControl?: WorktreeLeaseControl | undefined;
  worktreeArchiveSessionService?: WorktreeArchiveSessionService | undefined;
  worktreeInstanceDisposer?: ((directory: string) => Promise<void>) | undefined;
  onBranchRewritten?: BindingRoutes['invalidateBranchStatus'];
}

export type GitLibraries = typeof gitBranches & typeof gitCommit & typeof gitDiff & typeof gitDiffFile & typeof gitFileMutations & typeof gitIdentity & typeof gitIdentityStorage & typeof gitIntegrateService & typeof gitLog & typeof gitRepositoryProbe & typeof gitRepositoryReads & typeof gitSequencer
  & typeof gitStash & typeof gitStatus & typeof gitWorktreeArchive & typeof gitWorktreeBootstrapStatus & typeof gitWorktreeCreate & typeof gitWorktreeCreateValidation & typeof gitWorktreeMetadata & typeof gitWorktreeObservation & typeof gitWorktreePopulate & typeof gitWorktreeRemoval & typeof gitWorktreeSnapshot & typeof gitWorktreeTopology;

const spreadGitLibraries = () => ({ ...gitBranches, ...gitCommit, ...gitDiff, ...gitDiffFile, ...gitFileMutations, ...gitIdentity, ...gitIdentityStorage, ...gitIntegrateService, ...gitLog, ...gitRepositoryProbe, ...gitRepositoryReads, ...gitSequencer, ...gitStash, ...gitStatus, ...gitWorktreeArchive, ...gitWorktreeBootstrapStatus, ...gitWorktreeCreate, ...gitWorktreeCreateValidation, ...gitWorktreeMetadata, ...gitWorktreeObservation, ...gitWorktreePopulate, ...gitWorktreeRemoval, ...gitWorktreeSnapshot, ...gitWorktreeTopology });
type ErrorFields = {
  readonly message?: unknown; readonly code?: unknown; readonly status?: unknown; readonly statusCode?: unknown;
  readonly reason?: unknown; readonly stderr?: unknown; readonly stdout?: unknown; readonly remoteName?: unknown;
  readonly details?: unknown; readonly commit?: unknown; readonly branch?: unknown; readonly extras?: unknown;
};
type RouteHandler = (req: Request, res: Response, next: NextFunction) => Promise<void | Response>;

const hasErrorFields = (value: unknown): value is ErrorFields => value !== null && value !== undefined;
const errorFields = <Value>(error: Value) => (hasErrorFields(error) ? error : undefined);
const statusOf = <Value>(error: Value) => {
  const status = errorFields(error)?.status;
  return isInteger(status) ? status : undefined;
};
const isInteger = (value: unknown): value is number => Number.isInteger(value);
const isJsonScalar = (value: unknown): value is null | string | number | boolean => value === null
  || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
const isJsonValue = (value: unknown): value is ContractJsonValue => {
  const pending: unknown[] = [value];
  while (pending.length) {
    const current = pending.pop();
    if (isJsonScalar(current)) continue;
    if (!isNonNullObject(current)) return false;
    for (const item of Array.isArray(current) ? current : Object.values(current)) pending.push(item);
  }
  return true;
};
const jsonBody = <Value>(value: Value) => (isJsonValue(value) ? value : null);
const NETWORK_OPERATION_ID = /^[A-Za-z0-9_-]{1,200}$/;
const COMMIT_HASH = /^[0-9a-fA-F]{7,40}$/;
const toGitIdentitySummary = (identity: { userName?: string | null; userEmail?: string | null } | null | undefined) => identity ? {
  userName: identity.userName ?? null,
  userEmail: identity.userEmail ?? null,
} : null;
const toGitRemoteSummary = (remote: { name?: unknown; fetchUrl?: string | null; pushUrl?: string | null } | null | undefined) => ({
  name: String(remote?.name || ''),
  fetchUrl: redactRemoteUrl(remote?.fetchUrl),
  pushUrl: redactRemoteUrl(remote?.pushUrl),
});

const directoryQuerySchema = z.object({
  directory: z.string().trim().min(1),
}).loose();

const optionalModeQuerySchema = z.object({
  directory: z.string().trim().min(1),
  mode: z.enum(['light']).optional(),
}).loose();

const remoteUrlQuerySchema = z.object({
  directory: z.string().min(1),
  remote: z.string().optional(),
}).loose();

const commitSummariesBodySchema = z.object({
  shas: z.unknown().optional(),
}).loose();

const integrateBodySchema = z.looseObject({});

const pathQuerySchema = z.object({
  directory: z.string().min(1),
  path: z.string().min(1),
  staged: z.enum(['true', 'false']).optional(),
  context: z.coerce.number().int().min(0).optional(),
  previousPath: z.string().optional(),
}).loose();

const fileDiffQuerySchema = z.object({
  directory: z.string().min(1),
  path: z.string().min(1),
  staged: z.enum(['true', 'false']).optional(),
  previousPath: z.string().optional(),
}).loose();

const GIT_DIFFS_MAX_PATHS = 1000;
const diffsBodySchema = z.object({
  paths: z.array(z.string().min(1)).min(1).max(GIT_DIFFS_MAX_PATHS),
  staged: z.boolean().optional(),
  context: z.number().int().min(0).optional(),
}).loose();

const stageBodySchema = z.object({
  path: z.string().optional(),
  paths: z.array(z.unknown()).optional(),
}).loose()
  .refine((body) => {
    const values = Array.isArray(body.paths) ? body.paths : (body.path === undefined ? [] : [body.path]);
    return values.some((value) => isString(value) && value.trim());
  }, { message: 'path parameter is required', path: ['path'] });

const applyHunkBodySchema = z.object({
  path: z.string().min(1),
  patch: z.string().trim().min(1),
  action: z.enum(['stage', 'unstage', 'discard']),
}).loose();

const commitBodySchema = z.object({
  message: z.string().min(1),
  changeId: z.boolean().optional(),
  notes: z.boolean().optional(),
  addAll: z.boolean().optional(),
  files: z.unknown().optional(),
  stageFiles: z.unknown().optional(),
}).loose();

const branchBodySchema = z.object({
  branch: z.string().min(1),
}).loose();

const createBranchBodySchema = z.object({
  name: z.string().min(1),
  startPoint: z.string().optional(),
}).loose();

const deleteBranchBodySchema = z.object({
  branch: z.string().min(1),
  force: z.unknown().optional(),
}).loose();

const renameBranchBodySchema = z.object({
  oldName: z.string().min(1),
  newName: z.string().min(1),
}).loose();

const hashBodySchema = z.object({
  hash: z.string().regex(COMMIT_HASH, 'hash must be a valid commit SHA'),
}).loose();

const resetBodySchema = z.object({
  hash: z.string().regex(COMMIT_HASH, 'hash must be a valid commit SHA'),
  mode: z.enum(['soft', 'mixed', 'hard']),
  force: z.unknown().optional(),
}).loose();

const removeRemoteBodySchema = z.object({
  remote: z.string().trim().min(1),
}).loose();

const removeWorktreeBodySchema = z.object({
  directory: z.string().min(1),
  deleteLocalBranch: z.boolean().optional(),
  teardownCommand: z.string().optional(),
}).loose();

const archiveWorktreeBodySchema = z.object({
  directory: z.string().min(1),
  id: z.unknown().optional(),
  title: z.unknown().optional(),
  sessionIds: z.unknown().optional(),
}).loose();

const restoreArchiveBodySchema = z.object({
  id: z.unknown().optional(),
  recovery: z.unknown().optional(),
}).loose();

const deleteArchiveBodySchema = z.object({
  id: z.unknown().optional(),
  deleteBranch: z.boolean().optional(),
}).loose();

const validateDirectoryBodySchema = z.object({
  directory: z.string().min(1),
  worktreeRoot: z.string().min(1),
}).loose();

const canonicalizeBodySchema = z.object({
  directory: z.string().min(1),
}).loose();

const branchPushStatusBodySchema = z.object({
  branches: z.array(z.string()),
}).loose();

const branchesQuerySchema = z.object({
  directory: z.string().min(1),
  remote: z.enum(['live', 'local']).optional(),
}).loose();

const logQuerySchema = z.object({
  directory: z.string().min(1),
  maxCount: z.coerce.number().int().positive().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  file: z.string().optional(),
  all: z.enum(['true', 'false']).optional(),
}).loose();

const commitFilesQuerySchema = z.object({
  directory: z.string().min(1),
  hash: z.string().min(1),
}).loose();

const commitDiffQuerySchema = z.object({
  directory: z.string().trim().min(1),
  hash: z.string().trim().min(1),
  path: z.string().optional(),
  previousPath: z.string().optional(),
  context: z.coerce.number().int().min(0).optional(),
}).loose();

const commitFileDiffQuerySchema = z.object({
  directory: z.string().min(1),
  hash: z.string().regex(COMMIT_HASH, 'hash must be a valid commit SHA'),
  path: z.string().min(1),
  binary: z.enum(['true', 'false']).optional(),
  previousPath: z.string().optional(),
}).loose();

const worktreeTitleBodySchema = z.object({ title: z.string(), by: z.enum(['user', 'agent']).default('user') }).loose();
const worktreePinBodySchema = z.object({ pinned: z.boolean(), list: z.string().nullable().optional() }).loose();

const checkoutTrustBodySchema = z.strictObject({
  digest: z.string(),
  decision: z.enum(['run', 'skip']),
});

const emptyBodySchema = z.preprocess(
  (body) => body ?? {},
  z.looseObject({}).refine((body) => Object.keys(body).length === 0, {
    message: 'The request body must be empty',
  }),
);

const managedSshPassphrase = z.string().max(1024).regex(/^[^\0\r\n]*$/);
const managedSshBodySchema = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('inventory') }),
  z.strictObject({ operation: z.literal('discover'), passphrase: managedSshPassphrase.optional() }),
  z.strictObject({
    operation: z.literal('import'),
    candidateId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
    expectedFingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}=?$/),
    confirmed: z.literal(true),
    passphrase: managedSshPassphrase.optional(),
  }),
]);

const projectsBatchBodySchema = z.object({
  directories: z.array(z.unknown()).min(1),
  fields: z.array(z.unknown()).optional(),
}).loose();

const PROJECT_BATCH_MAX_DIRECTORIES = 200;

const userAction = (handler: RouteHandler) => (req: Request, res: Response, next: NextFunction) => runAsUserAction(() => handler(req, res, next));
export function registerGitRoutes(app: Application, {
  gitLibraries: gitLibraryOverrides, networkOperations, managedSshInventory, getSourceControlBinding, contributorProvenance,
  resolveChangeRequestSource, backfillIdentities,
  createHttpsCredentialReference, resolveSourceControlAccount, errorRedactionSecrets = [], worktreeBootstrapStore,
  worktreeLeaseControl, worktreeArchiveSessionService, worktreeInstanceDisposer,
  emitWorktreeChanged, onBranchRewritten,
}: GitRouteDependencies = {}) {
  const lib: GitLibraries = { ...spreadGitLibraries(), ...gitLibraryOverrides };
  if (emitWorktreeChanged) {
    lib.subscribeWorktreeTopologyChanges(emitWorktreeChanged);
  }

  const requestSecrets = (directory?: string) => directory
    ? [...errorRedactionSecrets, directory]
    : [...errorRedactionSecrets];
  const logRedacted = <Cause>(label: string, error: Cause, directory?: string) => {
    console.error(`${label}:`, redactGitText(error, { secrets: requestSecrets(directory) }));
  };
  const failOperation = <Cause>(res: Response, logLabel: string, detail: string, error: Cause, directory?: string) => {
    logRedacted(logLabel, error, directory);
    return problem(res, 500, 'OPERATION_FAILED', detail, { title: 'Host operation failed' });
  };
  const sendValidatedJson = <Payload>(res: Response, schema: z.ZodType, payload: Payload, logLabel: string, detail: string, directory?: string, statusCode = 200): Response | undefined => {
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      return failOperation(res, logLabel, detail, parsed.error, directory);
    }
    return res.status(statusCode).json(payload);
  };

  const resolveDirectoryQuery = <Value>(value: Value, preserveWhitespace = false) => {
    const raw = Array.isArray(value) ? value[0] : value;
    if (!isString(raw)) {
      return null;
    }
    const normalized = preserveWhitespace ? raw : raw.trim();
    return normalized || null;
  };

  const extractGitErrorText = <Cause>(error: Cause) => {
    const fields = errorFields(error);
    const message = isString(fields?.message) ? fields.message : '';
    const stderr = isString(fields?.stderr) ? fields.stderr : '';
    const stdout = isString(fields?.stdout) ? fields.stdout : '';
    const fallback = !message && error != null ? String(error) : '';
    return [message, stderr, stdout, fallback]
      .map((value) => String(value || '').trim())
      .filter(Boolean)
      .join('\n');
  };

  const isNonRepoGitError = <Cause>(error: Cause) => /not a git repository/i.test(extractGitErrorText(error));
  const isUnreadableRepositoryError = <Cause>(error: Cause) => ['GIT_REPOSITORY_UNREADABLE', DIRECTORY_UNREACHABLE].some((code) => errorFields(error)?.code === code);
  const probeOptions = { failOnGitError: true };
  const sendUnreadableRepository = <Cause>(res: Response, error: Cause, directory?: string) => {
    logRedacted('Git repository is unreadable', error, directory);
    return problem(res, 500, 'OPERATION_FAILED', 'The repository could not be read.', {
      title: 'Host operation failed',
      details: { reason: 'GIT_REPOSITORY_UNREADABLE' },
    });
  };
  const sendNotRepository = (res: Response) => problem(res, 409, 'CONFLICT', 'This directory is not a Git repository.', {
    details: { reason: 'not_repository' },
  });

  const GIT_PATH_ERROR_STATUS = new Map<unknown, number>([['path_not_found', 404], ['nested_repository', 422], ['untracked_directory', 422]]);
  const GIT_PATH_ERROR_MESSAGES = new Map<string, string>([
    ['path_not_found', 'The path does not exist in the repository.'],
    ['nested_repository', 'The path is a nested repository.'],
    ['untracked_directory', 'The path is an untracked directory.'],
  ]);
  const sendGitPathError = <Cause>(res: Response, error: Cause) => {
    const code = errorFields(error)?.code;
    const status = GIT_PATH_ERROR_STATUS.get(code);
    if (!status || !isString(code)) return false;
    problem(res, status, status === 404 ? 'NOT_FOUND' : 'UNPROCESSABLE_CONTENT', GIT_PATH_ERROR_MESSAGES.get(code) ?? 'The path is unavailable.', {
      details: { reason: code },
    });
    return true;
  };

  const nonRepoStatusPayload = () => ({
    isGitRepository: false,
    files: [],
    branch: null,
    ahead: 0,
    behind: 0,
  });

  type ListedWorktree = { path: string; provenance?: { kind: 'contributor-fork'; revision: number; trust: 'untrusted'; push: 'destination-selection-required' } };
  const enrichWorktreeProvenance = async <Worktree extends ListedWorktree>(worktrees: Worktree[]) => {
    if (contributorProvenance?.readMany instanceof Function) {
      const records = await contributorProvenance.readMany(worktrees.map((worktree) => worktree.path));
      for (let index = 0; index < worktrees.length; index += 1) {
        const worktree = worktrees[index];
        const record = records[index];
        if (worktree && record?.provenance?.kind === 'contributor-fork') {
          worktree.provenance = {
            kind: 'contributor-fork', revision: record.revision,
            trust: 'untrusted', push: 'destination-selection-required',
          };
        }
      }
    }
    return worktrees;
  };

  const isContributorCheckout = contributorProvenance?.read instanceof Function
    ? async (worktreeDirectory: string) => (await contributorProvenance.read(worktreeDirectory)).provenance?.kind === 'contributor-fork'
    : undefined;
  const checkoutProvenance = (provenance: ContributorProvenance) => {
    const { sourceSha } = provenance;
    if (!isString(sourceSha)) {
      throw Object.assign(new Error('Contributor worktree HEAD changed'), { code: 'STALE_CONFIG', status: 409 });
    }
    return { ...provenance, sourceSha };
  };

  const worktreeTeardownCodeOf = <Cause>(error: Cause) => (errorFields(error)?.code === 'WORKTREE_TEARDOWN_FAILED' ? 'WORKTREE_TEARDOWN_FAILED' : undefined);

  const NETWORK_ERROR_MESSAGES = {
    NOT_FOUND: 'Git network operation was not found',
    INVALID_REQUEST: 'Invalid Git network operation request',
    STALE_REPOSITORY: 'Git repository authority changed',
    STALE_BINDING: 'Source control binding changed',
    STALE_CONFIG: 'Git repository configuration changed',
    REMOTE_CHANGED: 'Git remote or transport binding changed',
    REMOTE_URL_USERINFO: 'Remove the name before @ from remote URL',
    AUTHENTICATION_REQUIRED: 'Git authentication is required',
    DESTINATION_SELECTION_REQUIRED: 'Contributor push destination selection is required',
    CONTRIBUTOR_MANAGED_TRANSPORT_REQUIRED: 'Contributor transfers require managed credentials',
    TIMEOUT: 'Git network operation timed out',
    RUNTIME_UNSUPPORTED: 'Git network operations are unavailable',
    UNKNOWN: 'Git network operation request failed',
  };
  type PublicNetworkCode = keyof typeof NETWORK_ERROR_MESSAGES;
  const PRESERVED_NETWORK_CODES: readonly PublicNetworkCode[] = [
    'STALE_REPOSITORY', 'STALE_BINDING', 'STALE_CONFIG', 'REMOTE_CHANGED',
    'AUTHENTICATION_REQUIRED', 'TIMEOUT', 'RUNTIME_UNSUPPORTED',
    'DESTINATION_SELECTION_REQUIRED', 'CONTRIBUTOR_MANAGED_TRANSPORT_REQUIRED',
  ];
  const NETWORK_PROBLEM_CODE = {
    NOT_FOUND: { status: 404, code: 'NOT_FOUND' },
    INVALID_REQUEST: { status: 400, code: 'INVALID_REQUEST' },
    STALE_REPOSITORY: { status: 409, code: 'CONFLICT' },
    STALE_BINDING: { status: 409, code: 'CONFLICT' },
    STALE_CONFIG: { status: 409, code: 'CONFLICT' },
    REMOTE_CHANGED: { status: 409, code: 'CONFLICT' },
    REMOTE_URL_USERINFO: { status: 400, code: 'INVALID_REQUEST' },
    AUTHENTICATION_REQUIRED: { status: 401, code: 'UNAUTHORIZED' },
    DESTINATION_SELECTION_REQUIRED: { status: 409, code: 'CONFLICT' },
    CONTRIBUTOR_MANAGED_TRANSPORT_REQUIRED: { status: 409, code: 'CONFLICT' },
    TIMEOUT: { status: 500, code: 'OPERATION_FAILED' },
    RUNTIME_UNSUPPORTED: { status: 501, code: 'OPERATION_FAILED' },
    UNKNOWN: { status: 500, code: 'OPERATION_FAILED' },
  } satisfies Record<PublicNetworkCode, { status: number; code: 'INVALID_REQUEST' | 'NOT_FOUND' | 'CONFLICT' | 'OPERATION_FAILED' | 'UNAUTHORIZED' }>;
  const sendNetworkOperationError = <Cause>(req: Request, res: Response, error: Cause) => {
    const fields = errorFields(error);
    const code = isString(fields?.code) ? fields.code : 'UNKNOWN';
    const storageFailure = code === 'GIT_NETWORK_OPERATION_STORAGE_INVALID';

    let publicCode: PublicNetworkCode | undefined;
    if (code === 'GIT_NETWORK_OPERATION_NOT_FOUND') publicCode = 'NOT_FOUND';
    else if (fields?.reason === 'needs-attention') publicCode = 'AUTHENTICATION_REQUIRED';
    else if (code === 'SOURCE_CONTROL_BINDING_STALE') publicCode = 'STALE_BINDING';
    else if (code === 'UNSUPPORTED_SOURCE_CONTROL_REPOSITORY') publicCode = 'STALE_REPOSITORY';
    else if (code === 'GIT_NETWORK_OPERATION_AUTHORITY_CHANGED') publicCode = 'REMOTE_CHANGED';
    else if (code === 'INVALID_GIT_REMOTE_USERINFO') publicCode = 'REMOTE_URL_USERINFO';
    if (!publicCode && !storageFailure && code.includes('INVALID')) publicCode = 'INVALID_REQUEST';
    if (!publicCode) publicCode = PRESERVED_NETWORK_CODES.find((preserved) => preserved === code);
    publicCode ??= 'UNKNOWN';

    const requestBody = isPlainObject(req.body) ? req.body : {};
    const requestPaths = [requestBody.directory, requestBody.destinationPath].filter(isString);
    const redactor = createGitRedactor({ secrets: [...errorRedactionSecrets, ...requestPaths] });
    const redacted = redactor.error(error, NETWORK_ERROR_MESSAGES[publicCode]);
    console.error('Git network operation request failed:', redacted);

    const mapping = NETWORK_PROBLEM_CODE[publicCode];
    let status = mapping.status;
    const errorStatus = fields?.status;
    if (publicCode !== 'UNKNOWN' && isInteger(errorStatus) && errorStatus >= 400 && errorStatus < 600) status = errorStatus;
    else if (publicCode === 'UNKNOWN' && !isInteger(errorStatus)) status = 500;

    const details: ContractJsonObject = { reason: publicCode };
    return problem(res, status, mapping.code, NETWORK_ERROR_MESSAGES[publicCode], {
      title: status >= 500 ? 'Host operation failed' : 'Host request failed',
      details,
    });
  };
  const operationId = (req: Request) => {
    const id = req.params?.id;
    return isString(id) && NETWORK_OPERATION_ID.test(id) ? id : null;
  };
  app.post('/api/git/managed-ssh-credentials', async (req, res) => {
    const input = parseBody(managedSshBodySchema, req, res);
    if (!input) return;
    const { operation } = input;
    const passphraseInput = 'passphrase' in input && isString(input.passphrase) ? { passphrase: input.passphrase } : {};
    res.set('Cache-Control', 'no-store');
    if (!managedSshInventory) {
      return problem(res, 501, 'OPERATION_FAILED', 'Managed SSH inventory is unavailable', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      if (operation === 'inventory') return res.json(await managedSshInventory.inventory());
      if (operation === 'discover') return res.json(await managedSshInventory.discover(passphraseInput));
      if (!('candidateId' in input) || !('expectedFingerprint' in input)) throw new TypeError('Managed SSH import input is invalid');
      return res.json(await managedSshInventory.import({
        candidateId: input.candidateId,
        expectedFingerprint: input.expectedFingerprint,
        confirmed: true,
        ...passphraseInput,
      }));
    } catch (error) {
      const errors = {
        inventory: 'The managed SSH inventory could not be read.',
        discover: 'Managed SSH keys could not be discovered.',
        import: 'The managed SSH key could not be imported.',
      };
      return failOperation(res, 'Managed SSH inventory request failed', errors[operation], error);
    }
  });
  const worktreeCreation = createWorktreeCreation({
    getGitLibraries: async () => ({
      getRepositoryRemoteUrls: lib.getRepositoryRemoteUrls,
      validateWorktreeCreate: lib.validateWorktreeCreate,
      createWorktree: lib.createWorktree,
      markGeneratedBranchName: lib.markGeneratedBranchName,
      seedBranchTaskTitle: lib.seedBranchTaskTitle,
    }),
    networkOperations,
    getSourceControlBinding,
    contributorProvenance,
    resolveChangeRequestSource,
    createHttpsCredentialReference,
    resolveSourceControlAccount,
    worktreeBootstrapStore, disposeInstance: worktreeInstanceDisposer,
  });
  const rejectLegacyNetworkOperation = async (directory: string, res: Response) => {
    if (contributorProvenance?.read instanceof Function) {
      try {
        const record = await contributorProvenance.read(directory);
        if (record.provenance?.kind === 'contributor-fork') {
          problem(res, 409, 'CONFLICT', 'Contributor worktrees require an exact managed destination selection', {
            details: { reason: 'DESTINATION_SELECTION_REQUIRED' },
          });
          return true;
        }
      } catch (error) {
        failOperation(res, 'Failed to verify contributor worktree provenance', 'The contributor worktree provenance could not be verified.', error, directory);
        return true;
      }
    }
    problem(res, 409, 'CONFLICT', 'Git network operations require the planned operation API', {
      details: { reason: 'GIT_NETWORK_OPERATION_REQUIRED' },
    });
    return true;
  };

  app.post('/api/git/network-operations', async (req, res) => {
    if (!networkOperations) {
      return problem(res, 501, 'OPERATION_FAILED', 'Git network operations are unavailable', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      return sendValidatedJson(res, HostGitNetworkOperationPlanSchema, await networkOperations.plan(jsonBody(req.body)),
        'Git network operation plan violates the wire contract', 'The Git network operation could not be planned.', undefined, 201);
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.post('/api/git/contributor-destinations', async (req, res) => {
    if (!(networkOperations?.issueContributorDestination instanceof Function)) {
      return problem(res, 501, 'OPERATION_FAILED', 'Contributor destination selection is unavailable', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      return sendValidatedJson(res, HostGitContributorDestinationSchema, await networkOperations.issueContributorDestination(jsonBody(req.body)),
        'Git contributor destination selection violates the wire contract', 'The contributor push destination could not be selected.', undefined, 201);
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.get('/api/git/contributor-destinations', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    if (!(getSourceControlBinding instanceof Function) || !(contributorProvenance?.read instanceof Function)) {
      return problem(res, 501, 'OPERATION_FAILED', 'Contributor destination selection is unavailable',
        { title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' } });
    }
    const directory = query.directory;
    try {
      const [record, bindingRead] = await Promise.all([
        contributorProvenance.read(directory), getSourceControlBinding(directory),
      ]);
      const provenance = record.provenance;
      if (provenance?.kind !== 'contributor-fork') {
        return sendValidatedJson(res, HostGitContributorDestinationCandidatesSchema, { kind: 'ordinary' },
          'Git contributor destination candidates violate the wire contract', 'The contributor push destination candidates could not be read.', directory);
      }
      const binding = bindingRead.binding;
      if (!binding || binding.repositoryId !== record.repositoryId
        || binding.repositoryId !== bindingRead.repository.repositoryId || binding.revision !== bindingRead.revision) {
        return problem(res, 409, 'CONFLICT', 'Contributor push destination selection is required', {
          details: { reason: 'DESTINATION_SELECTION_REQUIRED' },
        });
      }
      type BoundProvider = (typeof binding.providers)[number];
      const accountCache = new Map<string, Promise<unknown>>();
      const accountFor = async (provider: BoundProvider) => {
        const key = `${provider.provider}\0${provider.instance}\0${provider.accountId}`;
        if (!accountCache.has(key)) {
          accountCache.set(key, resolveSourceControlAccount instanceof Function
            ? Promise.resolve(resolveSourceControlAccount(provider)).catch(() => null)
            : Promise.resolve(null));
        }
        return accountCache.get(key);
      };
      const currentRemotes = new Map(bindingRead.repository.remotes.map((remote) => [remote.name, remote]));
      const candidates = await Promise.all(binding.remotes
        .filter((remote) => {
          const current = currentRemotes.get(remote.name);
          return remote.mode === 'managed' && remote.credentialId && remote.readiness === 'ready' && current
            && remote.fetch.fingerprint === current.fetch.fingerprint && remote.push.fingerprint === current.push.fingerprint;
        })
        .map(async (remote) => {
          let classification = 'other';
          const providers = binding.providers.filter((provider) => provider.primaryRemote === remote.name
            && provider.readiness === 'ready' && provider.endpoint?.fingerprint === remote.fetch.fingerprint);
          const boundRepository = providers.some((provider) => provider.provider === provenance.provider
            && provider.instance === provenance.instance
            && provider.accountId === provenance.accountId
            && remote.name === provenance.primaryRemote);
          if (remote.push.fingerprint === provenance.endpointFingerprint) {
            classification = 'contributor-fork';
          } else if (boundRepository) {
            classification = 'bound-repository';
          } else {
            for (const provider of providers) {
              const account = await accountFor(provider);
              const user = isPlainObject(account) && isPlainObject(account.user) ? account.user : undefined;
              const login = String(user?.login || user?.username || '').toLowerCase();
              if (login && provider.repository?.owner?.toLowerCase() === login) {
                classification = 'own-fork';
                break;
              }
            }
          }
          return {
            remote: { name: remote.name, endpoint: remote.push },
            transportMode: 'managed',
            classification,
          };
        }));
      if (!candidates.length) {
        return problem(res, 409, 'CONFLICT', 'Contributor push destination selection is required', {
          details: { reason: 'DESTINATION_SELECTION_REQUIRED' },
        });
      }
      return sendValidatedJson(res, HostGitContributorDestinationCandidatesSchema, {
        kind: 'contributor',
        repositoryId: binding.repositoryId,
        bindingRevision: binding.revision,
        configRevision: bindingRead.repository.configRevision,
        provenanceRevision: record.revision,
        candidates,
      }, 'Git contributor destination candidates violate the wire contract', 'The contributor push destination candidates could not be read.', directory);
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.get('/api/git/worktrees/checkout-trust', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    if (!(contributorProvenance?.read instanceof Function)) {
      return problem(res, 400, 'INVALID_REQUEST', 'A contributor worktree directory is required');
    }
    const directory = query.directory;
    try {
      const record = await contributorProvenance.read(directory);
      if (record.provenance?.kind !== 'contributor-fork') {
        return problem(res, 409, 'CONFLICT', 'Git repository configuration changed', { details: { reason: 'STALE_CONFIG' } });
      }
      const inspection = await lib.inspectContributorCheckoutActions(directory, checkoutProvenance(record.provenance));
      return sendValidatedJson(res, HostGitCheckoutTrustSchema, {
        state: inspection.state,
        digest: inspection.digest,
        actions: inspection.actions.map((action) => ({
          kind: action.kind,
          label: action.kind === 'post-checkout-hook' ? 'post-checkout' : action.command,
        })),
      }, 'Git checkout trust inspection violates the wire contract', 'The checkout trust inspection could not be read.', directory);
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.post('/api/git/worktrees/checkout-trust', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(checkoutTrustBodySchema, req, res);
    if (!body) return;
    try {
      if (!contributorProvenance) throw new TypeError('Contributor provenance is unavailable');
      const record = await contributorProvenance.read(query.directory);
      if (record.provenance?.kind !== 'contributor-fork') {
        return problem(res, 409, 'CONFLICT', 'Contributor worktree changed', { details: { reason: 'STALE_CONFIG' } });
      }
      const provenance = checkoutProvenance(record.provenance);
      if (!networkOperations) throw new TypeError('Git network operations are unavailable');
      const result = await networkOperations.decideCheckoutTrust({
        directory: query.directory,
        repositoryId: record.repositoryId,
        digest: body.digest,
        decision: body.decision,
        headSha: provenance.sourceSha,
        nullRef: '0'.repeat(40),
        inspect: () => lib.inspectContributorCheckoutActions(query.directory, provenance),
      });
      if (!isPlainObject(result) || !('operationId' in result)) {
        return res.json(result);
      }
      return sendValidatedJson(res, HostGitNetworkOperationSnapshotSchema, result,
        'Git checkout trust operation violates the wire contract', 'The checkout trust operation could not be read.', query.directory);
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.post('/api/git/network-operations/:id/execute', async (req, res) => {
    const id = operationId(req);
    if (!id) return problem(res, 400, 'INVALID_REQUEST', 'The Git network operation request is invalid');
    const body = parseBody(emptyBodySchema, req, res);
    if (!body) return;
    if (!networkOperations) {
      return problem(res, 501, 'OPERATION_FAILED', 'Git network operations are unavailable', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      return sendValidatedJson(res, HostGitNetworkOperationSnapshotSchema, await networkOperations.execute(id),
        'Git network operation execution violates the wire contract', 'The Git network operation could not be executed.');
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.get('/api/git/network-operations/:id', async (req, res) => {
    const id = operationId(req);
    if (!id) return problem(res, 400, 'INVALID_REQUEST', 'The Git network operation ID is invalid');
    if (!networkOperations) {
      return problem(res, 501, 'OPERATION_FAILED', 'Git network operations are unavailable', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      return sendValidatedJson(res, HostGitNetworkOperationSnapshotSchema, await networkOperations.get(id),
        'Git network operation violates the wire contract', 'The Git network operation could not be read.');
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.post('/api/git/network-operations/:id/cancel', async (req, res) => {
    const id = operationId(req);
    if (!id) return problem(res, 400, 'INVALID_REQUEST', 'The Git network operation request is invalid');
    const body = parseBody(emptyBodySchema, req, res);
    if (!body) return;
    if (!networkOperations) {
      return problem(res, 501, 'OPERATION_FAILED', 'Git network operations are unavailable', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      return sendValidatedJson(res, HostGitNetworkOperationSnapshotSchema, await networkOperations.cancel(id),
        'Git network operation cancellation violates the wire contract', 'The Git network operation could not be cancelled.');
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  let identitiesBackfilled = false;
  app.get('/api/git/identities', async (_req, res) => {
    try {
      if (!identitiesBackfilled && backfillIdentities instanceof Function) {
        identitiesBackfilled = true;
        await backfillIdentities();
      }
      const profiles = lib.getProfiles();
      res.set('Cache-Control', 'no-store');
      res.json(profiles.map(toPublicGitIdentityProfile));
    } catch (error) {
      failOperation(res, 'Failed to list git identity profiles', 'The git identity profiles could not be listed.', error);
    }
  });

  app.post('/api/git/identities', async (req, res) => {
    const { createProfile } = lib;
    try {
      const profile = createProfile(parsePublicGitIdentityProfile(req.body));
      res.json(toPublicGitIdentityProfile(profile));
    } catch (error) {
      logRedacted('Failed to create git identity profile', error);
      problem(res, 400, 'INVALID_REQUEST', 'The git identity profile could not be created');
    }
  });

  app.put<unknown, { id: string }>('/api/git/identities/:id', async (req, res) => {
    try {
      const profile = lib.updateProfile(req.params.id, parsePublicGitIdentityProfile(req.body, req.params.id));
      res.json(toPublicGitIdentityProfile(profile));
    } catch (error) {
      logRedacted('Failed to update git identity profile', error);
      problem(res, 400, 'INVALID_REQUEST', 'The git identity profile could not be updated');
    }
  });

  app.delete<unknown, { id: string }>('/api/git/identities/:id', async (req, res) => {
    try {
      lib.deleteProfile(req.params.id);
      res.json({ success: true });
    } catch (error) {
      logRedacted('Failed to delete git identity profile', error);
      problem(res, 400, 'INVALID_REQUEST', 'The git identity profile could not be deleted');
    }
  });

  app.get('/api/git/global-identity', async (_req, res) => {
    try {
      const identity = await lib.getGlobalIdentity();
      res.json(toGitIdentitySummary(identity));
    } catch (error) {
      failOperation(res, 'Failed to get global git identity', 'The global git identity could not be read.', error);
    }
  });

  app.get('/api/git/check', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const isRepo = await lib.isGitRepository(query.directory, probeOptions);
      res.json({ isGitRepository: isRepo });
    } catch (error) {
      if (isUnreadableRepositoryError(error)) {
        return sendUnreadableRepository(res, error, query.directory);
      }
      if (isNonRepoGitError(error)) {
        console.warn('Git check treated non-repository path as not a git repo:', redactGitText(extractGitErrorText(error), { secrets: requestSecrets(query.directory) }));
        return res.json({ isGitRepository: false });
      }
      failOperation(res, 'Failed to check git repository', 'The repository could not be checked.', error, query.directory);
    }
  });

  const resolveBatchDirectories = (body: { directories: unknown[] }) => {
    const directories: string[] = [];
    const seen = new Set<string>();
    for (const value of body.directories) {
      const directory = resolveDirectoryQuery(value);
      if (!directory || seen.has(directory)) continue;
      seen.add(directory);
      directories.push(directory);
    }
    return directories;
  };

  const readProjectBatch = async <Entry>(
    res: Response,
    body: { directories: unknown[] },
    readDirectory: (directory: string) => Promise<Entry>,
    failedDirectory: (directory: string, message: string) => Entry,
  ) => {
    const directories = resolveBatchDirectories(body);
    if (directories.length === 0) {
      return problem(res, 400, 'INVALID_REQUEST', 'A non-empty directories array is required', { details: { path: 'directories' } });
    }
    if (directories.length > PROJECT_BATCH_MAX_DIRECTORIES) {
      return problem(res, 400, 'INVALID_REQUEST', `At most ${PROJECT_BATCH_MAX_DIRECTORIES} directories may be read at once`, { details: { path: 'directories' } });
    }
    return res.json({ projects: await readProjects(directories, readDirectory, failedDirectory) });
  };

  app.post('/api/git/projects', async (req, res) => {
    const body = parseBody(projectsBatchBodySchema, req, res);
    if (!body) return;
    const fields: unknown[] = Array.isArray(body.fields) ? body.fields : [];
    const wantsStatus = fields.includes('status');
    const wantsRoot = fields.includes('root');
    type ProjectEntry = { directory: string; isGitRepository?: boolean; status?: unknown; root?: string | null; errors?: string[]; error?: string; code?: string };
    const nonRepoEntry = (directory: string) => {
      const entry: ProjectEntry = { directory, isGitRepository: false };
      if (wantsStatus) entry.status = nonRepoStatusPayload();
      if (wantsRoot) entry.root = null;
      return entry;
    };
    return readProjectBatch(res, body, async (directory) => {
      try {
        const isRepo = await lib.isGitRepository(directory, probeOptions);
        if (!isRepo) return nonRepoEntry(directory);

        const entry: ProjectEntry = { directory, isGitRepository: true };
        const failures: string[] = [];
        const reads: Promise<void>[] = [];
        if (wantsStatus) {
          void lib.observeWorktreeTopology(directory);
          reads.push((async () => {
            try {
              entry.status = await lib.getStatus(directory);
            } catch (error) {
              logRedacted('Git project batch status failed', error, directory);
              entry.status = null;
              failures.push('status');
            }
          })());
        }
        if (wantsRoot) {
          reads.push((async () => {
            try {
              entry.root = (await lib.resolvePrimaryWorktreeRoot(directory))?.root ?? null;
            } catch (error) {
              logRedacted('Git project batch primary root failed', error, directory);
              entry.root = null;
              failures.push('root');
            }
          })());
        }
        await Promise.all(reads);
        if (failures.length > 0) entry.errors = failures;
        return entry;
      } catch (error) {
        if (isUnreadableRepositoryError(error)) {
          logRedacted('Git repository is unreadable', error, directory);
          return { directory, error: 'The repository could not be read.', code: 'GIT_REPOSITORY_UNREADABLE' };
        }
        throw error;
      }
    }, (directory, error) => ({ directory, error }));
  });

  app.post('/api/git/project-worktrees', async (req, res) => {
    const body = parseBody(projectsBatchBodySchema, req, res);
    if (!body) return;
    return readProjectBatch(res, body, async (directory) => {
      try {
        const worktrees = await enrichWorktreeProvenance(await lib.getWorktrees(directory));
        if (worktrees.length > 0) void lib.observeWorktreeTopology(directory);
        return { directory, worktrees };
      } catch (error) {
        logRedacted('Git project worktree batch failed', error, directory);
        return { directory, worktrees: null, errors: ['worktrees'] };
      }
    }, (directory) => ({ directory, worktrees: null, errors: ['worktrees'] }));
  });

  app.post('/api/git/init', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      await lib.initializeRepository(query.directory);
      return res.status(204).end();
    } catch (error) {
      const status = errorFields(error)?.statusCode;
      if (isInteger(status) && status >= 400 && status < 500) {
        logRedacted('Failed to initialize git repository', error, query.directory);
        return problem(res, status, 'INVALID_REQUEST', 'The repository could not be initialized in this directory.');
      }
      return failOperation(res, 'Failed to initialize git repository', 'The repository could not be initialized.', error, query.directory);
    }
  }));

  app.get('/api/git/remote-url', async (req, res) => {
    const query = parseQuery(remoteUrlQuerySchema, req, res);
    if (!query) return;
    try {
      const remote = query.remote?.trim() || 'origin';
      const url = await lib.getRemoteUrl(query.directory, remote);
      const displayUrl = url ? redactRemoteUrl(url) : '';
      res.json({ url: displayUrl || null });
    } catch (error) {
      failOperation(res, 'Failed to get remote url', 'The remote url could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/current-identity', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const identity = await lib.getCurrentIdentity(query.directory);
      res.json(toGitIdentitySummary(identity));
    } catch (error) {
      failOperation(res, 'Failed to get current git identity', 'The current git identity could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/has-local-identity', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const hasLocal = await lib.hasLocalIdentity(query.directory);
      res.json({ hasLocalIdentity: hasLocal });
    } catch (error) {
      failOperation(res, 'Failed to check local git identity', 'The local git identity could not be checked.', error, query.directory);
    }
  });

  app.post('/api/git/set-identity', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.strictObject({ profileId: z.string().trim().min(1) }), req, res);
    if (!body) return;
    try {
      if (body.profileId === 'global') {
        await lib.clearLocalIdentity(query.directory);
        const globalIdentity = await lib.getGlobalIdentity();
        const profile = globalIdentity?.userName && globalIdentity?.userEmail
          ? toPublicGitIdentityProfile({
            id: 'global',
            name: globalIdentity.userName,
            userName: globalIdentity.userName,
            userEmail: globalIdentity.userEmail,
          })
          : null;
        return res.json({ success: true, profile });
      }
      const profile = lib.getProfile(body.profileId);
      if (!profile) {
        return problem(res, 404, 'NOT_FOUND', 'The identity profile was not found');
      }
      const publicProfile = toPublicGitIdentityProfile(profile);
      await lib.setLocalIdentity(query.directory, publicProfile);
      res.json({ success: true, profile: publicProfile });
    } catch (error) {
      failOperation(res, 'Failed to set git identity', 'The git identity could not be set.', error, query.directory);
    }
  });

  registerGitStatusBatchRoute(app, (directory, mode) => whileReachable(directory, async () => {
    const isRepo = await lib.isGitRepository(directory, probeOptions);
    if (!isRepo) return {
      isGitRepository: false,
      status: { current: '', tracking: null, unborn: false, ahead: 0, behind: 0, aheadBase: null, files: [], isClean: true },
    };
    void lib.observeWorktreeTopology(directory);
    return { isGitRepository: true, status: await lib.getStatus(directory, { mode }) };
  }));

  app.get('/api/git/status', async (req, res) => {
    const query = parseQuery(optionalModeQuerySchema, req, res);
    if (!query) return;
    try {
      const isRepo = await lib.isGitRepository(query.directory, probeOptions);
      if (!isRepo) {
        return res.json(nonRepoStatusPayload());
      }

      void lib.observeWorktreeTopology(query.directory);

      const status = await lib.getStatus(query.directory, { mode: query.mode });
      return sendValidatedJson(res, HostGitStatusSchema, status,
        'Git status violates the wire contract', 'The git status could not be read.', query.directory);
    } catch (error) {
      if (isUnreadableRepositoryError(error)) {
        return sendUnreadableRepository(res, error, query.directory);
      }
      if (isNonRepoGitError(error)) {
        console.warn('Git status skipped for non-repository path:', redactGitText(extractGitErrorText(error), { secrets: requestSecrets(query.directory) }));
        return res.json(nonRepoStatusPayload());
      }
      failOperation(res, 'Failed to get git status', 'The git status could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/primary-root', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.resolvePrimaryWorktreeRoot(query.directory);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to resolve git primary root', 'The primary worktree root could not be resolved.', error, query.directory);
    }
  });

  app.get('/api/git/toplevel', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.resolveWorktreeTopLevel(query.directory);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to resolve git worktree toplevel', 'The worktree toplevel could not be resolved.', error, query.directory);
    }
  });

  app.post('/api/git/commit-summaries', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(commitSummariesBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.getCommitSummaries(query.directory, body.shas);
      res.json(result);
    } catch (error) {
      logRedacted('Failed to get git commit summaries', error, query.directory);
      problem(res, 400, 'INVALID_REQUEST', 'The commit summaries could not be read.');
    }
  });

  const handleIntegrateAction = <Result>(action: string, detail: string, loadHandler: () => Promise<(body: z.infer<typeof integrateBodySchema>) => Promise<Result>>) => {
    app.post(`/api/git/integrate/${action}`, async (req, res) => {
      const body = parseBody(integrateBodySchema, req, res);
      if (!body) return;
      try {
        const handler = await loadHandler();
        const result = await handler(body);
        res.json(result);
      } catch (error) {
        logRedacted(`Failed to run git integrate ${action}`, error);
        problem(res, 400, 'INVALID_REQUEST', detail);
      }
    });
  };

  handleIntegrateAction('plan', 'The integration plan could not be computed.', async () => {
    return (body) => lib.computeIntegratePlan(body);
  });

  handleIntegrateAction('conflict-details', 'The integration conflict details could not be read.', async () => {
    return (body) => lib.getIntegrateConflictDetails(body.tempWorktreePath);
  });

  handleIntegrateAction('conflicts', 'The integration conflicts could not be listed.', async () => {
    return (body) => lib.listIntegrateConflicts(body.directory);
  });
  handleIntegrateAction('cherry-pick-status', 'The integration status could not be read.', async () => {
    return (body) => lib.isIntegrateInProgress(body.tempWorktreePath);
  });

  handleIntegrateAction('run', 'The integration could not run.', async () => {
    return (body) => runAsUserAction(() => lib.integrateWorktreeCommits(isPlainObject(body.plan) ? body.plan : undefined));
  });

  handleIntegrateAction('abort', 'The integration could not be aborted.', async () => {
    return (body) => lib.abortIntegrate(isPlainObject(body.state) ? body.state : undefined);
  });

  handleIntegrateAction('continue', 'The integration could not continue.', async () => {
    return (body) => runAsUserAction(() => lib.continueIntegrate(isPlainObject(body.state) ? body.state : undefined));
  });

  app.get('/api/git/diff', async (req, res) => {
    const query = parseQuery(pathQuerySchema, req, res);
    if (!query) return;
    try {
      const { diff, submodule } = await lib.getPathDiff(query.directory, {
        path: query.path,
        staged: query.staged === 'true',
        previousPath: query.previousPath || undefined,
        contextLines: query.context ?? 3,
      });

      res.json({ diff, submodule });
    } catch (error) {
      if (sendGitPathError(res, error)) return;
      if (isNonRepoGitError(error)) {
        return sendNotRepository(res);
      }
      failOperation(res, 'Failed to get git diff', 'The git diff could not be read.', error, query.directory);
    }
  });

  app.post('/api/git/diffs', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(diffsBodySchema, req, res);
    if (!body) return;
    try {
      const diffs = await lib.getPathDiffs(query.directory, {
        paths: body.paths,
        staged: body.staged === true,
        contextLines: body.context ?? 3,
      });

      res.json({ diffs });
    } catch (error) {
      if (isNonRepoGitError(error)) {
        return sendNotRepository(res);
      }
      failOperation(res, 'Failed to get git diffs', 'The git diffs could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/file-diff', async (req, res) => {
    const query = parseQuery(fileDiffQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.getFileDiff(query.directory, {
        path: query.path,
        staged: query.staged === 'true',
        previousPath: query.previousPath || undefined,
      });

      res.json({
        original: result.original,
        modified: result.modified,
        path: result.path,
        isBinary: Boolean(result.isBinary),
        submodule: result.submodule ?? null,
      });
    } catch (error) {
      if (sendGitPathError(res, error)) return;
      if (isNonRepoGitError(error)) {
        return sendNotRepository(res);
      }
      failOperation(res, 'Failed to get git file diff', 'The file diff could not be read.', error, query.directory);
    }
  });

  registerGitRangeRoutes(app, { networkOperations, getSourceControlBinding });

  app.post('/api/git/revert', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.object({ path: z.string().min(1), scope: z.enum(['working', 'all']).optional() }).loose(), req, res);
    if (!body) return;
    try {
      await lib.revertFile(query.directory, body.path, { scope: body.scope });
      res.json({ success: true });
    } catch (error) {
      failOperation(res, 'Failed to revert git file', 'The file could not be reverted.', error, query.directory);
    }
  });

  const readStagePaths = (body: { path?: string | undefined; paths?: unknown[] | undefined }) => {
    const filePaths = Array.isArray(body.paths) ? body.paths : (body.path === undefined ? [] : [body.path]);
    return filePaths.filter((value): value is string => typeof value === 'string');
  };

  app.post('/api/git/stage', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(stageBodySchema, req, res);
    if (!body) return;
    try {
      await lib.stageFiles(query.directory, readStagePaths(body));
      res.json({ success: true });
    } catch (error) {
      failOperation(res, 'Failed to stage git file', 'The files could not be staged.', error, query.directory);
    }
  });

  app.post('/api/git/unstage', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(stageBodySchema, req, res);
    if (!body) return;
    try {
      await lib.unstageFiles(query.directory, readStagePaths(body));
      res.json({ success: true });
    } catch (error) {
      failOperation(res, 'Failed to unstage git file', 'The files could not be unstaged.', error, query.directory);
    }
  });

  app.post('/api/git/apply-hunk', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(applyHunkBodySchema, req, res);
    if (!body) return;
    try {
      await lib.applyHunk(query.directory, body.path, { patch: body.patch, action: body.action });
      res.json({ success: true });
    } catch (error) {
      failOperation(res, 'Failed to apply git hunk', 'The hunk could not be applied.', error, query.directory);
    }
  });

  app.post('/api/git/pull', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    await rejectLegacyNetworkOperation(query.directory, res);
  });

  app.post('/api/git/push', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    await rejectLegacyNetworkOperation(query.directory, res);
  });

  app.get('/api/git/stashes', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      res.json({ stashes: await lib.listStashes(query.directory) });
    } catch (error) {
      failOperation(res, 'Failed to list stashes', 'The stashes could not be listed.', error, query.directory);
    }
  });

  app.post('/api/git/stashes/file-counts', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({}), req, res);
    if (!body) return;
    try {
      res.json({ counts: await lib.countStashFiles(query.directory, body.refs) });
    } catch (error) {
      failOperation(res, 'Failed to count stash files', 'The stash files could not be counted.', error, query.directory);
    }
  });

  app.post('/api/git/stash', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({}), req, res);
    if (!body) return;
    try {
      res.json(await lib.stashPush(query.directory, body));
    } catch (error) {
      failOperation(res, 'Failed to stash changes', 'The changes could not be stashed.', error, query.directory);
    }
  });

  app.post('/api/git/stash/apply', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({}), req, res);
    if (!body) return;
    try {
      res.json(await lib.stashApply(query.directory, body));
    } catch (error) {
      failOperation(res, 'Failed to apply stash', 'The stash could not be applied.', error, query.directory);
    }
  });

  app.post('/api/git/stash/pop', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({}), req, res);
    if (!body) return;
    try {
      res.json(await lib.stashPop(query.directory, body));
    } catch (error) {
      failOperation(res, 'Failed to pop stash', 'The stash could not be popped.', error, query.directory);
    }
  });

  app.post('/api/git/stash/drop', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({}), req, res);
    if (!body) return;
    try {
      res.json(await lib.stashDrop(query.directory, body));
    } catch (error) {
      failOperation(res, 'Failed to drop stash', 'The stash could not be dropped.', error, query.directory);
    }
  });

  app.post('/api/git/fetch', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    await rejectLegacyNetworkOperation(query.directory, res);
  });

  app.get('/api/git/remotes', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const [remotes, addresses] = await Promise.all([lib.getRemotes(query.directory), lib.getRepositoryRemoteUrls(query.directory)]);
      const onDisk = new Set(addresses
        .filter((remote) => isDiskPathRemoteUrl(remote.fetchUrl) || isDiskPathRemoteUrl(remote.pushUrl))
        .map((remote) => remote.name));
      res.json(remotes.filter((remote) => !onDisk.has(remote.name)).map(toGitRemoteSummary));
    } catch (error) {
      failOperation(res, 'Failed to get remotes', 'The remotes could not be read.', error, query.directory);
    }
  });

  app.delete('/api/git/remotes', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(removeRemoteBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.removeRemote(query.directory, { remote: body.remote });
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to remove remote', 'The remote could not be removed.', error, query.directory);
    }
  });

  app.post('/api/git/change-id', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({ expectedHead: z.string().optional() }), req, res);
    if (!body) return;
    try {
      const { addChangeIdToHead } = await import('../source-control/change-id.js');
      const { sha, changeId, branch } = await addChangeIdToHead(query.directory, body.expectedHead ?? '');
      onBranchRewritten?.({ directory: query.directory, branch });
      return res.json({ sha, changeId });
    } catch (error) {
      const status = statusOf(error);
      const fields = errorFields(error);
      if (status !== undefined && status < 500) {
        const details: ContractJsonObject = {};
        if (isString(fields?.code)) details.reason = fields.code;
        return problem(res, status, status === 409 ? 'CONFLICT' : status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST',
          'The Change-Id could not be added.', { details: Object.keys(details).length > 0 ? details : undefined });
      }
      logRedacted('Failed to add a Change-Id', error, query.directory);
      return problem(res, 500, 'OPERATION_FAILED', 'The Change-Id could not be added.', {
        title: 'Host operation failed',
        details: { reason: isString(fields?.code) ? fields.code : 'CHANGE_ID_FAILED' },
      });
    }
  }));

  app.post('/api/git/rebase', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({ onto: z.string().optional() }), req, res);
    if (!body) return;
    try {
      const result = await lib.rebase(query.directory, body.onto === undefined ? {} : { onto: body.onto });
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to rebase', 'The rebase could not be completed.', error, query.directory);
    }
  }));

  app.post('/api/git/rebase/abort', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.abortRebase(query.directory);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to abort rebase', 'The rebase could not be aborted.', error, query.directory);
    }
  });

  app.post('/api/git/merge', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({ branch: z.string().optional() }), req, res);
    if (!body) return;
    try {
      const result = await lib.merge(query.directory, body.branch === undefined ? {} : { branch: body.branch });
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to merge', 'The merge could not be completed.', error, query.directory);
    }
  }));

  app.post('/api/git/merge/abort', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.abortMerge(query.directory);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to abort merge', 'The merge could not be aborted.', error, query.directory);
    }
  });

  app.post('/api/git/rebase/continue', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.continueRebase(query.directory);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to continue rebase', 'The rebase could not be continued.', error, query.directory);
    }
  }));

  app.post('/api/git/merge/continue', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.continueMerge(query.directory);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to continue merge', 'The merge could not be continued.', error, query.directory);
    }
  }));

  app.get('/api/git/conflict-details', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.getConflictDetails(query.directory);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to get conflict details', 'The conflict details could not be read.', error, query.directory);
    }
  });


  app.post('/api/git/commit', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(commitBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.commit(query.directory, body.message, {
        addAll: body.addAll === true,
        files: body.files,
        stageFiles: body.stageFiles,
        changeId: body.changeId,
        notes: body.notes,
        notesMessage: body.message,
      });
      res.json(result);
    } catch (error) {
      const errorInfo = errorFields(error);
      if (errorInfo?.code === 'COMMIT_EXTRAS_FAILED') {
        const details: ContractJsonObject = { reason: 'COMMIT_EXTRAS_FAILED' };
        if (isJsonValue(errorInfo.commit)) details.commit = errorInfo.commit;
        if (isJsonValue(errorInfo.branch)) details.branch = errorInfo.branch;
        if (isJsonValue(errorInfo.extras)) details.extras = errorInfo.extras;
        return problem(res, isInteger(errorInfo.status) ? errorInfo.status : 409, 'CONFLICT',
          'The commit was created but not every requested extra was applied.', { details });
      }
      failOperation(res, 'Failed to commit', 'The commit could not be created.', error, query.directory);
    }
  }));

  app.get('/api/git/branches', async (req, res) => {
    const query = parseQuery(branchesQuerySchema, req, res);
    if (!query) return;
    try {
      const branches = await lib.getBranches(query.directory, { remote: query.remote === 'live' ? 'live' : 'local' });
      return sendValidatedJson(res, HostGitBranchListSchema, branches,
        'Git branches violate the wire contract', 'The branches could not be read.', query.directory);
    } catch (error) {
      failOperation(res, 'Failed to get branches', 'The branches could not be read.', error, query.directory);
    }
  });

  app.post('/api/git/branch-push-status', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(branchPushStatusBodySchema, req, res);
    if (!body) return;
    try {
      res.json(await lib.getUnpushedBranchCounts(query.directory, body.branches));
    } catch (error) {
      failOperation(res, 'Failed to get branch push status', 'The branch push status could not be read.', error, query.directory);
    }
  });

  app.post('/api/git/branches', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(createBranchBodySchema, req, res);
    if (!body) return;
    const { createBranch } = lib;
    try {
      const result = await createBranch(query.directory, body.name, body.startPoint === undefined ? {} : { startPoint: body.startPoint });
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to create branch', 'The branch could not be created.', error, query.directory);
    }
  }));

  app.delete('/api/git/branches', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(deleteBranchBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.deleteBranch(query.directory, body.branch, { force: body.force });
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to delete branch', 'The branch could not be deleted.', error, query.directory);
    }
  });

  app.put('/api/git/branches/rename', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(renameBranchBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.renameBranch(query.directory, body.oldName, body.newName);
      res.json(result);
    } catch (error) {
      if (errorFields(error)?.statusCode === 409) {
        return problem(res, 409, 'CONFLICT', 'The branch could not be renamed.');
      }
      failOperation(res, 'Failed to rename branch', 'The branch could not be renamed.', error, query.directory);
    }
  });
  app.delete('/api/git/remote-branches', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    await rejectLegacyNetworkOperation(query.directory, res);
  });

  app.post('/api/git/checkout', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(branchBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.checkoutBranch(query.directory, body.branch);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to checkout branch', 'The branch could not be checked out.', error, query.directory);
    }
  }));

  app.post('/api/git/checkout-commit', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(hashBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.checkoutCommit(query.directory, body.hash);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to checkout commit', 'The commit could not be checked out.', error, query.directory);
    }
  }));

  app.post('/api/git/cherry-pick', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(hashBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.cherryPick(query.directory, body.hash);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to cherry-pick', 'The commit could not be cherry-picked.', error, query.directory);
    }
  }));

  app.post('/api/git/revert-commit', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(hashBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.revertCommit(query.directory, body.hash);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to revert commit', 'The commit could not be reverted.', error, query.directory);
    }
  }));

  app.post('/api/git/reset-to-commit', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(resetBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.resetToCommit(query.directory, body.hash, body.mode, body.force === true);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to reset to commit', 'The reset could not be completed.', error, query.directory);
    }
  });

  app.get('/api/git/worktrees', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const worktrees = await enrichWorktreeProvenance(await lib.getWorktrees(query.directory));
      if (worktrees.length > 0) {
        void lib.observeWorktreeTopology(query.directory);
      }
      return sendValidatedJson(res, HostGitWorktreeListSchema, worktrees,
        'Git worktrees violate the wire contract', 'The worktrees could not be read.', query.directory);
    } catch (error) {
      if (errorFields(error)?.code === 'CONTRIBUTOR_PROVENANCE_STORE_INVALID') {
        return failOperation(res, 'Failed to verify contributor worktree provenance', 'The contributor worktree provenance could not be verified.', error, query.directory);
      }
      failOperation(res, 'Failed to get worktrees', 'The worktrees could not be read.', error, query.directory);
    }
  });

  app.put('/api/git/worktrees/title', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(worktreeTitleBodySchema, req, res);
    if (!body) return;
    try {
      res.json(await lib.setWorktreeTaskTitle(query.directory, body));
    } catch (error) {
      const status = statusOf(error);
      if (status !== undefined && status < 500) {
        logRedacted('Failed to set the worktree task title', error, query.directory);
        problem(res, status, status === 409 ? 'CONFLICT' : status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST', 'The task title could not be set.');
        return;
      }
      failOperation(res, 'Failed to set the worktree task title', 'The task title could not be set.', error, query.directory);
    }
  }));

  app.put('/api/git/worktrees/pin', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(worktreePinBodySchema, req, res);
    if (!body) return;
    try {
      res.json(await lib.setWorktreePinned(query.directory, body.pinned, body.list ?? null));
    } catch (error) {
      const status = statusOf(error);
      if (status !== undefined && status < 500) {
        logRedacted('Failed to pin the worktree', error, query.directory);
        problem(res, status, status === 409 ? 'CONFLICT' : status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST', 'The worktree could not be pinned.');
        return;
      }
      failOperation(res, 'Failed to pin the worktree', 'The worktree could not be pinned.', error, query.directory);
    }
  }));

  const sendWorktreeCreationError = (res: Response, error: WorktreeCreationError, fallback: string, directory?: string) => {
    const fields = errorFields(error);
    const details: ContractJsonObject = {};
    const code = isString(fields?.code) ? fields.code : '';
    if (code) details.reason = code;
    if (fields?.remoteName !== undefined && isJsonValue(fields.remoteName)) details.remoteName = fields.remoteName;
    logRedacted(fallback, error, directory);
    const detail = error.status >= 500 ? 'The worktree could not be created.' : worktreeCreationProblemDetail(code);
    const problemCode = error.status >= 500 ? 'OPERATION_FAILED' : error.status === 409 ? 'CONFLICT' : error.status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST';
    const title = error.status >= 500 ? 'Host operation failed' : 'Host request failed';
    return problem(res, error.status, problemCode, detail, { title, details: Object.keys(details).length > 0 ? details : undefined });
  };

  app.post('/api/git/worktrees/validate', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      if (hasClientContributorAuthority(req.body || {})) {
        return problem(res, 400, 'INVALID_REQUEST', 'The contributor worktree request is invalid', { details: { reason: 'INVALID_CONTRIBUTOR_WORKTREE' } });
      }
      const input = await worktreeCreation.validationInput(query.directory, req.body || {});
      const result = await lib.validateWorktreeCreate(query.directory, input, { bootstrapStore: worktreeBootstrapStore });
      res.json(result);
    } catch (error) {
      if (error instanceof WorktreeCreationError) {
        return sendWorktreeCreationError(res, error, 'The worktree creation request is invalid', query.directory);
      }
      failOperation(res, 'Failed to validate worktree creation', 'The worktree creation could not be validated.', error, query.directory);
    }
  });

  app.post('/api/git/worktrees', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      res.json(await worktreeCreation.create(query.directory, req.body || {}));
    } catch (error) {
      if (error instanceof WorktreeCreationError) {
        return sendWorktreeCreationError(res, error, 'The worktree could not be created', query.directory);
      }
      const status = statusOf(error);
      if (status !== undefined && status < 500) {
        logRedacted('Failed to create worktree', error, query.directory);
        const fields = errorFields(error);
        const details: ContractJsonObject = {};
        if (isString(fields?.code)) details.reason = fields.code;
        return problem(res, status, status === 409 ? 'CONFLICT' : status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST',
          'The worktree could not be created.', { details: Object.keys(details).length > 0 ? details : undefined });
      }
      failOperation(res, 'Failed to create worktree', 'The worktree could not be created.', error, query.directory);
    }
  }));

  app.post('/api/git/worktrees/preview', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const preview = await lib.previewWorktreeCreate(query.directory, req.body || {});
      res.json(preview);
    } catch (error) {
      failOperation(res, 'Failed to preview worktree', 'The worktree could not be previewed.', error, query.directory);
    }
  });

  app.get('/api/git/worktrees/bootstrap-status', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      if (!(worktreeBootstrapStore?.read instanceof Function)
        || !(worktreeBootstrapStore?.write instanceof Function)) {
        return problem(res, 501, 'OPERATION_FAILED', 'Worktree bootstrap storage is not available', {
          title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
        });
      }

      const status = await lib.getWorktreeBootstrapStatus(query.directory, { bootstrapStore: worktreeBootstrapStore });
      res.json(status);
    } catch (error) {
      failOperation(res, 'Failed to get worktree bootstrap status', 'The worktree bootstrap status could not be read.', error, query.directory);
    }
  });

  app.delete('/api/git/worktrees', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(removeWorktreeBodySchema, req, res);
    if (!body) return;
    try {
      if (!(worktreeBootstrapStore?.remove instanceof Function)) {
        return problem(res, 501, 'OPERATION_FAILED', 'Worktree bootstrap storage is not available', {
          title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
        });
      }

      const removeOptions: Parameters<typeof gitWorktreeRemoval.removeWorktree>[2] = { bootstrapStore: worktreeBootstrapStore };
      if (worktreeLeaseControl) removeOptions.removalWorkers = worktreeLeaseControl;
      const result = await lib.removeWorktree(query.directory, {
        directory: body.directory,
        deleteLocalBranch: body.deleteLocalBranch === true,
        teardownCommand: body.teardownCommand,
        isContributorCheckout,
      }, removeOptions);
      res.json({ success: Boolean(result) });
    } catch (error) {
      const status = statusOf(error);
      const errorCode = errorFields(error)?.code;
      const reason = status !== undefined || errorCode === 'WORKTREE_UNREGISTERED'
        ? (isString(errorCode) ? errorCode : undefined)
        : worktreeTeardownCodeOf(error);
      const details: ContractJsonObject = {};
      if (reason) details.reason = reason;
      if (status !== undefined && status < 500) {
        logRedacted('Failed to remove worktree', error, query.directory);
        return problem(res, status, status === 409 ? 'CONFLICT' : status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST',
          'The worktree could not be removed.', { details: Object.keys(details).length > 0 ? details : undefined });
      }
      return failOperationWithDetails(res, 'Failed to remove worktree', 'The worktree could not be removed.', error, query.directory, details);
    }
  }));

  const failOperationWithDetails = <Cause>(res: Response, logLabel: string, detail: string, error: Cause, directory: string | undefined, details: ContractJsonObject) => {
    logRedacted(logLabel, error, directory);
    return problem(res, 500, 'OPERATION_FAILED', detail, {
      title: 'Host operation failed',
      details: Object.keys(details).length > 0 ? details : undefined,
    });
  };

  app.post('/api/git/worktrees/teardown', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(removeWorktreeBodySchema, req, res);
    if (!body) return;
    try {
      await lib.teardownWorktree(query.directory, {
        directory: body.directory,
        teardownCommand: body.teardownCommand,
        isContributorCheckout,
      });
      res.json({ success: true });
    } catch (error) {
      const details: ContractJsonObject = {};
      const teardownCode = worktreeTeardownCodeOf(error);
      if (teardownCode) details.reason = teardownCode;
      failOperationWithDetails(res, 'Failed to tear down worktree', 'The worktree teardown command failed, so the worktree was kept.', error, query.directory, details);
    }
  }));

  app.post('/api/git/worktrees/snapshot', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.looseObject({}), req, res);
    if (!body) return;
    try {
      res.json(await lib.snapshotWorktree(query.directory, { ref: body.ref }));
    } catch (error) {
      failOperation(res, 'Failed to snapshot worktree', 'The worktree snapshot could not be created.', error, query.directory);
    }
  });

  const ARCHIVE_ERROR_STATUS = new Map<unknown, number>([
    ['WORKTREE_ARCHIVE_NOT_FOUND', 404],
    ['WORKTREE_ARCHIVE_IN_PROGRESS', 409],
    ['WORKTREE_ARCHIVE_NOT_APPLIED', 409],
    ['WORKTREE_ARCHIVE_PARTIAL', 409],
    ['WORKTREE_BOOTSTRAP_FAILED', 409],
  ]);
  interface ArchiveSessionBindingView {
    status: 'unbound' | 'ref-changed' | 'bound' | 'verified-empty';
    phase?: string;
    revision?: number;
    recoveryHead?: string;
  }
  const sendArchiveError = <Cause>(res: Response, error: Cause, fallback: string, directory?: string) => {
    const fields = errorFields(error);
    const status = ARCHIVE_ERROR_STATUS.get(fields?.code)
      ?? (isInteger(fields?.status) ? fields.status : isInteger(fields?.statusCode) ? fields.statusCode : 500);
    const details: ContractJsonObject = {};
    if (isString(fields?.code)) details.reason = fields.code;
    if (fields?.details && isNonNullObject(fields.details) && isJsonValue(fields.details)) {
      Object.assign(details, fields.details);
    }
    if (status >= 500) {
      logRedacted(fallback, error, directory);
    }
    problem(res, status, status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' : 'OPERATION_FAILED',
      `${fallback}.`, {
      title: status >= 500 ? 'Host operation failed' : 'Host request failed',
      details: Object.keys(details).length > 0 ? details : undefined,
    });
  };

  app.get('/api/git/worktrees/archives', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const archives = await lib.listWorktreeArchives(query.directory);
      const prepareWorktreeArchiveDelete = worktreeArchiveSessionService?.prepareWorktreeArchiveDelete;
      if (!prepareWorktreeArchiveDelete) return res.json({ archives });
      const joined = await Promise.all(archives.map(async (archive) => {
        const owner = await prepareWorktreeArchiveDelete({ projectDirectory: query.directory, archiveId: archive.id });
        const binding = owner?.binding;
        const status: ArchiveSessionBindingView['status'] = !binding ? 'unbound' : binding.archiveRef !== archive.ref || binding.snapshotCommit !== archive.commit
          ? 'ref-changed' : binding.sessions.length ? 'bound' : 'verified-empty';
        const sessionBinding: ArchiveSessionBindingView = { status };
        if (binding) {
          sessionBinding.phase = binding.phase;
          sessionBinding.revision = binding.revision;
          if (binding.phase === 'restoring' && binding.targetWorkspaceId && binding.applyAttempted
            && !binding.sessions.some((item) => !isString(item) && ['move_intent', 'restored'].includes(item.progress))
            && isString(binding.preapplyHead)) {
            sessionBinding.recoveryHead = binding.preapplyHead;
          }
        }
        return { ...archive, sessionIds: [], sessionBinding };
      }));
      res.json({ archives: joined });
    } catch (error) {
      sendArchiveError(res, error, 'The worktree archives could not be listed', query.directory);
    }
  });

  app.post('/api/git/worktrees/archives', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(archiveWorktreeBodySchema, req, res);
    if (!body) return;
    if (!(worktreeBootstrapStore?.remove instanceof Function)) {
      return problem(res, 501, 'OPERATION_FAILED', 'Worktree bootstrap storage is not available', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    if (worktreeLeaseControl && (!(worktreeLeaseControl?.acquire instanceof Function) || !(worktreeLeaseControl?.release instanceof Function))) {
      return problem(res, 501, 'OPERATION_FAILED', 'Worker lifecycle control is not available', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      res.json(await lib.archiveWorktree(query.directory, {
        directory: body.directory,
        id: body.id,
        title: body.title,
        sessionIds: Array.isArray(body.sessionIds) ? body.sessionIds : undefined,
      }, { bootstrapStore: worktreeBootstrapStore, worktreeWorkers: worktreeLeaseControl, archiveSessions: worktreeArchiveSessionService }));
    } catch (error) {
      sendArchiveError(res, error, 'The worktree could not be archived', query.directory);
    }
  }));

  app.post('/api/git/worktrees/archives/restore', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(restoreArchiveBodySchema, req, res);
    if (!body) return;
    try {
      res.json(await lib.restoreWorktreeArchive(query.directory, { id: body.id, recovery: body.recovery }, { archiveSessions: worktreeArchiveSessionService }));
    } catch (error) {
      sendArchiveError(res, error, 'The worktree archive could not be restored', query.directory);
    }
  }));

  app.delete('/api/git/worktrees/archives', userAction(async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(deleteArchiveBodySchema, req, res);
    if (!body) return;
    try {
      res.json(await lib.deleteWorktreeArchive(query.directory, { id: body.id, deleteBranch: body.deleteBranch === true }, { archiveSessions: worktreeArchiveSessionService }));
    } catch (error) {
      sendArchiveError(res, error, 'The worktree archive could not be deleted', query.directory);
    }
  }));

  app.get('/api/git/worktree-type', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const linked = await lib.isLinkedWorktree(query.directory);
      res.json({ linked });
    } catch (error) {
      failOperation(res, 'Failed to determine worktree type', 'The worktree type could not be determined.', error, query.directory);
    }
  });

  app.post('/api/git/validate-directory', async (req, res) => {
    const body = parseBody(validateDirectoryBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.validateWorktreeDirectory(body.directory, body.worktreeRoot);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to validate worktree directory', 'The worktree directory could not be validated.', error, body.directory);
    }
  });

  app.post('/api/git/canonicalize-worktree-state', async (req, res) => {
    const body = parseBody(canonicalizeBodySchema, req, res);
    if (!body) return;
    try {
      const result = await lib.canonicalizeWorktreeState(body.directory);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to canonicalize worktree state', 'The worktree state could not be canonicalized.', error, body.directory);
    }
  });

  app.get('/api/git/log', async (req, res) => {
    const query = parseQuery(logQuerySchema, req, res);
    if (!query) return;
    try {
      const log = await lib.getLog(query.directory, {
        maxCount: query.maxCount,
        from: query.from,
        to: query.to,
        file: query.file,
        all: query.all === 'true'
      });
      res.json(log);
    } catch (error) {
      if (errorFields(error)?.code === 'revision_not_found') {
        return problem(res, 404, 'NOT_FOUND', 'The revision was not found.', { details: { reason: 'revision_not_found' } });
      }
      failOperation(res, 'Failed to get log', 'The commit log could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/commit-files', async (req, res) => {
    const query = parseQuery(commitFilesQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.getCommitFiles(query.directory, query.hash);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to get commit files', 'The commit files could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/commit-diff', async (req, res) => {
    const query = parseQuery(commitDiffQuerySchema, req, res);
    if (!query) return;
    try {
      const diff = await lib.getCommitDiff(query.directory, {
        hash: query.hash,
        path: query.path ?? undefined,
        previousPath: query.previousPath ?? undefined,
        contextLines: query.context ?? 3,
      });
      res.json({ diff });
    } catch (error) {
      failOperation(res, 'Failed to get commit diff', 'The commit diff could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/commit-file-diff', async (req, res) => {
    const query = parseQuery(commitFileDiffQuerySchema, req, res);
    if (!query) return;
    try {
      const result = await lib.getCommitFileDiff(query.directory, query.hash, query.path, query.binary === 'true', query.previousPath || undefined);
      res.json(result);
    } catch (error) {
      failOperation(res, 'Failed to get commit file diff', 'The commit file diff could not be read.', error, query.directory);
    }
  });

  return { createWorktree: worktreeCreation.create };
}
