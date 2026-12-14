import React from 'react';
import { toast } from '@/components/ui';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { GitRemote } from '@/lib/gitApi';
import { useI18n } from '@/lib/i18n';
import { getRuntimeSwitchRevision, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { useGitStore } from '@/stores/useGitStore';

interface RefreshOptions {
  directory: string | null | undefined;
  visible: boolean;
  readRemotes: boolean;
  refreshLog?: () => Promise<void>;
}

const NO_REMOTES: GitRemote[] = [];

export function useGitRepositoryRefresh({ directory, visible, readRemotes, refreshLog }: RefreshOptions) {
  const { git } = useRuntimeAPIs();
  const { t } = useI18n();
  const fetchStatus = useGitStore((state) => state.fetchStatus);
  const fetchBranches = useGitStore((state) => state.fetchBranches);
  const revision = React.useSyncExternalStore(subscribeRuntimeEndpointChanged, getRuntimeSwitchRevision, getRuntimeSwitchRevision);
  const owner = React.useMemo(() => ({ directory, revision }), [directory, revision]);
  const active = React.useRef<typeof owner | null>(owner);
  React.useLayoutEffect(() => {
    active.current = owner;
    return () => { active.current = null; };
  }, [owner]);
  const isCurrent = React.useCallback(
    () => active.current === owner && owner.revision === getRuntimeSwitchRevision(),
    [owner],
  );

  const [remoteList, setRemoteList] = React.useState<{ owner: typeof owner; list: GitRemote[] } | null>(null);
  const request = React.useRef(0);
  const refreshRemotes = React.useCallback(async () => {
    if (!isCurrent()) return;
    const id = ++request.current;
    if (!directory || !readRemotes) {
      setRemoteList(null);
      return;
    }
    try {
      const list = await git.getRemotes(directory);
      if (id === request.current && isCurrent()) setRemoteList({ owner, list });
    } catch {
      if (id === request.current && isCurrent()) setRemoteList(null);
    }
  }, [directory, git, isCurrent, owner, readRemotes]);

  React.useEffect(() => {
    if (visible) void refreshRemotes();
    return () => { request.current += 1; };
  }, [visible, refreshRemotes]);

  const refreshStatusAndBranches = React.useCallback(async (showErrors = true) => {
    if (!directory || !isCurrent()) return;
    try {
      await Promise.all([fetchStatus(directory, git), fetchBranches(directory, git)]);
    } catch (error) {
      if (showErrors && isCurrent()) toast.error(error instanceof Error ? error.message : t('gitView.toast.refreshRepositoryFailed'));
    }
  }, [directory, fetchBranches, fetchStatus, git, isCurrent, t]);

  const refreshAfterGitAction = React.useCallback(async (onBackgroundSettled?: () => void) => {
    if (!directory || !isCurrent()) return;
    const background = Promise.allSettled([fetchBranches(directory, git), refreshLog ? refreshLog() : refreshRemotes()]);
    if (onBackgroundSettled) void background.then(() => { if (isCurrent()) onBackgroundSettled(); });
    await fetchStatus(directory, git);
  }, [directory, fetchBranches, fetchStatus, git, isCurrent, refreshLog, refreshRemotes]);

  const remotes = readRemotes && remoteList?.owner === owner ? remoteList.list : NO_REMOTES;
  return { directory, isCurrent, remotes, refreshRemotes, refreshStatusAndBranches, refreshAfterGitAction, refreshLog };
}

export type GitActionRepository = ReturnType<typeof useGitRepositoryRefresh>;
