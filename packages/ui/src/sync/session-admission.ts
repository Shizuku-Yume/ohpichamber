import { normalizePath } from '@/lib/pathNormalization';
import { getRuntimeKey, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSessionUIStore } from './session-ui-store';
import { getAdmissionNavigationRevision } from './session-selection';
import { useSessionWorktreeStore } from './session-worktree-store';
import { subscribeGlobalSessionMoves } from './session-moves';
import { isSessionDirectoryAdmitted, resolveAdmittedLineageDirectory } from './session-admission-rule';
import { ensureChatsRootDirectory } from '@/lib/chatDirectories';

const isSessionAdmitted = (directory: string | null | undefined): boolean => isSessionDirectoryAdmitted(
  directory, useProjectsStore.getState().projects, useSessionWorktreeStore.getState().availableWorktreesByProject,
);

const nestedSessionProject = (sessionId: string, directory: string | null | undefined) => {
  const normalized = normalizePath(directory);
  if (!normalized) return null;
  const owner = useSessionWorktreeStore.getState().nestedSessionOwners.get(sessionId);
  if (!owner || owner.directory !== normalized) return null;
  const session = useGlobalSessionsStore.getState().entityById.get(sessionId);
  if (!session || session.parentSessionId || session.archivedAt !== undefined) return null;
  if (normalizePath(resolveGlobalSessionDirectory(session)) !== owner.directory) return null;
  return useProjectsStore.getState().projects.find(
    (project) => project.id === owner.projectId && normalizePath(project.path) === owner.projectRoot,
  ) ?? null;
};

const admittedLineageDirectory = (sessionId: string): string | null => resolveAdmittedLineageDirectory(
  sessionId,
  useGlobalSessionsStore.getState().entityById,
  (directory, ancestorId) => isSessionAdmitted(directory) || Boolean(directory && ancestorId && nestedSessionProject(ancestorId, directory)),
);



const ADMISSION_WAIT_MS = 10_000;

const waitUntilAdmitted = (directory: string): Promise<void> => new Promise((resolve) => {
  const finish = () => { clearTimeout(timer); stopProjects(); stopTopology(); resolve(); };
  const check = () => { if (isSessionAdmitted(directory)) finish(); };
  const timer = setTimeout(finish, ADMISSION_WAIT_MS);
  const stopProjects = useProjectsStore.subscribe((state, previous) => { if (state.projects !== previous.projects) check(); });
  const stopTopology = useSessionWorktreeStore.subscribe((state, previous) => {
    if (state.availableWorktreesByProject !== previous.availableWorktreesByProject) check();
  });
});

const waitUntilRecordedIn = (sessionId: string, directory: string): Promise<boolean> => new Promise((resolve) => {
  const recorded = (): boolean | null => {
    const session = useGlobalSessionsStore.getState().entityById.get(sessionId);
    return session ? normalizePath(resolveGlobalSessionDirectory(session)) === directory : null;
  };
  const initial = recorded();
  if (initial !== false) { resolve(true); return; }
  const finish = (value: boolean) => { clearTimeout(timer); stop(); resolve(value); };
  const timer = setTimeout(() => finish(false), ADMISSION_WAIT_MS);
  const stop = useGlobalSessionsStore.subscribe((state, previous) => {
    if (state.entityById !== previous.entityById && recorded() !== false) finish(true);
  });
});

const pending = new Map<string, { sessionIds: Map<string, boolean>; request: Promise<string | null> }>();
let generation = 0;
subscribeRuntimeEndpointWillChange(() => { generation += 1; pending.clear(); });

/** A discovered directory is admitted through the project it belongs to, without a trust prompt. */
const tryAdmitSession = (sessionId: string, directory: string): Promise<string | null> => {
  const normalized = normalizePath(directory);
  if (!normalized) return Promise.resolve(null);
  if (isSessionAdmitted(normalized)) return Promise.resolve(normalized);
  const runtimeKey = getRuntimeKey();
  const version = generation;
  const key = `${runtimeKey}:${normalized}`;
  const existing = pending.get(key);
  const indexed = useGlobalSessionsStore.getState().entityById.has(sessionId);
  if (existing) { existing.sessionIds.set(sessionId, indexed); return existing.request; }
  const sessionIds = new Map([[sessionId, indexed]]);
  const currentSession = (canonical: string | null = null): string | null => {
    if (runtimeKey !== getRuntimeKey() || version !== generation) return null;
    for (const [id, wasIndexed] of sessionIds) {
      const session = useGlobalSessionsStore.getState().entityById.get(id);
      if (!session) {
        if (!wasIndexed) return id;
        continue;
      }
      const recorded = normalizePath(resolveGlobalSessionDirectory(session));
      if (recorded === normalized || (canonical !== null && recorded === canonical)) return id;
    }
    return null;
  };
  const request = (async () => {
    await ensureChatsRootDirectory();
    if (!currentSession()) return null;
    const currentId = currentSession();
    if (!currentId) return null;
    if (isSessionAdmitted(normalized) || nestedSessionProject(currentId, normalized)) return normalized;
    const adopted = await useProjectsStore.getState().adoptSessionProject(currentId, normalized, () => currentSession() !== null);
    if (!adopted) return null;
    const confirmed = normalized;
    if (confirmed !== normalized && !await waitUntilRecordedIn(currentId, confirmed)) return null;
    if (!isSessionAdmitted(confirmed)) await waitUntilAdmitted(confirmed);
    return isSessionAdmitted(confirmed) ? confirmed : null;
  })().finally(() => { if (pending.get(key)?.request === request) pending.delete(key); });
  pending.set(key, { sessionIds, request });
  return request;
};

const RETRY_DELAYS = [1000, 2000, 4000];
type AdmissionAttempt = { sessionId: string; retries: number; timer: ReturnType<typeof setTimeout> | null };

export const subscribeSessionAdmission = (): (() => void) => {
  let disposed = false;
  const runtimeKey = getRuntimeKey();
  const version = generation;
  const attempted = new Map<string, AdmissionAttempt>();
  const current = () => !disposed && runtimeKey === getRuntimeKey() && version === generation;
  const forgetAttempt = (directory: string) => {
    const attempt = attempted.get(directory);
    if (attempt && attempt.timer !== null) clearTimeout(attempt.timer);
    attempted.delete(directory);
  };
  const check = (directory: string, attempt: AdmissionAttempt) => {
    if (!current() || attempted.get(directory) !== attempt) return;
    void tryAdmitSession(attempt.sessionId, directory).then(() => {
      if (attempted.get(directory) === attempt) attempted.delete(directory);
      gateSelection();
    }, (error) => {
      if (!current() || attempted.get(directory) !== attempt) return;
      console.warn('[session-admission] Could not register the session project:', error);
      const delay = RETRY_DELAYS[attempt.retries++];
      if (delay === undefined) { attempted.delete(directory); return; }
      attempt.timer = setTimeout(() => { attempt.timer = null; check(directory, attempt); }, delay);
    });
  };
  const stopMoves = subscribeGlobalSessionMoves(({ sessionId, from, to }) => {
    if (!current() || !isSessionAdmitted(from) || isSessionAdmitted(to)) return;
    forgetAttempt(to);
    const attempt: AdmissionAttempt = { sessionId, retries: 0, timer: null };
    attempted.set(to, attempt);
    check(to, attempt);
  });
  let parked: { id: string; revision: number } | null = null;
  const gateSelection = () => {
    if (!current()) return;
    const ui = useSessionUIStore.getState();
    const global = useGlobalSessionsStore.getState();
    const records = global.entityById;
    if (parked) {
      const record = records.get(parked.id);
      const directory = record ? resolveGlobalSessionDirectory(record) : null;
      // Any navigation since replaces the parked session; keep waiting while
      // cold discovery has not yet indexed it or resolved its directory.
      if (ui.currentSessionId || parked.revision !== getAdmissionNavigationRevision()) parked = null;
      else if (directory && (isSessionAdmitted(directory) || nestedSessionProject(parked.id, directory) || record?.archivedAt)) {
        const { id } = parked;
        parked = null;
        void ui.setCurrentSession(id, directory);
        return;
      } else if (global.hasLoaded && !record) {
        parked = null;
      }
    }
    const selectedRecord = ui.currentSessionId ? records.get(ui.currentSessionId) : null;
    const selectedDirectory = selectedRecord ? resolveGlobalSessionDirectory(selectedRecord) : ui.currentSessionDirectory;
    if (ui.currentSessionId && selectedDirectory && !selectedRecord?.archivedAt && !isSessionAdmitted(selectedDirectory) && !nestedSessionProject(ui.currentSessionId, selectedDirectory) && !admittedLineageDirectory(ui.currentSessionId)) {
      const id = ui.currentSessionId;
      ui.setCurrentSession(null);
      parked = { id, revision: getAdmissionNavigationRevision() };
    }
  };
  const stopSessions = useGlobalSessionsStore.subscribe((state, previous) => {
    if (state.entityById !== previous.entityById) gateSelection();
  });
  const stopProjects = useProjectsStore.subscribe((state, previous) => { if (state.projects !== previous.projects) gateSelection(); });
  const stopUI = useSessionUIStore.subscribe((state, previous) => {
    if (state.currentSessionId !== previous.currentSessionId || state.currentSessionDirectory !== previous.currentSessionDirectory) gateSelection();
  });
  const stopWorktree = useSessionWorktreeStore.subscribe((state, previous) => {
    if (state.availableWorktreesByProject !== previous.availableWorktreesByProject || state.nestedSessionOwners !== previous.nestedSessionOwners) gateSelection();
  });
  gateSelection();
  return () => {
    disposed = true;
    for (const directory of attempted.keys()) forgetAttempt(directory);
    stopMoves(); stopSessions(); stopProjects(); stopUI(); stopWorktree();
  };
};
