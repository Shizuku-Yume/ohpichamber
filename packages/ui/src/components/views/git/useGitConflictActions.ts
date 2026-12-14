import React from 'react';
import { z } from 'zod';
import { toast } from '@/components/ui';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { GitStatus } from '@/lib/api/types';
import { reportSequencerContinueResult } from '@/lib/gitSequencerContinueToast';
import { useI18n } from '@/lib/i18n';
import type { GitActionRepository } from './useGitRepositoryRefresh';
import { isConflictedStatusFile } from './changeStatus';

type Operation = 'merge' | 'rebase';

const savedConflict = z.object({
  directory: z.string(),
  conflictFiles: z.array(z.string()).default([]),
  operation: z.enum(['merge', 'rebase']).default('merge'),
});

interface ConflictOptions {
  repository: GitActionRepository;
  status: GitStatus | null;
  sessionId?: string | null;
}

export function useGitConflictActions({ repository, status, sessionId }: ConflictOptions) {
  const { directory, refreshStatusAndBranches, refreshLog, isCurrent } = repository;
  const { git } = useRuntimeAPIs();
  const { t } = useI18n();
  const key = sessionId ? `ohpichamber.conflict:${sessionId}` : null;
  const [conflict, setConflict] = React.useState<z.infer<typeof savedConflict> | null>(null);
  const active = conflict?.directory === directory ? conflict : null;
  const operation: Operation | null = status?.mergeInProgress?.head
    ? 'merge'
    : status?.rebaseInProgress?.headName || status?.rebaseInProgress?.onto ? 'rebase' : null;
  const conflictFiles = React.useMemo(
    () => (status?.files ?? []).filter(isConflictedStatusFile).map((file) => file.path),
    [status?.files],
  );

  const clearConflictState = React.useCallback(() => {
    if (key && isCurrent()) window.localStorage.removeItem(key);
  }, [isCurrent, key]);

  React.useEffect(() => {
    setConflict(null);
    if (!key || !directory) return;
    const raw = window.localStorage.getItem(key);
    if (!raw) return;
    try {
      const saved = savedConflict.parse(JSON.parse(raw));
      if (saved.directory === directory) setConflict(saved);
      else clearConflictState();
    } catch {
      clearConflictState();
    }
  }, [directory, key, clearConflictState]);

  const openConflictDialog = React.useCallback((files: string[], kind: Operation, persist = true) => {
    if (!directory || !isCurrent()) return;
    const next = { directory, conflictFiles: files, operation: kind };
    setConflict(next);
    if (key && persist) window.localStorage.setItem(key, JSON.stringify(next));
  }, [directory, isCurrent, key]);

  const refreshAfterResolution = async () => {
    clearConflictState();
    await refreshStatusAndBranches(Boolean(refreshLog));
    if (isCurrent()) await refreshLog?.();
  };

  const handleContinueOperation = async () => {
    if (!directory || !operation || !isCurrent()) return;
    try {
      const result = operation === 'merge' ? await git.continueMerge(directory) : await git.continueRebase(directory);
      if (!isCurrent()) return;
      const outcome = reportSequencerContinueResult(result, operation, t);
      if (outcome.conflicted) {
        openConflictDialog(outcome.conflictFiles, operation);
        if (!refreshLog) await refreshStatusAndBranches(false);
        return;
      }
      await refreshAfterResolution();
    } catch (error) {
      if (isCurrent()) toast.error(error instanceof Error ? error.message : t('gitView.toast.continueOperationFailed'));
    }
  };

  const abort = async (kind: Operation | null) => {
    if (!directory || !kind || !isCurrent()) return;
    try {
      if (kind === 'merge') await git.abortMerge(directory);
      else await git.abortRebase(directory);
      if (!isCurrent()) return;
      toast.success(t(kind === 'merge' ? 'gitView.toast.mergeAborted' : 'gitView.toast.rebaseAborted'));
      await refreshAfterResolution();
    } catch (error) {
      if (isCurrent()) toast.error(error instanceof Error ? error.message : t('gitView.toast.abortOperationFailed'));
    }
  };

  return {
    openConflictDialog,
    clearConflictState,
    banner: {
      conflictCount: conflictFiles.length,
      onContinue: handleContinueOperation,
      onAbort: () => abort(operation),
      onResolveWithAI: () => { if (operation) openConflictDialog(conflictFiles, operation, false); },
    },
    dialog: {
      open: Boolean(active),
      onOpenChange: (open: boolean) => { if (!open) setConflict(null); },
      conflictFiles: active?.conflictFiles ?? [],
      operation: active?.operation ?? 'merge',
      onAbort: () => abort(active?.operation ?? null),
      onClearState: clearConflictState,
    },
  };
}
