import { LIST_ROUTE, type MobileChangesInitialDiff } from '@/hooks/useMobileChangesNavigation';
import { type MobileChangesCommitRequest } from './mobileChangesCommitRequest';
import { failedNestedDiscovery, useChangesRepositories } from '@/stores/gitStoreNestedRepos';
import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { branchRefLabel } from '@/components/views/git/baseBranch';
import type { WalkthroughTarget } from '@/lib/walkthrough/types';
import { MobileWalkthroughScreen } from './MobileWalkthroughScreen';
import { ContributorDestinationDialog } from '@/components/views/git/ContributorDestinationDialog';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useNestedGitDirectory } from '@/hooks/useNestedGitDirectory';
import { usePullRequestSelectionStore } from '@/stores/usePullRequestSelectionStore';
import { changeRequestCopy } from '@/lib/source-control/changeRequestCopy';
import { useI18n } from '@/lib/i18n';
import { NestedRepoResolutionStates } from '@/components/views/git/NestedRepoResolutionStates';
import { NestedRepoPicker, RepositoryChanges } from '@/components/views/git/NestedRepoPicker';
import { PublishDialog } from '@/components/views/git/PublishDialog';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { normalizePath } from '@/lib/pathNormalization';
import { MobileChangesState } from './MobileChangesState';
import { useMobileChangesRouting, useMobileCommitRepository } from './useMobileChangesRouting';
import { useMobileChangesRepository } from './useMobileChangesRepository';
import { useMobileWorkingChanges } from './useMobileWorkingChanges';
import { useMobileTurnChanges } from './useMobileTurnChanges';
import { useMobileComparison } from './useMobileComparison';
import { MobileDiffDetail } from './MobileDiffDetail';
import { MobileChangesList } from './MobileChangesList';

type MobileChangesSurfaceProps = {
 /** When provided, the list header gets a close X that calls this. */
 onClose?: () => void;
 /**
  * A new request object opens its target diff, including repeated requests
  * for the same path. Reopening the drawer keeps the same object and navigation.
  */
 initialDiff?: MobileChangesInitialDiff | null;
 initialCommit?: MobileChangesCommitRequest | null;
 /** The workspace drawer keeps visited panes mounted while hidden. */
 visible?: boolean;
 closing?: boolean;
 registerBackHandler?: (handler: (() => boolean) | null) => void;
 /** The drawer closes here so a conflict handed to chat lands on the chat. */
 onNavigatedToChat?: () => void;
};

export const MobileChangesSurface: React.FC<MobileChangesSurfaceProps> = (props) => {
 const rootDirectory = normalizePath(useEffectiveDirectory() ?? null) ?? '';
 const repository = useNestedGitDirectory(rootDirectory || null, { enabled: props.visible ?? true, recheckOnOpen: true });
 useMobileCommitRepository(rootDirectory, props.initialCommit);
 return <MobileChangesPane {...props} rootDirectory={rootDirectory} repository={repository} />;
};

interface MobileChangesPaneProps extends MobileChangesSurfaceProps {
 rootDirectory: string;
 repository: ReturnType<typeof useNestedGitDirectory>;
}

/** Repository-scoped navigation and actions, separate from session directory resolution. */
export const MobileChangesPane: React.FC<MobileChangesPaneProps> = ({ rootDirectory, repository, onClose, initialDiff, initialCommit, visible = true, closing = false, onNavigatedToChat, registerBackHandler }) => {
 const { t } = useI18n();

 const repo = useMobileChangesRepository(rootDirectory, repository);
 const { rootIsGitRepo, gitDirectory, nestedRepos } = repository;
 const repositoryOptions = useChangesRepositories(rootDirectory, repository.repositoryOptions);
 const { currentDirectory, status, requestedRepository, isGitRepo, isLoadingStatus, ensureNestedRepos, selectNestedRepo } = repo;
 const routing = useMobileChangesRouting({ rootDirectory, currentDirectory, visible, initialDiff, initialCommit });
 const { mode, route, navigation, setRoute, returnToList, goBack, registerWalkthroughBackHandler } = routing;
 const review = useMobileComparison(repo, routing, visible);
 const {
  branchComparison, selectedCommitHash, prComparison, selectedPr, comparison, comparisonFiles, comparisonSource,
  comparisonRevision, activeComparisonPath, activeComparisonDiff, activeFullComparisonDiff, commentTarget,
  commentUnavailablePath, clearCommentTargets, onCommentTargetDone, setComparisonRetry, setContextExpansion,
  pendingContextExpansion,
 } = review;
 const working = useMobileWorkingChanges(repo, routing, visible);
 const {
  changeEntries, selectedDiff, selectedFileEntry, diffLoadError, unavailablePath, setDiffRetryNonce,
  publishChooser, contributorDestination,
 } = working;
 const turn = useMobileTurnChanges({ repo, routing, changeEntries, visible, closing });
 const { turnFiles, turnDiffData, turnDiffError, retryTurnDiff, adaptedTurnDiff } = turn;

 const walkthroughTarget = React.useMemo<WalkthroughTarget | null>(() => {
  if (mode === 'working') return changeEntries.length > 0 ? { source: { kind: 'working-tree', scope: 'all' } } : null;
  if (!comparisonSource || !comparisonFiles?.length) return null;
  if (comparisonSource.kind === 'pr') return prComparison.readContext ? { source: comparisonSource, context: prComparison.readContext } : null;
  return { source: comparisonSource };
 }, [changeEntries.length, comparisonFiles, comparisonSource, mode, prComparison.readContext]);

 const walkthroughIsEmpty = mode === 'working'
  ? status !== null && changeEntries.length === 0
  : comparisonFiles?.length === 0;
 React.useEffect(() => {
  if (route.type === 'walkthrough' && walkthroughIsEmpty) setRoute(LIST_ROUTE);
 }, [route.type, setRoute, walkthroughIsEmpty]);

 const rendersDetail = Boolean(currentDirectory)
  && !(rootIsGitRepo === false && isGitRepo !== true)
  && !(isLoadingStatus && isGitRepo === null)
  && (route.type === 'turn' || route.type === 'diff'
   || (route.type === 'walkthrough' && Boolean(walkthroughTarget))
   || Boolean(activeComparisonPath && activeComparisonDiff));
 React.useEffect(() => {
  if (!visible || !rendersDetail || !registerBackHandler) return;
  registerBackHandler(goBack);
  return () => registerBackHandler(null);
 }, [visible, rendersDetail, registerBackHandler, goBack]);

 const networkDialogs = (
  <>
   {publishChooser.context ? <PublishDialog context={publishChooser.context} onSelect={publishChooser.settle} /> : null}
   {publishChooser.confirmDialog}
   <ContributorDestinationDialog candidates={contributorDestination.candidates} onSelect={contributorDestination.settle} />
  </>
 );

 const closeControl = onClose ? (
  <Button
   variant="ghost"
   size="icon"
   className="-ml-1 size-10 rounded-full text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
   aria-label={t('mobile.surface.closeAria')}
   onClick={onClose}
   style={{ touchAction: 'manipulation' }}
  >
   <Icon name="close" className="size-5" />
  </Button>
 ) : null;

 const selectRepository = (directory: string, file?: { path: string; staged: boolean }) => {
  if (!rootDirectory) return;
  usePullRequestSelectionStore.getState().clearChangesRepository(rootDirectory);
  if (directory !== currentDirectory) {
   working.setCommitMessage('');
   working.setPendingDirtySwitchBranch(null);
  }
  selectNestedRepo(rootDirectory, directory);
  if (file) {
   routing.setNavigation({
    ownerKey: JSON.stringify([getRuntimeKey(), directory]), mode: 'working', route: { type: 'diff', ...file },
   });
  }
 };
 const repositoryPicker = repositoryOptions?.length ? (
  <NestedRepoPicker
   repositories={repositoryOptions}
   selectedRepository={requestedRepository ?? gitDirectory ?? null}
   onSelectRepository={selectRepository}
   repositoryRoot={rootDirectory}
  />
 ) : null;
 const repositoryList = (
  <RepositoryChanges
   root={rootDirectory}
   repositories={repositoryOptions}
   selected={isGitRepo ? currentDirectory : null}
   visible={visible}
   failed={failedNestedDiscovery(nestedRepos)}
   onRetry={() => void ensureNestedRepos(rootDirectory, { force: true })}
   onSelect={selectRepository}
  />
 );

 const renderListState = (state: React.ReactNode) => (
  <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
   {networkDialogs}
   <header className="flex h-[var(--oc-header-height,56px)] shrink-0 items-center gap-2 px-3 text-foreground">
    {closeControl}
    <div className="min-w-0 flex-1 px-1">
     <h2 className="typography-ui-label text-foreground">{t('mobile.nav.changes')}</h2>
     <p className="truncate typography-micro text-muted-foreground">
      {status?.current || currentDirectory || ''}
     </p>
    </div>
    {repositoryPicker}
   </header>
   <div className="min-h-0 flex-1">{state}</div>
  </div>
 );

 if (!currentDirectory) {
  return renderListState(<MobileChangesState message={t('gitView.empty.selectSessionOrDirectory')} />);
 }

 // Non-repo root: surface nested-repository resolution while the operating
 // directory has not proven to be a repository (discovering, failed,
 // unsupported, none found, or settling on the auto-selected one).
 if (rootIsGitRepo === false && isGitRepo !== true) {
  if (repositoryOptions?.length) return renderListState(repositoryList);
  return renderListState(
   <NestedRepoResolutionStates
    root={rootDirectory}
    rootIsGitRepo={rootIsGitRepo}
    resolvedIsGitRepo={isGitRepo}
    nestedRepos={nestedRepos}
    onRetryDiscovery={() => {
     if (rootDirectory) void ensureNestedRepos(rootDirectory, { force: true });
    }}
   />
  );
 }

 if (isLoadingStatus && isGitRepo === null) {
  return renderListState(<MobileChangesState loading message={t('gitView.loading.checkingRepository')} />);
 }

 if (route.type === 'turn') {
  return (
   <MobileDiffDetail
    path={route.path}
    previousPath={turnFiles.find((file) => file.path === route.path)?.previousPath}
    subtitle={navigation.turnId ? t('chat.changedFiles.title') : t('diffView.scope.lastTurn')}
    diff={turnDiffData.get(route.path) ?? null}
    fileExists={turnFiles.some((file) => file.path === route.path)}
    notice={adaptedTurnDiff.hasIncompleteRows ? t('diffView.state.turnDiffIncomplete') : null}
    error={turnDiffError}
    onBack={returnToList}
    onRetry={retryTurnDiff}
   />
  );
 }

 if (route.type === 'diff') {
  return (
   <MobileDiffDetail
    path={route.path}
    diff={selectedDiff}
    previousPath={selectedFileEntry?.previousPath}
    staged={route.staged}
    fileExists={Boolean(selectedFileEntry)}
    unavailableReason={unavailablePath?.key === `${currentDirectory}\u0000${route.path}` ? unavailablePath.reason : null}
    error={diffLoadError}
    onBack={returnToList}
    onRetry={() => setDiffRetryNonce((value) => value + 1)}
   />
  );
 }

 const modeLabel = mode === 'pr' ? t(changeRequestCopy('session.githubIntegration.tabs.pullRequests', prComparison.provider)) : mode === 'branch' ? t('diffView.scope.branch') : mode === 'commit' ? t('commitComparison.mode') : mode === 'turn' ? (navigation.turnId ? t('chat.changedFiles.title') : t('diffView.scope.lastTurn')) : t('mobile.nav.changes');
 const sourceLabel = mode === 'branch' && branchComparison.base
  ? branchRefLabel(branchComparison.base)
  : mode === 'commit' ? selectedCommitHash?.slice(0, 8) : mode === 'pr' && selectedPr ? `#${selectedPr.number}` : null;
 if (route.type === 'walkthrough' && walkthroughTarget && currentDirectory) {
  return (
   <MobileWalkthroughScreen
    directory={currentDirectory}
    target={walkthroughTarget}
    registerBackHandler={registerWalkthroughBackHandler}
    subtitle={[modeLabel, sourceLabel].filter(Boolean).join(' · ')}
    revision={JSON.stringify([comparisonRevision, mode === 'pr' ? comparison.revision : 0])}
    visible={visible}
    onBack={returnToList}
   />
  );
 }

 if (commentUnavailablePath) {
  return (
   <MobileDiffDetail
    path={commentUnavailablePath}
    diff={null}
    fileExists
    unavailableReason="nested_repository"
    error={null}
    onBack={clearCommentTargets}
    onRetry={() => { }}
   />
  );
 }

 if (activeComparisonPath && activeComparisonDiff) {
  return (
   <MobileDiffDetail
    path={activeComparisonPath}
    previousPath={comparisonFiles?.find((file) => file.path === activeComparisonPath)?.previousPath}
    subtitle={[modeLabel, sourceLabel].filter(Boolean).join(' · ')}
    diff={activeFullComparisonDiff ?? (activeComparisonDiff.status === 'ready' ? activeComparisonDiff.diff : null)}
    fileExists={!comparison.files || comparison.files.some((file) => file.path === activeComparisonPath)}
    error={comparison.error ?? (activeComparisonDiff.status === 'error' ? activeComparisonDiff.message : null)}
    targetLine={commentTarget && commentTarget.sourceKey === comparison.key && commentTarget.path === activeComparisonPath
     ? { line: commentTarget.line, side: commentTarget.side, nonce: commentTarget.nonce }
     : null}
    onTargetReached={onCommentTargetDone}
    onBack={() => { clearCommentTargets(); returnToList(); }}
    onRetry={() => {
     if (comparison.error) void comparison.refresh();
     setComparisonRetry((value) => value + 1);
    }}
    onExpandContextRequest={activeComparisonDiff.status === 'ready'
     ? (request) => setContextExpansion({ source: activeComparisonDiff, request })
     : undefined}
    pendingContextExpansion={pendingContextExpansion}
    contextLoading={pendingContextExpansion !== null && !activeFullComparisonDiff}
   />
  );
 }

 return (
  <MobileChangesList
   repo={repo}
   routing={routing}
   review={review}
   turn={turn}
   working={working}
   visible={visible}
   modeLabel={modeLabel}
   sourceLabel={sourceLabel}
   closeControl={closeControl}
   networkDialogs={networkDialogs}
   repositoryPicker={repositoryPicker}
   repositoryList={mode === 'working' ? repositoryList : null}
   walkthroughTarget={walkthroughTarget}
   onNavigatedToChat={onNavigatedToChat}
  />
 );
};
