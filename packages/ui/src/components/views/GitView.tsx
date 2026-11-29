import React from 'react';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useConfigStore } from '@/stores/useConfigStore';
import { useFireworksCelebration } from '@/contexts/FireworksContext';
import type { GitIdentityProfile, GitStatus, GitCommitExtrasFailure } from '@/lib/api/types';
import { rankByQuery } from '@/lib/search/fuzzySearch';
import { useGitIdentitiesStore } from '@/stores/useGitIdentitiesStore';
import { useShallow } from 'zustand/react/shallow';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useGitmojiList } from '@/hooks/useGitmojiList';
import { readGitViewSnapshot, rememberGitViewSnapshot } from '@/components/views/gitViewSnapshots';
import { copyTextToClipboard } from '@/lib/clipboard';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { normalizePath } from '@/lib/pathNormalization';
import {
 useGitStore,
 useGitStatus,
 useGitBranches,
 useGitLog,
 useGitIdentity,
 useIsGitRepo,
 useGitLoadingStatus,
} from '@/stores/useGitStore';
import { useNestedGitDirectory } from '@/hooks/useNestedGitDirectory';
import { useWorktreeBootstrapPending } from '@/hooks/useWorktreeBootstrapPending';
import { NestedRepoResolutionStates } from './git/NestedRepoResolutionStates';
import { toast } from '@/components/ui';
import {
 Dialog,
 DialogContent,
 DialogDescription,
 DialogHeader,
 DialogTitle,
} from '@/components/ui/dialog';
import {
 Command,
 CommandEmpty,
 CommandGroup,
 CommandInput,
 CommandItem,
 CommandList,
} from '@/components/ui/command';
import { Spinner } from "@/components/ui/spinner";
import { Button } from '@/components/ui/button';

import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useUIStore, type PendingDiffScope } from '@/stores/useUIStore';
import { useWalkthroughStore } from '@/stores/useWalkthroughStore';
import { ReviewFlowDialog } from '@/components/session/ReviewFlowDialog';
import { useReviewFlowStart } from '@/components/session/useReviewFlowStart';
import { useCanonicalTurnDiff } from '@/hooks/useCanonicalTurnDiff';
import { useSessionMessagesSelector, useSessionStatus } from '@/sync/sync-context';
import { useChangeRequestTerm } from '@/lib/source-control/providers/registry';
import { useDiffViewEditor } from './diffView/useDiffViewEditor';
import { ChangeScopeSelector } from './ChangeScopeSelector';
import { DiffViewOptionsMenu } from './diffView/DiffViewOptionsMenu';
import { UnifiedWorkingChangesBody } from './git/UnifiedWorkingChangesBody';
import { UnifiedReviewScopeView } from './git/UnifiedReviewScopeView';
import { useUnifiedGitPanel } from './git/useUnifiedGitPanel';
import { useWorkingDiffFreshness } from './git/useWorkingDiffFreshness';
import type { CommitConflictResult } from './git/useCommitActions';
import type { DiffData } from './diffView/types';
import type { WalkthroughTarget } from '@/lib/walkthrough/types';
import { isVSCodeRuntime } from '@/lib/desktop';
import { useDraftSpaceTarget } from '@/lib/spaces/useDraftSpaceTarget';
import { panelContentDirectory } from '@/lib/spaces/space-creation-requests';
import { useDetectedWorktreeMetadata } from '@/hooks/useDetectedWorktreeRoot';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { getSessionWorktreeRepairActions, getMutationBlockingReasons } from '@/sync/session-worktree-contract';
import { IntegrateCommitsDialog } from './git/IntegrateCommitsDialog';
import { useIntegrateConflicts } from '@/hooks/useIntegrateConflicts';

import { GitHeader } from './git/GitHeader';
import { StashesDialog } from './git/StashesDialog';
import type { WorkingChangesGroupConfig } from './git/UnifiedWorkingChangesBody';
import { CommitSection } from './git/CommitSection';
import { GitEmptyState } from './git/GitEmptyState';
import { ConflictDialog } from './git/ConflictDialog';
import { StashDialog } from './git/StashDialog';
import { DirtyBranchSwitchDialog } from './git/DirtyBranchSwitchDialog';
import { InProgressOperationBanner } from './git/InProgressOperationBanner';
import { BranchIntegrationSection, type OperationLogEntry } from './git/BranchIntegrationSection';
import {
 createRemoteBranchIntegrationTargets,
 resolveBranchIntegrationRef,
 type BranchIntegrationRemoteBranch,
 type BranchIntegrationTarget,
} from './git/branchIntegration';
import { deriveBaseBranch } from './git/baseBranch';
import { isConflictedStatusFile } from './git/changeStatus';
import { getFreshestSourceControlStatusForBranch, useGitHubPrStatusStore } from '@/stores/useGitHubPrStatusStore';
import { getSourceControlAuthKey, getSourceControlReadContextAuthState, useSourceControlAuthStore, useConnectedAccountIds } from '@/stores/useSourceControlAuthStore';
import { useRepositoryBinding } from '@/lib/source-control/repository-binding';
import { useBranchPullRequestBase } from '@/hooks/useBranchComparisonBase';
import { useBranchPullRequestRequest } from '@/hooks/useBranchPullRequestRequest';
import { hasConfigChangedGrant } from '@/lib/source-control/types';
import { createGitIndexMutationQueue, type GitIndexMutationDirection, type GitIndexMutationQueue } from './git/gitIndexMutationQueue';
import type { GitRemote } from '@/lib/gitApi';
import { getRootBranch } from '@/lib/worktrees/worktreeStatus';
import { findWorktreeHoldingDirectory } from '@/lib/worktrees/worktreePaths';
import { cn } from '@/lib/utils';
import { generateCommitMessage as generateSessionCommitMessage, getGitWorktreeBootstrapStatus } from '@/lib/gitApi';
import { commitExtrasFailureKey, readCommitExtrasFailure, useCommitSettings } from '@/lib/gitCommitSettings';
import { useI18n } from '@/lib/i18n';
import { BoundGitNetworkOperationError, GitOperationResultError, runBoundGitNetworkOperation, runContributorAwarePush, describeGitSyncOutcome, type GitSyncOutcome } from '@/lib/boundGitNetworkOperation';
import { useGitOperationRecovery } from './git/useGitOperationRecovery';
import { GitOperationStatus } from './git/GitOperationStatus';
import { PendingGitOperationError } from '@/lib/source-control/git-operation-recovery';
import { useGitPublishChooser } from './git/useGitPublishChooser';
import { PublishDialog } from './git/PublishDialog';
import { ContributorDestinationDialog } from './git/ContributorDestinationDialog';
import { useContributorDestinationChooser } from './git/contributorDestination';
import { RepositoryConfigurationDialog } from '@/components/sections/openchamber/SourceControlBindingSettings';
import { applyIdentityToRepository, identityApplicability, type IdentityApplicability } from '@/lib/source-control/applyIdentity';
import { repositoryRemoteTraits, identityDisplayName, withRepositorySshHostNames } from '@/lib/source-control/identity';
import { activeAuthor, offeredAuthors } from './git/gitAuthors';
import { dirtySwitchPushTarget } from './git/dirtySwitchPushTarget';
import { mapWithConcurrency } from '@/lib/concurrency';
import { problemMessage } from '@/lib/problemMessage';

type SyncAction = 'fetch' | 'pull' | 'sync' | 'publish' | null;
type CommitAction = 'commit' | 'commitAndPush' | null;
type BranchOperation = 'merge' | 'rebase' | null;
type HistoryBranchDivider = {
 firstBaseHash: string;
 branchName: string;
 baseName: string;
 direction: 'up' | 'down';
} | null;

const GIT_RECONCILE_DELAY_MS = 15000;

type GitmojiEntry = {
 emoji: string;
 code: string;
 description: string;
};

const GIT_DIFF_PRIORITY_PREFETCH_LIMIT = 40;
const GIT_DIFF_PRIORITY_BASELINE_LIMIT = 20;

const REVERT_PATHS_CONCURRENCY = 2;

const KEYWORD_MAP: Record<string, string> = {
 'feat': ':sparkles:',
 'feature': ':sparkles:',
 'fix': ':bug:',
 'bug': ':bug:',
 'hotfix': ':ambulance:',
 'docs': ':memo:',
 'documentation': ':memo:',
 'style': ':lipstick:',
 'refactor': ':recycle:',
 'perf': ':zap:',
 'performance': ':zap:',
 'test': ':white_check_mark:',
 'tests': ':white_check_mark:',
 'build': ':construction_worker:',
 'ci': ':green_heart:',
 'chore': ':wrench:',
 'revert': ':rewind:',
 'wip': ':construction:',
 'security': ':lock:',
 'release': ':bookmark:',
 'merge': ':twisted_rightwards_arrows:',
 'mv': ':truck:',
 'move': ':truck:',
 'rename': ':truck:',
 'remove': ':fire:',
 'delete': ':fire:',
 'add': ':sparkles:',
 'create': ':sparkles:',
 'implement': ':sparkles:',
 'update': ':recycle:',
 'improve': ':zap:',
 'optimize': ':zap:',
 'upgrade': ':arrow_up:',
 'downgrade': ':arrow_down:',
 'deploy': ':rocket:',
 'init': ':tada:',
 'initial': ':tada:',
};

const matchGitmojiFromSubject = (subject: string, gitmojis: GitmojiEntry[]): GitmojiEntry | null => {
 const lowerSubject = subject.toLowerCase();

 const conventionalRegex = /^([a-z]+)(?:\(.*\))?!?:/;
 const match = lowerSubject.match(conventionalRegex);

 if (match) {
  const type = match[1];
  // Map common types to gitmoji codes
  const mappedCode = KEYWORD_MAP[type];
  if (mappedCode) {
   return gitmojis.find((g) => g.code === mappedCode) || null;
  }
 }

 // 2. Check for starting words (e.g. "Add", "Fix")
 const firstWord = lowerSubject.split(' ')[0];
 const mappedCode = KEYWORD_MAP[firstWord];
 if (mappedCode) {
  return gitmojis.find((g) => g.code === mappedCode) || null;
 }

 return null;
};

const isStagedStatusFile = (file: GitStatus['files'][number]): boolean => {
 const indexStatus = file.index?.trim();
 return Boolean(indexStatus && indexStatus !== '?');
};

const isUnstagedStatusFile = (file: GitStatus['files'][number]): boolean => {
 const workingStatus = file.working_dir?.trim();
 const indexStatus = file.index?.trim();
 return Boolean(workingStatus || indexStatus === '?');
};

type GitViewProps = {
 isActive: boolean;
 diffScope?: PendingDiffScope | null;
 onDiffScopeChange?: (scope: PendingDiffScope) => void;
 targetFilePath?: string | null;
};

const GitViewBody: React.FC<GitViewProps> = ({
 isActive,
 diffScope = null,
 onDiffScopeChange,
 targetFilePath = null,
}) => {
 const [opening, setOpening] = React.useState({ active: isActive, count: 0 });
 if (opening.active !== isActive) setOpening({ active: isActive, count: opening.count + (isActive ? 1 : 0) });
 const { t } = useI18n();
 const { git, files, sourceControl, runtime } = useRuntimeAPIs();
 // The panel's tabs belong to the open view's folder; the repository shown is the same folder,
 // except in a draft waiting for a new space: the space once it runs, none while it is made.
 const panelDirectory = useEffectiveDirectory();
 const draftSpace = useDraftSpaceTarget();
 const currentDirectory = panelContentDirectory(draftSpace, panelDirectory) ?? undefined;
 const contributorDestination = useContributorDestinationChooser();
 const [worktreeBootstrapSnapshot, setWorktreeBootstrapSnapshot] = React.useState<{
  directory: string;
  status: 'pending' | 'ready' | 'failed' | null;
 } | null>(null);
 const [postBootstrapRefresh, setPostBootstrapRefresh] = React.useState<{
  directory: string;
  status: 'refreshing' | 'failed';
 } | null>(null);
 const currentSessionId = useSessionUIStore((s) => s.currentSessionId);
 const newSessionDraft = useSessionUIStore((s) => s.newSessionDraft);
 const setDraftBootstrapPendingDirectory = useSessionUIStore((s) => s.setDraftBootstrapPendingDirectory);
 const worktreeMap = useSessionUIStore((s) => s.worktreeMetadata);
 const availableWorktrees = useSessionUIStore((s) => s.availableWorktrees);
 const normalizedCurrentDirectory = normalizePath(currentDirectory);
 const inferredWorktreeMetadata = React.useMemo(() => {
  if (!normalizedCurrentDirectory) {
   return undefined;
  }

  return findWorktreeHoldingDirectory(availableWorktrees, normalizedCurrentDirectory)
   ?? findWorktreeHoldingDirectory(worktreeMap.values(), normalizedCurrentDirectory);
 }, [availableWorktrees, normalizedCurrentDirectory, worktreeMap]);
 const storeWorktreeMetadata = React.useMemo(() => {
  if (currentSessionId) {
   return worktreeMap.get(currentSessionId) ?? inferredWorktreeMetadata;
  }

  if (newSessionDraft?.open) {
   return inferredWorktreeMetadata;
  }

  return undefined;
 }, [currentSessionId, inferredWorktreeMetadata, newSessionDraft?.open, worktreeMap]);

 const { profiles, globalIdentity, defaultGitIdentityId } =
  useGitIdentitiesStore(useShallow((s) => ({
   profiles: s.profiles,
   globalIdentity: s.globalIdentity,
   defaultGitIdentityId: s.defaultGitIdentityId,
  })));

 // The root the view is anchored to (session/worktree context stays keyed on
 // it). When the root is not itself a repository and the user picked a nested
 // one, `gitDirectory` is the effective repository all git data and actions
 // operate on. The hook owns probing, discovery, auto-select, and
 // stale-selection recovery; data fetching below keys off its result.
 const { rootIsGitRepo, gitDirectory, nestedRepos, repositoryOptions } = useNestedGitDirectory(
  currentDirectory ?? null,
  { enabled: isActive, recheckOnOpen: true },
 );
 const isGitRepo = useIsGitRepo(gitDirectory ?? null);
 const status = useGitStatus(gitDirectory ?? null);
 const publishChooser = useGitPublishChooser({ directory: gitDirectory, branch: status?.current, chooseContributor: contributorDestination.choose });
 const operationRecovery = useGitOperationRecovery(gitDirectory, git, sourceControl);

 // Authoritative session↔worktree attachment for repair action display
 const worktreeAttachment = useSessionWorktreeStore((s) =>
  currentSessionId ? s.getAttachment(currentSessionId) : undefined
 );
 const repairActions = worktreeAttachment ? getSessionWorktreeRepairActions(worktreeAttachment) : [];

 // When an authoritative attachment exists, derive worktree-related fields from it
 // rather than from the live detected worktree metadata.
 const authoritativeProjectRoot = worktreeAttachment && !worktreeAttachment.degraded && !worktreeAttachment.legacy
  ? worktreeAttachment.worktreeRoot ?? undefined
  : undefined;

 const worktreeMetadata = useDetectedWorktreeMetadata(currentDirectory, storeWorktreeMetadata, status?.current ?? undefined);
 const branches = useGitBranches(gitDirectory ?? null);
 const log = useGitLog(gitDirectory ?? null);
 const currentIdentity = useGitIdentity(gitDirectory ?? null);
 const isLoading = useGitLoadingStatus(gitDirectory ?? null);
 const {
  setActiveDirectory,
  ensureAll,
  fetchStatus,
  fetchBranches,
  fetchLog,
  fetchIdentity,
  prefetchDiffs,
  clearDiffCache,
  setDiff,
  moveStatusPathsOptimistically,
  restoreStatus,
  bumpIndexRevision,
  ensureNestedRepos,
  selectNestedRepo,
 } = useGitStore(useShallow((state) => ({
  setActiveDirectory: state.setActiveDirectory,
  ensureAll: state.ensureAll,
  fetchStatus: state.fetchStatus,
  fetchBranches: state.fetchBranches,
  fetchLog: state.fetchLog,
  fetchIdentity: state.fetchIdentity,
  prefetchDiffs: state.prefetchDiffs,
  clearDiffCache: state.clearDiffCache,
  setDiff: state.setDiff,
  moveStatusPathsOptimistically: state.moveStatusPathsOptimistically,
  restoreStatus: state.restoreStatus,
  bumpIndexRevision: state.bumpIndexRevision,
  ensureNestedRepos: state.ensureNestedRepos,
  selectNestedRepo: state.selectNestedRepo,
 })));
 const isMobile = useUIStore((state) => state.isMobile);
 const openContextDiff = useUIStore((state) => state.openContextDiff);
 const openContextPanelTab = useUIStore((state) => state.openContextPanelTab);
 const openContextFileAtLine = useUIStore((state) => state.openContextFileAtLine);
 const diffLayoutPreference = useUIStore((state) => state.diffLayoutPreference);
 const setDiffLayoutForAllFiles = useUIStore((state) => state.setDiffLayoutForAllFiles);
 const diffWrapLines = useUIStore((state) => state.diffWrapLines);
 const setDiffWrapLines = useUIStore((state) => state.setDiffWrapLines);
 const diffHideWhitespace = useUIStore((state) => state.diffHideWhitespace);
 const setDiffHideWhitespace = useUIStore((state) => state.setDiffHideWhitespace);
 const requestWalkthroughTarget = useWalkthroughStore((state) => state.requestTarget);

 const {
  activeScope,
  handleScopeChange,
  setRootRef,
  isWide,
  expandedWorkingKeys,
  setExpandedWorkingKeys,
  handleToggleWorkingEntryExpanded,
  selectedWorkingEntry,
  setSelectedWorkingEntry,
  focusRequest,
 } = useUnifiedGitPanel({
  isActive,
  isMobile,
  diffScope,
  onDiffScopeChange,
  targetFilePath,
 });
 const diffFileLayout = useUIStore((state) => state.diffFileLayout);
 const getWorkingLayoutForFile = React.useCallback((path: string): 'inline' | 'side-by-side' => (
  diffFileLayout[path] ?? (diffLayoutPreference === 'side-by-side' ? 'side-by-side' : 'inline')
 ), [diffFileLayout, diffLayoutPreference]);

 const [reviewDialogOpen, setReviewDialogOpen] = React.useState(false);
 const closeReviewDialog = React.useCallback(() => setReviewDialogOpen(false), []);
 const { submitting: reviewFlowSubmitting, start: handleStartReviewFlow } = useReviewFlowStart(
  currentSessionId,
  currentDirectory ?? null,
  closeReviewDialog,
 );
 const selectLastTurnId = React.useCallback((messages: readonly { turnId: string }[]): string | undefined => messages.at(-1)?.turnId, []);
 const latestTurnId = useSessionMessagesSelector(currentSessionId ?? '', currentDirectory ?? undefined, selectLastTurnId);
 const latestTurnStatus = useSessionStatus(currentSessionId ?? '', currentDirectory ?? undefined);
 const latestTurnRead = useCanonicalTurnDiff(currentSessionId, latestTurnId, {
  enabled: isActive && activeScope === 'working' && Boolean(currentSessionId),
  refetchSignal: latestTurnStatus ?? 'unknown',
  mutable: latestTurnStatus !== 'idle',
 });
 const lastTurnCount = latestTurnRead.diff?.state === 'ready'
  ? latestTurnRead.diff.files.length
  : latestTurnRead.diff?.state === 'empty'
   ? 0
   : null;
 const workingTreeRevision = useGitStore((state) => (
  gitDirectory ? state.directories.get(gitDirectory)?.indexRevision ?? 0 : 0
 ));
 const [, setComparisonRetryRevision] = React.useState(0);
 const {
  handleHeaderLayoutChange,
  openingEditorFilePath,
  handleOpenInEditor: openEditorAtWorking,
 } = useDiffViewEditor({
  setDiffLayoutForAllFiles,
  rootDirectory: currentDirectory,
  effectiveDirectory: gitDirectory ?? currentDirectory,
  git,
  activeDiffStaged: false,
  setDiff,
  files,
  openContextFileAtLine,
  setComparisonRetryRevision,
 });
 const [remotes, setRemotes] = React.useState<GitRemote[]>([]);
 // The binding route answers 422 for anything that is not a repository, so it is
 // asked only once the directory Git operates on proved to be one. `null` is
 // still probing, not a yes.
 const binding = useRepositoryBinding(gitDirectory, sourceControl, isActive && isGitRepo === true);
 const prChangeRequestTerm = useChangeRequestTerm(binding.contexts[0]?.provider);
 const [isRepositoryConfigurationOpen, setRepositoryConfigurationOpen] = React.useState(false);
 /**
  * The remote an identity answers for: the one the binding already names, or
  * the repository's own anchor. Without one there is nothing to bind, and
  * applying an identity writes only the signature.
  */
 /**
  * The one thing the identity's name cannot say: whether the binding still
  * does what it claims. Everything else about the configuration is the
  * identity, so this is all that is left to surface.
  */
 const identityAttention = React.useMemo(() => {
  const read = binding.read;
  if (!read?.binding || binding.status !== 'ready' || read.binding.state === 'bound') return null;
  // The commonest way a binding stops matching is a bound remote renamed,
  // repointed or removed after the identity was applied. That has a remedy
  // the generic words do not name — choose the identity again — so it is
  // said here.
  return hasConfigChangedGrant(read.binding)
   ? t('gitView.identity.configChanged')
   : t('gitView.context.needsAttention');
 }, [binding.read, binding.status, t]);
 const bindingRemoteName = binding.read?.binding?.remotes[0]?.name
  ?? binding.read?.repository.remotes.find((remote) => remote.name === 'origin')?.name
  ?? binding.read?.repository.remotes[0]?.name
  ?? '';
 const identityApplicabilityOf = React.useCallback((identity: GitIdentityProfile): IdentityApplicability => {
  const remote = binding.read?.repository.remotes.find((entry) => entry.name === bindingRemoteName);
  return remote ? identityApplicability(identity, repositoryRemoteTraits(remote)) : { applicable: true };
 }, [binding.read, bindingRemoteName]);
 const sourceControlAuthEntries = useSourceControlAuthStore((state) => state.entries);
 const refreshIdentityAccounts = useSourceControlAuthStore((state) => state.refreshIdentityAccounts);
 const beginActiveSourceControlContextsLoad = useGitHubPrStatusStore((state) => state.beginActiveContextsLoad);
 const commitActiveSourceControlContexts = useGitHubPrStatusStore((state) => state.commitActiveContexts);
 const releaseActiveSourceControlContexts = useGitHubPrStatusStore((state) => state.releaseActiveContexts);
 const sourceControlContextsOwnerId = React.useId();
 React.useEffect(() => {
  if (!isActive || !currentDirectory) return;
  const capturedRuntimeKey = binding.scope.runtimeKey;
  const contextRequestId = beginActiveSourceControlContextsLoad(
   capturedRuntimeKey,
   currentDirectory,
   sourceControlContextsOwnerId,
  );
  commitActiveSourceControlContexts(
   capturedRuntimeKey, currentDirectory, sourceControlContextsOwnerId, contextRequestId,
   binding.contexts.filter((context) => getSourceControlReadContextAuthState(
    sourceControlAuthEntries[getSourceControlAuthKey(context)], context,
   ).connected),
  );
  return () => {
   releaseActiveSourceControlContexts(capturedRuntimeKey, currentDirectory, sourceControlContextsOwnerId);
  };
 }, [beginActiveSourceControlContextsLoad, binding.contexts, binding.scope.runtimeKey, commitActiveSourceControlContexts, currentDirectory, isActive, releaseActiveSourceControlContexts, sourceControlAuthEntries, sourceControlContextsOwnerId]);
 const prReadContext = binding.contexts[0] ?? null;

 const prStatusBranch = status?.current ?? null;
 const prChipStatus = useGitHubPrStatusStore((state) => {
  if (!prStatusBranch || !prReadContext || !getSourceControlReadContextAuthState(
   sourceControlAuthEntries[getSourceControlAuthKey(prReadContext)], prReadContext,
  ).connected) {
   return null;
  }
  return getFreshestSourceControlStatusForBranch(state.entries, prReadContext, prStatusBranch);
 });
 const navigateToDiff = useUIStore((state) => state.navigateToDiff);

 const gitReconcileTimeoutRef = React.useRef<number | null>(null);
 const gitMutationFlushTimeoutRef = React.useRef<number | null>(null);
 const flushQueuedGitMutationsRef = React.useRef<(() => void) | null>(null);
 const mountedRef = React.useRef(true);
 React.useEffect(() => () => { mountedRef.current = false; }, []);

 const clearScheduledGitReconcile = React.useCallback(() => {
  if (gitReconcileTimeoutRef.current === null) {
   return;
  }

  window.clearTimeout(gitReconcileTimeoutRef.current);
  gitReconcileTimeoutRef.current = null;
 }, []);

 const scheduleGitReconcile = React.useCallback((directory: string) => {
  clearScheduledGitReconcile();
  gitReconcileTimeoutRef.current = window.setTimeout(() => {
   gitReconcileTimeoutRef.current = null;
   if (normalizePath(directory) !== normalizePath(gitDirectory)) {
    return;
   }
   void fetchStatus(directory, git, { silent: true });
  }, GIT_RECONCILE_DELAY_MS);
 }, [clearScheduledGitReconcile, gitDirectory, fetchStatus, git]);

 React.useEffect(() => clearScheduledGitReconcile, [clearScheduledGitReconcile]);

 const clearScheduledGitMutationFlush = React.useCallback(() => {
  if (gitMutationFlushTimeoutRef.current === null) {
   return;
  }

  window.clearTimeout(gitMutationFlushTimeoutRef.current);
  gitMutationFlushTimeoutRef.current = null;
 }, []);

 const scheduleGitMutationFlush = React.useCallback(() => {
  if (gitMutationFlushTimeoutRef.current !== null) {
   return;
  }

  gitMutationFlushTimeoutRef.current = window.setTimeout(() => {
   gitMutationFlushTimeoutRef.current = null;
   flushQueuedGitMutationsRef.current?.();
  }, 0);
 }, []);

 const runGitIndexMutation = React.useCallback(async (
  directory: string,
  direction: GitIndexMutationDirection,
  paths: string[]
 ) => {
  if (direction === 'stage') {
   if (git.stageGitFiles) {
    await git.stageGitFiles(directory, paths);
    return;
   }
   await Promise.all(paths.map((filePath) => git.stageGitFile(directory, filePath)));
   return;
  }

  if (git.unstageGitFiles) {
   await git.unstageGitFiles(directory, paths);
   return;
  }
  await Promise.all(paths.map((filePath) => git.unstageGitFile(directory, filePath)));
 }, [git]);

 const gitIndexMutationQueue = React.useMemo<GitIndexMutationQueue>(() => createGitIndexMutationQueue({
  runMutation: ({ directory, direction, paths }) => runGitIndexMutation(directory, direction, paths),
  onMutationComplete: ({ directory }) => {
   bumpIndexRevision(directory);
   scheduleGitReconcile(directory);
  },
  onMutationError: ({ directory, direction, rollback }, error) => {
   rollback?.();
   bumpIndexRevision(directory);
   scheduleGitReconcile(directory);
   const fallback = direction === 'stage'
    ? t('gitView.toast.stageFileFailed')
    : t('gitView.toast.unstageFileFailed');
   toast.error(error instanceof Error ? error.message : fallback);
  },
  onPathsComplete: (paths) => {
   setMovingChangePaths((previous) => {
    const updated = new Set(previous);
    paths.forEach((path) => updated.delete(path));
    return updated;
   });
  },
  scheduleFlush: scheduleGitMutationFlush,
 }), [bumpIndexRevision, runGitIndexMutation, scheduleGitMutationFlush, scheduleGitReconcile, t]);

 React.useEffect(() => {
  flushQueuedGitMutationsRef.current = gitIndexMutationQueue.flush;
  return () => {
   flushQueuedGitMutationsRef.current = null;
  };
 }, [gitIndexMutationQueue]);

 React.useEffect(() => () => gitIndexMutationQueue.clear(), [gitIndexMutationQueue]);

 React.useEffect(() => clearScheduledGitMutationFlush, [clearScheduledGitMutationFlush]);

 React.useEffect(() => {
  if (!isActive) return;
  if (!currentDirectory) {
   setWorktreeBootstrapSnapshot(null);
   return;
  }

  const bootstrapDirectory = normalizePath(currentDirectory) ?? currentDirectory;
  setWorktreeBootstrapSnapshot({ directory: bootstrapDirectory, status: null });

  let cancelled = false;
  let timeoutId: number | null = null;

  const poll = async () => {
   try {
    const next = await getGitWorktreeBootstrapStatus(currentDirectory);
    if (cancelled) {
     return;
    }
    setWorktreeBootstrapSnapshot({ directory: bootstrapDirectory, status: next.status });
    if (next.status === 'pending') {
     timeoutId = window.setTimeout(() => {
      void poll();
     }, 500);
    }
   } catch {
    if (!cancelled) {
     setWorktreeBootstrapSnapshot({ directory: bootstrapDirectory, status: null });
    }
   }
  };

  void poll();

  return () => {
   cancelled = true;
   if (timeoutId !== null) {
    window.clearTimeout(timeoutId);
   }
  };
 }, [isActive, currentDirectory]);

 const normalizedDraftBootstrapPendingDirectory = normalizePath(newSessionDraft?.bootstrapPendingDirectory ?? null);
 const isDraftBootstrapPendingForCurrentDirectory = Boolean(
  currentDirectory && normalizedDraftBootstrapPendingDirectory && normalizedDraftBootstrapPendingDirectory === normalizePath(currentDirectory)
 );
 const sharedWorktreeBootstrapPending = useWorktreeBootstrapPending(currentDirectory ?? null);
 const normalizedCurrentBootstrapDirectory = normalizePath(currentDirectory);
 const observedWorktreeBootstrapStatus = worktreeBootstrapSnapshot?.directory === normalizedCurrentBootstrapDirectory
  ? worktreeBootstrapSnapshot.status
  : null;
 const isPendingWorktreeSetup = Boolean(
  currentDirectory
  && (
   sharedWorktreeBootstrapPending
   || observedWorktreeBootstrapStatus === 'pending'
   || (isDraftBootstrapPendingForCurrentDirectory && newSessionDraft?.pendingWorktreeRequestId)
  )
 );
 const isPostBootstrapRefreshForCurrentDirectory = Boolean(
  normalizedCurrentBootstrapDirectory
  && postBootstrapRefresh?.directory === normalizedCurrentBootstrapDirectory
 );

 React.useEffect(() => {
  if (!normalizedCurrentBootstrapDirectory) return;

  if (observedWorktreeBootstrapStatus === 'failed') {
   setDraftBootstrapPendingDirectory(null);
   setPostBootstrapRefresh((current) => (
    current?.directory === normalizedCurrentBootstrapDirectory ? null : current
   ));
   return;
  }

  if (isPendingWorktreeSetup) {
   setPostBootstrapRefresh((current) => (
    current?.directory === normalizedCurrentBootstrapDirectory && current.status === 'refreshing'
     ? current
     : { directory: normalizedCurrentBootstrapDirectory, status: 'refreshing' }
   ));
   return;
  }

  if (
   postBootstrapRefresh?.directory !== normalizedCurrentBootstrapDirectory
   || postBootstrapRefresh.status !== 'refreshing'
   || !gitDirectory
   || !git
  ) {
   return;
  }

  let cancelled = false;
  void fetchStatus(gitDirectory, git, {
   force: true,
   silent: true,
   throwOnError: true,
  }).then(() => {
   if (cancelled) return;
   setPostBootstrapRefresh((current) => (
    current?.directory === normalizedCurrentBootstrapDirectory ? null : current
   ));
  }).catch(() => {
   if (cancelled) return;
   setPostBootstrapRefresh((current) => (
    current?.directory === normalizedCurrentBootstrapDirectory
     ? { ...current, status: 'failed' }
     : current
   ));
  });

  return () => {
   cancelled = true;
  };
 }, [fetchStatus, git, gitDirectory, isPendingWorktreeSetup, normalizedCurrentBootstrapDirectory, observedWorktreeBootstrapStatus, postBootstrapRefresh, setDraftBootstrapPendingDirectory]);

 const shouldHideGitState = isPendingWorktreeSetup || isPostBootstrapRefreshForCurrentDirectory;
 const postBootstrapRefreshFailed = isPostBootstrapRefreshForCurrentDirectory
  && postBootstrapRefresh?.status === 'failed';

 const snapshotKey = gitDirectory ? JSON.stringify([getRuntimeKey(), gitDirectory]) : null;
 const initialSnapshot = React.useMemo(() => snapshotKey ? readGitViewSnapshot(snapshotKey) : null, [snapshotKey]);

 const settingsGitmojiEnabled = useConfigStore((state) => state.settingsGitmojiEnabled);
 const { settings: commitSettings } = useCommitSettings();
 const [rootBranchHint, setRootBranchHint] = React.useState<string | null>(null);
 const { gitmojis: gitmojiEmojis } = useGitmojiList(settingsGitmojiEnabled);

 React.useEffect(() => {
  const projectRoot = authoritativeProjectRoot || worktreeMetadata?.projectDirectory;
  if (!projectRoot) {
   setRootBranchHint(null);
   return;
  }

  let cancelled = false;
  void getRootBranch(projectRoot)
   .then((branch) => {
    if (cancelled) return;
    const normalized = branch.trim();
    setRootBranchHint(normalized && normalized !== 'HEAD' ? normalized : null);
   })
   .catch(() => {
    if (!cancelled) {
     setRootBranchHint(null);
    }
   });

  return () => {
   cancelled = true;
  };
 }, [authoritativeProjectRoot, worktreeMetadata?.projectDirectory]);

 const [commitMessage, setCommitMessage] = React.useState(
  initialSnapshot?.commitMessage ?? ''
 );
 const [syncAction, setSyncAction] = React.useState<SyncAction>(null);
 const [isStashesDialogOpen, setIsStashesDialogOpen] = React.useState(false);
 const [commitAction, setCommitAction] = React.useState<CommitAction>(null);
 const logMaxCountLocal = 25;
 const [isSettingIdentity, setIsSettingIdentity] = React.useState(false);
 const { triggerFireworks } = useFireworksCelebration();

 const autoAppliedDefaultRef = React.useRef<Map<string, string>>(new Map());
 const identityApplyCountRef = React.useRef(0);

 const beginIdentityApply = React.useCallback(() => {
  identityApplyCountRef.current += 1;
  if (mountedRef.current) {
   setIsSettingIdentity(true);
  }
 }, []);

 const endIdentityApply = React.useCallback(() => {
  identityApplyCountRef.current = Math.max(0, identityApplyCountRef.current - 1);
  if (mountedRef.current && identityApplyCountRef.current === 0) {
   setIsSettingIdentity(false);
  }
 }, []);

 const [revertingPaths, setRevertingPaths] = React.useState<Set<string>>(new Set());
 const [movingChangePaths, setMovingChangePaths] = React.useState<Set<string>>(new Set());
 const [isRevertingAll, setIsRevertingAll] = React.useState(false);
 const [integrateRefreshKey, setIntegrateRefreshKey] = React.useState(0);
 const [isGeneratingMessage, setIsGeneratingMessage] = React.useState(false);
 const [generatedHighlights, setGeneratedHighlights] = React.useState<string[]>(
  initialSnapshot?.generatedHighlights ?? []
 );
 const hasPendingIndexMutation = movingChangePaths.size > 0 || gitIndexMutationQueue.size() > 0 || gitIndexMutationQueue.isRunning();


 const repoRootForIntegrate = authoritativeProjectRoot || worktreeMetadata?.projectDirectory || null;
 const sourceBranchForIntegrate = status?.current || null;
 const shouldShowIntegrateCommits = React.useMemo(() => {
  // For PR worktrees from forks we set upstream to a non-origin remote (e.g. pr-<owner>-<repo>).
  // Re-integrate commits is intended for local scratch branches -> base branch, not fork PR branches.
  const tracking = status?.tracking;
  if (!tracking) return true;
  return tracking.startsWith('origin/');
 }, [status?.tracking]);
 const clearGeneratedHighlights = React.useCallback(() => {
  setGeneratedHighlights([]);
 }, []);
 const [historyBranchDivider, setHistoryBranchDivider] = React.useState<HistoryBranchDivider>(null);
 const [isGitmojiPickerOpen, setIsGitmojiPickerOpen] = React.useState(false);
 const [gitmojiSearch, setGitmojiSearch] = React.useState('');

 const [isUpdateBranchDialogOpen, setIsUpdateBranchDialogOpen] = React.useState(false);
 const [isIntegrateCommitsDialogOpen, setIsIntegrateCommitsDialogOpen] = React.useState(false);
 const [removingRemoteName, setRemovingRemoteName] = React.useState<string | null>(null);
 const [branchOperation, setBranchOperation] = React.useState<BranchOperation>(null);
 const [operationLogs, setOperationLogs] = React.useState<OperationLogEntry[]>([]);
 const [conflictDialogOpen, setConflictDialogOpen] = React.useState(false);
 const [conflictFiles, setConflictFiles] = React.useState<string[]>([]);
 const [conflictOperation, setConflictOperation] = React.useState<'merge' | 'rebase'>('merge');

 // Conflict state persistence key
 const conflictStorageKey = React.useMemo(() => {
  if (!currentSessionId) return null;
  return `openchamber.conflict:${currentSessionId}`;
 }, [currentSessionId]);

 // Save conflict state to localStorage
 const persistConflictState = React.useCallback((
  directory: string,
  files: string[],
  operation: 'merge' | 'rebase'
 ) => {
  if (!conflictStorageKey || typeof window === 'undefined') return;
  const payload = { directory, conflictFiles: files, operation };
  window.localStorage.setItem(conflictStorageKey, JSON.stringify(payload));
 }, [conflictStorageKey]);

 // Clear conflict state from localStorage
 const clearConflictState = React.useCallback(() => {
  if (!conflictStorageKey || typeof window === 'undefined') return;
  window.localStorage.removeItem(conflictStorageKey);
 }, [conflictStorageKey]);

 const openConflictDialog = React.useCallback((files: string[], operation: 'merge' | 'rebase') => {
  setConflictFiles(files);
  setConflictOperation(operation);
  setConflictDialogOpen(true);
  if (gitDirectory) {
   persistConflictState(gitDirectory, files, operation);
  }
 }, [gitDirectory, persistConflictState]);

 // Restore conflict state from localStorage on mount
 React.useEffect(() => {
  if (!conflictStorageKey || typeof window === 'undefined' || !gitDirectory) return;

  const raw = window.localStorage.getItem(conflictStorageKey);
  if (!raw) return;

  try {
   const parsed = JSON.parse(raw) as {
    directory: string;
    conflictFiles: string[];
    operation: 'merge' | 'rebase';
   };

   // Validate the stored state matches the effective repository
   if (parsed.directory !== gitDirectory) {
    window.localStorage.removeItem(conflictStorageKey);
    return;
   }

   // Restore conflict state
   setConflictFiles(parsed.conflictFiles ?? []);
   setConflictOperation(parsed.operation ?? 'merge');
   setConflictDialogOpen(true);
  } catch {
   window.localStorage.removeItem(conflictStorageKey);
  }
 }, [conflictStorageKey, gitDirectory]);
 const [stashDialogOpen, setStashDialogOpen] = React.useState(false);
 // Branch a dirty-tree switch is waiting on; null when no switch is blocked.
 const [pendingDirtySwitchBranch, setPendingDirtySwitchBranch] = React.useState<string | null>(null);
 const [stashDialogOperation, setStashDialogOperation] = React.useState<'merge' | 'rebase'>('merge');
 const [stashDialogBranch, setStashDialogBranch] = React.useState('');
 const [stashDialogBranchLabel, setStashDialogBranchLabel] = React.useState('');

 const handleCopyCommitHash = React.useCallback((hash: string) => {
  void copyTextToClipboard(hash).then((result) => {
   if (result.ok) {
    toast.success(t('gitView.toast.commitHashCopied'));
    return;
   }
   toast.error(t('gitView.toast.copyFailed'));
  });
 }, [t]);


 // Restore the per-repository draft when the effective repository changes
 // (e.g. the user picks a different nested repository from the picker),
 // mirroring the fresh-mount behavior of a directory switch.
 React.useEffect(() => {
  if (!gitDirectory) return;
  const snapshot = snapshotKey ? readGitViewSnapshot(snapshotKey) : null;
  setCommitMessage(snapshot?.commitMessage ?? '');
  setGeneratedHighlights(snapshot?.generatedHighlights ?? []);
 }, [gitDirectory, snapshotKey]);

 React.useEffect(() => {
  if (!gitDirectory) return;
  if (!snapshotKey) return;
  rememberGitViewSnapshot(snapshotKey, {
   directory: gitDirectory,
   commitMessage,
   generatedHighlights,
  });
 }, [commitMessage, gitDirectory, generatedHighlights, snapshotKey]);


 const refreshRemotes = React.useCallback(async () => {
  if (!gitDirectory || !git?.getRemotes || isGitRepo !== true) {
   setRemotes([]);
   return;
  }
  try {
   const remoteList = await git.getRemotes(gitDirectory);
   if (mountedRef.current) {
    setRemotes(remoteList);
   }
  } catch {
   if (mountedRef.current) {
    setRemotes([]);
   }
  }
 }, [gitDirectory, git, isGitRepo]);

 React.useEffect(() => {
  if (!isActive) return;
  void refreshRemotes();
 }, [isActive, refreshRemotes]);

 React.useEffect(() => {
  if (!isActive) return;
  if (currentDirectory && gitDirectory) {
   setActiveDirectory(currentDirectory);
   void ensureAll(gitDirectory, git);
  }
 }, [isActive, currentDirectory, gitDirectory, setActiveDirectory, ensureAll, git]);

 const { workingTreeRevision: hintedWorkingRevision, fileRefreshNonce } = useWorkingDiffFreshness({
  visible: isActive,
  directory: gitDirectory,
  git,
  clearDiffCache,
  fetchStatus,
 });

 const refreshStatusAndBranches = React.useCallback(
  async (showErrors = true) => {
   if (!gitDirectory) return;

   try {
    await Promise.all([
     fetchStatus(gitDirectory, git),
     fetchBranches(gitDirectory, git),
    ]);
   } catch (err) {
    if (showErrors) {
     const message =
      err instanceof Error ? err.message : t('gitView.toast.refreshRepositoryFailed');
     toast.error(message);
    }
   }
  },
  [gitDirectory, git, fetchStatus, fetchBranches, t]
 );

 const refreshLog = React.useCallback(async () => {
  if (!gitDirectory) return;
  await fetchLog(gitDirectory, git, logMaxCountLocal);
 }, [gitDirectory, git, fetchLog, logMaxCountLocal]);

 // After a commit or a transfer the control waits for the status only: it is
 // what says what is staged and how far ahead the branch is. The branch list
 // asks every remote over the network and the log reads history, so both
 // follow in the background instead of holding the button for seconds.
 const refreshAfterGitAction = React.useCallback(async (onBackgroundSettled?: () => void) => {
  if (!gitDirectory) return;
  const background = Promise.allSettled([fetchBranches(gitDirectory, git), refreshLog()]);
  if (onBackgroundSettled) void background.then(onBackgroundSettled);
  await fetchStatus(gitDirectory, git).catch(() => undefined);
 }, [gitDirectory, git, fetchBranches, fetchStatus, refreshLog]);

 const refreshIdentity = React.useCallback(async () => {
  if (!gitDirectory) return;
  await fetchIdentity(gitDirectory, git);
 }, [gitDirectory, git, fetchIdentity]);

 React.useEffect(() => {
  if (!isActive) return;
  if (!gitDirectory) return;
  if (!git?.hasLocalIdentity) return;
  if (isGitRepo !== true) return;

  const defaultId = typeof defaultGitIdentityId === 'string' ? defaultGitIdentityId.trim() : '';
  if (!defaultId || defaultId === 'global') return;

  const runtimeKey = getRuntimeKey();
  // Keyed on the effective repository, so a nested selection is tracked apart
  // from its root, and on the runtime key, so a runtime switch re-attempts.
  const attemptKey = JSON.stringify([runtimeKey, gitDirectory]);
  const previousAttempt = autoAppliedDefaultRef.current.get(attemptKey);
  if (previousAttempt === defaultId) return;

  let cancelled = false;
  let started = false;

  const run = async () => {
   try {
    const hasLocal = await git.hasLocalIdentity?.(gitDirectory);
    if (cancelled || getRuntimeKey() !== runtimeKey) return;
    if (hasLocal === true) return;

    beginIdentityApply();
    started = true;
    await git.setGitIdentity(gitDirectory, defaultId);
    if (cancelled || getRuntimeKey() !== runtimeKey) return;
    autoAppliedDefaultRef.current.set(attemptKey, defaultId);
    await refreshIdentity();
   } catch (error) {
    if (!cancelled && getRuntimeKey() === runtimeKey) {
     console.warn('Failed to auto-apply default git identity:', error);
    }
   } finally {
    if (started) endIdentityApply();
   }
  };

  void run();

  return () => {
   cancelled = true;
  };
 }, [isActive, beginIdentityApply, gitDirectory, defaultGitIdentityId, endIdentityApply, git, isGitRepo, refreshIdentity]);

 const changeEntries = React.useMemo(() => {
  if (!status) return [];
  const files = status.files ?? [];
  // GitStatus.files is already unique by `path` per the server contract;
  // a defensive dedup pass would only mask real upstream bugs.
  return [...files].sort((a, b) => a.path.localeCompare(b.path));
 }, [status]);

 const stagedChangeEntries = React.useMemo(
  () => changeEntries.filter(isStagedStatusFile),
  [changeEntries]
 );

 const unstagedChangeEntries = React.useMemo(
  () => changeEntries.filter(isUnstagedStatusFile),
  [changeEntries]
 );

 React.useEffect(() => {
  if (!isActive || !gitDirectory || changeEntries.length === 0) {
   return;
  }

  const orderedPaths: string[] = [];
  const seen = new Set<string>();

  const pushPath = (path: string) => {
   if (!path || seen.has(path)) {
    return;
   }
   seen.add(path);
   orderedPaths.push(path);
  };

  stagedChangeEntries.forEach((entry) => pushPath(entry.path));
  changeEntries.slice(0, GIT_DIFF_PRIORITY_BASELINE_LIMIT).forEach((entry) => pushPath(entry.path));

  if (orderedPaths.length === 0) {
   return;
  }

  const timeoutId = window.setTimeout(() => {
   void prefetchDiffs(gitDirectory, git, orderedPaths, { maxFiles: GIT_DIFF_PRIORITY_PREFETCH_LIMIT });
  }, 120);

  return () => {
   window.clearTimeout(timeoutId);
  };
 }, [isActive, changeEntries, gitDirectory, git, prefetchDiffs, stagedChangeEntries]);

 const handleSyncAction = async (action: Exclude<SyncAction, null>, remote?: GitRemote, forceChoose = false) => {
  if (!gitDirectory) return;
  const recovery = operationRecovery.start();
  if (!recovery) return;
  setSyncAction(action);
  const actionLabel = t(action === 'fetch' ? 'gitView.sync.fetch' : action === 'pull' ? 'gitView.sync.pull' : action === 'publish' ? 'gitView.publish.title' : 'gitView.sync.syncChanges');
  let syncOutcome: GitSyncOutcome | null = null;

  try {
   if (action === 'sync' || action === 'publish') {
    const execute = await publishChooser.prepare(action === 'publish' ? 'push' : 'sync', { forceChoose, onOperation: recovery.onOperation });
    syncOutcome = describeGitSyncOutcome(await execute());
   } else if (remote && status) {
    await runBoundGitNetworkOperation({
     action, directory: gitDirectory, remoteName: remote.name, status, sourceControl, git, onOperation: recovery.onOperation,
    });
   } else {
    throw new BoundGitNetworkOperationError('tracking-required');
   }

   if (!recovery.isCurrent()) return;
   if (action === 'fetch' && remote) {
    toast.success(t('gitView.toast.fetchedFromRemote', { name: remote.name }));
   } else if (action === 'pull' && remote) {
    toast.success(t('gitView.toast.pulledFromRemote', { name: remote.name }));
   } else if (action === 'sync') {
    // Say what happened, as `git` does: nothing, a pull, a push, or both.
    toast.success(syncOutcome?.kind === 'up-to-date'
     ? t('gitView.toast.alreadyUpToDate')
     : syncOutcome?.kind === 'pulled'
      ? t('gitView.toast.pulledFromRemote', { name: syncOutcome.remoteName })
      : syncOutcome?.kind === 'pushed'
       ? t('gitView.toast.pushedToUpstream', { name: syncOutcome.remoteName })
       : t('gitView.toast.syncedChanges'));
   } else if (action === 'publish') {
    toast.success(t('gitView.publish.succeeded'));
   }

   await refreshAfterGitAction();
  } catch (err) {
   if (err instanceof GitOperationResultError || err instanceof PendingGitOperationError) {
    // The card under the header carries the details; the toast says that
    // the action did not happen, which is what a person looking elsewhere
    // needs to hear.
    if (err instanceof GitOperationResultError && err.read.availability === 'available') {
     toast.error(t('gitView.toast.syncActionFailed', { action: actionLabel }), { description: err.message || undefined });
    }
    if (recovery.isCurrent()) await refreshAfterGitAction();
    if (recovery.isCurrent() && err instanceof GitOperationResultError && err.read.availability === 'available'
     && err.read.operation.state === 'conflicted' && err.read.operation.error.code === 'CONFLICT') {
     // A pull merges the fetched commits, so its conflicts leave a merge in progress.
     const afterConflict = await git.getGitStatus(gitDirectory).catch(() => null);
     const files = (afterConflict?.files ?? []).filter(isConflictedStatusFile).map((file) => file.path);
     if (files.length > 0) openConflictDialog(files, 'merge');
    }
    return;
   }
   if (err instanceof BoundGitNetworkOperationError && err.code === 'stale-runtime') return;
   if (err instanceof BoundGitNetworkOperationError && publishChooser.errorMessage(err)) {
    toast.info(publishChooser.errorMessage(err));
    return;
   }
   await refreshAfterGitAction();
   const message =
    err instanceof BoundGitNetworkOperationError
     ? err.code === 'contributor-publish-cancelled-after-update'
      ? t('gitView.toast.contributorPublishCancelledAfterUpdate')
      : err.code === 'contributor-publish-cancelled'
       ? t('gitView.toast.contributorPublishCancelled')
       : t('gitView.toast.syncActionFailed', { action: actionLabel })
     : err instanceof Error
      ? err.message
      : t('gitView.toast.syncActionFailed', { action: actionLabel });
   toast.error(message);
  } finally {
   recovery.finish();
   if (recovery.isCurrent()) setSyncAction(null);
  }
 };

 const handleRemoveRemote = React.useCallback(async (remote: GitRemote) => {
  if (!gitDirectory) return;

  const remoteName = remote.name.trim();
  if (!remoteName) {
   toast.error(t('gitView.toast.remoteNameRequired'));
   return;
  }
  if (remoteName === 'origin') {
   toast.error(t('gitView.toast.cannotRemoveOriginRemote'));
   return;
  }

  setRemovingRemoteName(remoteName);
  try {
   await git.removeRemote(gitDirectory, { remote: remoteName });
   toast.success(t('gitView.toast.removedRemote', { name: remoteName }));
   await Promise.all([
    refreshStatusAndBranches(false),
    refreshRemotes(),
   ]);
  } catch (error) {
   const message = error instanceof Error ? error.message : `Failed to remove ${remoteName}`;
   toast.error(message);
  } finally {
   setRemovingRemoteName(null);
  }
 }, [gitDirectory, git, refreshRemotes, refreshStatusAndBranches, t]);

 const handleCommit = async (options: { pushAfter?: boolean } = {}) => {
  if (!gitDirectory) return;
  if (!commitMessage.trim()) {
   toast.error(t('gitView.toast.enterCommitMessage'));
   return;
  }

  const filesToCommit = stagedChangeEntries.map((file) => file.path).sort();
  if (filesToCommit.length === 0) {
   toast.error(t('gitView.toast.stageFileToCommit'));
   return;
  }

  const action: CommitAction = options.pushAfter ? 'commitAndPush' : 'commit';
  setCommitAction(action);
  let recovery: ReturnType<typeof operationRecovery.start> = null;
  let commitOutcome: 'pending' | 'local' | 'published' = 'pending';

  try {
   await git.createGitCommit(gitDirectory, commitMessage.trim(), {
    files: filesToCommit,
    stageFiles: [],
    changeId: commitSettings.commitMessageChangeId,
    notes: commitSettings.commitMessageNotes,
   });
   commitOutcome = 'local';
   bumpIndexRevision(gitDirectory);
   bumpIndexRevision(gitDirectory);
   toast.success(t('gitView.toast.commitCreated'));
   setCommitMessage('');
   clearGeneratedHighlights();

   if (options.pushAfter) {
    recovery = operationRecovery.start();
    if (!recovery) {
     toast.warning(t('gitView.publish.commitKept'));
     await refreshAfterGitAction();
     return;
    }
    const executePush = await publishChooser.prepare('push', { onOperation: recovery.onOperation });
    setSyncAction('publish');
    await executePush();
    commitOutcome = 'published';
    toast.success(t('gitView.publish.succeeded'));
    triggerFireworks();
   }
   await refreshAfterGitAction(() => setIntegrateRefreshKey((v) => v + 1));
  } catch (err) {
   if (options.pushAfter && commitOutcome === 'local') toast.warning(t('gitView.publish.commitKept'));
   if (err instanceof GitOperationResultError || err instanceof PendingGitOperationError) {
    if (err instanceof GitOperationResultError && err.read.availability === 'available') {
     toast.error(t('gitView.toast.pushFailed'), { description: err.message || undefined });
    }
    await refreshAfterGitAction();
    return;
   }
   if (err instanceof BoundGitNetworkOperationError && err.code === 'stale-runtime') return;
   if (err instanceof BoundGitNetworkOperationError && publishChooser.errorMessage(err)) {
    toast.info(publishChooser.errorMessage(err));
    return;
   }
   const extrasFailure = readCommitExtrasFailure(err);
   if (extrasFailure) {
    // The commit exists; only the requested extras are missing. The user is
    // told exactly what landed, so a partial result never reads as success.
    setCommitMessage('');
    clearGeneratedHighlights();
    bumpIndexRevision(gitDirectory);
    toast.warning(t(commitExtrasFailureKey(extrasFailure)));
    await refreshAfterGitAction();
    return;
   }
   if (options.pushAfter) await refreshAfterGitAction();
   const message = err instanceof BoundGitNetworkOperationError
    ? err.code === 'contributor-publish-cancelled-after-update'
     ? t('gitView.toast.contributorPublishCancelledAfterUpdate')
     : err.code === 'contributor-publish-cancelled'
      ? t('gitView.toast.contributorPublishCancelled')
      : t('gitView.toast.syncActionFailed', { action: t('gitView.sync.syncChanges') })
    : err instanceof Error ? err.message : t('gitView.toast.createCommitFailed');
   toast.error(message);
  } finally {
   recovery?.finish();
   setCommitAction(null);
   if (options.pushAfter) setSyncAction(null);
  }
 };

 const handleGenerateCommitMessage = React.useCallback(async () => {
  if (!gitDirectory || !commitSettings.generateCommitMessages) return;
  const selectedFilePaths = stagedChangeEntries.map((file) => file.path).sort();
  if (selectedFilePaths.length === 0) {
   toast.error(t('gitView.toast.stageFileToDescribe'));
   return;
  }

  console.error('[git-generation][browser] generate button clicked', {
   directory: gitDirectory,
   selectedFiles: selectedFilePaths.length,
  });

  setIsGeneratingMessage(true);
  try {
   const { message } = await generateSessionCommitMessage(gitDirectory, selectedFilePaths, {
    reasoning: commitSettings.commitMessageReasoning,
   });
   const subject = message.subject?.trim() ?? '';
   const highlights = Array.isArray(message.highlights) ? message.highlights : [];

   if (subject) {
    let finalSubject = subject;
    if (settingsGitmojiEnabled && gitmojiEmojis.length > 0) {
     const match = matchGitmojiFromSubject(subject, gitmojiEmojis);
     if (match) {
      const { code, emoji } = match;
      if (!subject.startsWith(code) && !subject.startsWith(emoji)) {
       finalSubject = `${code} ${subject}`;
      }
     }
    }
    setCommitMessage(finalSubject);
   }
   setGeneratedHighlights(highlights);

  } catch (error) {
   console.error('[git-generation][browser] GitView generate handler failed', {
    message: error instanceof Error ? error.message : String(error),
    error,
   });
   const message =
    error instanceof Error ? error.message : t('gitView.toast.generateCommitMessageFailed');
   toast.error(message);
  } finally {
   setIsGeneratingMessage(false);
  }
 }, [gitDirectory, stagedChangeEntries, settingsGitmojiEnabled, gitmojiEmojis, commitSettings, t]);

 const formatBlockingReason = (reason: ReturnType<typeof getMutationBlockingReasons>[number]): string => {
  if (reason.reason === 'attention') {
   return `${reason.attentionReason} in progress`;
  }
  if (reason.reason === 'missing') {
   return 'worktree is missing';
  }
  return 'worktree is invalid';
 };

 // Creating a branch does not publish it: pushing is an explicit planned
 // operation the user starts from the publish action.
 const handleCreateBranch = async (branchName: string) => {
  if (!gitDirectory || !status) return;

  const blockingReasons = getMutationBlockingReasons(worktreeAttachment);
  if (blockingReasons.length > 0) {
   toast.error(t('gitView.toast.cannotCreateBranch', { reason: formatBlockingReason(blockingReasons[0]) }));
   return;
  }

  const checkoutBase = status.current ?? null;

  try {
   await git.createBranch(gitDirectory, branchName, checkoutBase ?? 'HEAD');
   toast.success(t('gitView.toast.createdBranch', { name: branchName }));

   // Checkout the new branch and stay on it
   await git.checkoutBranch(gitDirectory, branchName);

   await refreshStatusAndBranches();
   await refreshLog();
  } catch (err) {
   if (err instanceof BoundGitNetworkOperationError && err.code === 'stale-runtime') return;
   const message = err instanceof Error ? err.message : t('gitView.toast.createBranchFailed');
   toast.error(message);
   throw err;
  }
 };

 const handleRenameBranch = async (oldName: string, newName: string) => {
  if (!gitDirectory) return;

  const blockingReasons = getMutationBlockingReasons(worktreeAttachment);
  if (blockingReasons.length > 0) {
   toast.error(t('gitView.toast.cannotRenameBranch', { reason: formatBlockingReason(blockingReasons[0]) }));
   return;
  }

  try {
   await git.renameBranch(gitDirectory, oldName, newName);
   toast.success(t('gitView.toast.renamedBranch', { oldName, newName }));
   await refreshStatusAndBranches();
   await refreshLog();
  } catch (err) {
   const message =
    err instanceof Error ? err.message : t('gitView.toast.renameBranchFailed', { oldName, newName });
   toast.error(message);
  }
 };

 const handleCheckoutBranch = async (branch: string) => {
  if (!gitDirectory) return;

  // Block mutation if worktree is in an attention-required state
  const blockingReasons = getMutationBlockingReasons(worktreeAttachment);
  if (blockingReasons.length > 0) {
   toast.error(t('gitView.toast.cannotCheckout', { reason: formatBlockingReason(blockingReasons[0]) }));
   return;
  }

  const normalized = branch.replace(/^remotes\//, '');

  if (status?.current === normalized) {
   return;
  }

  // A checkout over uncommitted changes can carry them onto the target
  // branch, conflict, or silently rewrite what the user was editing. The
  // switch is blocked until the working tree is resolved: commit, or
  // explicitly revert (DirtyBranchSwitchDialog).
  if ((status?.files?.length ?? 0) > 0) {
   setPendingDirtySwitchBranch(normalized);
   return;
  }

  await performCheckout(normalized);
 };

 const performCheckout = async (branch: string) => {
  if (!gitDirectory) return;
  const normalized = branch;
  try {
   // Picking a remote-tracking branch checks out the local branch that
   // tracks it, so report the branch the repository actually landed on.
   const result = await git.checkoutBranch(gitDirectory, normalized);
   toast.success(t('gitView.toast.checkedOut', { name: result?.branch || normalized }));
   await refreshStatusAndBranches();
   await refreshLog();
  } catch (err) {
   const message =
    err instanceof Error ? err.message : t('gitView.toast.checkoutFailed', { name: normalized });
   toast.error(message);
  }
 };

 /**
  * Switching a repository's identity switches all of it.
  *
  * An identity is the account, the transport and the signature, so choosing
  * one here writes the same three answers the add and clone screens write.
  */
 const handleApplyIdentity = async (profile: GitIdentityProfile) => {
  if (!gitDirectory) return;
  const runtimeKey = getRuntimeKey();
  beginIdentityApply();

  try {
   const outcome = await applyIdentityToRepository(
    { directory: gitDirectory, identity: profile, remoteName: bindingRemoteName || null },
    { git, sourceControl },
   );
   if (getRuntimeKey() !== runtimeKey) return;
   if (outcome.status === 'failed') toast.error(t('gitView.toast.applyIdentityFailed'));
   else toast.success(t('gitView.toast.appliedIdentity', { name: identityDisplayName(profile, t) }));
   await refreshIdentity();
  } catch (err) {
   if (getRuntimeKey() !== runtimeKey) return;
   const message = err instanceof Error ? err.message : t('gitView.toast.applyIdentityFailed');
   toast.error(message);
  } finally {
   endIdentityApply();
  }
 };

 const localBranches = React.useMemo(() => {
  if (!branches?.all) return [];
  return branches.all
   .filter((branchName: string) => !branchName.startsWith('remotes/'))
   .sort();
 }, [branches]);

 const remoteBranches = React.useMemo(() => {
  if (!branches?.all) return [];
  return branches.all
   .filter((branchName: string) => branchName.startsWith('remotes/'))
   .map((branchName: string) => branchName.replace(/^remotes\//, ''))
   .sort();
 }, [branches]);


 const branchIntegrationRemoteBranches = React.useMemo<BranchIntegrationRemoteBranch[]>(() => {
  return createRemoteBranchIntegrationTargets(remotes.map((remote) => remote.name), remoteBranches);
 }, [remotes, remoteBranches]);

 const currentBranch = status?.current ?? null;

 // The repository's own default branch, so a repo whose default is neither
 // main, master nor develop stops being compared against a branch that does
 // not exist.
 const defaultBranch = React.useMemo(() => {
  const primaryRemote = binding.contexts[0]?.primaryRemote;
  return primaryRemote ? branches?.defaultBranches?.[primaryRemote] : undefined;
 }, [binding.contexts, branches]);

 const derivedBaseBranch = React.useMemo(() => deriveBaseBranch({
  remoteNames: new Set(binding.contexts[0]?.primaryRemote ? [binding.contexts[0].primaryRemote] : []),
  knownRemoteNames: new Set(binding.read?.repository.remotes.map((remote) => remote.name) ?? []),
  localBranches,
  worktreeCreatedFromBranch: worktreeMetadata?.createdFromBranch,
  rootBranchHint,
  defaultBranch,
  headBranch: currentBranch,
  fallbackToConventional: false,
 }), [
  currentBranch,
  defaultBranch,
  binding.contexts,
  localBranches,
  binding.read,
  rootBranchHint,
  worktreeMetadata?.createdFromBranch,
 ]);
 // The branch's own parent (a chosen base, its pull request's target, the
 // layer below it in a stack) wins over the worktree's guess.
 const baseBranch = useBranchPullRequestBase(gitDirectory ?? null, currentBranch, isActive, binding, branches, derivedBaseBranch);
 const defaultTargetBranch = baseBranch || currentBranch || 'HEAD';
 // The header's pull request chip and the base above read the branch's pull
 // request status; ask for it while shown, or a branch nothing else asked
 // about (a project's own checkout has no sidebar worktree row) shows none.
 useBranchPullRequestRequest(isActive ? gitDirectory ?? null : null, isActive ? currentBranch : null, binding);

 const updateTargetBranch = React.useMemo(() => {
  const primaryRemote = binding.contexts[0]?.primaryRemote;
  const remoteCandidate = primaryRemote ? `${primaryRemote}/${baseBranch}` : null;
  return remoteCandidate && remoteBranches.includes(remoteCandidate) ? remoteCandidate : baseBranch;
 }, [baseBranch, binding.contexts, remoteBranches]);

 const connectedAccountIds = useConnectedAccountIds();
 const availableIdentities = React.useMemo(
  () => offeredAuthors(profiles, globalIdentity, connectedAccountIds),
  [profiles, globalIdentity, connectedAccountIds],
 );

 // Which account the repository is bound to, so two identities that share an
 // author (the machine's own and an account with the same email) resolve to
 // the one that was actually chosen. Unknown while the binding is unread.
 const boundAccountId = binding.read
  ? binding.read.binding?.providers.find((provider) => provider.readiness === 'ready')?.accountId ?? null
  : undefined;
 const activeIdentityProfile = React.useMemo(
  () => activeAuthor(profiles, globalIdentity, currentIdentity, boundAccountId),
  [boundAccountId, currentIdentity, profiles, globalIdentity],
 );

 const stagedCount = stagedChangeEntries.length;
 const isBusy = isLoading || syncAction !== null || commitAction !== null;
 const canShowIntegrateCommitsSection = Boolean(
  worktreeMetadata && repoRootForIntegrate && sourceBranchForIntegrate && shouldShowIntegrateCommits
 );
 const canShowBranchWorkflows = Boolean(currentBranch);
 const integrateConflicts = useIntegrateConflicts(gitDirectory, isGitRepo === true);
 const integrateCommitsProps =
  canShowIntegrateCommitsSection && repoRootForIntegrate && sourceBranchForIntegrate && worktreeMetadata
   ? {
    repoRoot: repoRootForIntegrate,
    sourceBranch: sourceBranchForIntegrate,
    worktreeMetadata,
   }
   : null;

 React.useEffect(() => {
  if (!gitDirectory || !git || !log?.all?.length || !currentBranch || !baseBranch || currentBranch === baseBranch) {
   setHistoryBranchDivider(null);
   return;
  }

  let cancelled = false;

  const resolveBranchDivider = async () => {
   try {
    const branchOnlyLog = await git.getGitLog(gitDirectory, {
     from: baseBranch,
     to: 'HEAD',
     maxCount: logMaxCountLocal,
    });

    if (cancelled) {
     return;
    }

    const branchHashes = new Set(
     (branchOnlyLog?.all ?? [])
      .map((entry) => entry.hash)
      .filter((hash) => typeof hash === 'string' && hash.length > 0)
    );

    if (branchHashes.size === 0) {
     setHistoryBranchDivider(null);
     return;
    }

    const firstBase = log.all.find((entry) => !branchHashes.has(entry.hash));
    if (!firstBase) {
     setHistoryBranchDivider(null);
     return;
    }

    setHistoryBranchDivider({
     firstBaseHash: firstBase.hash,
     branchName: currentBranch,
     baseName: baseBranch,
     direction: 'up',
    });
   } catch {
    if (!cancelled) {
     setHistoryBranchDivider(null);
    }
   }
  };

  void resolveBranchDivider();

  return () => {
   cancelled = true;
  };
 }, [baseBranch, currentBranch, gitDirectory, git, log, logMaxCountLocal]);


 // Keep these sections stable in layout; individual cards render placeholders when unavailable.

 const moveChangePaths = React.useCallback((paths: string[], direction: GitIndexMutationDirection) => {
  if (!gitDirectory || paths.length === 0) return;
  const uniquePaths = Array.from(new Set(paths));
  setMovingChangePaths((previous) => {
   const next = new Set(previous);
   uniquePaths.forEach((path) => next.add(path));
   return next;
  });
  const previousStatus = moveStatusPathsOptimistically(gitDirectory, uniquePaths, direction);

  gitIndexMutationQueue.enqueue({
   directory: gitDirectory,
   direction,
   paths: new Set(uniquePaths),
   rollback: () => restoreStatus(gitDirectory, previousStatus),
  });

  scheduleGitMutationFlush();
 }, [gitDirectory, gitIndexMutationQueue, moveStatusPathsOptimistically, restoreStatus, scheduleGitMutationFlush]);

 const handleRevertFile = React.useCallback(
  async (filePath: string) => {
   if (!gitDirectory) return;

   setRevertingPaths((previous) => {
    const next = new Set(previous);
    next.add(filePath);
    return next;
   });

   try {
    await git.revertGitFile(gitDirectory, filePath, { scope: 'working' });
    toast.success(t('gitView.toast.revertedFile', { path: filePath }));
    await refreshStatusAndBranches(false);
   } catch (err) {
    const message = err instanceof Error ? err.message : t('gitView.toast.revertFailed');
    toast.error(message);
   } finally {
    setRevertingPaths((previous) => {
     const next = new Set(previous);
     next.delete(filePath);
     return next;
    });
   }
  },
  [gitDirectory, refreshStatusAndBranches, git, t]
 );

 const handleRevertPaths = React.useCallback(
  async (paths: string[], setGlobalReverting: boolean, scope: 'all' | 'working' = 'all') => {
   if (!gitDirectory || paths.length === 0) {
    return;
   }

   const uniquePaths = Array.from(new Set(paths));
   if (isRevertingAll || uniquePaths.some((path) => revertingPaths.has(path))) {
    return;
   }

   const stagedPaths = new Set(stagedChangeEntries.map((entry) => entry.path));
   const touchesStagedIndex = scope === 'all' && uniquePaths.some((path) => stagedPaths.has(path));

   if (setGlobalReverting) {
    setIsRevertingAll(true);
   }
   setRevertingPaths((previous) => {
    const next = new Set(previous);
    uniquePaths.forEach((path) => next.add(path));
    return next;
   });

   const failed: Array<{ path: string; message: string }> = [];

   try {
    await mapWithConcurrency(uniquePaths, REVERT_PATHS_CONCURRENCY, async (filePath) => {
     try {
      await git.revertGitFile(gitDirectory, filePath, { scope });
     } catch (err) {
      failed.push({
       path: filePath,
       message: err instanceof Error ? err.message : t('gitView.toast.revertFailed'),
      });
     }
    });

    if (touchesStagedIndex && failed.length < uniquePaths.length) {
     bumpIndexRevision(gitDirectory);
    }

    await refreshStatusAndBranches(false);

    if (failed.length === 0) {
     toast.success(
      uniquePaths.length === 1
       ? t('gitView.toast.revertedFilesSingle', { count: uniquePaths.length })
       : t('gitView.toast.revertedFilesPlural', { count: uniquePaths.length })
     );
    } else if (failed.length === uniquePaths.length) {
     toast.error(failed[0]?.message || t('gitView.toast.revertFailed'));
    } else {
     const successCount = uniquePaths.length - failed.length;
     toast.warning(
      successCount === 1
       ? t('gitView.toast.revertedSomeSingle', { success: successCount, failed: failed.length })
       : t('gitView.toast.revertedSomePlural', { success: successCount, failed: failed.length })
     );
    }
   } finally {
    setRevertingPaths((previous) => {
     const next = new Set(previous);
     uniquePaths.forEach((path) => next.delete(path));
     return next;
    });
    if (setGlobalReverting) {
     setIsRevertingAll(false);
    }
   }
  },
  [bumpIndexRevision, gitDirectory, git, isRevertingAll, refreshStatusAndBranches, revertingPaths, stagedChangeEntries, t]
 );

 const handleRevertAll = React.useCallback(
  async (paths: string[]) => {
   await handleRevertPaths(paths, true);
  },
  [handleRevertPaths]
 );

 const handleRevertDirectory = React.useCallback(
  async (paths: string[]) => {
   await handleRevertPaths(paths, false, 'working');
  },
  [handleRevertPaths]
 );

 // Context-panel tabs are keyed by the project root, not by the repository
 // being diffed: the diff surface resolves the selected nested repository on
 // its own, so opening the tab under `gitDirectory` would park it under a key
 // the panel never displays.
 const handleViewChangeDiff = React.useCallback((path: string, staged: boolean) => {
  if (panelDirectory && !isMobile) {
   openContextDiff(panelDirectory, path, staged);
   return;
  }
  navigateToDiff(path, staged);
 }, [panelDirectory, isMobile, navigateToDiff, openContextDiff]);

 const openStashes = React.useCallback(() => setIsStashesDialogOpen(true), []);

 const changeGroups = React.useMemo<WorkingChangesGroupConfig[]>(() => {
  const groups: WorkingChangesGroupConfig[] = [];

  if (stagedChangeEntries.length > 0) {
   groups.push({
    id: 'staged',
    title: t('gitView.changes.stagedTitle'),
    entries: stagedChangeEntries,
    statsScope: 'staged',
    actionSymbol: '-',
    actionAllLabel: t('gitView.changes.unstageAllAria'),
    getActionLabel: (path) => t('gitView.changes.unstageFileAria', { path }),
    onActionFile: (path) => void moveChangePaths([path], 'unstage'),
    onActionAll: (paths) => void moveChangePaths(paths, 'unstage'),
    onViewDiff: (path) => handleViewChangeDiff(path, true),
    onRevertFile: handleRevertFile,
    showRevertActions: false,
    accent: true,
   });
  }

  if (unstagedChangeEntries.length > 0) {
   groups.push({
    id: 'unstaged',
    title: t('gitView.changes.title'),
    entries: unstagedChangeEntries,
    statsScope: 'working',
    actionSymbol: '+',
    actionAllLabel: t('gitView.changes.stageAllAria'),
    getActionLabel: (path) => t('gitView.changes.stageFileAria', { path }),
    onActionFile: (path) => void moveChangePaths([path], 'stage'),
    onActionAll: (paths) => void moveChangePaths(paths, 'stage'),
    onViewDiff: (path) => handleViewChangeDiff(path, false),
    onRevertFile: handleRevertFile,
   });
  }

  return groups;
 }, [
  handleRevertFile,
  handleViewChangeDiff,
  moveChangePaths,
  stagedChangeEntries,
  t,
  unstagedChangeEntries,
 ]);

 const handleInsertHighlights = React.useCallback((sourceHighlights: string[]) => {
  if (sourceHighlights.length === 0) return;
  const normalizedHighlights = sourceHighlights
   .map((text) => text.trim())
   .filter(Boolean);
  if (normalizedHighlights.length === 0) {
   clearGeneratedHighlights();
   return;
  }
  setCommitMessage((current) => {
   const base = current.trim();
   const separator = base.length > 0 ? '\n\n' : '';
   return `${base}${separator}${normalizedHighlights.join('\n')}`.trim();
  });
  clearGeneratedHighlights();
 }, [clearGeneratedHighlights]);

 const handleSelectGitmoji = React.useCallback((emoji: string, code: string) => {
  const token = code || emoji;
  setCommitMessage((current) => {
   const trimmed = current.trimStart();
   if (trimmed.startsWith(emoji) || (code && trimmed.startsWith(code))) {
    return current;
   }
   const prefix = token.endsWith(' ') ? token : `${token} `;
   return `${prefix}${current}`.trimStart();
  });
  setGitmojiSearch('');
  setIsGitmojiPickerOpen(false);
 }, []);



 const isUncommittedChangesError = React.useCallback((error: unknown): boolean => {
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  return (
   message.includes('uncommitted changes') ||
   message.includes('local changes') ||
   message.includes('your local changes would be overwritten') ||
   message.includes('please commit your changes or stash them') ||
   message.includes('cannot rebase: you have unstaged changes') ||
   message.includes('error: cannot pull with rebase')
  );
 }, []);

 // Helper to add/update operation logs
 const addOperationLog = React.useCallback((message: string, status: OperationLogEntry['status']) => {
  setOperationLogs(prev => [...prev, { message, status, timestamp: Date.now() }]);
 }, []);

 const updateLastLog = React.useCallback((status: OperationLogEntry['status'], message?: string) => {
  setOperationLogs(prev => {
   if (prev.length === 0) return prev;
   const updated = [...prev];
   updated[updated.length - 1] = {
    ...updated[updated.length - 1],
    status,
    ...(message ? { message } : {}),
   };
   return updated;
  });
 }, []);

 // Called at start of operation to reset logs
 const resetOperationLogs = React.useCallback(() => {
  setOperationLogs([]);
 }, []);

 // Called when dialog is closed to fully reset state
 const handleOperationComplete = React.useCallback(() => {
  setOperationLogs([]);
  setBranchOperation(null);
 }, []);

 const handleBranchIntegration = React.useCallback(
  async (operation: Exclude<BranchOperation, null>, target: BranchIntegrationTarget) => {
   if (!gitDirectory) return;
   const recovery = target.kind === 'remote' ? operationRecovery.start() : null;
   if (target.kind === 'remote' && !recovery) return;
   setBranchOperation(operation);
   resetOperationLogs();

   const currentBranch = status?.current;
   let integrationRef = target.branch;

   try {
    integrationRef = await resolveBranchIntegrationRef({
     directory: gitDirectory,
     git,
     target,
     runPlannedFetch: async (remoteTarget) => {
      addOperationLog(`Fetching ${remoteTarget.label}...`, 'running');
      if (!status || !recovery) throw new BoundGitNetworkOperationError('branch-required');
      await runBoundGitNetworkOperation({
       action: 'fetch',
       directory: gitDirectory,
       fetchTarget: {
        remoteName: remoteTarget.remote,
        sourceRef: remoteTarget.sourceRef,
        destinationRef: remoteTarget.destinationRef,
       },
       remoteName: remoteTarget.remote,
       status,
       sourceControl,
       git,
       onOperation: recovery.onOperation,
      });
      if (!recovery.isCurrent()) throw new BoundGitNetworkOperationError('stale-runtime');
      updateLastLog('done', `Fetched ${remoteTarget.label}`);
     },
    });
    if (recovery && !recovery.isCurrent()) throw new BoundGitNetworkOperationError('stale-runtime');

    if (operation === 'merge') {
     addOperationLog(`Merging ${target.label} into ${currentBranch}...`, 'running');
     const result = await git.merge(gitDirectory, { branch: integrationRef });

     if (result.conflict) {
      updateLastLog('error', 'Merge conflicts detected');
      openConflictDialog(result.conflictFiles ?? [], 'merge');
     } else {
      updateLastLog('done', `Merged ${target.label} into ${currentBranch}`);
      clearConflictState();
      addOperationLog('Refreshing repository status...', 'running');
      await refreshStatusAndBranches();
      await refreshLog();
      updateLastLog('done', 'Repository status updated');
     }
    } else {
     addOperationLog(`Rebasing ${currentBranch} onto ${target.label}...`, 'running');
     const result = await git.rebase(gitDirectory, { onto: integrationRef });

     if (result.conflict) {
      updateLastLog('error', 'Rebase conflicts detected');
      openConflictDialog(result.conflictFiles ?? [], 'rebase');
     } else {
      updateLastLog('done', `Rebased ${currentBranch} onto ${target.label}`);
      clearConflictState();
      addOperationLog('Refreshing repository status...', 'running');
      await refreshStatusAndBranches();
      await refreshLog();
      updateLastLog('done', 'Repository status updated');
     }
    }
   } catch (err) {
    if (isUncommittedChangesError(err)) {
     updateLastLog('error', 'Uncommitted changes detected');
     setStashDialogOperation(operation);
     setStashDialogBranch(integrationRef);
     setStashDialogBranchLabel(target.label);
     setStashDialogOpen(true);
    } else {
     const message = err instanceof BoundGitNetworkOperationError
      ? t('gitView.toast.syncActionFailed', { action: t('gitView.sync.fetch') })
      : err instanceof Error
       ? err.message
       : operation === 'merge'
        ? `Failed to merge ${target.label}`
        : `Failed to rebase onto ${target.label}`;
     updateLastLog('error', message);
    }
   } finally {
    recovery?.finish();
   }
  },
  [gitDirectory, git, sourceControl, status, operationRecovery, refreshStatusAndBranches, refreshLog, isUncommittedChangesError, openConflictDialog, clearConflictState, addOperationLog, updateLastLog, resetOperationLogs, t]
 );

 const handleMerge = React.useCallback(
  (target: BranchIntegrationTarget) => {
   void handleBranchIntegration('merge', target);
  },
  [handleBranchIntegration]
 );

 const handleRebase = React.useCallback(
  (target: BranchIntegrationTarget) => {
   void handleBranchIntegration('rebase', target);
  },
  [handleBranchIntegration]
 );

 const handleAbortConflict = React.useCallback(async () => {
  if (!gitDirectory) return;

  try {
   if (conflictOperation === 'merge') {
    await git.abortMerge(gitDirectory);
    toast.success(t('gitView.toast.mergeAborted'));
   } else {
    await git.abortRebase(gitDirectory);
    toast.success(t('gitView.toast.rebaseAborted'));
   }
   clearConflictState();
   await refreshStatusAndBranches();
   await refreshLog();
  } catch (err) {
   const message = err instanceof Error ? err.message : `Failed to abort ${conflictOperation}`;
   toast.error(message);
  }
 }, [gitDirectory, git, conflictOperation, refreshStatusAndBranches, refreshLog, clearConflictState, t]);

 const conflictCount = React.useMemo(
  () => (status?.files ?? []).filter(isConflictedStatusFile).length,
  [status?.files]
 );

 const handleContinueOperation = React.useCallback(async () => {
  if (!gitDirectory) return;

  try {
   const isMerge = !!status?.mergeInProgress?.head;
   const isRebase = !!(status?.rebaseInProgress?.headName || status?.rebaseInProgress?.onto);

   if (isMerge) {
    const result = await git.continueMerge(gitDirectory);
    if (result.conflict) {
     openConflictDialog(result.conflictFiles ?? [], 'merge');
     toast.error(t('gitView.toast.mergeConflictsDetected'));
    } else {
     clearConflictState();
     toast.success(t('gitView.toast.mergeCompleted'));
     await refreshStatusAndBranches();
     await refreshLog();
    }
   } else if (isRebase) {
    const result = await git.continueRebase(gitDirectory);
    if (result.conflict) {
     openConflictDialog(result.conflictFiles ?? [], 'rebase');
     toast.error(t('gitView.toast.rebaseConflictsDetected'));
    } else {
     clearConflictState();
     toast.success(t('gitView.toast.rebaseStepCompleted'));
     await refreshStatusAndBranches();
     await refreshLog();
    }
   }
  } catch (err) {
   const message = err instanceof Error ? err.message : t('gitView.toast.continueOperationFailed');
   toast.error(message);
  }
 }, [gitDirectory, git, status, refreshStatusAndBranches, refreshLog, openConflictDialog, clearConflictState, t]);

 const handleAbortOperation = React.useCallback(async () => {
  if (!gitDirectory) return;

  try {
   const isMerge = !!status?.mergeInProgress?.head;
   if (isMerge) {
    await git.abortMerge(gitDirectory);
    toast.success(t('gitView.toast.mergeAborted'));
   } else {
    await git.abortRebase(gitDirectory);
    toast.success(t('gitView.toast.rebaseAborted'));
   }
   clearConflictState();
   await refreshStatusAndBranches();
   await refreshLog();
  } catch (err) {
   const message = err instanceof Error ? err.message : t('gitView.toast.abortOperationFailed');
   toast.error(message);
  }
 }, [gitDirectory, git, status, refreshStatusAndBranches, refreshLog, clearConflictState, t]);

 const handleResolveWithAIFromBanner = React.useCallback(() => {
  if (!gitDirectory) return;

  // Determine operation type from status
  const isMerge = !!status?.mergeInProgress?.head;
  const operation = isMerge ? 'merge' : 'rebase';

  const filesWithConflicts = (status?.files ?? []).filter(isConflictedStatusFile).map((f) => f.path);

  // Update conflict state and open dialog
  if (filesWithConflicts.length > 0) {
   setConflictFiles(filesWithConflicts);
  }
  setConflictOperation(operation);
  setConflictDialogOpen(true);
 }, [gitDirectory, status]);

 const handleStashAndRetry = React.useCallback(
  async (restoreAfter: boolean) => {
   if (!gitDirectory) return;

   const currentBranch = status?.current;
   const operation = stashDialogOperation;
   const branch = stashDialogBranch;
   const branchLabel = stashDialogBranchLabel || branch;
   const hadStagedChanges = (status?.files ?? []).some(isStagedStatusFile);

   // Stash changes
   try {
    await git.stash(gitDirectory, {
     message: `Auto-stash before ${operation} with ${branchLabel}`,
     includeUntracked: true,
    });
    if (hadStagedChanges) {
     bumpIndexRevision(gitDirectory);
    }
   } catch (stashErr) {
    const msg = stashErr instanceof Error ? stashErr.message : 'Failed to stash changes';
    toast.error(msg);
    return;
   }

   let operationSucceeded = false;
   let hasConflict = false;

   try {
    // Perform the operation
    if (operation === 'merge') {
     const result = await git.merge(gitDirectory, { branch });
     if (result.conflict) {
      hasConflict = true;
      setConflictFiles(result.conflictFiles ?? []);
      setConflictOperation('merge');
      setConflictDialogOpen(true);
     } else {
      operationSucceeded = true;
      toast.success(t('gitView.toast.mergedIntoBranch', { branch: branchLabel, currentBranch: currentBranch || '' }));
     }
    } else {
     const result = await git.rebase(gitDirectory, { onto: branch });
     if (result.conflict) {
      hasConflict = true;
      setConflictFiles(result.conflictFiles ?? []);
      setConflictOperation('rebase');
      setConflictDialogOpen(true);
     } else {
      operationSucceeded = true;
      toast.success(t('gitView.toast.rebasedOntoBranch', { currentBranch: currentBranch || '', branch: branchLabel }));
     }
    }

    // Restore stashed changes if requested and operation succeeded
    if (restoreAfter && operationSucceeded) {
     try {
      await git.stashPop(gitDirectory);
      bumpIndexRevision(gitDirectory);
      toast.success(t('gitView.toast.stashedRestored'));
     } catch (popErr) {
      const popMessage = popErr instanceof Error ? popErr.message : t('gitView.toast.restoreStashFailed');
      toast.error(popMessage);
     }
    } else if (restoreAfter && hasConflict) {
     toast.info(t('gitView.toast.restoreStashManually'));
    }

    await refreshStatusAndBranches();
    await refreshLog();
   } catch (err) {
    // If the operation failed (not due to conflicts), try to restore stash
    if (restoreAfter) {
     try {
      await git.stashPop(gitDirectory);
      bumpIndexRevision(gitDirectory);
     } catch {
      // Ignore stash pop errors in this case
     }
    }
    throw err;
   }
  },
  [bumpIndexRevision, gitDirectory, git, status, stashDialogOperation, stashDialogBranch, stashDialogBranchLabel, refreshStatusAndBranches, refreshLog, t]
 );

 const handleCommitActionSuccess = React.useCallback(() => {
  if (gitDirectory) {
   fetchStatus(gitDirectory, git);
   fetchBranches(gitDirectory, git);
   fetchLog(gitDirectory, git, logMaxCountLocal);
  }
 }, [gitDirectory, fetchStatus, fetchBranches, fetchLog, logMaxCountLocal, git]);

 const handleCommitConflict = React.useCallback((result: CommitConflictResult) => {
  if (!result.conflict) return;

  if (result.operation === 'cherry-pick' || result.operation === 'revert') {
   // Cherry-pick and revert conflicts are not supported by the shared ConflictDialog
   // Show a toast with manual resolution instructions
   toast.error(t('gitView.history.actions.conflictToastTitle'), {
    description: t('gitView.history.actions.conflictToastDescription', {
     files: result.conflictFiles?.join(', ') ?? 'unknown files',
    }),
   });
   if (gitDirectory) {
    fetchStatus(gitDirectory, git);
    fetchBranches(gitDirectory, git);
    fetchLog(gitDirectory, git, logMaxCountLocal);
   }
   return;
  }

  openConflictDialog(result.conflictFiles ?? [], result.operation);
 }, [t, openConflictDialog, gitDirectory, fetchStatus, fetchBranches, fetchLog, logMaxCountLocal, git]);

 const handleToggleExpandAllWorking = React.useCallback(() => {
  if (expandedWorkingKeys.size > 0) {
   setExpandedWorkingKeys(new Set());
   return;
  }
  const allKeys = new Set<string>();
  for (const file of stagedChangeEntries) allKeys.add(`staged:${file.path}`);
  for (const file of unstagedChangeEntries) allKeys.add(`unstaged:${file.path}`);
  setExpandedWorkingKeys(allKeys);
 }, [expandedWorkingKeys.size, setExpandedWorkingKeys, stagedChangeEntries, unstagedChangeEntries]);

 const openWorkingWalkthrough = React.useCallback(() => {
  const directory = gitDirectory ?? currentDirectory ?? '';
  if (!directory) return;
  const target: WalkthroughTarget = {
   source: { kind: 'working-tree', scope: 'all' },
  };
  requestWalkthroughTarget(directory, target);
  openContextPanelTab(panelDirectory ?? directory, { mode: 'walkthrough', targetDirectory: null });
 }, [currentDirectory, gitDirectory, openContextPanelTab, panelDirectory, requestWalkthroughTarget]);

 const handleOpenWorkingFileInEditor = React.useCallback((filePath: string, diffData: DiffData | null, _staged: boolean) => {
  void openEditorAtWorking(filePath, diffData);
 }, [openEditorAtWorking]);

 if (draftSpace?.kind === 'preparing') {
  // Nothing of this computer shows while the draft's space is made.
  return (
   <div className="flex h-full items-center justify-center gap-2 p-4 text-center text-sm text-muted-foreground">
    <Spinner className="h-4 w-4" />
    <span>{t('spaces.draft.preparing')}</span>
   </div>
  );
 }

 if (!currentDirectory) {
  return (
   <div className="flex h-full items-center justify-center px-4 text-center">
    <p className="typography-ui-label text-muted-foreground">
     {t('gitView.empty.selectSessionOrDirectory')}
    </p>
   </div>
  );
 }

 if (shouldHideGitState) {
  return (
   <div className="flex h-full flex-col items-center justify-center px-4 text-center">
    {!postBootstrapRefreshFailed ? (
     <Spinner className="mb-3 size-6 text-muted-foreground" />
    ) : null}
    <p className="typography-ui-label font-semibold text-foreground">
     {postBootstrapRefreshFailed
      ? t('gitView.toast.refreshRepositoryFailed')
      : t('gitView.empty.worktreeSetupInProgress')}
    </p>
    {!postBootstrapRefreshFailed ? (
     <p className="typography-meta mt-1 text-muted-foreground">
      {t('gitView.empty.worktreeSetupDescription')}
     </p>
    ) : (
     <Button
      type="button"
      variant="outline"
      size="sm"
      className="mt-3"
      onClick={() => {
       if (!normalizedCurrentBootstrapDirectory) return;
       setPostBootstrapRefresh({
        directory: normalizedCurrentBootstrapDirectory,
        status: 'refreshing',
       });
      }}
     >
      {t('gitView.empty.retryDiscovery')}
     </Button>
    )}
   </div>
  );
 }

 if (isGitRepo === null || (isGitRepo === true && !status)) {
  return (
   <div className="flex h-full items-center justify-center">
    <div className="flex items-center gap-2 text-muted-foreground">
     <Spinner className="size-4" />
     <span className="typography-ui-label">{t('gitView.loading.checkingRepository')}</span>
    </div>
   </div>
  );
 }

 if (isGitRepo === false) {
  // Nested repository discovery states (discovering, failed, unsupported,
  // none found, or settling on the auto-selected repository).
  return (
   <NestedRepoResolutionStates
    root={currentDirectory}
    rootIsGitRepo={rootIsGitRepo}
    resolvedIsGitRepo={isGitRepo}
    nestedRepos={nestedRepos}
    onRetryDiscovery={() => {
     if (currentDirectory) {
      void ensureNestedRepos(currentDirectory, { force: true });
     }
    }}
    emptyStateFooter={
     repairActions.includes('open-without-worktree-features') ? (
      <p className="typography-meta mt-2 text-muted-foreground">
       {t('gitView.empty.worktreeFeaturesUnavailable')}
      </p>
     ) : undefined
    }
   />
  );
 }

 const effectiveDiffLayout: 'inline' | 'side-by-side' = diffLayoutPreference === 'side-by-side' ? 'side-by-side' : 'inline';
 const totalWorkingFileCount = changeEntries.length;
 const hasWorkingChanges = totalWorkingFileCount > 0;
 const showWorkingReviewAction = hasWorkingChanges && Boolean(currentSessionId) && !isMobile && !isVSCodeRuntime();
 const showWorkingWalkthroughAction = hasWorkingChanges && !isMobile && !isVSCodeRuntime();

 const workingScopeControl = (
  <ChangeScopeSelector
   scope="working"
   workingCount={totalWorkingFileCount}
   stagedCount={stagedCount}
   turnCount={lastTurnCount}
   branchCount={null}
   commitCount={null}
   prCount={null}
   showCommitOption={!isVSCodeRuntime()}
   showBranchOption={Boolean(branches?.all?.length)}
   hideStagedOption
   changeRequestTerm={prChangeRequestTerm}
   onScopeChange={handleScopeChange}
  />
 );

 const workingTrailingControls = (
  <DiffViewOptionsMenu
   diffWrapLines={diffWrapLines}
   onToggleWrapLines={() => setDiffWrapLines(!diffWrapLines)}
   diffHideWhitespace={diffHideWhitespace}
   onToggleHideWhitespace={() => setDiffHideWhitespace(!diffHideWhitespace)}
   currentLayoutForAllFiles={effectiveDiffLayout}
   onLayoutChange={handleHeaderLayoutChange}
   showExpandCollapseAll={hasWorkingChanges && !isWide}
   anyExpanded={expandedWorkingKeys.size > 0}
   onToggleExpandCollapseAll={handleToggleExpandAllWorking}
  />
 );

 const commitSlot = (
  <CommitSection
   stagedCount={stagedCount}
   commitMessage={commitMessage}
   onCommitMessageChange={setCommitMessage}
   generatedHighlights={generatedHighlights}
   onInsertHighlights={handleInsertHighlights}
   onGenerateMessage={handleGenerateCommitMessage}
   isGeneratingMessage={isGeneratingMessage}
   generationEnabled={commitSettings.generateCommitMessages}
   onCommit={() => handleCommit({ pushAfter: false })}
   onCommitAndPush={() => handleCommit({ pushAfter: true })}
   commitAction={commitAction}
   networkOperationBlocked={operationRecovery.blocked}
   hasPendingIndexMutation={hasPendingIndexMutation}
   gitmojiEnabled={settingsGitmojiEnabled}
   onOpenGitmojiPicker={() => setIsGitmojiPickerOpen(true)}
   collapsible
  />
 );

 return (
  <div ref={setRootRef} className={cn('flex h-full flex-col overflow-hidden bg-background')}>
   {activeScope === 'working' ? (
    <>
     <GitHeader
      directory={gitDirectory ?? ''}
      status={status}
      localBranches={localBranches}
      remoteBranches={remoteBranches}
      branchInfo={branches?.branches}
      syncAction={operationRecovery.entry?.executing ? syncAction : null}
      operationBlocked={operationRecovery.blocked}
      remotes={withRepositorySshHostNames(remotes, binding.read?.repository)}
      onFetch={(remote) => handleSyncAction('fetch', remote)}
      onPull={(remote) => handleSyncAction('pull', remote)}
      onSync={(remote) => handleSyncAction('sync', remote)}
      onPublish={() => void handleSyncAction('publish')}
      onChooseSyncTargets={() => void handleSyncAction('sync', undefined, true)}
      onRemoveRemote={handleRemoveRemote}
      removingRemoteName={removingRemoteName}
      onCheckoutBranch={handleCheckoutBranch}
      onCreateBranch={handleCreateBranch}
      onRenameBranch={handleRenameBranch}
      activeIdentityProfile={activeIdentityProfile}
      availableIdentities={availableIdentities}
      onSelectIdentity={handleApplyIdentity}
      isApplyingIdentity={isSettingIdentity}
      identityAttention={identityAttention}
      identityApplicability={identityApplicabilityOf}
      onConfigureRepository={runtime.isVSCode ? undefined : () => setRepositoryConfigurationOpen(true)}
      onIdentityMenuOpen={() => void refreshIdentityAccounts(sourceControl, profiles.map((profile) => profile.account))}
      isWorktreeMode={!!worktreeMetadata}
      onOpenStashes={openStashes}
      onOpenUpdateBranch={canShowBranchWorkflows ? () => setIsUpdateBranchDialogOpen(true) : undefined}
      onOpenReintegrateCommits={integrateCommitsProps || integrateConflicts.conflicts.length > 0 ? () => setIsIntegrateCommitsDialogOpen(true) : undefined}
      scopeControl={workingScopeControl}
      trailingControls={workingTrailingControls}
      onStartReview={showWorkingReviewAction ? () => setReviewDialogOpen(true) : undefined}
      reviewSubmitting={reviewFlowSubmitting}
      onOpenWalkthrough={showWorkingWalkthroughAction ? openWorkingWalkthrough : undefined}
      pullRequest={prChipStatus?.changeRequest ?? prChipStatus?.pr ?? null}
      pullRequestProvider={prChipStatus?.changeRequest?.provider ?? null}
      prChecks={prChipStatus?.ci?.summary ?? prChipStatus?.checks ?? null}
      pullRequestStack={prChipStatus?.stack ?? null}
      onOpenPullRequest={
       // The branch's own tab of the Tracker, in the panel this view is in.
       gitDirectory ? () => openContextPanelTab(panelDirectory ?? gitDirectory, { mode: 'pr' }) : undefined
      }
      repositoryOptions={repositoryOptions ?? undefined}
      selectedRepository={repositoryOptions ? gitDirectory : null}
      onSelectRepository={
       repositoryOptions && currentDirectory
        ? (repository) => selectNestedRepo(currentDirectory, repository)
        : undefined
      }
      repositoryRoot={repositoryOptions ? currentDirectory ?? undefined : undefined}
     />

     <GitOperationStatus className="mx-4 mt-3" entry={operationRecovery.entry} onRefresh={() => void operationRecovery.refresh()} onCancel={() => void operationRecovery.cancel()} />

     {/* In-progress operation banner */}
     {currentDirectory && (
      (status?.mergeInProgress?.head) ||
      (status?.rebaseInProgress?.headName || status?.rebaseInProgress?.onto)
     ) && (
       <InProgressOperationBanner
        mergeInProgress={status?.mergeInProgress}
        rebaseInProgress={status?.rebaseInProgress}
        onContinue={handleContinueOperation}
        onAbort={handleAbortOperation}
        onResolveWithAI={handleResolveWithAIFromBanner}
        conflictCount={conflictCount}
        isLoading={isLoading}
       />
      )}

     {hasWorkingChanges && gitDirectory ? (
      <UnifiedWorkingChangesBody
       directory={gitDirectory}
       visible={isActive}
       isWide={isWide}
       groups={changeGroups}
       diffStats={status?.diffStats}
       revertingPaths={revertingPaths}
       isRevertingAll={isRevertingAll}
       hasPendingIndexMutation={hasPendingIndexMutation}
       onRevertAll={handleRevertAll}
       onRevertDirectory={handleRevertDirectory}
       getLayoutForFile={getWorkingLayoutForFile}
       diffWrapLines={diffWrapLines}
       diffHideWhitespace={diffHideWhitespace}
       workingTreeRevision={workingTreeRevision + hintedWorkingRevision}
       fileRefreshNonce={fileRefreshNonce}
       focusRequest={focusRequest}
       expandedKeys={expandedWorkingKeys}
       onToggleExpandedKey={handleToggleWorkingEntryExpanded}
       selectedEntry={selectedWorkingEntry}
       onSelectEntry={setSelectedWorkingEntry}
       openingEditorFilePath={openingEditorFilePath}
       onOpenInEditor={handleOpenWorkingFileInEditor}
       commitSlot={commitSlot}
      />
     ) : (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 pb-4">
       <GitEmptyState key={opening.count} onOpenStashes={() => setIsStashesDialogOpen(true)} />
      </div>
     )}
    </>
   ) : (
    <UnifiedReviewScopeView
     visible={isActive}
     isWide={isWide}
     rootDirectory={currentDirectory}
     effectiveDirectory={gitDirectory ?? currentDirectory}
     repositoryOptions={repositoryOptions ?? undefined}
     selectedRepository={repositoryOptions ? gitDirectory : null}
     onSelectRepository={
      repositoryOptions && currentDirectory
       ? (repository) => selectNestedRepo(currentDirectory, repository)
       : undefined
     }
     activeDiffScope={activeScope}
     onScopeChange={handleScopeChange}
     totalWorkingFileCount={totalWorkingFileCount}
     onStartReview={currentSessionId ? () => setReviewDialogOpen(true) : undefined}
     reviewSubmitting={reviewFlowSubmitting}
     onCopyCommitHash={handleCopyCommitHash}
     onCommitConflict={handleCommitConflict}
     onCommitActionSuccess={handleCommitActionSuccess}
     branchDivider={historyBranchDivider}
     rootIsGitRepo={rootIsGitRepo}
     nestedRepos={nestedRepos}
    />
   )}

   {/* VS Code manages Git hosting itself; the webview projects remotes as a system binding without a settings surface. */}
   {!runtime.isVSCode ? <RepositoryConfigurationDialog
    open={isRepositoryConfigurationOpen}
    onOpenChange={setRepositoryConfigurationOpen}
    directory={isActive ? gitDirectory ?? '' : ''}
   /> : null}
   <ReviewFlowDialog
    open={reviewDialogOpen}
    onOpenChange={setReviewDialogOpen}
    projectDirectory={gitDirectory ?? currentDirectory ?? null}
    submitting={reviewFlowSubmitting}
    onConfirm={handleStartReviewFlow}
   />
   <Dialog
    open={isUpdateBranchDialogOpen}
    onOpenChange={(open) => {
     // Keep the dialog up while a merge/rebase is running so the
     // operation log stays visible until it completes or fails.
     if (!open && branchOperation !== null) {
      return;
     }
     setIsUpdateBranchDialogOpen(open);
    }}
   >
    <DialogContent className="max-w-2xl min-h-[26rem]">
     <DialogHeader>
      <DialogTitle>{t('gitView.branch.updateTitle')}</DialogTitle>
      <DialogDescription>
       {t('gitView.branch.updateDescriptionPrefix')}{' '}
       <span className="font-mono text-foreground">{status?.current ?? ''}</span>.
      </DialogDescription>
     </DialogHeader>
     {canShowBranchWorkflows ? (
      <BranchIntegrationSection
       mode="bare"
       currentBranch={status?.current}
       localBranches={localBranches}
       remoteBranches={branchIntegrationRemoteBranches}
       defaultTargetBranch={updateTargetBranch}
       onMerge={handleMerge}
       onRebase={handleRebase}
       disabled={isBusy || operationRecovery.blocked}
       isOperating={branchOperation !== null}
       operationLogs={operationLogs}
       onOperationComplete={handleOperationComplete}
      />
     ) : (
      <p className="typography-meta text-muted-foreground">{t('gitView.branch.actionsUnavailable')}</p>
     )}
    </DialogContent>
   </Dialog>

   {gitDirectory ? (
    <IntegrateCommitsDialog
     open={isIntegrateCommitsDialogOpen}
     onOpenChange={setIsIntegrateCommitsDialogOpen}
     directory={gitDirectory}
     promptDirectory={currentDirectory ?? undefined}
     source={integrateCommitsProps}
     conflicts={integrateConflicts.conflicts}
     onReloadConflicts={integrateConflicts.reload}
     localBranches={localBranches}
     defaultTargetBranch={defaultTargetBranch}
     refreshKey={integrateRefreshKey}
     onRefresh={() => {
      fetchStatus(gitDirectory, git);
      fetchBranches(gitDirectory, git);
      fetchLog(gitDirectory, git, logMaxCountLocal);
     }}
    />
   ) : null}


   <StashesDialog
    open={isStashesDialogOpen}
    onOpenChange={setIsStashesDialogOpen}
    directory={gitDirectory}
    hasUncommittedChanges={(status?.files?.length ?? 0) > 0}
    hasStagedChanges={stagedChangeEntries.length > 0}
    uncommittedFileCount={status?.files?.length ?? 0}
    onChanged={async (change) => {
     if (gitDirectory && change?.affectsIndex) {
      bumpIndexRevision(gitDirectory);
     }
     await refreshStatusAndBranches(false);
     await refreshLog();
    }}
   />

   <Dialog open={isGitmojiPickerOpen} onOpenChange={setIsGitmojiPickerOpen}>
    <DialogContent className="max-w-md p-0 overflow-hidden">
     <DialogHeader className="px-4 pt-4">
      <DialogTitle>{t('gitView.gitmoji.title')}</DialogTitle>
     </DialogHeader>
     {/* rankByQuery owns filtering/ordering; cmdk must not re-filter. */}
     <Command className="h-[420px]" shouldFilter={false}>
      <CommandInput
       placeholder={t('gitView.gitmoji.searchPlaceholder')}
       value={gitmojiSearch}
       onValueChange={setGitmojiSearch}
      />
      <CommandList>
       <CommandEmpty>{t('gitView.gitmoji.empty')}</CommandEmpty>
       <CommandGroup>
        {rankByQuery(gitmojiEmojis, gitmojiSearch, (entry) => [entry.code, entry.description, entry.emoji]).map((entry) => (
         <CommandItem
          key={entry.code}
          onSelect={() => handleSelectGitmoji(entry.emoji, entry.code)}
         >
          <span className="text-lg">{entry.emoji}</span>
          <span className="typography-ui-label text-foreground">{entry.code}</span>
          <span className="typography-meta text-muted-foreground">{entry.description}</span>
         </CommandItem>
        ))}
       </CommandGroup>
      </CommandList>
     </Command>
    </DialogContent>
   </Dialog>

   {publishChooser.context ? <PublishDialog context={publishChooser.context} onSelect={publishChooser.settle} /> : null}
   {publishChooser.confirmDialog}
   <ContributorDestinationDialog
    candidates={contributorDestination.candidates}
    onSelect={contributorDestination.settle}
   />

   {gitDirectory && (
    <ConflictDialog
     open={conflictDialogOpen}
     onOpenChange={setConflictDialogOpen}
     conflictFiles={conflictFiles}
     directory={gitDirectory}
     operation={conflictOperation}
     onAbort={handleAbortConflict}
     onClearState={clearConflictState}
    />
   )}

   <DirtyBranchSwitchDialog
    open={pendingDirtySwitchBranch !== null}
    onOpenChange={(open) => { if (!open) setPendingDirtySwitchBranch(null); }}
    targetBranch={pendingDirtySwitchBranch ?? ''}
    changedFileCount={status?.files?.length ?? 0}
    onCommitAndSwitch={async (message, pushAfter) => {
     const branch = pendingDirtySwitchBranch;
     if (!branch || !gitDirectory) return;
     const sourceBranch = status?.current ?? null;
     let extrasFailure: GitCommitExtrasFailure | null = null;
     try {
      await git.createGitCommit(gitDirectory, message, {
       addAll: true,
       changeId: commitSettings.commitMessageChangeId,
       notes: commitSettings.commitMessageNotes,
      });
     } catch (commitError) {
      extrasFailure = readCommitExtrasFailure(commitError);
      if (!extrasFailure) throw commitError;
     }
     bumpIndexRevision(gitDirectory);
     if (extrasFailure) toast.warning(t(commitExtrasFailureKey(extrasFailure)));
     let pushedRemoteName: string | null = null;
     if (pushAfter) {
      const knownRemoteNames = binding.read?.repository.remotes.map((entry) => entry.name)
       ?? remotes.map((entry) => entry.name);
      const target = sourceBranch
       ? dirtySwitchPushTarget(sourceBranch, status?.tracking, knownRemoteNames, binding.contexts[0]?.primaryRemote ?? knownRemoteNames[0] ?? null)
       : null;
      try {
       if (!target || !sourceBranch) throw new Error(t('mobile.changes.noRemote'));
       await runContributorAwarePush({
        directory: gitDirectory,
        branch: sourceBranch,
        remoteName: target.remoteName,
        sourceControl,
        git,
        choose: contributorDestination.choose,
        destinationRef: target.destinationRef,
       });
       pushedRemoteName = target.remoteName;
      } catch (error) {
       // The commit stands, so nothing is lost — but the switch is
       // cancelled: the user must see the failed push on the branch it
       // belongs to instead of discovering it later from elsewhere.
       console.error('Push after commit failed:', error);
       toast.error(problemMessage(error, t('gitView.dirtySwitch.pushFailed')));
       await refreshStatusAndBranches();
       await refreshLog();
       setPendingDirtySwitchBranch(null);
       return;
      }
     }
     // Without a push the commit stays local on the branch being left;
     // after the switch nothing on screen would say so, so the toast must.
     toast.success(pushedRemoteName
      ? t('gitView.toast.pushedToUpstream', { name: pushedRemoteName })
      : sourceBranch
       ? t('gitView.dirtySwitch.committedNotPushed', { branch: sourceBranch })
       : t('gitView.toast.commitCreated'));
     await refreshStatusAndBranches();
     await refreshLog();
     setPendingDirtySwitchBranch(null);
     await performCheckout(branch);
    }}
    onGenerateMessage={async () => {
     if (!gitDirectory || !commitSettings.generateCommitMessages) return '';
     const paths = (status?.files ?? []).map((file) => file.path).sort();
     const { message } = await generateSessionCommitMessage(gitDirectory, paths, {
      reasoning: commitSettings.commitMessageReasoning,
     });
     const subject = message.subject?.trim() ?? '';
     // Same gitmoji decoration as the commit panel's Generate button.
     if (subject && settingsGitmojiEnabled && gitmojiEmojis.length > 0) {
      const match = matchGitmojiFromSubject(subject, gitmojiEmojis);
      if (match && !subject.startsWith(match.code) && !subject.startsWith(match.emoji)) {
       return `${match.code} ${subject}`;
      }
     }
     return subject;
    }}
    onRevertAndSwitch={async () => {
     const branch = pendingDirtySwitchBranch;
     if (!branch || !gitDirectory) return;
     const paths = (status?.files ?? []).map((file) => file.path);
     await handleRevertPaths(paths, true, 'all');
     // The revert reports its own partial failures; the checkout happens
     // only once the tree is verifiably clean, so a half-reverted tree is
     // never switched over.
     const fresh = await git.getGitStatus(gitDirectory);
     if (!fresh.isClean && (fresh.files?.length ?? 0) > 0) {
      toast.error(t('gitView.dirtySwitch.revertIncomplete'));
      return;
     }
     setPendingDirtySwitchBranch(null);
     await performCheckout(branch);
    }}
   />

   <StashDialog
    open={stashDialogOpen}
    onOpenChange={setStashDialogOpen}
    operation={stashDialogOperation}
    targetBranch={stashDialogBranchLabel || stashDialogBranch}
    onConfirm={handleStashAndRetry}
   />

  </div>
 );
};

export const GitView = React.memo(GitViewBody);
