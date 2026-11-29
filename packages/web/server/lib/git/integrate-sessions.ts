import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

export interface IntegrateSessionInfo {
  sessionId: string;
  rootSessionId: string;
  directory: string;
  activeRunId: string | null;
}

export interface IntegrateSessionsDependencies {
  listSessionsInWorkspaces(roots: readonly string[], signal?: AbortSignal): Promise<IntegrateSessionInfo[]>;
  abortRun(sessionId: string, runId: string, signal?: AbortSignal): Promise<void>;
  relocateSession(rootSessionId: string, destinationDirectory: string, signal?: AbortSignal): Promise<void>;
  listProjects(): Promise<readonly string[]>;
}

export interface IntegrateSessionsMove {
  moved: number;
  remaining: number;
  destination: string | null;
}

const MOVE_DEADLINE_MS = 20_000;
const MOVE_SETTLE_MS = 4_000;
const POLL_MS = 250;
const REQUEST_TIMEOUT_MS = 10_000;

const bounded = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS);

let dependencies: IntegrateSessionsDependencies | null = null;
let resumeProject: ((directory: string) => void) | null = null;

export const onIntegrateSessionsReady = (resume: (directory: string) => void) => {
  resumeProject = resume;
};

export const configureIntegrateSessions = (next: IntegrateSessionsDependencies | null) => {
  dependencies = next;
  void next?.listProjects().then((projects) => projects.forEach((project) => resumeProject?.(project)), () => undefined);
};

export const listIntegrateProjects = async () => (dependencies ? dependencies.listProjects() : []);

export const isInside = (root: string, directory: string) => {
  const relative = path.relative(root, directory);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

export const moveSessionsOut = async (
  roots: readonly string[],
  resolveDestination: (relativeDirectory: string) => Promise<string>,
  assertReachable: () => Promise<void>,
): Promise<IntegrateSessionsMove> => {
  if (!dependencies) return { moved: 0, remaining: 0, destination: null };
  const currentDeps = dependencies;
  const deadline = Date.now() + MOVE_DEADLINE_MS;
  const handled = new Set<string>();
  const requestedAt = new Map<string, number>();
  let destination: string | null = null;
  for (; ;) {
    const sessions = await currentDeps.listSessionsInWorkspaces(roots, bounded());
    const remainingRoots = new Set(sessions.map((session) => session.rootSessionId));
    const moved = [...handled].filter((id) => !remainingRoots.has(id)).length;
    if (sessions.length === 0 || Date.now() >= deadline) return { moved, remaining: sessions.length, destination };

    const activeByRoot = new Map<string, Array<{ sessionId: string; runId: string }>>();
    const byRoot = new Map<string, IntegrateSessionInfo>();
    for (const session of sessions) {
      handled.add(session.rootSessionId);
      if (session.sessionId === session.rootSessionId || !byRoot.has(session.rootSessionId)) {
        byRoot.set(session.rootSessionId, session);
      }
      if (session.activeRunId !== null) {
        const active = activeByRoot.get(session.rootSessionId) ?? [];
        active.push({ sessionId: session.sessionId, runId: session.activeRunId });
        activeByRoot.set(session.rootSessionId, active);
      }
    }

    for (const [rootSessionId, session] of byRoot) {
      if (Date.now() - (requestedAt.get(rootSessionId) ?? 0) < MOVE_SETTLE_MS) continue;
      const root = roots.find((candidate) => isInside(candidate, session.directory)) ?? session.directory;
      destination = await resolveDestination(path.relative(root, session.directory));
      await assertReachable();
      const active = activeByRoot.get(rootSessionId);
      if (active && active.length > 0) {
        for (const run of active) await currentDeps.abortRun(run.sessionId, run.runId, bounded()).catch(() => undefined);
        continue;
      }
      requestedAt.set(rootSessionId, Date.now());
      await currentDeps.relocateSession(rootSessionId, destination, bounded()).catch((error) => {
        console.warn(`Failed to move session ${rootSessionId} out of the temporary checkout:`, error instanceof Error ? error.message : error);
      });
    }
    await delay(POLL_MS);
  }
};

const projectsSchema = z.object({ projects: z.array(z.object({ path: z.string().min(1) })).catch([]) }).catch({ projects: [] });

export const readProjectPaths = <Settings>(readSettings: () => Promise<Settings>) => async () =>
  projectsSchema.parse(await readSettings()).projects.map((project) => project.path);
