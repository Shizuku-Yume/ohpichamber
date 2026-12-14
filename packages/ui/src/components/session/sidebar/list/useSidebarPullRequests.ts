import React from 'react';
import { getSourceControlAuthKey, getSourceControlReadContextAuthState, useSourceControlAuthStore } from '@/stores/useSourceControlAuthStore';
import { getActiveSourceControlStatusKeys, getGitHubPrStatusKey, getSourceControlStatusKey, useBranchTrackedPulls, useGitHubPrStatusStore } from '@/stores/useGitHubPrStatusStore';
import { repositoryBindingOwner } from '@/lib/source-control/repository-binding';
import { runBackgroundNetworkTask } from '@/lib/background-network';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import type { SourceControlReadContext } from '@/lib/api/types';
import { limitSourceControlDiscoveryCandidates, readWithConcurrency, RELAY_BINDING_READ_CONCURRENCY, sourceControlDiscoverySignature } from '../sourceControlDiscovery';
import { isRelayModeActive } from '@/lib/relay/runtime-tunnel';
import { reconcileRegisteredContextDirectories, type RegisteredContextDirectories } from './registeredContextDirectories';
import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';
import { getLinkedSidebarChanges, getLinkedSidebarIssues, type RepositoryThreadRef } from '@/lib/linkedIssues';
import { useRepositoryUrlMatcher } from '@/lib/source-control/repositoryUrlMatcher';
import { useTrackedItems } from '@/lib/trackedItems/interest';
import { repositoryThread } from '@/lib/trackedItems/fromLinks';
import type { TrackedItem } from '@/lib/trackedItems/model';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { namedBranch, normalizePath } from '../utils';
import type { SessionGroup, SessionNode } from '../types';
import { sidebarSectionActivityKey, type SessionSidebarWorkEntry } from '../sessionSidebarRowModel';
import { isFiledInFolder } from '../works/sidebarWorks';
import type { SessionProjectCollectionProps } from './sessionProjectCollectionProps';
import type { useSidebarProjectGroups } from './useSidebarProjectGroups';
import type { useSidebarWorkBlocks } from './useSidebarWorkBlocks';

const SIDEBAR_MISSING_CHANGE_REQUEST_RETURN_MS = 60_000;

export const useSidebarPullRequests = (
  topology: SessionProjectCollectionProps['topology'],
  groups: ReturnType<typeof useSidebarProjectGroups>,
  work: ReturnType<typeof useSidebarWorkBlocks>,
) => {
  const {
    projectView, projectSections,
  } = groups;
  const {
    workIndex, folderByMember, pinnedItems, pinnedWorktreeEntries, workEntries, customEntries, timeEntries,
  } = work;
  const { sourceControl } = useRuntimeAPIs();
  const ensurePrStatusEntry = useGitHubPrStatusStore((state) => state.ensureEntry);
  const setPrStatusParams = useGitHubPrStatusStore((state) => state.setParams);
  const refreshPrStatusTargets = useGitHubPrStatusStore((state) => state.refreshTargets);
  const clearDirectoryStatus = useGitHubPrStatusStore((state) => state.clearDirectoryStatus);
  const beginActiveSourceControlContextsLoad = useGitHubPrStatusStore((state) => state.beginActiveContextsLoad);
  const commitActiveSourceControlContexts = useGitHubPrStatusStore((state) => state.commitActiveContexts);
  const releaseActiveSourceControlContexts = useGitHubPrStatusStore((state) => state.releaseActiveContexts);
  const sourceControlContextsOwnerId = React.useId();
  const retriedMissingChangeRequestKeysRef = React.useRef<Set<string>>(new Set());
  const registeredContextDirectoriesRef = React.useRef<RegisteredContextDirectories>(new Map());
  const urlMatcher = useRepositoryUrlMatcher();
  const shownPrs = React.useMemo(() => {
    const targets = new Map<string, { directory: string; branch: string }>();
    const repositoryRefs = new Map<string, RepositoryThreadRef>();
    const addTarget = (directory: string | null, branch: string | null | undefined) => {
      const trimmed = namedBranch(branch);
      if (directory && trimmed) targets.set(getGitHubPrStatusKey(directory, trimmed), { directory, branch: trimmed });
    };
    const addNode = (node: SessionNode) => {
      addTarget(normalizePath(node.worktree?.path ?? null), node.worktree?.branch);
      for (const change of getLinkedSidebarChanges(node.session, urlMatcher)) {
        if (change.repository) repositoryRefs.set(change.repository.key, change.repository);
      }
      for (const issue of getLinkedSidebarIssues(node.session, urlMatcher)) {
        if (issue.source === 'repository') repositoryRefs.set(issue.ref.key, issue.ref);
      }
      node.children.forEach(addNode);
    };
    const addGroup = (group: SessionGroup) => {
      group.sessions.forEach(addNode);
      if (group.isMain || group.isArchivedBucket) return;
      const directory = normalizePath(group.directory ?? null);
      addTarget(directory, group.branch?.trim() || topology.gitBranches.get(directory || ''));
    };
    const addEntry = (entry: SessionSidebarWorkEntry) => {
      if (entry.kind === 'session') addNode(entry.item.node);
      else if (entry.kind === 'group') addGroup(entry.group);
    };
    pinnedItems.forEach((item) => addNode(item.node));
    pinnedWorktreeEntries.forEach(addEntry);
    if (!projectView.collapsedActivities.has('work')) workEntries.forEach(addEntry);
    for (const [id, entries] of customEntries) {
      if (!projectView.collapsedActivities.has(sidebarSectionActivityKey(id))) entries.forEach(addEntry);
    }
    if (timeEntries) {
      if (!projectView.collapsedActivities.has('timeline')) {
        timeEntries.forEach(addEntry);
        for (const ref of workIndex.groupWorks) if (isFiledInFolder(ref, folderByMember)) addGroup(ref.group);
        for (const section of projectSections) {
          section.groups.find((group) => group.isMain)?.sessions.filter((node) => folderByMember.get(node.session.sessionId)?.projectId === section.project.id).forEach(addNode);
        }
      }
      return { targets, repositoryRefs: [...repositoryRefs.values()] };
    }
    projectSections.forEach((section) => {
      if (projectView.collapsedProjects.has(section.project.id)) return;
      section.groups.forEach((group) => {
        if (!group.isArchivedBucket) addGroup(group);
      });
    });
    return { targets, repositoryRefs: [...repositoryRefs.values()] };
  }, [customEntries, folderByMember, pinnedItems, pinnedWorktreeEntries, projectSections, projectView.collapsedActivities, projectView.collapsedProjects, timeEntries, topology.gitBranches, urlMatcher, workEntries, workIndex]);
  const shownPrTargets = shownPrs.targets;
  const discoveryCandidatesRef = React.useRef<{ signature: string; candidates: Array<{ directory: string; branch: string }> } | null>(null);
  const discoveryCandidates = React.useMemo(() => {
    const candidates = limitSourceControlDiscoveryCandidates(shownPrTargets.values());
    const signature = sourceControlDiscoverySignature(candidates);
    if (discoveryCandidatesRef.current?.signature !== signature) {
      discoveryCandidatesRef.current = { signature, candidates };
    }
    return discoveryCandidatesRef.current.candidates;
  }, [shownPrTargets]);
  React.useEffect(() => {
    const candidates = discoveryCandidates;
    const discoveryRuntimeKey = getRuntimeKey();
    const isCurrent = captureRuntimeInstance();
    const candidateDirectories = new Set(candidates.map((candidate) => candidate.directory));
    reconcileRegisteredContextDirectories(
      registeredContextDirectoriesRef.current,
      discoveryRuntimeKey,
      candidateDirectories,
      (runtimeKey, directory) => releaseActiveSourceControlContexts(runtimeKey, directory, sourceControlContextsOwnerId),
    );
    if (candidates.length === 0) return;

    let cancelled = false;
    const discover = async (changedDirectory?: string, retryAfterMs = SIDEBAR_MISSING_CHANGE_REQUEST_RETURN_MS) => {
      if (cancelled || !isCurrent()) return;
      const now = Date.now();
      const contextsByDirectory = new Map<string, Promise<SourceControlReadContext[] | null>>();
      const readBinding = (directory: string) => repositoryBindingOwner.read(repositoryBindingOwner.scope(directory), sourceControl);
      const relayBindings = isRelayModeActive()
        ? runBackgroundNetworkTask(() => readWithConcurrency(
          candidates.filter((candidate) => !changedDirectory || candidate.directory === changedDirectory).map((candidate) => candidate.directory),
          RELAY_BINDING_READ_CONCURRENCY,
          readBinding,
        ))
        : null;
      const loadContexts = (directory: string): Promise<SourceControlReadContext[] | null> => {
        const pending = contextsByDirectory.get(directory);
        if (pending) return pending;
        const contextRequestId = beginActiveSourceControlContextsLoad(
          discoveryRuntimeKey,
          directory,
          sourceControlContextsOwnerId,
        );
        const loading = (relayBindings
          ? relayBindings.then(() => readBinding(directory))
          : runBackgroundNetworkTask(() => readBinding(directory))
        ).then((load) => {
          if (!load || cancelled || !isCurrent()) return null;
          const primaryContext = load.contexts[0];
          const contexts = primaryContext && getSourceControlReadContextAuthState(
            useSourceControlAuthStore.getState().entries[getSourceControlAuthKey(primaryContext)],
            primaryContext,
          ).connected ? [primaryContext] : [];
          const accepted = commitActiveSourceControlContexts(
            discoveryRuntimeKey,
            directory,
            sourceControlContextsOwnerId,
            contextRequestId,
            contexts,
          );
          if (!accepted) return null;
          if (contexts.length === 0) clearDirectoryStatus(directory);
          return contexts;
        });
        contextsByDirectory.set(directory, loading);
        return loading;
      };
      const resolvedTargets = await Promise.all(candidates
        .filter((candidate) => !changedDirectory || candidate.directory === changedDirectory)
        .map(async (candidate) => {
          const contexts = await loadContexts(candidate.directory);
          return (contexts ?? []).map((context) => ({ ...candidate, context }));
        }));

      if (cancelled || !isCurrent()) return;

      type DiscoveryTarget = { context: SourceControlReadContext; branch: string };
      const targetsByKey = new Map<string, DiscoveryTarget>();
      const activeTargetsByKey = new Map<string, DiscoveryTarget>();
      for (const target of resolvedTargets.flat()) {
        const key = getSourceControlStatusKey(target.context, target.branch);
        activeTargetsByKey.set(key, { context: target.context, branch: target.branch });
        const entry = useGitHubPrStatusStore.getState().entries[key];
        const changeRequest = entry?.status?.changeRequest ?? entry?.status?.pr;
        const changeRequestState = changeRequest?.state;
        const isTerminalChangeRequest = changeRequestState === 'closed' || changeRequestState === 'merged';
        const hasLiveChangeRequest = Boolean(changeRequest) && !isTerminalChangeRequest;
        const lastCheckedAt = Math.max(entry?.lastRefreshAt ?? 0, entry?.lastDiscoveryPollAt ?? 0);
        const shouldRetryMissingChangeRequest = Boolean(
          entry?.isInitialStatusResolved
          && !hasLiveChangeRequest
          && (
            !retriedMissingChangeRequestKeysRef.current.has(key)
            || now - lastCheckedAt >= retryAfterMs
          ),
        );
        if (!entry || !entry.isInitialStatusResolved || shouldRetryMissingChangeRequest) {
          if (shouldRetryMissingChangeRequest) retriedMissingChangeRequestKeysRef.current.add(key);
          if (!targetsByKey.has(key)) targetsByKey.set(key, { context: target.context, branch: target.branch });
        }
      }

      activeTargetsByKey.forEach((target, key) => {
        ensurePrStatusEntry(key);
        setPrStatusParams(key, {
          directory: target.context.directory,
          branch: target.branch,
          remoteName: target.context.primaryRemote,
          canShow: true,
          identity: target.context,
          readContext: target.context,
          sourceControl,
          authChecked: true,
          connected: true,
        });
      });

      if (targetsByKey.size === 0) return;

      await refreshPrStatusTargets([...targetsByKey.values()], { silent: true, markInitialResolved: true });
    };

    const bindingScopes = [...new Set(candidates.map((candidate) => candidate.directory))]
      .map((directory) => repositoryBindingOwner.scope(directory));
    const releases = bindingScopes.map((scope) => {
      let previous = repositoryBindingOwner.snapshot(scope);
      return repositoryBindingOwner.subscribe(scope, () => {
        const next = repositoryBindingOwner.snapshot(scope);
        const changed = previous.read !== null && previous !== next;
        previous = next;
        if (changed && !cancelled) void discover(scope.directory);
      });
    });
    const releaseAuth = useSourceControlAuthStore.subscribe((next, previous) => {
      if (cancelled || discoveryRuntimeKey !== getRuntimeKey() || next.entries === previous.entries) return;
      for (const scope of bindingScopes) {
        const context = repositoryBindingOwner.snapshot(scope).contexts[0];
        if (!context) continue;
        const key = getSourceControlAuthKey(context);
        if (next.entries[key] !== previous.entries[key]) void discover(scope.directory);
      }
    });
    void discover();
    const releaseActivity = subscribeOhpichamberEvents((event) => {
      if (!cancelled && event.type === 'source-control-activity' && candidateDirectories.has(event.directory)) {
        void discover(event.directory, 0);
      }
    });
    const onReturn = () => {
      if (!cancelled && document.visibilityState === 'visible') void discover();
    };
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      cancelled = true;
      releaseAuth();
      releases.forEach((release) => release());
      releaseActivity();
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [
    beginActiveSourceControlContextsLoad,
    clearDirectoryStatus,
    commitActiveSourceControlContexts,
    discoveryCandidates,
    ensurePrStatusEntry,
    refreshPrStatusTargets,
    releaseActiveSourceControlContexts,
    setPrStatusParams,
    sourceControl,
    sourceControlContextsOwnerId,
  ]);
  React.useEffect(() => () => reconcileRegisteredContextDirectories(
    registeredContextDirectoriesRef.current,
    getRuntimeKey(),
    new Set(),
    (runtimeKey, directory) => releaseActiveSourceControlContexts(runtimeKey, directory, sourceControlContextsOwnerId),
  ), [releaseActiveSourceControlContexts, sourceControlContextsOwnerId]);
  const shownPrKeySignature = useGitHubPrStatusStore((state) => getActiveSourceControlStatusKeys(state.activeContextRegistrations, shownPrTargets.values()).join('\n'));
  const shownPrKeys = React.useMemo(() => (shownPrKeySignature ? shownPrKeySignature.split('\n') : []), [shownPrKeySignature]);
  const branchPulls = useBranchTrackedPulls(shownPrKeys);
  const shownTrackedItems = React.useMemo((): TrackedItem[] => [
    ...branchPulls,
    ...shownPrs.repositoryRefs.map((ref) => repositoryThread(ref.thread, ref)),
  ], [branchPulls, shownPrs]);
  useTrackedItems(shownTrackedItems);
};
