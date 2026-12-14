import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fingerprintRemoteUrl, redactRemoteUrl } from '../source-control/url-redaction.js';
import { checkoutAuxiliaryOf, hydrationFailure } from './hydration-results.js';
import { resolveHydrationSource } from './hydration-source.js';
import { createAuditedOperations } from './network-audit.js';
import { createNetworkAuxiliary } from './network-auxiliary.js';
import { createNetworkCheckout } from './network-checkout.js';
import { createCloneExecutor } from './network-clone.js';
import { createNetworkCommands } from './network-commands.js';
import {
  errorFields, rethrow, isClonePlan, isSyncPlan, isHydrationPlan, isContributorPlan, isActionsPlan,
  existingPlan, operationError, awaitPhase,
} from './network-execution.js';
import { createExistingExecutors } from './network-existing.js';
import { createNetworkHydration } from './network-hydration.js';
import { createNetworkOperationPlanner } from './network-operation-plan.js';
import { createNetworkOperationRegistry } from './network-operation-registry.js';
import { createNetworkTransport } from './network-transport.js';
import type { JsonValue } from '../shared/json-values.js';
import type {
  AuditPlans, CheckoutTrustInput, Completion, ContributorPlan, ContributorTransferSource, ExecutionControls,
  ExecutionPlan, HydrationInput, HydrationPlan, NetworkOperationsOptions, SourceRequest,
} from './network-execution-contracts.js';
import type { HydrationTransfer } from './network-plan-contracts.js';

export { managedSshCommand } from './network-transport.js';

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_OUTPUT_BYTES = 64 * 1024;

const publicTransportForContributor = () => ({
  mode: 'managed', verification: { status: 'verified', method: 'credential' },
});

export function createNetworkOperations({
  validateGitTransportContext,
  validateManagedSshCredential,
  resolveSourceControlAccount,
  sourceControlProviders,
  contributorProvenance,
  resolveRef,
  resolveSymbolicRef,
  resolveRemoteFetchMapping,
  credentialResolver,
  runtimeIdentity,
  credentialBroker,
  registry,
  spawnImpl = spawn,
  fsImpl = fs,
  pathImpl = path,
  gitBinary = 'git',
  inheritedEnv = process.env,
  platform = process.platform,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  outputLimitBytes = DEFAULT_OUTPUT_BYTES,
  escalationMs = 1_000,
  validateGitIdentity,
  resolveGitIdentity,
  applyGitIdentity,
  bindClonedRepository,
  inspectMergeState,
  mutationQueue,
  enumerateManagedConfigKeys,
  resolveChangeRequestSource,
  validateGitAuxiliaryContext,
  idFactory,
  auditStore,
  operationStore,
  onCheckoutHydrated,
  trustedDirectoriesConfig,
}: NetworkOperationsOptions = {}) {
  if (!(validateGitTransportContext instanceof Function) || !(credentialResolver?.resolve instanceof Function)) {
    throw new TypeError('Git network operation dependencies are invalid');
  }

  const commands = createNetworkCommands({
    platform, inheritedEnv, gitBinary, timeoutMs, spawnImpl, escalationMs, outputLimitBytes,
    resolveRef, resolveSymbolicRef, resolveRemoteFetchMapping, trustedDirectoriesConfig,
  });
  const { cancelChild, resolveRefImpl, resolveSymbolicRefImpl, resolveRemoteFetchMappingImpl, checkBranchNameImpl, localGit } = commands;
  const registryOptions = { cancelChild, store: operationStore };
  const operationRegistry = registry ?? createNetworkOperationRegistry(registryOptions);
  if (auditStore && (!(auditStore.plan instanceof Function)
    || !(auditStore.start instanceof Function) || !(auditStore.finish instanceof Function))) {
    throw new TypeError('Git network operation audit store is invalid');
  }

  const access = createNetworkTransport({
    pathImpl, platform, inheritedEnv, credentialResolver, validateGitTransportContext, credentialBroker,
    contributorProvenance, sourceControlProviders, enumerateManagedConfigKeys, resolveChangeRequestSource,
  }, commands);
  const auxiliary = createNetworkAuxiliary({
    fsImpl, pathImpl, platform, inheritedEnv, gitBinary, runtimeIdentity, validateGitAuxiliaryContext, auditStore,
  }, commands, access);
  const { prepareHydrationPlans } = auxiliary;
  const checkout = createNetworkCheckout({ fsImpl, pathImpl, platform, inheritedEnv }, commands.run);
  const hydration = createNetworkHydration(
    { fsImpl, pathImpl, timeoutMs, onCheckoutHydrated }, commands, access, auxiliary, checkout.quarantineAndClean,
  );
  const { inspectCheckoutHydration, executeHydration } = hydration;
  const executeClone = createCloneExecutor(
    { fsImpl, pathImpl, timeoutMs, resolveGitIdentity, applyGitIdentity, bindClonedRepository },
    commands, access, checkout, hydration.hydrateCheckout,
  );
  const { executeExisting, executeSync, executeContributorFetch } = createExistingExecutors(
    { fsImpl, pathImpl, platform, inheritedEnv, timeoutMs, mutationQueue, inspectMergeState },
    commands, access, auxiliary.prepareLfsPublication, hydration.hydrateIntegration,
  );

  const planner = createNetworkOperationPlanner({
    validateGitTransportContext,
    validateManagedSshCredential,
    resolveSourceControlAccount,
    sourceControlProviders,
    contributorProvenance,
    resolveRef: resolveRefImpl,
    resolveSymbolicRef: resolveSymbolicRefImpl,
    resolveRemoteFetchMapping: resolveRemoteFetchMappingImpl,
    checkBranchName: checkBranchNameImpl,
    inspectCheckoutHydration: (input) => inspectCheckoutHydration(input),
    runtimeIdentity,
    idFactory,
    fsImpl,
    pathImpl,
  });

  const execute = (plan: ExecutionPlan, controls: ExecutionControls, deadline: number | undefined): Promise<Completion> => {
    if (isHydrationPlan(plan)) return executeHydration(plan, controls, deadline);
    if (isActionsPlan(plan)) return checkout.executeCheckoutActions(plan, controls, deadline);
    if (isContributorPlan(plan)) return executeContributorFetch(plan, controls, deadline);
    if (isClonePlan(plan)) return executeClone(plan, controls, deadline);
    if (isSyncPlan(plan)) return executeSync(plan, controls, deadline);
    return executeExisting(existingPlan(plan), controls, deadline);
  };

  const { registerWithAudit, executeOperation, cancel: cancelOperation } = createAuditedOperations({ operationRegistry, auditStore, execute });

  const planWithDeadline = async (request: JsonValue, deadline: number) => {
    let plans: AuditPlans = await awaitPhase(() => planner.planNetworkOperation(request), undefined, deadline);
    plans = await prepareHydrationPlans(plans, deadline);
    if (isClonePlan(plans.internalPlan) && plans.internalPlan.gitIdentityId) {
      if (!(validateGitIdentity instanceof Function)) throw operationError('INVALID_GIT_IDENTITY', 'Selected Git identity is unavailable', 400);
      const gitIdentityId = plans.internalPlan.gitIdentityId;
      try { await awaitPhase(() => validateGitIdentity(gitIdentityId), undefined, deadline); }
      catch (cause) {
        const error = errorFields(cause);
        if (error?.timedOut || error?.code === 'TIMEOUT') throw cause;
        throw operationError('INVALID_GIT_IDENTITY', 'Selected Git identity is unavailable', 400);
      }
    }
    return registerWithAudit(plans);
  };
  const plan = (request: JsonValue) => planWithDeadline(request, Date.now() + timeoutMs);

  const runHydrationOperation = async ({ directory, parentRemoteName, parentEndpoint, repositoryAuthority }: HydrationInput) => {
    const deadline = Date.now() + timeoutMs;
    const operationId = `git_${crypto.randomUUID()}`;
    let inspection;
    let preparedHydrationFailure;
    try {
      inspection = await inspectCheckoutHydration({ directory, parentEndpoint, parentRemoteName, deadline });
    } catch (error) {
      preparedHydrationFailure = hydrationFailure(error);
      inspection = { headSha: '', requirements: [], transfers: [], sourceRequired: false };
    }
    const publicPlan = Object.freeze({
      operationId,
      runtimeIdentity,
      transport: null,
      target: { operation: 'checkout-hydration' },
      completedSteps: [],
      state: 'planned',
    });
    const internalPlan: HydrationPlan = {
      ...publicPlan,
      directory,
      parentRemoteName,
      parentEndpoint,
      repositoryAuthority,
      expectedHeadSha: inspection.headSha,
      plannedRequirements: inspection.requirements,
      plannedTransfers: inspection.transfers,
      plannedSourceRequired: inspection.sourceRequired,
    };
    if (preparedHydrationFailure) internalPlan.preparedHydrationFailure = preparedHydrationFailure;
    const plans = await prepareHydrationPlans({
      publicPlan,
      internalPlan,
    }, deadline);
    await registerWithAudit(plans);
    const result = await executeOperation(operationId, deadline);
    return result.hydration ?? (result.error ? rethrow(Object.assign(new Error(result.error.message), { code: result.error.code })) : undefined);
  };

  return Object.freeze({
    plan,
    issueContributorDestination: planner.issueContributorDestination,
    async transferContributorHead({ directory, sourceRequest, source, credentialId, destinationRef }: {
      directory: string; sourceRequest: SourceRequest; source: ContributorTransferSource; credentialId: string; destinationRef: string;
    }) {
      const operationId = `git_${crypto.randomUUID()}`;
      const publicPlan = Object.freeze({
        operationId,
        runtimeIdentity,
        transport: publicTransportForContributor(),
        target: {
          operation: 'contributor-fetch',
          remote: {
            name: source.requestedRemoteName, endpoint: {
              displayUrl: redactRemoteUrl(source.endpoint),
              fingerprint: fingerprintRemoteUrl(source.endpoint),
            }
          },
          sourceRef: source.headRef,
          destinationRef,
        },
        completedSteps: [],
        state: 'planned',
      });
      const internalPlan: ContributorPlan = {
        ...publicPlan,
        directory,
        rawEndpoint: source.endpoint,
        transportMode: 'managed',
        credentialId,
        expectedSha: source.headSha,
        sourceRequest,
        sourceAuthority: {
          repositoryId: source.context.repositoryId,
          bindingRevision: source.context.bindingRevision,
          accountId: source.context.accountId,
          instance: source.context.instance,
          primaryRemote: source.context.primaryRemote,
          sourceProjectId: source.sourceProject.id,
        },
      };
      await registerWithAudit({ internalPlan, publicPlan });
      return executeOperation(operationId, Date.now() + timeoutMs);
    },
    async decideCheckoutTrust({ directory, repositoryId, digest, decision, inspect, headSha, nullRef }: CheckoutTrustInput) {
      const inspected = await inspect();
      if (inspected.digest !== digest) throw operationError('STALE_CONFIG', 'Checkout actions changed; nothing was run', 409);
      if (decision === 'skip') return Object.freeze({ state: 'skipped', digest });
      if (decision !== 'run') throw operationError('INVALID_REQUEST', 'Checkout trust decision is invalid', 400);
      const operationId = `git_${crypto.randomUUID()}`;
      const publicPlan = {
        operationId, runtimeIdentity, transport: { mode: 'system', verification: { status: 'unverified', reason: 'local-checkout-actions' } },
        target: { operation: 'checkout-actions' }, completedSteps: [], state: 'planned',
      };
      await registerWithAudit({
        publicPlan,
        internalPlan: { ...publicPlan, directory, auditRepositoryId: repositoryId, actionDigest: digest, inspect, headSha, nullRef },
      });
      return executeOperation(operationId, Date.now() + timeoutMs);
    },
    execute: executeOperation,
    async cloneRepository({ remoteUrl, destinationPath, gitIdentityId, unverifiedConfirmed }: {
      remoteUrl: string; destinationPath: string; gitIdentityId?: string | undefined; unverifiedConfirmed?: boolean;
    }) {
      const deadline = Date.now() + timeoutMs;
      let planned;
      try {
        planned = await planWithDeadline(
          { operation: 'clone', remoteUrl, destinationPath, transportMode: 'system', unverifiedConfirmed, gitIdentityId }, deadline,
        );
      } catch (error) {
        if (/destination.*already exists/i.test(String(errorFields(error)?.message || ''))) {
          throw operationError('CONFLICT', 'Clone destination already exists', 409);
        }
        throw error;
      }
      const result = await executeOperation(planned.operationId, deadline);
      return result.state === 'succeeded' ? { ...result, output: '' } : result;
    },
    async hydrateCheckout({ directory, parentRemoteName, parentEndpoint, repositoryAuthority }: HydrationInput) {
      return runHydrationOperation({ directory, parentRemoteName, parentEndpoint, repositoryAuthority });
    },
    async hydrateBoundCheckout({ directory, parentRemoteName, parentEndpoint, repositoryAuthority }: HydrationInput) {
      const deadline = Date.now() + timeoutMs;
      const endpoint = parentEndpoint || !parentRemoteName || !repositoryAuthority ? parentEndpoint : await resolveHydrationSource({
        directory, parentRemoteName, repositoryAuthority, validateGitTransportContext,
        readConfiguredUrl: () => localGit(directory, ['remote', 'get-url', parentRemoteName], undefined, deadline, { allowedCodes: [0, 2, 128] }),
        inspect: (configured) => inspectCheckoutHydration({ directory, parentEndpoint: configured, parentRemoteName, deadline }),
      });
      return runHydrationOperation({ directory, parentRemoteName, parentEndpoint: endpoint, repositoryAuthority });
    },
    inspectCheckoutHydration: async ({ directory, parentEndpoint, parentRemoteName }: HydrationInput) => {
      const { transfers: _transfers, sourceRequired: _sourceRequired, ...inspection } = await inspectCheckoutHydration({
        directory, parentEndpoint, parentRemoteName,
      });
      return inspection;
    },
    inspectCheckoutAuxiliary: async ({ kind, path, ...input }: HydrationInput & Pick<HydrationTransfer, 'kind' | 'path'>) => checkoutAuxiliaryOf(await inspectCheckoutHydration(input), kind, path),
    get: (operationId: string) => operationRegistry.get(operationId),
    cancel(operationId: string) {
      return cancelOperation(operationId);
    },
  });
}
