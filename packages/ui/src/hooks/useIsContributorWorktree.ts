import { normalizePath } from '@/lib/pathNormalization';
import { findWorktreeHoldingDirectory } from '@/lib/worktrees/worktreePaths';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';

export const useIsContributorWorktree = (directory: string | null | undefined): boolean =>
  useSessionWorktreeStore((state) => {
    const target = normalizePath(directory ?? null);
    if (!target) return false;
    for (const worktrees of state.availableWorktreesByProject.values()) {
      if (findWorktreeHoldingDirectory(worktrees, target)?.provenance?.kind === 'contributor-fork') return true;
    }
    return false;
  });
