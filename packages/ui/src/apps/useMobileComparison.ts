import { diffCommentOriginFromSource } from '@/lib/diffCommentOrigin';
import { LIST_ROUTE } from '@/hooks/useMobileChangesNavigation';
import React from 'react';
import { toast } from '@/components/ui';
import { isBranchScopeAvailable, isBranchScopeDefinitelyUnavailable, useRangeKeyedCache } from '@/components/views/branchDiffScope';
import { hasSameSourceControlReadContext } from '@/lib/source-control/identity';
import { type ContextExpansionRequest } from '@/components/views/PierreDiffViewer';
import { useBranchComparisonBase } from '@/hooks/useBranchComparisonBase';
import { useMobileChangesCommentNavigation } from '@/hooks/useMobileChangesCommentNavigation';
import { useCommentJumpComparison } from '@/hooks/useReviewScopeCommentJump';
import { useRequestedCommitComparison } from '@/hooks/useRequestedCommitComparison';
import { usePullRequestComparison } from '@/hooks/usePullRequestComparison';
import { useGitComparison, type GitComparisonSource } from '@/hooks/useGitComparison';
import { usePullRequestSelectionStore } from '@/stores/usePullRequestSelectionStore';
import { useGitBaseBranchStore } from '@/stores/useGitBaseBranchStore';
import { fileDiffFromPatch, isBinaryPatch } from '@/lib/diff/patchFileDiff';
import { parseDiffFromFile } from '@pierre/diffs';
import { useI18n } from '@/lib/i18n';
import type { MobileChangesRepository } from './useMobileChangesRepository';
import type { MobileChangesRouting } from './useMobileChangesRouting';
import type { MobileDiffData } from './MobileDiffDetail';

type ComparisonDiff =
 | { status: 'loading' }
 | { status: 'ready'; diff: MobileDiffData }
 | { status: 'error'; message: string };
const LOADING_COMPARISON_DIFF: ComparisonDiff = { status: 'loading' };
const FULL_CONTEXT_DIFF_LINES = 1_000_000;

export function useMobileComparison(repo: MobileChangesRepository, routing: MobileChangesRouting, visible: boolean) {
 const { rootDirectory, currentDirectory, status, branches, isGitRepo, binding, currentBranch } = repo;
 const {
  requestedSource, requestedSourceContext, requestedContext, settleRequestedPr,
  mode, route, setRoute, changeMode, ownerKey, setNavigation,
 } = routing;
 const { t } = useI18n();

 const trackingRemote = status?.tracking?.trim().split('/')[0];
 const defaultBranch = (trackingRemote && branches?.defaultBranches?.[trackingRemote]) ?? branches?.defaultBranches?.origin ?? null;
 const showBranchOption = isBranchScopeAvailable(currentBranch, defaultBranch);
 const branchUnavailable = isGitRepo === false || isBranchScopeDefinitelyUnavailable(currentBranch, defaultBranch, status !== null, branches !== null);
 const setBaseOverride = useGitBaseBranchStore((state) => state.setOverride);
 const branchRemoteNames = React.useMemo(
  () => new Set(binding.read?.repository.remotes.map((remote) => remote.name) ?? []),
  [binding.read],
 );
 const commentJump = useCommentJumpComparison({ takeFrom: rootDirectory, visible, scope: mode, directory: currentDirectory || undefined, branch: currentBranch });
 const {
  commitComparison, selectedCommitHash, chooseCommit,
 } = useRequestedCommitComparison({
  directory: currentDirectory || null,
  branch: currentBranch,
  enabled: visible && mode === 'commit' && isGitRepo === true,
  requestedHash: commentJump.commitHash,
 });
 const branchComparison = useBranchComparisonBase(currentDirectory || null, currentBranch, visible && mode === 'branch' && showBranchOption, {
  branches,
  remoteNames: branchRemoteNames,
  primaryRemote: binding.contexts[0]?.primaryRemote,
  readContext: binding.contexts[0] ?? null,
 }, commentJump.branchBase);

 const activeRequestedContext = binding.status === 'ready' && requestedContext
  && binding.contexts.some((context) => hasSameSourceControlReadContext(context, requestedContext))
  ? requestedContext : undefined;
 React.useEffect(() => {
  if (requestedContext && binding.status === 'ready' && !activeRequestedContext) {
   usePullRequestSelectionStore.getState().clearDiffContext(rootDirectory, requestedContext);
  }
 }, [activeRequestedContext, binding.status, requestedContext, rootDirectory]);
 const prComparison = usePullRequestComparison(
  currentDirectory || null,
  currentBranch,
  activeRequestedContext ?? (binding.status === 'ready' ? binding.contexts[0] : null) ?? null,
  visible && mode === 'pr' && isGitRepo === true,
  activeRequestedContext && requestedSourceContext && hasSameSourceControlReadContext(activeRequestedContext, requestedSourceContext)
   ? requestedSource
   : undefined,
 );
 const selectedPr = prComparison.selectedSource;
 React.useEffect(() => {
  if (!requestedSource || !activeRequestedContext || !status || selectedPr !== requestedSource) return;
  settleRequestedPr();
 }, [activeRequestedContext, requestedSource, selectedPr, settleRequestedPr, status]);
 const comparisonSource = React.useMemo<GitComparisonSource | null>(() => {
  if (mode === 'pr') return selectedPr;
  if (mode === 'branch' && currentBranch && branchComparison.base) return { kind: 'branch', baseRef: branchComparison.base, headRef: currentBranch };
  if (mode === 'commit' && selectedCommitHash) return { kind: 'commit', hash: selectedCommitHash };
  return null;
 }, [branchComparison.base, currentBranch, mode, selectedCommitHash, selectedPr]);
 const comparisonRevision = mode === 'branch' ? branchComparison.revision : '';
 const comparison = useGitComparison(currentDirectory || null, comparisonSource, visible && isGitRepo === true, comparisonRevision, prComparison.readContext, prComparison.provider);
 const { fetchDiff: loadComparisonDiff, fetchFullFile: loadComparisonFullFile } = comparison;
 const comparisonFiles = React.useMemo(() => comparison.files ? [...comparison.files].sort((a, b) => a.path.localeCompare(b.path)) : null, [comparison.files]);
 const selectedPrHead = selectedPr ? prComparison.prs.find((pr) => pr.number === selectedPr.number)?.headSha : undefined;
 const commentOrigin = React.useMemo(
  () => diffCommentOriginFromSource(comparisonSource, { provider: prComparison.provider, revision: selectedPrHead }, currentDirectory || null),
  [comparisonSource, currentDirectory, prComparison.provider, selectedPrHead],
 );
 const openCommentFile = React.useCallback((path: string, sourceKey: string) => {
  setRoute({ type: 'comparison', path, sourceKey });
 }, [setRoute]);
 const {
  commentTarget, commentFullContextPath, unavailablePath: commentUnavailablePath, onTargetReached: onCommentTargetDone, clearCommentTargets,
 } = useMobileChangesCommentNavigation({
  jump: commentJump.jump, done: commentJump.done, leave: commentJump.leave, ownerKey, currentDirectory, mode, branch: currentBranch,
  branchBaseMissing: branchComparison.shownBaseMissing,
  comparisonKey: comparison.key, comparisonFiles: comparison.files, comparisonError: comparison.error,
  commentOrigin, pullRequestContext: activeRequestedContext ?? binding.contexts[0] ?? null,
  openComparison: changeMode, openComparisonFile: openCommentFile,
 });
 const activeComparisonPath = route.type === 'comparison' && route.sourceKey === comparison.key ? route.path : null;
 const [comparisonRetry, setComparisonRetry] = React.useState(0);
 const fetchComparisonDiff = React.useCallback(async (path: string): Promise<ComparisonDiff> => {
  try {
   const { diff: patch } = await loadComparisonDiff(path);
   const diff: MobileDiffData = { original: '', modified: '', isBinary: isBinaryPatch(patch) };
   if (!diff.isBinary) diff.fileDiff = fileDiffFromPatch(path, patch);
   return { status: 'ready', diff };
  } catch (error) {
   return { status: 'error', message: error instanceof Error ? error.message : t('diffView.state.failedToLoadDiff') };
  }
 }, [loadComparisonDiff, t]);
 const comparisonDiffs = useRangeKeyedCache<ComparisonDiff>(
  comparison.files ? (mode === 'pr' ? JSON.stringify([comparison.key, comparison.revision]) : comparison.key) : null,
  visible && activeComparisonPath ? activeComparisonPath : '',
  visible ? fetchComparisonDiff : null,
  LOADING_COMPARISON_DIFF,
  JSON.stringify([comparisonRevision, mode === 'pr' ? comparison.revision : 0, comparisonRetry]),
 );
 const activeComparisonDiff = activeComparisonPath ? comparisonDiffs.get(activeComparisonPath) ?? LOADING_COMPARISON_DIFF : null;
 // Comparison diffs are patches with 3 lines of context. Expanding collapsed
 // context switches this file alone to full contents, then the viewer replays
 // the expansion, as in the desktop Changes view. Both states belong to the
 // cache entry they were made for, so a new path, range or retry drops them.
 const [contextExpansion, setContextExpansion] = React.useState<{ source: ComparisonDiff; request: ContextExpansionRequest } | null>(null);
 const [fullComparisonDiff, setFullComparisonDiff] = React.useState<{ source: ComparisonDiff; diff: MobileDiffData } | null>(null);
 const pendingContextExpansion = contextExpansion && contextExpansion.source === activeComparisonDiff ? contextExpansion.request : null;
 const activeFullComparisonDiff = fullComparisonDiff && fullComparisonDiff.source === activeComparisonDiff ? fullComparisonDiff.diff : null;
 React.useEffect(() => {
  const source = activeComparisonDiff;
  const needsFullContext = pendingContextExpansion !== null || commentFullContextPath === activeComparisonPath;
  if (!needsFullContext || !activeComparisonPath || source?.status !== 'ready' || activeFullComparisonDiff) return;
  let cancelled = false;
  const path = activeComparisonPath;
  // Branch and commit diffs are re-read from git with the whole file as
  // context; a PR diff comes from GitHub at fixed context, so its full view
  // is built from both sides of the file as GitHub has them.
  const loadFullDiff = async (): Promise<MobileDiffData> => {
   if (mode === 'pr') {
    const { original, modified } = await loadComparisonFullFile(path);
    return { original, modified, fileDiff: parseDiffFromFile({ name: path, contents: original }, { name: path, contents: modified }) };
   }
   const { diff: patch } = await loadComparisonDiff(path, FULL_CONTEXT_DIFF_LINES);
   return { original: '', modified: '', fileDiff: fileDiffFromPatch(path, patch, { complete: true }) };
  };
  void (async () => {
   try {
    const diff = await loadFullDiff();
    if (!cancelled) setFullComparisonDiff({ source, diff });
   } catch (error) {
    if (cancelled) return;
    toast.error(error instanceof Error ? error.message : t('diffView.state.failedToLoadDiff'));
    setContextExpansion(null);
   }
  })();
  return () => {
   cancelled = true;
  };
 }, [activeComparisonDiff, activeComparisonPath, activeFullComparisonDiff, commentFullContextPath, loadComparisonDiff, loadComparisonFullFile, mode, pendingContextExpansion, t]);

 React.useEffect(() => {
  if (mode === 'branch' && branchUnavailable) changeMode('working');
 }, [branchUnavailable, changeMode, mode]);
 React.useEffect(() => {
  setNavigation((current) => current.ownerKey === ownerKey && current.route.type === 'comparison' && current.route.sourceKey !== comparison.key
   ? { ...current, route: LIST_ROUTE }
   : current);
 }, [comparison.key, ownerKey, setNavigation]);

 return {
  showBranchOption, commentJump, setBaseOverride, branchComparison, commitComparison, selectedCommitHash, chooseCommit,
  prComparison, selectedPr, comparison, comparisonFiles, comparisonSource, comparisonRevision, activeComparisonPath,
  activeComparisonDiff, activeFullComparisonDiff, commentTarget, commentUnavailablePath, clearCommentTargets,
  onCommentTargetDone, setComparisonRetry, setContextExpansion, pendingContextExpansion,
 };
}

export type MobileComparison = ReturnType<typeof useMobileComparison>;
