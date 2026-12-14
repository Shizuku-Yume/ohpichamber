import React from 'react';
import { toast } from '@/components/ui';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { GitPathUnavailableError } from '@/lib/api/git-path-diff';
import { useI18n } from '@/lib/i18n';
import { generateCommitMessage } from '@/lib/gitApi';
import { useGitCommitAndSync } from '@/components/views/git/useGitCommitAndSync';
import { useGitConflictActions } from '@/components/views/git/useGitConflictActions';
import { useGitRepositoryRefresh } from '@/components/views/git/useGitRepositoryRefresh';
import { useGitWorkingChanges } from '@/components/views/git/useGitWorkingChanges';
import { useGitStore } from '@/stores/useGitStore';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { MobileChangesRepository } from './useMobileChangesRepository';
import type { MobileChangesRouting } from './useMobileChangesRouting';

const diffCacheKey = (path: string, staged: boolean): string => staged ? `${path}\u0000staged` : path;

export function useMobileWorkingChanges(repo: MobileChangesRepository, routing: MobileChangesRouting, visible: boolean) {
 const { currentDirectory, currentBranch, status, branches } = repo;
 const { route, setRoute, mode } = routing;
 const { git } = useRuntimeAPIs();
 const { t } = useI18n();
 const setActiveDirectory = useGitStore((state) => state.setActiveDirectory);
 const ensureAll = useGitStore((state) => state.ensureAll);
 const fetchStatus = useGitStore((state) => state.fetchStatus);
 const getDiff = useGitStore((state) => state.getDiff);
 const setDiff = useGitStore((state) => state.setDiff);

 const [commitMessage, setCommitMessage] = React.useState('');
 const [isGeneratingMessage, setIsGeneratingMessage] = React.useState(false);
 const [generatedHighlights, setGeneratedHighlights] = React.useState<string[]>([]);
 const [visibleChangePaths, setVisibleChangePaths] = React.useState<string[]>([]);
 const [diffLoadError, setDiffLoadError] = React.useState<string | null>(null);
 // The route path whose diff the server declined for a reason the detail
 // view explains instead of showing an error.
 const [unavailablePath, setUnavailablePath] = React.useState<{ key: string; reason: 'nested_repository' | 'untracked_directory' } | null>(null);
 const [diffRetryNonce, setDiffRetryNonce] = React.useState(0);
 const [pendingDirtySwitchBranch, setPendingDirtySwitchBranch] = React.useState<string | null>(null);

 const gitRepository = useGitRepositoryRefresh({ directory: currentDirectory, visible, readRemotes: true });
 const { remotes, refreshStatusAndBranches } = gitRepository;
 const conflicts = useGitConflictActions({ repository: gitRepository, status });
 const handleViewChangeDiff = React.useCallback((path: string, staged: boolean) => {
  setRoute({ type: 'diff', path, staged });
 }, [setRoute]);
 const {
  changeEntries, stagedChangeEntries, changeGroups, hasPendingIndexMutation, isIndexBusy,
  revertingPaths, isRevertingAll, handleRevertAll, handleRevertAndSwitch,
 } = useGitWorkingChanges({
  repository: gitRepository, status, surface: 'mobile', visible: visible && mode === 'working',
  visiblePaths: visibleChangePaths, onViewDiff: handleViewChangeDiff,
 });
 const {
  syncAction, commitAction, contributorDestination, publishChooser, operationRecovery,
  handleSyncAction, handleCommit, handleInsertHighlights,
 } = useGitCommitAndSync({
  repository: gitRepository, status, stagedChangeEntries, isIndexBusy,
  commitMessage, setCommitMessage, setGeneratedHighlights,
  openConflictDialog: conflicts.openConflictDialog,
 });

 const selectedDiff = useGitStore(React.useCallback((state) => {
  if (!currentDirectory || route.type !== 'diff') return null;
  return state.directories.get(currentDirectory)?.diffCache.get(diffCacheKey(route.path, route.staged)) ?? null;
 }, [currentDirectory, route]));

 const selectedFileEntry = React.useMemo(() => {
  if (route.type !== 'diff') return null;
  return changeEntries.find((entry) => entry.path === route.path) ?? null;
 }, [changeEntries, route]);

 const localBranches = React.useMemo(
  () => (branches?.all ?? []).filter((branch) => !branch.startsWith('remotes/')).sort(),
  [branches],
 );

 const remoteBranches = React.useMemo(
  () => (branches?.all ?? [])
   .filter((branch) => branch.startsWith('remotes/'))
   .map((branch) => branch.replace(/^remotes\//, ''))
   .sort(),
  [branches],
 );

 const performCheckout = React.useCallback(async (branch: string) => {
  if (!currentDirectory) return;
  const normalized = branch.replace(/^remotes\//, '');
  try {
   const result = await git.checkoutBranch(currentDirectory, normalized);
   toast.success(t('gitView.toast.checkedOut', { name: result.branch || normalized }));
   await refreshStatusAndBranches();
  } catch (error) {
   toast.error(error instanceof Error ? error.message : t('gitView.toast.checkoutFailed', { name: normalized }));
  }
 }, [currentDirectory, git, refreshStatusAndBranches, t]);

 const handleCheckoutBranch = React.useCallback((branch: string) => {
  const normalized = branch.replace(/^remotes\//, '');
  if ((status?.files?.length ?? 0) > 0) {
   setPendingDirtySwitchBranch(normalized);
   return;
  }
  void performCheckout(normalized);
 }, [performCheckout, status?.files]);

 // Creating a branch does not publish it: pushing is an explicit planned
 // operation, so it never rides along with a local branch creation.
 const handleCreateBranch = React.useCallback(async (branch: string) => {
  if (!currentDirectory) return;
  try {
   await git.createBranch(currentDirectory, branch, currentBranch ?? 'HEAD');
   await git.checkoutBranch(currentDirectory, branch);
   await refreshStatusAndBranches();
  } catch (error) {
   toast.error(error instanceof Error ? error.message : t('gitView.toast.createBranchFailed'));
   throw error;
  }
 }, [currentBranch, currentDirectory, git, refreshStatusAndBranches, t]);

 React.useEffect(() => {
  if (!currentDirectory || !visible) return;
  setActiveDirectory(currentDirectory);
  void ensureAll(currentDirectory, git);
 }, [currentDirectory, ensureAll, git, setActiveDirectory, visible]);

 React.useEffect(() => {
  if (!visible) return;
  if (route.type !== 'diff') {
   setDiffLoadError(null);
   return;
  }
  const cacheKey = diffCacheKey(route.path, route.staged);
  // A path reported as a nested repository by an earlier read may be diffable
  // now; each read decides again.
  setUnavailablePath(null);
  if (!currentDirectory || getDiff(currentDirectory, cacheKey)) {
   setDiffLoadError(null);
   return;
  }

  let cancelled = false;
  const runtimeKey = getRuntimeKey();
  setDiffLoadError(null);
  void git.getGitFileDiff(currentDirectory, { path: route.path, staged: route.staged || undefined, previousPath: selectedFileEntry?.previousPath })
   .then((response) => {
    if (cancelled) return;
    setDiff(currentDirectory, cacheKey, {
     original: response.original ?? '',
     modified: response.modified ?? '',
     isBinary: response.isBinary,
     submodule: response.submodule,
    }, runtimeKey);
   })
   .catch((error) => {
    if (cancelled) return;
    if (error instanceof GitPathUnavailableError && error.reason !== 'path_not_found') {
     setUnavailablePath({ key: `${currentDirectory}\u0000${route.path}`, reason: error.reason });
     return;
    }
    if (error instanceof GitPathUnavailableError) {
     // A vanished file drops out of the refreshed list, which the detail
     // view reports as no longer changed. Until then, keep Retry available.
     void fetchStatus(currentDirectory, git, { force: true, silent: true });
    }
    setDiffLoadError(error instanceof Error ? error.message : String(error));
   });

  return () => {
   cancelled = true;
  };
 }, [currentDirectory, diffRetryNonce, fetchStatus, getDiff, git, route, selectedFileEntry?.previousPath, setDiff, visible]);

 const handleGenerateCommitMessage = React.useCallback(async () => {
  if (!currentDirectory) return;
  const selectedFilePaths = stagedChangeEntries.map((file) => file.path).sort();
  if (selectedFilePaths.length === 0) {
   toast.error(t('gitView.toast.selectFileToDescribe'));
   return;
  }
  setIsGeneratingMessage(true);
  try {
   const { message } = await generateCommitMessage(currentDirectory, selectedFilePaths);
   setCommitMessage(message.subject?.trim() ?? '');
   setGeneratedHighlights(Array.isArray(message.highlights) ? message.highlights : []);
  } catch (error) {
   toast.error(error instanceof Error ? error.message : t('gitView.toast.generateCommitMessageFailed'));
  } finally {
   setIsGeneratingMessage(false);
  }
 }, [currentDirectory, stagedChangeEntries, t]);

 return {
  commitMessage, setCommitMessage, generatedHighlights, isGeneratingMessage, setVisibleChangePaths, remotes,
  refreshStatusAndBranches, conflicts, changeEntries, stagedChangeEntries, changeGroups, hasPendingIndexMutation,
  revertingPaths, isRevertingAll, handleRevertAll, handleRevertAndSwitch, syncAction, commitAction, contributorDestination,
  publishChooser, operationRecovery, handleSyncAction, handleCommit, handleInsertHighlights, selectedDiff, selectedFileEntry,
  localBranches, remoteBranches, performCheckout, handleCheckoutBranch, handleCreateBranch, handleGenerateCommitMessage,
  pendingDirtySwitchBranch, setPendingDirtySwitchBranch, diffLoadError, unavailablePath, setDiffRetryNonce,
 };
}

export type MobileWorkingChanges = ReturnType<typeof useMobileWorkingChanges>;
