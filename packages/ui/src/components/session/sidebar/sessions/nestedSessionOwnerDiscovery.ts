import { runBackgroundNetworkTask } from '@/lib/background-network';
import { git, resolveGitPrimaryRoot } from '@/lib/gitApi';
import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';
import { normalizePath } from '@/lib/pathNormalization';
import { captureRuntimeInstance, subscribeRuntimeEndpointChanged, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';
import {
  findNestedSessionCandidates,
  NestedSessionAssociationDiscovery,
  type NestedSessionAssociation,
  type NestedSessionCandidate,
} from '@/lib/worktrees/nestedSessionAssociation';
import { buildKnownSessionDirectories } from '../list/sessionListDirectories';
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';

const EMPTY_OWNERS: ReadonlyMap<string, NestedSessionAssociation> = new Map();

type CandidateInput = {
  session: { sessionId: string; parentSessionId?: string | undefined; archivedAt?: number | undefined };
  directory: string | null;
  repository: string | null;
};

const probeRepositories = async (
  inputs: readonly { session: CandidateInput['session']; directory: string | null }[],
  isCurrent: () => boolean,
): Promise<CandidateInput[]> => {
  const probed = await Promise.all(inputs.map(async (input) => {
    const directory = input.directory;
    if (!directory) return { ...input, repository: null };
    const repository = await runBackgroundNetworkTask(() => (
      isCurrent() ? resolveGitPrimaryRoot(directory).catch(() => null) : Promise.resolve(null)
    ));
    return { ...input, repository: normalizePath(repository) };
  }));
  return isCurrent() ? probed : [];
};

const sameAssociations = (
  left: ReadonlyMap<string, NestedSessionAssociation>,
  right: ReadonlyMap<string, NestedSessionAssociation>,
): boolean => (
  left.size === right.size && [...left].every(([id, owner]) => {
    const other = right.get(id);
    return Boolean(other && other.directory === owner.directory && other.projectId === owner.projectId && other.projectRoot === owner.projectRoot);
  })
);

export const startNestedSessionOwnerDiscovery = () => {
  let active = true;
  let isCurrent = captureRuntimeInstance();
  let probing = false;
  let reprobe = false;

  const projectsNow = () => useProjectsStore.getState().projects;

  const inputs = () => {
    const sessions = useGlobalSessionsStore.getState();
    const rows: { session: CandidateInput['session']; directory: string | null }[] = [];
    for (const id of sessions.structure.activeRootIds) {
      const session = sessions.entityById.get(id);
      if (!session) continue;
      rows.push({ session, directory: normalizePath(resolveGlobalSessionDirectory(session)) });
    }
    return rows;
  };

  const knownDirectories = () => buildKnownSessionDirectories(
    projectsNow(),
    useSessionWorktreeStore.getState().availableWorktreesByProject,
  );

  const publish = (discovery: NestedSessionAssociationDiscovery, candidates: readonly NestedSessionCandidate[]) => {
    if (!active || !isCurrent()) return;
    const owners = discovery.associations(candidates, projectsNow());
    const current = useSessionWorktreeStore.getState().nestedSessionOwners;
    if (sameAssociations(current, owners)) return;
    useSessionWorktreeStore.setState({ nestedSessionOwners: owners.size ? new Map(owners) : EMPTY_OWNERS });
  };

  let candidatesCache: NestedSessionCandidate[] = [];
  const discovery = new NestedSessionAssociationDiscovery(
    (repository) => {
      const requestIsCurrent = captureRuntimeInstance();
      return runBackgroundNetworkTask(async () => (
        active && isCurrent() && requestIsCurrent() ? git.worktree.list(repository).catch(() => []) : []
      )).then((rows) => rows ?? []);
    },
    () => publish(discovery, candidatesCache),
  );

  const reconcile = async () => {
    if (probing) { reprobe = true; return; }
    probing = true;
    try {
      while (active && isCurrent()) {
        reprobe = false;
        const probed = await probeRepositories(inputs(), isCurrent);
        if (!active || !isCurrent()) return;
        candidatesCache = findNestedSessionCandidates(probed, projectsNow(), knownDirectories());
        discovery.reconcile(candidatesCache, projectsNow());
        publish(discovery, candidatesCache);
        if (!reprobe) return;
      }
    } finally {
      probing = false;
    }
  };

  const stopProjects = useProjectsStore.subscribe((state, previous) => {
    if (state.projects !== previous.projects) void reconcile();
  });
  const stopSessions = useGlobalSessionsStore.subscribe((state, previous) => {
    if (state.structure !== previous.structure || state.entityById !== previous.entityById) void reconcile();
  });
  const stopTopology = useSessionWorktreeStore.subscribe((state, previous) => {
    if (state.availableWorktreesByProject !== previous.availableWorktreesByProject) void reconcile();
  });
  const stopEvents = subscribeOhpichamberEvents((event) => {
    if (event.type === 'event-stream-ready') {
      discovery.invalidate(new Set(candidatesCache.map((candidate) => candidate.repository)), candidatesCache, projectsNow());
      void reconcile();
      return;
    }
    if (event.type !== 'worktree-changed') return;
    const changed = new Set(event.directories.map(normalizePath).filter((directory): directory is string => Boolean(directory)));
    const affected = new Set(candidatesCache
      .filter((candidate) => changed.has(candidate.repository) || changed.has(candidate.directory))
      .map((candidate) => candidate.repository));
    if (affected.size) discovery.invalidate(affected, candidatesCache, projectsNow());
  });
  const stopRuntimeWillChange = subscribeRuntimeEndpointWillChange(({ previousRuntimeKey, runtimeKey }) => {
    if (previousRuntimeKey === runtimeKey) return;
    isCurrent = () => false;
    discovery.dispose();
    useSessionWorktreeStore.setState({ nestedSessionOwners: EMPTY_OWNERS });
  });
  const stopRuntimeChanged = subscribeRuntimeEndpointChanged(({ previousRuntimeKey, runtimeKey }) => {
    if (previousRuntimeKey === runtimeKey) { void reconcile(); return; }
    isCurrent = captureRuntimeInstance();
    void reconcile();
  });

  void reconcile();
  return {
    dispose() {
      active = false;
      discovery.dispose();
      stopProjects();
      stopSessions();
      stopTopology();
      stopEvents();
      stopRuntimeWillChange();
      stopRuntimeChanged();
      useSessionWorktreeStore.setState({ nestedSessionOwners: EMPTY_OWNERS });
    },
  };
};
