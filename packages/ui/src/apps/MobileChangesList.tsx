import { FileTypeIcon } from '@/components/icons/FileTypeIcon';
import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { dropdownTriggerVariants } from '@/components/ui/dropdown-trigger';
import { ScrollShadow } from '@/components/ui/ScrollShadow';
import { ChangesPanel } from '@/components/views/git/ChangesPanel';
import { BranchSelector } from '@/components/views/git/BranchSelector';
import { BranchComparisonSelector } from '@/components/views/git/BranchComparisonSelector';
import { CommitComparisonSelector } from '@/components/views/git/CommitComparisonSelector';
import type { WalkthroughTarget } from '@/lib/walkthrough/types';
import { CommitSection } from '@/components/views/git/CommitSection';
import { ConflictDialog } from '@/components/views/git/ConflictDialog';
import { DirtyBranchSwitchDialog } from '@/components/views/git/DirtyBranchSwitchDialog';
import { SyncActions } from '@/components/views/git/SyncActions';
import { RepositoryConfigurationDialog } from '@/components/sections/ohpichamber/SourceControlBindingSettings';
import { IdentityDropdown } from '@/components/views/git/GitHeader';
import { InProgressOperationBanner } from '@/components/views/git/InProgressOperationBanner';
import { hasUncommittedTrackedChanges } from '@/components/views/git/changeStatus';
import { useGitStore } from '@/stores/useGitStore';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { commitAndSwitchDirtyBranch } from '@/lib/source-control/dirty-branch-switch';
import { PullRequestComparisonSelector } from '@/components/views/git/PullRequestComparisonSelector';
import { type GitComparisonFile } from '@/hooks/useGitComparison';
import { changeRequestCopy } from '@/lib/source-control/changeRequestCopy';
import { useI18n } from '@/lib/i18n';
import { generateCommitMessage } from '@/lib/gitApi';
import { GitOperationStatus } from '@/components/views/git/GitOperationStatus';
import { ChangedPathLabel } from '@/components/views/git/ChangedPathLabel';
import type { MobileChangesRepository } from './useMobileChangesRepository';
import type { MobileChangesRouting } from './useMobileChangesRouting';
import type { MobileWorkingChanges } from './useMobileWorkingChanges';
import type { MobileTurnChanges } from './useMobileTurnChanges';
import type { MobileComparison } from './useMobileComparison';
import { MobileChangesState } from './MobileChangesState';

interface MobileChangesListProps {
 repo: MobileChangesRepository;
 routing: MobileChangesRouting;
 review: MobileComparison;
 turn: MobileTurnChanges;
 working: MobileWorkingChanges;
 visible: boolean;
 modeLabel: string;
 sourceLabel?: string | null;
 closeControl: React.ReactNode;
 networkDialogs: React.ReactNode;
 repositoryPicker: React.ReactNode;
 repositoryList: React.ReactNode;
 walkthroughTarget: WalkthroughTarget | null;
 onNavigatedToChat?: () => void;
}

export function MobileChangesList({
 repo, routing, review, turn, working, visible, modeLabel, sourceLabel, closeControl,
 networkDialogs, repositoryPicker, repositoryList, walkthroughTarget, onNavigatedToChat,
}: MobileChangesListProps) {
 const { git } = useRuntimeAPIs();
 const { t } = useI18n();
 const {
  currentDirectory, currentBranch, status, branches, isLoadingStatus, choosesPushDestination, isRepositoryConfigurationOpen,
  setRepositoryConfigurationOpen, activeIdentityProfile, availableIdentities, handleApplyIdentity, isApplyingIdentity,
  refreshAccounts, identityAttention, applicability,
 } = repo;
 const { ownerKey, navigation, mode, modeMenuOpen, setModeMenuOpen, changeMode, setRoute } = routing;
 const {
  showBranchOption, commentJump, setBaseOverride, branchComparison, commitComparison, selectedCommitHash,
  chooseCommit, prComparison, selectedPr, comparison, comparisonFiles,
 } = review;
 const { turnFiles, turnDiffState, turnDiffError, turnDiffSettled, retryTurnDiff, adaptedTurnDiff } = turn;
 const {
  commitMessage, setCommitMessage, generatedHighlights, isGeneratingMessage, setVisibleChangePaths, remotes,
  refreshStatusAndBranches, conflicts, changeEntries, stagedChangeEntries, changeGroups, hasPendingIndexMutation,
  revertingPaths, isRevertingAll, handleRevertAll, handleRevertAndSwitch, syncAction, commitAction, publishChooser,
  operationRecovery, handleSyncAction, handleCommit, handleInsertHighlights, localBranches, remoteBranches,
  performCheckout, handleCheckoutBranch, handleCreateBranch, handleGenerateCommitMessage, pendingDirtySwitchBranch,
  setPendingDirtySwitchBranch,
 } = working;

 const renderComparison = () => {
  if (mode === 'pr' && !selectedPr) return <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
   <MobileChangesState loading={prComparison.loading} message={prComparison.error ?? (prComparison.loading
    ? t(changeRequestCopy('session.githubPrPicker.loading.pullRequests', prComparison.provider))
    : t(changeRequestCopy('pullRequestComparison.select', prComparison.provider)))} />
   {!prComparison.loading && <PullRequestComparisonSelector mobile comparison={prComparison} />}
  </div>;
  if (mode === 'branch' && !branchComparison.base) {
   return <MobileChangesState
    loading={!branchComparison.resolved}
    message={branchComparison.resolved ? t('gitView.pr.toast.baseBranchRequired') : t('diffView.branch.resolvingBase')}
   />;
  }
  if (mode === 'commit' && !selectedCommitHash) {
   return <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
    {commitComparison.loading && <Icon name="loader-4" className="size-5 animate-spin text-muted-foreground" />}
    <p className="typography-ui-label text-muted-foreground">{commitComparison.loading ? t('diffView.state.loadingChanges') : commitComparison.error ?? t('commitComparison.noCommits')}</p>
    {commitComparison.error && <Button variant="outline" size="lg" onClick={() => void commitComparison.refresh()}>{t('diffView.actions.retry')}</Button>}
   </div>;
  }
  if (comparison.error) {
   return <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
    <p className="typography-ui-label font-semibold">{t('diffView.state.failedToLoadDiff')}</p>
    <p className="typography-meta text-muted-foreground">{comparison.error}</p>
    <Button variant="outline" size="lg" onClick={() => void comparison.refresh()}>{t('diffView.actions.retry')}</Button>
   </div>;
  }
  if (!comparisonFiles) return <MobileChangesState loading message={t('diffView.state.loadingChanges')} />;
  if (comparisonFiles.length === 0) {
   return <MobileChangesState icon={mode === 'branch'} message={mode === 'pr' ? t('walkthrough.blocked.emptyDiff.description') : mode === 'commit'
    ? t('commitComparison.emptyDiff')
    : t('diffView.branch.empty', { base: sourceLabel ?? '' })} />;
  }
  return <MobileComparisonFileList files={comparisonFiles} onSelect={(path) => {
   if (comparison.key) setRoute({ type: 'comparison', path, sourceKey: comparison.key });
  }} />;
 };

 return (
  <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
   {networkDialogs}
   <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 px-3 py-2">
    {closeControl}
    {repositoryPicker}
    <DropdownMenu open={modeMenuOpen} onOpenChange={setModeMenuOpen}>
     <DropdownMenuTrigger asChild>
      <Button variant="outline" className={dropdownTriggerVariants({ size: 'default' })} data-mobile-comparison-trigger aria-label={t('diffView.scope.selectorAria')}>
       <span>{modeLabel}</span>
       <Icon name="arrow-down-s" className="size-4" />
      </Button>
     </DropdownMenuTrigger>
     <DropdownMenuContent align="start">
      <DropdownMenuRadioGroup value={mode === 'turn' && navigation.turnId ? 'historical-turn' : mode} onValueChange={(value) => {
       if (value === 'working' || value === 'turn' || value === 'branch' || value === 'commit' || value === 'pr') changeMode(value);
      }}>
       <DropdownMenuRadioItem value="working" className="min-h-8 items-center">{t('mobile.nav.changes')}</DropdownMenuRadioItem>
       {mode === 'turn' && navigation.turnId && (
        <DropdownMenuRadioItem value="historical-turn" className="min-h-8 items-center">{t('chat.changedFiles.title')}</DropdownMenuRadioItem>
       )}
       <DropdownMenuRadioItem value="turn" className="min-h-8 items-center">{t('diffView.scope.lastTurn')}</DropdownMenuRadioItem>
       {showBranchOption && <DropdownMenuRadioItem value="branch" className="min-h-8 items-center">{t('diffView.scope.branch')}</DropdownMenuRadioItem>}
       <DropdownMenuRadioItem value="commit" className="min-h-8 items-center">{t('commitComparison.mode')}</DropdownMenuRadioItem>
       <DropdownMenuRadioItem value="pr" className="min-h-8 items-center">{t(changeRequestCopy('session.githubIntegration.tabs.pullRequests', prComparison.provider))}</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
     </DropdownMenuContent>
    </DropdownMenu>
    {visible && mode === 'branch' && (
     <BranchComparisonSelector mobile key={JSON.stringify([ownerKey, currentBranch])}
      branches={branches?.all ?? []} currentBranch={currentBranch} base={branchComparison.base}
      onSelect={(base) => { commentJump.leave(); if (currentBranch) setBaseOverride(currentDirectory, currentBranch, base); }} />
    )}
    {visible && mode === 'commit' && (
     <CommitComparisonSelector mobile key={JSON.stringify([ownerKey, currentBranch])}
      commits={commitComparison.commits} selectedHash={selectedCommitHash}
      loading={commitComparison.loading} error={commitComparison.error}
      onSelect={(commit) => { commentJump.done(); chooseCommit(commit); }} onRefresh={() => void commitComparison.refresh()} />
    )}
    {visible && mode === 'pr' && <>
     <PullRequestComparisonSelector mobile key={JSON.stringify([ownerKey, currentBranch])} comparison={prComparison} />
     {selectedPr && <Button variant="ghost" size="icon" disabled={comparison.loading} aria-label={t('session.githubIssuePicker.actions.refresh')}
      onClick={() => void comparison.refresh()}><Icon name="refresh" className="size-4" /></Button>}
    </>}
   </header>
   {repositoryList}
   {mode === 'working' && (
    <div className="flex shrink-0 items-center gap-2 px-3 py-2">
     <div className="min-w-0 flex-1">
      <BranchSelector
       currentBranch={status?.current}
       localBranches={localBranches}
       remoteBranches={remoteBranches}
       currentBranchAhead={status?.ahead}
       onCheckout={(branch) => void handleCheckoutBranch(branch)}
       onCreate={handleCreateBranch}
       disabled={isLoadingStatus}
       directory={currentDirectory}
       switchBlockedNotice={(status?.files?.length ?? 0) > 0 ? t('gitView.branch.switchBlockedNotice') : null}
      />
     </div>
     {/* The identity names the whole configuration this repository acts as,
              and is the way into what it does not carry. */}
     <IdentityDropdown
      activeProfile={activeIdentityProfile}
      identities={availableIdentities}
      attention={identityAttention}
      // On a phone the branch, the identity and the sync action cannot all
      // carry text: a name truncated to "system i…" tells nobody anything,
      // so below the small breakpoint the identity keeps its icon and the
      // branch keeps its name. The menu names it in full either way.
      triggerClassName="max-w-[10rem] shrink [&_.git-identity-label]:hidden sm:[&_.git-identity-label]:inline"
      onOpen={refreshAccounts}
      onSelect={(profile) => void handleApplyIdentity(profile)}
      isApplying={isApplyingIdentity}
      onConfigure={() => setRepositoryConfigurationOpen(true)}
      applicability={applicability}
     />
     <SyncActions
      syncAction={operationRecovery.entry?.executing ? syncAction : null}
      remotes={remotes}
      onFetch={(remote) => void handleSyncAction('fetch', remote)}
      onPull={(remote) => void handleSyncAction('pull', remote)}
      onSync={(remote) => void handleSyncAction('sync', remote)}
      onPublish={() => void handleSyncAction('publish')}
      onChooseSyncTargets={() => void handleSyncAction('sync', undefined, true)}
      currentBranch={status?.current}
      hasTracking={Boolean(status?.tracking)}
      disabled={isLoadingStatus || operationRecovery.blocked}
      aheadCount={status?.ahead ?? 0}
      behindCount={status?.behind ?? 0}
      trackingRemoteName={status?.tracking?.split('/')[0]}
      trackingBranch={status?.tracking}
      hasUncommittedChanges={hasUncommittedTrackedChanges(changeEntries)}
      choosesPushDestination={choosesPushDestination}
     />
     {walkthroughTarget && (
      <Button
       variant="ghost"
       size="icon"
       className="ms-auto shrink-0"
       onClick={() => setRoute({ type: 'walkthrough' })}
       aria-label={t('walkthrough.action.open')}
       title={t('walkthrough.action.open')}
       style={{ touchAction: 'manipulation' }}
      >
       <Icon name="route" className="size-5" />
      </Button>
     )}
    </div>
   )}
   <RepositoryConfigurationDialog
    open={isRepositoryConfigurationOpen}
    onOpenChange={setRepositoryConfigurationOpen}
    directory={currentDirectory}
   />
   <GitOperationStatus className="mx-3 mt-3" entry={operationRecovery.entry}
    onRefresh={() => void operationRecovery.refresh(async () => {
     await useGitStore.getState().fetchStatus(currentDirectory, git, { force: true });
    })}
    onCancel={() => void operationRecovery.cancel()} />
   {mode === 'working' && (
    <InProgressOperationBanner
     mergeInProgress={status?.mergeInProgress}
     rebaseInProgress={status?.rebaseInProgress}
     {...conflicts.banner}
     isLoading={syncAction !== null || commitAction !== null}
    />
   )}
   {mode === 'turn' ? (
    <div className="min-h-0 flex-1">
     {turnDiffError ? (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
       <p className="typography-ui-label font-semibold">{t('diffView.state.turnDiffFailed')}</p>
       <p className="typography-meta text-muted-foreground">{turnDiffError}</p>
       <Button variant="outline" size="lg" onClick={retryTurnDiff}>{t('diffView.actions.retry')}</Button>
      </div>
     ) : turnDiffState === 'unsupported' ? (
      <MobileChangesState icon message={t('diffView.state.turnDiffUnsupported')} />
     ) : !turnDiffSettled ? (
      <MobileChangesState loading message={t('diffView.state.loadingChanges')} />
     ) : turnFiles.length === 0 ? (
      <MobileChangesState message={t('diffView.state.noLastTurnChanges')} />
     ) : (
      <div className="flex h-full flex-col">
       {adaptedTurnDiff.hasIncompleteRows ? (
        <div role="status" className="mx-3 mt-2 rounded-md border border-border/60 bg-muted/30 px-3 py-2 typography-micro text-muted-foreground">
         {t('diffView.state.turnDiffIncomplete')}
        </div>
       ) : null}
       <div className="min-h-0 flex-1">
        <MobileComparisonFileList files={turnFiles} onSelect={(path) => setRoute({ type: 'turn', path })} />
       </div>
      </div>
     )}
    </div>
   ) : mode !== 'working' ? (
    <div className="min-h-0 flex-1">{renderComparison()}</div>
   ) : changeEntries.length > 0 ? (
    <div className="flex min-h-0 flex-1 flex-col">
     {/* File list scrolls inside ChangesPanel; the commit footer stays pinned. */}
     <div className="min-h-0 flex-1 overflow-hidden px-4 pt-4">
      <ChangesPanel
       groups={changeGroups}
       diffStats={status?.diffStats}
       revertingPaths={revertingPaths}
       onRevertAll={handleRevertAll}
       isRevertingAll={isRevertingAll}
       headerBackgroundClassName="bg-transparent"
       onVisiblePathsChange={setVisibleChangePaths}
      />
     </div>
     <div className="shrink-0 border-t border-border/70 px-4 pb-4 pt-3">
      <CommitSection
       stagedCount={stagedChangeEntries.length}
       commitMessage={commitMessage}
       onCommitMessageChange={setCommitMessage}
       generatedHighlights={generatedHighlights}
       onInsertHighlights={handleInsertHighlights}
       onGenerateMessage={handleGenerateCommitMessage}
       isGeneratingMessage={isGeneratingMessage}
       onCommit={() => void handleCommit({ pushAfter: false })}
       onCommitAndPush={() => void handleCommit({ pushAfter: true })}
       commitAction={commitAction}
       networkOperationBlocked={operationRecovery.blocked}
       hasPendingIndexMutation={hasPendingIndexMutation}
       gitmojiEnabled={false}
       onOpenGitmojiPicker={() => { }}
      />
     </div>
    </div>
   ) : (
    <div className="min-h-0 flex-1">
     <MobileChangesState icon message={t('gitView.empty.cleanTitle')} description={t('mobile.changes.cleanDescription')} />
    </div>
   )}
   {currentDirectory && (
    <ConflictDialog directory={currentDirectory} {...conflicts.dialog} onNavigatedToChat={onNavigatedToChat} />
   )}
   <DirtyBranchSwitchDialog
    open={pendingDirtySwitchBranch !== null}
    onOpenChange={(open) => { if (!open) setPendingDirtySwitchBranch(null); }}
    targetBranch={pendingDirtySwitchBranch ?? ''}
    changedFileCount={status?.files?.length ?? 0}
    onCommitAndSwitch={(message, pushAfter) => commitAndSwitchDirtyBranch({
     branch: pendingDirtySwitchBranch,
     directory: currentDirectory,
     sourceBranch: status?.current ?? null,
     createCommit: async (directory, message, options) => { await git.createGitCommit(directory, message, options); },
     preparePush: async () => {
      const executePush = await publishChooser.prepare('push');
      return async () => { await executePush(); };
     },
     refresh: () => refreshStatusAndBranches(),
     close: () => setPendingDirtySwitchBranch(null),
     checkout: performCheckout,
     toast,
     t,
    }, message, pushAfter)}
    onGenerateMessage={async () => {
     if (!currentDirectory) return '';
     const paths = (status?.files ?? []).map((file) => file.path).sort();
     const { message } = await generateCommitMessage(currentDirectory, paths);
     return message.subject?.trim() ?? '';
    }}
    onRevertAndSwitch={() => handleRevertAndSwitch(
     pendingDirtySwitchBranch, () => setPendingDirtySwitchBranch(null), performCheckout,
    )}
   />
  </div>
 );
}

const MobileComparisonFileList: React.FC<{ files: GitComparisonFile[]; onSelect: (path: string) => void }> = ({ files, onSelect }) => {
 const { t } = useI18n();
 return (
  <ScrollShadow className="h-full overflow-y-auto overflow-x-hidden px-3 py-2">
   <ul aria-label={t('gitView.changes.changedFilesAria')} className="flex flex-col gap-1">
    {files.map((file) => {
     const statusLabel = file.status === 'A' ? t('diffView.change.new')
      : file.status === 'D' ? t('diffView.change.deleted')
       : file.status === 'R' ? t('diffView.change.renamed')
        : file.status === 'C' ? t('diffView.change.copied') : t('diffView.change.modified');
     const statusColor = file.status === 'A' ? 'var(--status-success)' : file.status === 'D' ? 'var(--status-error)'
      : file.status === 'R' || file.status === 'C' ? 'var(--status-info)' : 'var(--status-warning)';
     return <li key={file.path}>
      <Button variant="ghost" size="lg" className="w-full justify-start gap-2.5 text-left normal-case" onClick={() => onSelect(file.path)}>
       <span className="w-4 shrink-0 text-center typography-meta font-semibold uppercase" style={{ color: statusColor }} aria-label={statusLabel}>{file.status}</span>
       <FileTypeIcon filePath={file.path} className="size-4 shrink-0" />
       <ChangedPathLabel path={file.path} from={file.previousPath} className="flex-1 typography-ui-label" />
       {(file.insertions > 0 || file.deletions > 0) && <span className="shrink-0 typography-meta text-muted-foreground">+{file.insertions} -{file.deletions}</span>}
       <Icon name="arrow-right-s" className="size-4 shrink-0 text-muted-foreground" />
      </Button>
     </li>;
    })}
   </ul>
  </ScrollShadow>
 );
};
