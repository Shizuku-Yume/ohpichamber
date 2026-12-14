import {
  createFailOperation,
  createLogRedacted,
  createSendNetworkOperationError,
  createSendValidatedJson,
  registerGitNetworkOperationRoutes,
} from './network-operation-routes.js';
import { registerGitRangeRoutes } from './range-routes.js';
import { registerGitMutationRoutes } from './mutation-routes.js';
import { registerGitRepositoryRootsRoutes } from './repository-roots-routes.js';
import { createGitRedactor } from './redaction.js';
import { createWorktreeCreation, type WorktreeCreationInput } from './worktree-creation.js';
import type { WorktreeCreateOutput } from './worktree-create.js';
import type { Application } from '../shared/http-contracts.js';
import type { registerSourceControlRoutes } from '../source-control/routes.js';
import type { createBindingService } from '../source-control/binding-service.js';
import type { createContributorProvenanceStore } from './contributor-provenance-storage.js';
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
import { errorFields, isJsonValue, userAction } from './route-support.js';
import { registerManagedSshRoute, registerGitIdentityRoutes } from './identity-routes.js';
import { registerGitRepositoryRoutes } from './repository-routes.js';
import { registerGitCommitSummaryRoute, registerGitCommitHistoryRoutes } from './commit-routes.js';
import { registerGitIntegrateRoutes } from './integrate-routes.js';
import { registerGitDiffRoutes } from './diff-routes.js';
import { registerGitBranchRoutes } from './branch-routes.js';
import { registerGitWorktreeRoutes } from './worktree-routes.js';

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

export interface RegisteredGitRoutes {
  createWorktree: (directory: string, requestInput: WorktreeCreationInput | null | undefined) => Promise<WorktreeCreateOutput>;
}

export function registerGitRoutes(app: Application, {
  gitLibraries: gitLibraryOverrides, networkOperations, managedSshInventory, getSourceControlBinding, contributorProvenance,
  resolveChangeRequestSource, backfillIdentities,
  createHttpsCredentialReference, resolveSourceControlAccount, errorRedactionSecrets = [], worktreeBootstrapStore,
  worktreeLeaseControl, worktreeArchiveSessionService, worktreeInstanceDisposer,
  emitWorktreeChanged, onBranchRewritten,
}: GitRouteDependencies = {}): RegisteredGitRoutes {
  const lib: GitLibraries = { ...spreadGitLibraries(), ...gitLibraryOverrides };
  if (emitWorktreeChanged) {
    lib.subscribeWorktreeTopologyChanges(emitWorktreeChanged);
  }

  const logRedacted = createLogRedacted(errorRedactionSecrets);
  const failOperation = createFailOperation(logRedacted);
  const sendValidatedJson = createSendValidatedJson(failOperation);
  const context = { lib, logRedacted, failOperation, sendValidatedJson };

  const isContributorCheckout = contributorProvenance?.read instanceof Function
    ? async (worktreeDirectory: string) => (await contributorProvenance.read(worktreeDirectory)).provenance?.kind === 'contributor-fork'
    : undefined;

  registerManagedSshRoute(app, failOperation, managedSshInventory);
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
  registerGitNetworkOperationRoutes(app, {
    lib,
    networkOperations,
    contributorProvenance,
    getSourceControlBinding,
    resolveSourceControlAccount,
    failOperation,
    sendValidatedJson,
    sendNetworkOperationError: createSendNetworkOperationError(errorRedactionSecrets),
  });

  registerGitIdentityRoutes(app, context, backfillIdentities);
  registerGitRepositoryRoutes(app, context, { contributorProvenance, errorRedactionSecrets });
  registerGitRepositoryRootsRoutes(app, { lib, failOperation });
  registerGitCommitSummaryRoute(app, context);
  registerGitIntegrateRoutes(app, context);
  registerGitDiffRoutes(app, context);
  registerGitRangeRoutes(app, { networkOperations, getSourceControlBinding });
  registerGitMutationRoutes(app, { lib, failOperation, sendValidatedJson, userAction, errorFields, isJsonValue });
  registerGitBranchRoutes(app, context, onBranchRewritten);
  registerGitWorktreeRoutes(app, {
    ...context, worktreeCreation, worktreeBootstrapStore, worktreeLeaseControl, worktreeArchiveSessionService,
    contributorProvenance, isContributorCheckout,
  });
  registerGitCommitHistoryRoutes(app, context);

  return { createWorktree: worktreeCreation.create };
}
