import React from 'react';
import { settleGitFileReverts } from '@/apps/mobileChangesOperations';
import { toast } from '@/components/ui';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { GitStatus } from '@/lib/api/types';
import { useI18n } from '@/lib/i18n';
import type { GitActionRepository } from './useGitRepositoryRefresh';
import { afterDelay } from '@/lib/timing/afterDelay';
import { debounce } from '@/lib/timing/debounce';
import { useGitStore } from '@/stores/useGitStore';
import { createGitIndexMutationQueue, type GitIndexMutationDirection, type GitIndexMutationQueue } from './gitIndexMutationQueue';
import type { WorkingChangesGroupConfig } from './UnifiedWorkingChangesBody';

const RECONCILE_DELAY_MS = 15_000;
const REVERT_CONCURRENCY = 2;
const NO_VISIBLE_PATHS: string[] = [];

interface WorkingChangesOptions {
  repository: GitActionRepository;
  status: GitStatus | null;
  surface: 'desktop' | 'mobile';
  visible: boolean;
  visiblePaths?: string[];
  onViewDiff: (path: string, staged: boolean) => void;
}

function useIndexMutations({ repository, surface }: WorkingChangesOptions) {
  const { directory, isCurrent, refreshStatusAndBranches } = repository;
  const { git } = useRuntimeAPIs();
  const { t } = useI18n();
  const [pending, setPending] = React.useState<GitIndexMutationQueue | null>(null);

  const mutations = React.useMemo(() => {
    let cancelFlush: (() => void) | null = null;
    const scheduleFlush = () => {
      cancelFlush ??= afterDelay(0, () => {
        cancelFlush = null;
        queue.flush();
      });
    };
    const refreshIndex = debounce((repo: string) => {
      if (isCurrent()) void useGitStore.getState().fetchStatus(repo, git, { silent: true });
    }, RECONCILE_DELAY_MS);
    const reconcile = (repo: string) => {
      if (!isCurrent()) return;
      useGitStore.getState().bumpIndexRevision(repo);
      refreshIndex(repo);
    };

    const queue = createGitIndexMutationQueue({
      runMutation: async ({ directory: repo, direction, paths }) => {
        if (!isCurrent()) return;
        if (direction === 'stage') {
          if (surface === 'mobile' && paths.length === 1) await git.stageGitFile(repo, paths[0]);
          else if (git.stageGitFiles) await git.stageGitFiles(repo, paths);
          else await Promise.all(paths.map((path) => git.stageGitFile(repo, path)));
        } else {
          if (surface === 'mobile' && paths.length === 1) await git.unstageGitFile(repo, paths[0]);
          else if (git.unstageGitFiles) await git.unstageGitFiles(repo, paths);
          else await Promise.all(paths.map((path) => git.unstageGitFile(repo, path)));
        }
        if (surface === 'mobile' && isCurrent()) await refreshStatusAndBranches(false);
      },
      onMutationComplete: ({ directory: repo }) => {
        if (surface === 'desktop') reconcile(repo);
      },
      onMutationError: ({ directory: repo, direction, rollback }, error) => {
        if (!isCurrent()) return;
        rollback?.();
        if (surface === 'desktop') reconcile(repo);
        toast.error(error instanceof Error ? error.message
          : t(direction === 'stage' ? 'gitView.toast.stageFileFailed' : 'gitView.toast.unstageFileFailed'));
      },
      onPathsComplete: () => {
        if (!queue.size()) setPending((previous) => previous === queue ? null : previous);
      },
      scheduleFlush,
    });

    const move = (paths: string[], direction: GitIndexMutationDirection) => {
      if (!directory || !paths.length || !isCurrent()) return;
      const unique = new Set(paths);
      setPending(queue);
      if (surface === 'desktop') {
        const store = useGitStore.getState();
        const previous = store.moveStatusPathsOptimistically(directory, [...unique], direction);
        queue.enqueue({ directory, direction, paths: unique, rollback: () => store.restoreStatus(directory, previous) });
        scheduleFlush();
      } else {
        queue.enqueue({ directory, direction, paths: unique });
        queue.flush();
      }
    };

    const dispose = () => {
      cancelFlush?.();
      refreshIndex.cancel();
      queue.clear();
    };
    return { queue, move, dispose };
  }, [directory, git, isCurrent, refreshStatusAndBranches, surface, t]);

  React.useEffect(() => mutations.dispose, [mutations]);
  return {
    moveChangePaths: mutations.move,
    isIndexBusy: () => mutations.queue.isRunning() || mutations.queue.size() > 0,
    hasPendingIndexMutation: pending === mutations.queue,
  };
}

export function useGitWorkingChanges(options: WorkingChangesOptions) {
  const { repository, status, visible, visiblePaths = NO_VISIBLE_PATHS, surface, onViewDiff } = options;
  const { directory, isCurrent, refreshStatusAndBranches } = repository;
  const { git } = useRuntimeAPIs();
  const { t } = useI18n();
  const { moveChangePaths, isIndexBusy, hasPendingIndexMutation } = useIndexMutations(options);
  const prefetchDiffs = useGitStore((state) => state.prefetchDiffs);
  const [revertingPaths, setRevertingPaths] = React.useState<Set<string>>(new Set());
  const [isRevertingAll, setIsRevertingAll] = React.useState(false);

  const { changeEntries, stagedChangeEntries, unstagedChangeEntries } = React.useMemo(() => {
    const changeEntries = [...(status?.files ?? [])].sort((a, b) => a.path.localeCompare(b.path));
    const stagedChangeEntries = changeEntries.filter(({ index }) => index?.trim() && index.trim() !== '?');
    const unstagedChangeEntries = changeEntries.filter((file) => file.working_dir?.trim() || file.index?.trim() === '?');
    return { changeEntries, stagedChangeEntries, unstagedChangeEntries };
  }, [status?.files]);

  React.useEffect(() => {
    if (!visible || !directory || !changeEntries.length) return;
    const paths = Array.from(new Set([
      ...stagedChangeEntries.map((file) => file.path),
      ...visiblePaths,
      ...changeEntries.slice(0, 20).map((file) => file.path),
    ])).filter(Boolean);
    return afterDelay(120, () => {
      if (isCurrent()) void prefetchDiffs(directory, git, paths, { maxFiles: 40 });
    });
  }, [changeEntries, directory, git, isCurrent, prefetchDiffs, stagedChangeEntries, visible, visiblePaths]);

  const revert = React.useCallback(async (paths: string[], target: 'file' | 'directory' | 'all') => {
    if (!directory || !paths.length || isRevertingAll || paths.some((path) => revertingPaths.has(path))) return;
    if (!isCurrent()) return;
    const all = target === 'all';
    if (all) setIsRevertingAll(true);
    setRevertingPaths((current) => new Set([...current, ...paths]));
    try {
      const result = await settleGitFileReverts(paths, async (path) => {
        if (!isCurrent()) return;
        if (surface === 'mobile') await git.revertGitFile(directory, path);
        else await git.revertGitFile(directory, path, { scope: all ? 'all' : 'working' });
      }, REVERT_CONCURRENCY);
      if (!isCurrent()) return;
      const count = result.paths.length;
      const failed = result.failures.length;
      const success = count - failed;
      if (all && success && surface === 'desktop') {
        const reverted = new Set(result.paths);
        for (const failure of result.failures) reverted.delete(failure.path);
        if (stagedChangeEntries.some((file) => reverted.has(file.path))) useGitStore.getState().bumpIndexRevision(directory);
      }
      if (target !== 'file' || success) await refreshStatusAndBranches(false);
      if (!isCurrent()) return;
      if (!success) {
        toast.error(result.failures[0]?.error?.message || t('gitView.toast.revertFailed'));
      } else if (failed) {
        toast.warning(t(success === 1 ? 'gitView.toast.revertedSomeSingle' : 'gitView.toast.revertedSomePlural', { success, failed }));
      } else if (target === 'file') {
        toast.success(t('gitView.toast.revertedFile', { path: paths[0] }));
      } else {
        toast.success(t(count === 1 ? 'gitView.toast.revertedFilesSingle' : 'gitView.toast.revertedFilesPlural', { count }));
      }
    } finally {
      setRevertingPaths((previous) => {
        const next = new Set(previous);
        paths.forEach((path) => next.delete(path));
        return next;
      });
      if (all) setIsRevertingAll(false);
    }
  }, [directory, git, isCurrent, isRevertingAll, refreshStatusAndBranches, revertingPaths, stagedChangeEntries, surface, t]);

  const handleRevertAll = React.useCallback((paths: string[]) => revert(paths, 'all'), [revert]);
  const handleRevertDirectory = React.useCallback((paths: string[]) => revert(paths, 'directory'), [revert]);

  const handleRevertAndSwitch = async (branch: string | null, close: () => void, checkout: (branch: string) => Promise<void>) => {
    if (!directory || !branch || !isCurrent()) return;
    await handleRevertAll((status?.files ?? []).map((file) => file.path));
    if (!isCurrent()) return;
    const fresh = await git.getGitStatus(directory);
    if (!isCurrent()) return;
    if (!fresh.isClean && fresh.files.length) {
      toast.error(t('gitView.dirtySwitch.revertIncomplete'));
      return;
    }
    close();
    await checkout(branch);
  };

  const changeGroups = React.useMemo<WorkingChangesGroupConfig[]>(() => {
    const groups: WorkingChangesGroupConfig[] = [];
    if (stagedChangeEntries.length) {
      groups.push({
        id: 'staged',
        title: t('gitView.changes.stagedTitle'),
        entries: stagedChangeEntries,
        statsScope: 'staged',
        actionSymbol: '-',
        actionAllLabel: t('gitView.changes.unstageAllAria'),
        getActionLabel: (path) => t('gitView.changes.unstageFileAria', { path }),
        onActionFile: (path) => moveChangePaths([path], 'unstage'),
        onActionAll: (paths) => moveChangePaths(paths, 'unstage'),
        onViewDiff: (path) => onViewDiff(path, true),
        onRevertFile: (path) => void revert([path], 'file'),
        showRevertActions: false,
        accent: true,
      });
    }
    if (unstagedChangeEntries.length) {
      groups.push({
        id: 'unstaged',
        title: t('gitView.changes.title'),
        entries: unstagedChangeEntries,
        statsScope: 'working',
        actionSymbol: '+',
        actionAllLabel: t('gitView.changes.stageAllAria'),
        getActionLabel: (path) => t('gitView.changes.stageFileAria', { path }),
        onActionFile: (path) => moveChangePaths([path], 'stage'),
        onActionAll: (paths) => moveChangePaths(paths, 'stage'),
        onViewDiff: (path) => onViewDiff(path, false),
        onRevertFile: (path) => void revert([path], 'file'),
      });
    }
    return groups;
  }, [moveChangePaths, onViewDiff, revert, stagedChangeEntries, t, unstagedChangeEntries]);

  return {
    changeEntries, stagedChangeEntries, unstagedChangeEntries, changeGroups, hasPendingIndexMutation, isIndexBusy,
    revertingPaths, isRevertingAll, handleRevertAll, handleRevertDirectory, handleRevertAndSwitch,
  };
}
