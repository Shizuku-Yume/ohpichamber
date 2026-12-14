import React from 'react';

import { useMobileAppActions } from '@/apps/mobileAppContext';
import { useShowTrackerItem } from '@/components/sourceBoard/openTrackerItem';
import { getRegisteredRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import { isDesktopShell } from '@/lib/desktop';
import { resolveGitRepositoryPrefix } from '@/lib/gitApi';
import { listNestedRepositories, openCommit, readCurrentBranch } from '@/lib/openCommit';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import { useSourceControlProviderRegistry } from '@/lib/source-control/providers/registry';
import { commitShaOfUrl } from '@/lib/source-control/repositoryLinks';
import { openExternalUrl } from '@/lib/url';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useChatSurfaceMode } from './useChatSurfaceMode';

let linkRequest = 0;

export function useOpenChatLink(directory: string) {
  const showTrackerItem = useShowTrackerItem();
  const mobile = useMobileAppActions();
  const descriptors = useSourceControlProviderRegistry((state) => state.ordered);
  const inWorkspace = useChatSurfaceMode() !== 'mini-chat';

  const openElsewhere = React.useCallback((url: string) => {
    const { openTrackerLinksOnBoard, openLinksInBrowserPanel, openContextPreview } = useUIStore.getState();
    if (inWorkspace && openTrackerLinksOnBoard && showTrackerItem(url, directory)) return;
    if (inWorkspace && openLinksInBrowserPanel && !mobile && isDesktopShell() && directory) {
      openContextPreview(directory, url);
      return;
    }
    void openExternalUrl(url);
  }, [directory, inWorkspace, mobile, showTrackerItem]);

  return React.useCallback((url: string) => {
    const request = ++linkRequest;
    const git = getRegisteredRuntimeAPIs()?.git ?? null;
    const local = inWorkspace && directory && git && !mobile && isDesktopShell() && !isMobileSurfaceRuntime();
    const sha = local ? commitShaOfUrl(url, descriptors) : null;
    if (!sha || !git) {
      openElsewhere(url);
      return;
    }
    const runtimeCurrent = captureRuntimeInstance();
    const sessionId = useSessionUIStore.getState().currentSessionId;
    const project = useDirectoryStore.getState().currentDirectory;
    const isCurrent = () => request === linkRequest && runtimeCurrent()
      && useSessionUIStore.getState().currentSessionId === sessionId && useDirectoryStore.getState().currentDirectory === project;
    void openCommit({
      sha,
      directory,
      git,
      currentBranch: (folder) => readCurrentBranch(git, folder),
      nestedRepositories: listNestedRepositories,
      repositoryPrefix: resolveGitRepositoryPrefix,
      isCurrent,
      supported: true,
    }).then((result) => {
      if (!result.ok && result.code !== 'HOST_UNAVAILABLE' && isCurrent()) openElsewhere(url);
    });
  }, [descriptors, directory, inWorkspace, mobile, openElsewhere]);
}
