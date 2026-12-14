import { z } from 'zod';
import { configureIntegrateSessions, isInside, readProjectPaths, type IntegrateSessionInfo } from './lib/git/integrate-sessions.js';
import type { createEnvironmentRuntime } from './lib/environment/runtime.js';
import type { createHostAgentScopeRuntime } from './lib/host/agent-scope-runtime.js';
import { createHostAgentRuntime, type HostAgentRuntimeOptions } from './lib/host/agent-runtime.js';
import type { createHostSessionState } from './lib/host/session-state.js';
import type { createCanonicalSessionService } from './lib/ohpichamber-sessions/canonical-session-service.js';
import type { createSettingsRuntime } from './lib/settings/settings-runtime.js';
import type { SettingsDocument } from './lib/settings/settings-helpers.js';

type ReadSettings = ReturnType<typeof createSettingsRuntime>['readSettingsFromDiskMigrated'];

interface RuntimeHostAgentDependencies {
 dataDir: string;
 scopeRuntime: HostAgentRuntimeOptions['scopeRuntime'];
 resolveHostTools: NonNullable<HostAgentRuntimeOptions['resolveHostTools']>;
 getEnvironmentForDirectory: ReturnType<typeof createEnvironmentRuntime>['forDirectory'];
 readSettingsFromDiskMigrated: ReadSettings;
 invokeHostAction: NonNullable<HostAgentRuntimeOptions['invokeHostAction']>;
}

export function createRuntimeHostAgent({
 dataDir,
 scopeRuntime,
 resolveHostTools,
 getEnvironmentForDirectory,
 readSettingsFromDiskMigrated,
 invokeHostAction,
}: RuntimeHostAgentDependencies) {
 return createHostAgentRuntime({
  dataDir,
  scopeRuntime,
  bunPath: process.env.OHPICHAMBER_BUN,
  entrypoint: process.env.OHPICHAMBER_AGENT_SERVICE_ENTRYPOINT,
  resolveHostTools,
  getEnvironmentForDirectory: async (directory: string) => {
   const environment = await getEnvironmentForDirectory(directory) ?? {};
   const settings: SettingsDocument | null = await readSettingsFromDiskMigrated().catch(() => null);
   const checker = settings?.sessionGoalChecker === 'small-model' ? 'small-model' : 'classifier';
   const parsedMaxTurns = z.number().int().safeParse(settings?.sessionGoalMaxAutoTurns);
   const maxTurns = parsedMaxTurns.success && Number.isSafeInteger(parsedMaxTurns.data)
    ? parsedMaxTurns.data
    : 20;
   return {
    ...environment,
    OHPICHAMBER_SESSION_GOAL_CHECKER: checker,
    OHPICHAMBER_SESSION_GOAL_MAX_AUTO_TURNS: String(maxTurns),
    OHPICHAMBER_PLAN_ALLOW_AGENTS: settings?.planModeAllowAgents === true ? 'true' : 'false',
   };
  },
  invokeHostAction,
 });
}

interface RuntimeIntegrateSessionsDependencies {
 agentScopeStore: Pick<ReturnType<typeof createHostSessionState>['agentScopeStore'], 'listWorkspaces'>;
 agentScopeRuntime: Pick<ReturnType<typeof createHostAgentScopeRuntime>, 'resolveWorkspaceDirectory'>;
 ohPiChamberSessionService: Pick<ReturnType<typeof createCanonicalSessionService>, 'list' | 'control' | 'relocate'>;
 readSettingsFromDiskMigrated: ReadSettings;
}

export function connectRuntimeIntegrateSessions({
 agentScopeStore,
 agentScopeRuntime,
 ohPiChamberSessionService,
 readSettingsFromDiskMigrated,
}: RuntimeIntegrateSessionsDependencies) {
 configureIntegrateSessions({
  listSessionsInWorkspaces: async (roots, signal) => {
   const { items: workspaces } = await agentScopeStore.listWorkspaces();
   const matching = workspaces.filter((workspace) => roots.some((root) => isInside(root, workspace.cwd)));
   const found: IntegrateSessionInfo[] = [];
   for (const workspace of matching) {
    const { items, errors } = await ohPiChamberSessionService.list(workspace.workspaceId, signal === undefined ? {} : { signal });
    if (Object.keys(errors).length > 0) {
     throw new Error(`Unable to inspect sessions in ${workspace.cwd}`);
    }
    for (const session of items) {
     found.push({
      sessionId: session.sessionId,
      rootSessionId: session.rootSessionId,
      directory: workspace.cwd,
      activeRunId: session.activeRunId,
     });
    }
   }
   return found;
  },
  abortRun: async (sessionId, runId) => {
   await ohPiChamberSessionService.control(sessionId, { type: 'abort', runId });
  },
  relocateSession: async (rootSessionId, destinationDirectory) => {
   const destination = await agentScopeRuntime.resolveWorkspaceDirectory(destinationDirectory);
   if (!destination) {
    throw new Error(`Destination workspace was not found for ${destinationDirectory}`);
   }
   await ohPiChamberSessionService.relocate(rootSessionId, { workspaceId: destination.workspaceId });
  },
  listProjects: readProjectPaths(() => readSettingsFromDiskMigrated()),
 });
}
