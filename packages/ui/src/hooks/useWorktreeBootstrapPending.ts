import React from 'react';

import { normalizePath } from '@/lib/pathNormalization';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { adoptFailedWorktreeBootstrap, getWorktreeBootstrapState, subscribeWorktreeBootstrapState } from '@/lib/worktrees/worktreeBootstrap';

const useWorktreeBootstrapStatus = (directory: string | null) => {
  const path = normalizePath(directory);
  const knownCheckout = useSessionWorktreeStore((store) => Boolean(path && store.availableWorktrees.some((entry) =>
    entry.worktreeStatus !== 'missing' && normalizePath(entry.path) === path && normalizePath(entry.projectDirectory) !== path,
  )));
  const getSnapshot = React.useCallback(
    () => path ? getWorktreeBootstrapState(path)?.status : undefined,
    [path],
  );
  const status = React.useSyncExternalStore(subscribeWorktreeBootstrapState, getSnapshot, getSnapshot);
  React.useEffect(() => {
    if (!path) return;
    if (status || !knownCheckout) return;
    let active = true;
    void adoptFailedWorktreeBootstrap(path, () => active);
    return () => { active = false; };
  }, [knownCheckout, path, status]);
  return status;
};

export const useWorktreeBootstrapPending = (directory: string | null): boolean =>
  useWorktreeBootstrapStatus(directory) === 'pending';

export const useWorktreeBootstrapFailed = (directory: string | null): boolean =>
  useWorktreeBootstrapStatus(directory) === 'failed';
