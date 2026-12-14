import { failedNestedDiscovery, useChangesRepositories } from '@/stores/gitStoreNestedRepos';
import React from 'react';
import { useFireworksCelebration } from '@/contexts/FireworksContext';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useGitStore } from '@/stores/useGitStore';
import { RepositoryChanges } from './git/NestedRepoPicker';
import { NestedRepoResolutionStates } from './git/NestedRepoResolutionStates';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import type { PendingDiffScope } from '@/stores/useUIStore';
import { ReviewFlowDialog } from '@/components/session/ReviewFlowDialog';
import { ChangeScopeSelector } from './ChangeScopeSelector';
import { DiffViewOptionsMenu } from './diffView/DiffViewOptionsMenu';
import { UnifiedWorkingChangesBody } from './git/UnifiedWorkingChangesBody';
import { UnifiedReviewScopeView } from './git/UnifiedReviewScopeView';
import { GitHeader } from './git/GitHeader';
import { StashesDialog } from './git/StashesDialog';
import { CommitSection } from './git/CommitSection';
import { GitEmptyState } from './git/GitEmptyState';
import { ConflictDialog } from './git/ConflictDialog';
import { DirtyBranchSwitchDialog } from './git/DirtyBranchSwitchDialog';
import { InProgressOperationBanner } from './git/InProgressOperationBanner';
import { useI18n } from '@/lib/i18n';
import { useGitCommitAndSync } from './git/useGitCommitAndSync';
import { GitOperationStatus } from './git/GitOperationStatus';
import { PublishDialog } from './git/PublishDialog';
import { ContributorDestinationDialog } from './git/ContributorDestinationDialog';
import { RepositoryConfigurationDialog } from '@/components/sections/ohpichamber/SourceControlBindingSettings';
import { withRepositorySshHostNames } from '@/lib/source-control/identity';
import { useGitViewRepository } from './git/useGitViewRepository';
import { useGitViewIdentity } from './git/useGitViewIdentity';
import { useGitViewDiff } from './git/useGitViewDiff';
import { useGitViewBranches } from './git/useGitViewBranches';
import { useGitCommitDraft } from './git/useGitCommitDraft';
import { useGitBranchActions } from './git/useGitBranchActions';
import { useGitBranchIntegration } from './git/useGitBranchIntegration';
import { GitBranchDialogs } from './git/GitBranchDialogs';
import { GitmojiPickerDialog } from './git/GitmojiPickerDialog';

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

 const view = useGitViewRepository(isActive);
 const {
  currentSessionId, currentDirectory, panelDirectory, gitDirectory, rootIsGitRepo,
  nestedRepos, isGitRepo, status, branches, isLoading, ensureNestedRepos, selectNestedRepo, repairActions,
  shouldHideGitState, postBootstrapRefreshFailed, retryBootstrapRefresh, worktreeMetadata, binding, repository,
  conflicts, bumpIndexRevision, refreshLog, refreshHistory, hintedWorkingRevision, fileRefreshNonce,
 } = view;
 const { git } = useRuntimeAPIs();
 const repositoryOptions = useChangesRepositories(currentDirectory, view.repositoryOptions);
 const { remotes, refreshStatusAndBranches } = repository;
 const {
  prChangeRequestTerm, prChipStatus, identityAttention, identityApplicabilityOf, handleApplyIdentity,
  activeIdentityProfile, availableIdentities, isSettingIdentity, isRepositoryConfigurationOpen,
  setRepositoryConfigurationOpen, refreshAccounts,
 } = useGitViewIdentity(view, isActive);
 const {
  panel, changes, isMobile, lastTurnCount, openContextPanelTab, getWorkingLayoutForFile,
  diffWrapLines, setDiffWrapLines, diffHideWhitespace, setDiffHideWhitespace, effectiveDiffLayout,
  workingTreeRevision, handleHeaderLayoutChange, openingEditorFilePath, handleOpenWorkingFileInEditor,
  reviewDialogOpen, setReviewDialogOpen, reviewFlowSubmitting, handleStartReviewFlow, openWorkingWalkthrough,
  handleToggleExpandAllWorking,
 } = useGitViewDiff({ view, isActive, diffScope, onDiffScopeChange, targetFilePath });
 const {
  activeScope, handleScopeChange, setRootRef, isWide, expandedWorkingKeys, handleToggleWorkingEntryExpanded,
  selectedWorkingEntry, setSelectedWorkingEntry, focusRequest,
 } = panel;
 const {
  changeEntries, stagedChangeEntries, changeGroups, hasPendingIndexMutation, isIndexBusy,
  revertingPaths, isRevertingAll, handleRevertAll, handleRevertAndSwitch, handleRevertDirectory,
 } = changes;
 const branchView = useGitViewBranches(view, isActive);
 const {
  localBranches, remoteBranches, canShowBranchWorkflows, integrateCommitsProps, integrateConflicts,
  historyBranchDivider, handleCommitConflict, handleCopyCommitHash, setIsUpdateBranchDialogOpen,
  setIsIntegrateCommitsDialogOpen, setIntegrateRefreshKey,
 } = branchView;

 const [isStashesDialogOpen, setIsStashesDialogOpen] = React.useState(false);
 const openStashes = React.useCallback(() => setIsStashesDialogOpen(true), []);
 const { triggerFireworks } = useFireworksCelebration();

 const draft = useGitCommitDraft(gitDirectory, stagedChangeEntries);
 const {
  commitMessage, setCommitMessage, generatedHighlights, setGeneratedHighlights, isGeneratingMessage, commitSettings,
  handleGenerateCommitMessage, settingsGitmojiEnabled, setIsGitmojiPickerOpen,
 } = draft;
 const {
  syncAction, commitAction, contributorDestination, publishChooser, operationRecovery,
  handleSyncAction, handleCommit, handleInsertHighlights,
 } = useGitCommitAndSync({
  repository, status, stagedChangeEntries, isIndexBusy,
  commitMessage, setCommitMessage, setGeneratedHighlights, openConflictDialog: conflicts.openConflictDialog,
  desktop: {
   changeId: commitSettings.commitMessageChangeId,
   notes: commitSettings.commitMessageNotes,
   onPublished: triggerFireworks,
   onCommitRefresh: () => setIntegrateRefreshKey((value) => value + 1),
  },
 });

 const {
  dirtySwitch, handleCheckoutBranch, handleCreateBranch, handleRenameBranch, handleRemoveRemote, removingRemoteName,
 } = useGitBranchActions({ view, draft, contributorDestination, handleRevertAndSwitch });
 const stagedCount = stagedChangeEntries.length;
 const isBusy = isLoading || syncAction !== null || commitAction !== null;
 const integration = useGitBranchIntegration({ view, operationRecovery, stagedCount });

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
     <Icon name="loader-4" className="animate-spin mb-3 size-6 text-muted-foreground" />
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
      onClick={retryBootstrapRefresh}
     >
      {t('gitView.empty.retryDiscovery')}
     </Button>
    )}
   </div>
  );
 }

 const selectRepository = (directory: string, file?: { path: string; staged: boolean }) => {
  if (directory !== gitDirectory) {
   panel.setExpandedWorkingKeys(new Set());
   setSelectedWorkingEntry(null);
   selectNestedRepo(currentDirectory, directory);
  }
  if (file) {
   const groupId = file.staged ? 'staged' : 'unstaged';
   setSelectedWorkingEntry({ groupId, path: file.path });
   handleToggleWorkingEntryExpanded(`${groupId}:${file.path}`, true);
  }
 };
 const repositories = (
  <RepositoryChanges
   root={currentDirectory}
   repositories={repositoryOptions}
   selected={isGitRepo ? gitDirectory : null}
   visible={isActive}
   failed={failedNestedDiscovery(nestedRepos)}
   onRetry={() => void ensureNestedRepos(currentDirectory, { force: true })}
   onSelect={selectRepository}
  />
 );

 if (isGitRepo === null || (isGitRepo === true && !status)) {
  return (
   <div className="flex h-full items-center justify-center">
    <div className="flex items-center gap-2 text-muted-foreground">
     <Icon name="loader-4" className="animate-spin size-4" />
     <span className="typography-ui-label">{t('gitView.loading.checkingRepository')}</span>
    </div>
   </div>
  );
 }

 if (isGitRepo === false && repositoryOptions?.length) return repositories;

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

 const totalWorkingFileCount = changeEntries.length;
 const hasWorkingChanges = totalWorkingFileCount > 0;
 const showWorkingReviewAction = hasWorkingChanges && Boolean(currentSessionId) && !isMobile;
 const showWorkingWalkthroughAction = hasWorkingChanges && !isMobile;

 const workingScopeControl = (
  <ChangeScopeSelector
   scope="working"
   workingCount={totalWorkingFileCount}
   stagedCount={stagedCount}
   turnCount={lastTurnCount}
   branchCount={null}
   commitCount={null}
   prCount={null}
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
  <div ref={setRootRef} className="flex h-full flex-col overflow-hidden bg-background">
   {activeScope === 'working' ? (
    <>
     <GitHeader
      directory={gitDirectory ?? ''}
      status={status}
      localBranches={localBranches}
      remoteBranches={remoteBranches}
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
      onConfigureRepository={() => setRepositoryConfigurationOpen(true)}
      onIdentityMenuOpen={refreshAccounts}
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
       gitDirectory ? () => openContextPanelTab(panelDirectory ?? gitDirectory, { mode: 'pr' }) : undefined
      }
      repositoryOptions={repositoryOptions ?? undefined}
      selectedRepository={repositoryOptions ? gitDirectory : null}
      onSelectRepository={
       repositoryOptions && currentDirectory
        ? selectRepository
        : undefined
      }
      repositoryRoot={repositoryOptions ? currentDirectory ?? undefined : undefined}
     />

     {repositories}
     <GitOperationStatus className="mx-4 mt-3" entry={operationRecovery.entry}
      onRefresh={() => void operationRecovery.refresh(async () => {
       if (gitDirectory) await useGitStore.getState().fetchStatus(gitDirectory, git, { force: true });
      })}
      onCancel={() => void operationRecovery.cancel()} />

     {currentDirectory && (
      (status?.mergeInProgress?.head) ||
      (status?.rebaseInProgress?.headName || status?.rebaseInProgress?.onto)
     ) && (
       <InProgressOperationBanner
        mergeInProgress={status?.mergeInProgress}
        rebaseInProgress={status?.rebaseInProgress}
        {...conflicts.banner}
        isLoading={isLoading}
       />
      )}

     {hasWorkingChanges && gitDirectory ? (
      <UnifiedWorkingChangesBody
       key={gitDirectory}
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
       ? selectRepository
       : undefined
     }
     activeDiffScope={activeScope}
     onScopeChange={handleScopeChange}
     totalWorkingFileCount={totalWorkingFileCount}
     onStartReview={currentSessionId ? () => setReviewDialogOpen(true) : undefined}
     reviewSubmitting={reviewFlowSubmitting}
     onCopyCommitHash={handleCopyCommitHash}
     onCommitConflict={handleCommitConflict}
     onCommitActionSuccess={refreshHistory}
     branchDivider={historyBranchDivider}
     rootIsGitRepo={rootIsGitRepo}
     nestedRepos={nestedRepos}
    />
   )}

   <RepositoryConfigurationDialog
    open={isRepositoryConfigurationOpen}
    onOpenChange={setRepositoryConfigurationOpen}
    directory={isActive ? gitDirectory ?? '' : ''}
   />
   <ReviewFlowDialog
    open={reviewDialogOpen}
    onOpenChange={setReviewDialogOpen}
    projectDirectory={gitDirectory ?? currentDirectory ?? null}
    submitting={reviewFlowSubmitting}
    onConfirm={handleStartReviewFlow}
   />
   <GitBranchDialogs
    view={view}
    branches={branchView}
    integration={integration}
    disabled={isBusy || operationRecovery.blocked}
   />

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

   <GitmojiPickerDialog draft={draft} />

   {publishChooser.context ? <PublishDialog context={publishChooser.context} onSelect={publishChooser.settle} /> : null}
   {publishChooser.confirmDialog}
   <ContributorDestinationDialog
    candidates={contributorDestination.candidates}
    onSelect={contributorDestination.settle}
   />

   {gitDirectory && (
    <ConflictDialog directory={gitDirectory} {...conflicts.dialog} />
   )}

   <DirtyBranchSwitchDialog {...dirtySwitch} />
  </div>
 );
};

export const GitView = React.memo(GitViewBody);
