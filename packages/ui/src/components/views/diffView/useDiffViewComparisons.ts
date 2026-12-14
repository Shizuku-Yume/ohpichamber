import React from 'react';
import { useCanonicalTurnDiff } from '@/hooks/useCanonicalTurnDiff';
import { useRequestedCommitComparison } from '@/hooks/useRequestedCommitComparison';
import { usePullRequestComparison } from '@/hooks/usePullRequestComparison';
import { useGitComparison, type GitComparisonSource } from '@/hooks/useGitComparison';
import { useGitStore } from '@/stores/useGitStore';
import { useGitBaseBranchStore } from '@/stores/useGitBaseBranchStore';
import { useBranchComparisonBase } from '@/hooks/useBranchComparisonBase';
import { useBranchPullRequestRequest } from '@/hooks/useBranchPullRequestRequest';
import {
    branchPathRevisions, coerceDiffScope, isBranchScopeAvailable, isBranchScopeDefinitelyUnavailable, useRangeKeyedCache,
    useBoundedDirectoryRetry,
} from '../branchDiffScope';
import { isDocumentVersions } from '../files/documentVersions';
import { isOfficePreviewFile } from '@/lib/toolHelpers';
import { useComparisonReview } from '@/components/review/useChangeRequestReview';
import { useChangeRequestTerm } from '@/lib/source-control/providers/registry';
import { usePullRequestSelectionStore } from '@/stores/usePullRequestSelectionStore';
import { hasSameSourceControlReadContext } from '@/lib/source-control/identity';
import { diffCommentOriginFromSource } from '@/lib/diffCommentOrigin';
import type { FileEntry, DiffScope, ComparisonDiffResult, DiffViewProps } from './types';
import { EMPTY_COMPARISON_DIFF, isNewStatusFile, isStagedStatusFile, isWorkingStatusFile, createComparisonDiffFromPatch, createComparisonDiffFromVersions } from './diffData';
import { adaptTurnDiff } from '../turnDiffAdapter';
import { statusToGitCode } from '../turnSnapshotDiff';
import { useSessionMessagesSelector, useSessionMessagesResolved, useSessionStatus } from '@/sync/sync-context';
import { FULL_CONTEXT_DIFF_LINES, DEFAULT_CONTEXT_DIFF_LINES } from './diffContextLines';
import { STACKED_DIFF_WINDOW_THRESHOLD } from './StackedDiffWindow';
import type { GitAPI, GitStatus } from '@/lib/api/types';
import type { useRepositoryBinding } from '@/lib/source-control/repository-binding';
import type { useI18n } from '@/lib/i18n';

const BRANCH_METADATA_MAX_ATTEMPTS = 3;

export function hasComparisonBaseChoice(current: string | null, names: readonly string[], primaryRemote?: string | null): boolean {
    if (!current || current === 'HEAD') return false;
    const prefix = primaryRemote ? `remotes/${primaryRemote}/` : null;
    return names.some((name) => {
        if (!name.startsWith('remotes/')) return Boolean(name) && name !== 'HEAD' && name !== current;
        if (!prefix || !name.startsWith(prefix)) return false;
        const branch = name.slice(prefix.length);
        return Boolean(branch) && branch !== 'HEAD' && branch !== current;
    });
}

interface DiffViewComparisonsOptions {
    activeDiffScope: DiffScope;
    status: GitStatus | null;
    effectiveDirectory: string | undefined;
    binding: ReturnType<typeof useRepositoryBinding>;
    setActiveDiffScope: React.Dispatch<React.SetStateAction<DiffScope>>;
    fetchBranches: ReturnType<typeof useGitStore.getState>['fetchBranches'];
    git: GitAPI;
    isGitRepo: boolean | null;
    expandedFiles: ReadonlySet<string>;
    liveStackedFiles?: ReadonlySet<string>;
    t: ReturnType<typeof useI18n>['t'];
    visible: boolean;
    onDiffScopeChange: DiffViewProps['onDiffScopeChange'];
    diffScope: DiffScope | null;
    turnId?: string;
    turnSessionId?: string | null;
    currentSessionId: string | null;
    rootDirectory: string | undefined;
    commitLimit?: number;
    commentJump?: { commitHash: string | null; branchBase: string | null };
}

export function useDiffViewComparisons({
    visible, activeDiffScope, status, effectiveDirectory, binding, setActiveDiffScope,
    onDiffScopeChange, fetchBranches, git, isGitRepo, diffScope, turnId, turnSessionId, expandedFiles, liveStackedFiles, t,
    currentSessionId, rootDirectory, commitLimit, commentJump,
}: DiffViewComparisonsOptions) {
    const pinnedTurn = turnId ? { sessionId: turnSessionId ?? null } : null;
    const diffSessionId = pinnedTurn ? pinnedTurn.sessionId : currentSessionId;
    const selectLastTurnId = React.useCallback((messages: readonly { turnId: string }[]): string | undefined => messages.at(-1)?.turnId, []);
    const transcriptLastTurnId = useSessionMessagesSelector(
        diffSessionId ?? '',
        rootDirectory,
        selectLastTurnId,
    );
    const targetTurnId = turnId ?? transcriptLastTurnId;
    const transcriptResolved = useSessionMessagesResolved(diffSessionId ?? '', rootDirectory);
    const sessionStatus = useSessionStatus(diffSessionId ?? '', rootDirectory);
    const turnDiffFinished = sessionStatus === 'idle' || (transcriptResolved && targetTurnId !== undefined && targetTurnId !== transcriptLastTurnId);
    const turnDiffMutable = !turnDiffFinished;
    const isTurnScope = activeDiffScope === 'turn';
    const turnDiffRead = useCanonicalTurnDiff(diffSessionId, targetTurnId, {
        enabled: visible && isTurnScope && Boolean(diffSessionId),
        refetchSignal: sessionStatus ?? 'unknown',
        mutable: turnDiffMutable,
    });
    const turnTargetMissing = !targetTurnId && (!diffSessionId || transcriptResolved || sessionStatus === 'idle' || sessionStatus === 'unavailable');
    const adaptedTurnDiff = React.useMemo(() => adaptTurnDiff(turnDiffRead.diff), [turnDiffRead.diff]);
    const lastTurnDiffs = adaptedTurnDiff.snapshots;
    const lastTurnDiffData = adaptedTurnDiff.diffDataByPath;
    const turnFileCount = turnTargetMissing ? 0 : turnDiffRead.diff?.state === 'ready' ? turnDiffRead.diff.files.length : turnDiffRead.diff?.state === 'empty' ? 0 : null;
    const turnDiffSettled = turnTargetMissing || turnDiffRead.state !== 'loading';
    const turnDiffError = turnDiffRead.error ?? (turnDiffRead.diff?.state === 'failed' ? turnDiffRead.diff.error ?? null : null);
    const retryTurnDiff = turnDiffRead.retry;
    const turnDiffUnsupported = !turnTargetMissing && turnDiffRead.state === 'unsupported';
    const turnDiffHasIncompleteRows = adaptedTurnDiff.hasIncompleteRows;


    const workingFileCount = React.useMemo(() => {
        if (!status?.files) return 0;
        return status.files.filter(isWorkingStatusFile).length;
    }, [status]);

    const stagedFileCount = React.useMemo(() => {
        if (!status?.files) return 0;
        return status.files.filter(isStagedStatusFile).length;
    }, [status]);

    const currentBranch = status?.current ?? null;
    const requestedPr = usePullRequestSelectionStore((state) => (effectiveDirectory ? state.diffRequests.get(effectiveDirectory) : undefined));
    const requestedContext = usePullRequestSelectionStore((state) => (effectiveDirectory ? state.diffContexts.get(effectiveDirectory) : undefined));
    const activeRequestedContext = binding.status === 'ready' && requestedContext
        && binding.contexts.some((context) => hasSameSourceControlReadContext(context, requestedContext))
        ? requestedContext : undefined;
    React.useEffect(() => {
        if (effectiveDirectory && requestedContext && binding.status === 'ready' && !activeRequestedContext) {
            usePullRequestSelectionStore.getState().clearDiffContext(effectiveDirectory, requestedContext);
        }
    }, [activeRequestedContext, binding.status, effectiveDirectory, requestedContext]);
    const prComparison = usePullRequestComparison(effectiveDirectory ?? null, currentBranch, activeRequestedContext ?? (binding.status === 'ready' ? binding.contexts[0] : null) ?? null, visible && activeDiffScope === 'pr', activeRequestedContext && requestedPr && hasSameSourceControlReadContext(activeRequestedContext, requestedPr.context) ? requestedPr.source : undefined);
    const pullRequestContext = prComparison.readContext;
    const selectedPr = prComparison.selectedSource;
    const prChangeRequestTerm = useChangeRequestTerm(prComparison.provider);
    React.useEffect(() => {
        if (!effectiveDirectory || !requestedPr || !activeRequestedContext || !status || selectedPr !== requestedPr.source) return;
        usePullRequestSelectionStore.getState().settleDiffRequest(effectiveDirectory, requestedPr);
    }, [activeRequestedContext, effectiveDirectory, requestedPr, selectedPr, status]);
    const {
        commitComparison, selectedCommitHash, chooseCommit,
    } = useRequestedCommitComparison({
        directory: effectiveDirectory ?? null,
        branch: currentBranch,
        enabled: visible && activeDiffScope === 'commit',
        requestedHash: commentJump?.commitHash,
        commitLimit,
    });
    const branches = useGitStore((state) => (effectiveDirectory ? state.directories.get(effectiveDirectory)?.branches ?? null : null));
    const isLoadingBranches = useGitStore((state) => (effectiveDirectory ? state.directories.get(effectiveDirectory)?.isLoadingBranches ?? false : false));

    const startBranchMetadataFetch = React.useCallback(() => {
        if (effectiveDirectory) {
            void fetchBranches(effectiveDirectory, git);
        }
    }, [effectiveDirectory, fetchBranches, git]);
    const branchMetadataExhausted = useBoundedDirectoryRetry(
        effectiveDirectory ?? null,
        visible && isGitRepo !== false,
        isLoadingBranches,
        Boolean(branches),
        startBranchMetadataFetch,
        BRANCH_METADATA_MAX_ATTEMPTS
    );

    const setBaseOverride = useGitBaseBranchStore((state) => state.setOverride);
    const clearBaseOverride = useGitBaseBranchStore((state) => state.clearOverride);
    const remoteNames = React.useMemo(
        () => new Set(binding.read?.repository.remotes.map((remote) => remote.name) ?? []),
        [binding.read]
    );
    const readContext = binding.contexts[0] ?? null;
    const primaryRemote = readContext?.primaryRemote;
    const {
        base: qualifiedBranchBase, source: branchBaseSource, resolved: isBranchBaseResolved, revision: branchRevision, shownBaseMissing,
    } = useBranchComparisonBase(
        effectiveDirectory ?? null,
        currentBranch,
        visible && isGitRepo !== false,
        { branches, remoteNames, primaryRemote, readContext },
        commentJump?.branchBase,
    );
    const asksBranchPullRequest = visible && isGitRepo !== false;
    useBranchPullRequestRequest(asksBranchPullRequest ? effectiveDirectory ?? null : null, asksBranchPullRequest ? currentBranch : null, binding);
    const canChooseBase = diffScope === 'branch' && qualifiedBranchBase === null
        && hasComparisonBaseChoice(currentBranch, branches?.all ?? [], primaryRemote);
    const showBranchOption = isBranchScopeAvailable(currentBranch, qualifiedBranchBase) || canChooseBase;
    React.useEffect(() => {
        if (diffScope === null && showBranchOption) setActiveDiffScope('branch');
    }, [diffScope, setActiveDiffScope, showBranchOption]);
    const isBranchStatusResolved = status !== null;
    const branchScopeDefinitelyUnavailable = isGitRepo === false
        || branchMetadataExhausted
        || isBranchScopeDefinitelyUnavailable(
            currentBranch,
            qualifiedBranchBase,
            isBranchStatusResolved,
            isBranchBaseResolved && binding.status === 'ready' && !canChooseBase
        );
    const [comparisonRetryRevision, setComparisonRetryRevision] = React.useState(0);

    React.useEffect(() => {
        const coercedScope = coerceDiffScope(activeDiffScope, !branchScopeDefinitelyUnavailable);
        if (coercedScope !== activeDiffScope) {
            setActiveDiffScope(coercedScope);
            if (coercedScope === 'working' && diffScope !== null) {
                onDiffScopeChange?.('working');
            }
        }
    }, [activeDiffScope, branchScopeDefinitelyUnavailable, diffScope, onDiffScopeChange, setActiveDiffScope]);

    const comparisonSource = React.useMemo<GitComparisonSource | null>(() => {
        if (activeDiffScope === 'pr') return prComparison.diffUnavailable ? null : selectedPr;
        if (activeDiffScope === 'commit' && selectedCommitHash) return { kind: 'commit', hash: selectedCommitHash };
        if (activeDiffScope === 'branch' && qualifiedBranchBase && currentBranch) {
            return { kind: 'branch', baseRef: qualifiedBranchBase, headRef: currentBranch };
        }
        return null;
    }, [activeDiffScope, qualifiedBranchBase, currentBranch, selectedCommitHash, selectedPr, prComparison.diffUnavailable]);
    const selectedPrHead = selectedPr ? prComparison.prs.find((pr) => pr.number === selectedPr.number)?.headSha : undefined;
    const commentOrigin = React.useMemo(
        () => diffCommentOriginFromSource(comparisonSource, { provider: prComparison.provider, revision: selectedPrHead }, effectiveDirectory ?? null),
        [comparisonSource, effectiveDirectory, prComparison.provider, selectedPrHead],
    );
    const {
        review: changeRequestReview, provider: reviewProvider,
    } = useComparisonReview(prComparison, effectiveDirectory, visible && activeDiffScope === 'pr');
    const comparison = useGitComparison(effectiveDirectory ?? null, comparisonSource, visible, activeDiffScope === 'branch' ? branchRevision : '', prComparison.readContext, prComparison.provider);
    const { fetchDiff: loadComparisonDiff, fetchFullFile: loadComparisonFullFile, fetchVersions: loadComparisonVersions } = comparison;
    const commitFiles = activeDiffScope === 'commit' ? comparison.files : null;
    const commitFilesError = activeDiffScope === 'commit' ? comparison.error : null;
    const branchFiles = activeDiffScope === 'branch' ? comparison.files : null;
    const branchFilesError = activeDiffScope === 'branch' ? comparison.error : null;

    const comparisonRangeKey = comparison.files ? (activeDiffScope === 'pr'
        ? JSON.stringify([comparison.key, comparison.revision]) : comparison.key) : null;
    const windowedLiveFiles = liveStackedFiles && (comparison.files?.length ?? 0) >= STACKED_DIFF_WINDOW_THRESHOLD
        ? liveStackedFiles : null;
    const comparisonPathsKey = React.useMemo(() => {
        if (!comparisonRangeKey) return '';
        const paths = windowedLiveFiles
            ? [...windowedLiveFiles].filter((path) => expandedFiles.has(path))
            : [...expandedFiles];
        return paths.sort().join('\0');
    }, [comparisonRangeKey, expandedFiles, windowedLiveFiles]);

    const fetchComparisonDiffEntry = React.useCallback(
        async (filePath: string, fullContext = false): Promise<ComparisonDiffResult> => {
            try {
                if (isOfficePreviewFile(filePath)) {
                    const versions = await loadComparisonVersions(filePath);
                    return {
                        status: 'ready',
                        data: isDocumentVersions(versions.original, versions.modified)
                            ? { ...versions, contextMode: 'full' }
                            : { original: '', modified: '', isBinary: true, contextMode: 'full' },
                    };
                }
                const response = await loadComparisonDiff(filePath, fullContext ? FULL_CONTEXT_DIFF_LINES : DEFAULT_CONTEXT_DIFF_LINES);
                return createComparisonDiffFromPatch(filePath, response.diff, fullContext ? 'full' : 'patch');
            } catch (error) {
                return { status: 'error', message: error instanceof Error ? error.message : t('diffView.state.failedToLoadDiff') };
            }
        },
        [loadComparisonDiff, loadComparisonVersions, t]
    );
    const fetchComparisonFullFileEntry = React.useCallback(
        async (filePath: string): Promise<ComparisonDiffResult> => {
            try {
                if (isOfficePreviewFile(filePath)) return await fetchComparisonDiffEntry(filePath);
                const { original, modified } = await loadComparisonFullFile(filePath);
                return createComparisonDiffFromVersions(filePath, original, modified, 0);
            } catch (error) {
                return { status: 'error', message: error instanceof Error ? error.message : t('diffView.state.failedToLoadDiff') };
            }
        },
        [fetchComparisonDiffEntry, loadComparisonFullFile, t]
    );
    const loadFullComparisonDiff = React.useMemo(
        () => activeDiffScope === 'branch' || activeDiffScope === 'commit'
            ? (filePath: string) => fetchComparisonDiffEntry(filePath, true)
            : activeDiffScope === 'pr'
                ? fetchComparisonFullFileEntry
                : undefined,
        [activeDiffScope, fetchComparisonDiffEntry, fetchComparisonFullFileEntry]
    );

    const branchDiffRevisions = React.useMemo(
        () => activeDiffScope === 'branch' ? branchPathRevisions(branchFiles, branchRevision) : undefined,
        [activeDiffScope, branchFiles, branchRevision]
    );
    const comparisonDiffData = useRangeKeyedCache<ComparisonDiffResult>(
        comparisonRangeKey,
        visible ? comparisonPathsKey : '',
        comparisonRangeKey ? fetchComparisonDiffEntry : null,
        EMPTY_COMPARISON_DIFF,
        JSON.stringify([activeDiffScope === 'pr' ? comparison.revision : 0, comparisonRetryRevision]),
        branchDiffRevisions
    );

    const branchFileCount = branchFiles?.length ?? null;

    const changedFiles: FileEntry[] = React.useMemo(() => {
        if (activeDiffScope === 'commit' || activeDiffScope === 'pr') {
            return (comparison.files ?? []).map((file) => ({
                path: file.path, index: '', working_dir: file.status, previousPath: file.previousPath,
                insertions: file.insertions, deletions: file.deletions, isNew: file.status === 'A',
            }));
        }
        if (activeDiffScope === 'branch') {
            return (branchFiles ?? [])
                .map((file) => ({
                    path: file.path,
                    index: '',
                    working_dir: file.status,
                    previousPath: file.previousPath,
                    insertions: 0,
                    deletions: 0,
                    isNew: file.status === 'A',
                }))
                .sort((a, b) => a.path.localeCompare(b.path));
        }

        if (activeDiffScope === 'turn') {
            return lastTurnDiffs
                .map((diff) => ({
                    path: diff.file ?? '',
                    index: '',
                    working_dir: statusToGitCode(diff.status),
                    previousPath: diff.previousPath,
                    insertions: diff.additions ?? 0,
                    deletions: diff.deletions ?? 0,
                    isNew: diff.status === 'added',
                }))
                .filter((file) => file.path)
                .sort((a, b) => a.path.localeCompare(b.path));
        }

        if (!status?.files) return [];
        const diffStats = status.diffStats;
        const includeFile = activeDiffScope === 'staged'
            ? isStagedStatusFile
            : activeDiffScope === 'working'
                ? isWorkingStatusFile
                : () => true;

        const statsForFile = (filePath: string): { insertions: number; deletions: number } => {
            const staged = diffStats?.staged?.[filePath];
            const working = diffStats?.working?.[filePath];
            if (activeDiffScope === 'staged') {
                return { insertions: staged?.insertions ?? 0, deletions: staged?.deletions ?? 0 };
            }
            if (activeDiffScope === 'working') {
                return { insertions: working?.insertions ?? 0, deletions: working?.deletions ?? 0 };
            }
            return {
                insertions: (staged?.insertions ?? 0) + (working?.insertions ?? 0),
                deletions: (staged?.deletions ?? 0) + (working?.deletions ?? 0),
            };
        };

        return status.files
            .filter(includeFile)
            .map((file) => {
                const stats = statsForFile(file.path);
                return {
                    ...file,
                    insertions: stats.insertions,
                    deletions: stats.deletions,
                    isNew: isNewStatusFile(file),
                };
            })
            .sort((a, b) => a.path.localeCompare(b.path));
    }, [activeDiffScope, branchFiles, comparison.files, status, lastTurnDiffs]);

    const changedFilePathsKey = React.useMemo(
        () => changedFiles.map((file) => file.path).join('\0'),
        [changedFiles],
    );

    return {
        lastTurnDiffs, turnFileCount, turnDiffSettled, turnDiffError, retryTurnDiff, turnDiffUnsupported, turnDiffHasIncompleteRows, lastTurnDiffData,
        workingFileCount, stagedFileCount, currentBranch, prComparison, pullRequestContext, selectedPr,
        prChangeRequestTerm, commitComparison, selectedCommitHash, chooseCommit, branches, setBaseOverride, clearBaseOverride,
        qualifiedBranchBase, branchBaseSource, isBranchBaseResolved, shownBaseMissing, showBranchOption, setComparisonRetryRevision,
        commentOrigin, changeRequestReview, reviewProvider, comparison, commitFiles, commitFilesError, branchFiles,
        branchFilesError, fetchComparisonDiffEntry, loadFullComparisonDiff, comparisonDiffData, comparisonRangeKey, branchFileCount,
        comparisonPathRevisions: branchDiffRevisions, changedFiles, changedFilePathsKey,
    };
}
