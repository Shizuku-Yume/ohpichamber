import { asNonEmptyString, isString } from '../shared/guards.js';
import type { ControlInput } from './contracts.js';
import { OhPiChamberControlError } from './error.js';
import type {
  ControlProjectsListing,
  ControlScope,
  ControlWorkspaceScopesListing,
  OhPiChamberControlDependencies,
} from './service-types.js';

export const assertSingleScope = (input: ControlInput): void => {
  const projectId = asNonEmptyString(input.projectId);
  const directory = asNonEmptyString(input.directory);
  const workspaceId = asNonEmptyString(input.workspaceId);
  if ((projectId && directory) || (workspaceId && (projectId || directory))) {
    throw new OhPiChamberControlError('Provide only one workspaceId, projectId, or directory', 400);
  }
};

type ScopeDependencies = Pick<OhPiChamberControlDependencies,
  'listProjects' | 'listWorkspaceScopes' | 'resolveWorkspaceScope' | 'resolveSessionScope' | 'sessionService'
>;

export const createControlScopes = ({
  listProjects, listWorkspaceScopes, resolveWorkspaceScope, resolveSessionScope, sessionService,
}: ScopeDependencies) => {
  const projects = async (): Promise<ControlProjectsListing> => {
    const result = await listProjects();
    if (!result || !Array.isArray(result.items) || !result.errors) {
      throw new OhPiChamberControlError('Invalid project listing', 500);
    }
    return result;
  };

  const workspaceScopes = async (): Promise<ControlWorkspaceScopesListing> => {
    const result = await listWorkspaceScopes();
    if (!result || !Array.isArray(result.items) || !result.errors) {
      throw new OhPiChamberControlError('Invalid workspace scope listing', 500);
    }
    return result;
  };

  const resolveProjectDirectory = async (projectId: string): Promise<string> => {
    const listed = await projects();
    const project = listed.items.find((entry) => entry.projectId === projectId);
    const workspaceId = project?.workspaceIds?.[0];
    if (!workspaceId) throw new OhPiChamberControlError('Project not found', 404);
    return sessionService.resolveDirectory({ workspaceId });
  };

  const resolveWorkspaceFor = async (
    input: ControlInput = {},
    contextSessionId = '',
    contextDirectory = '',
  ): Promise<ControlScope> => {
    assertSingleScope(input);
    const explicitWorkspaceId = asNonEmptyString(input.workspaceId);
    if (explicitWorkspaceId) {
      const scope = await resolveWorkspaceScope(explicitWorkspaceId);
      if (!scope) throw new OhPiChamberControlError('Workspace was not found', 404);
      return scope;
    }
    const sessionId = asNonEmptyString(contextSessionId);
    const explicitProjectId = asNonEmptyString(input.projectId);
    const explicitDirectory = asNonEmptyString(input.directory);
    if (sessionId && !explicitProjectId && !explicitDirectory) {
      const scope = await resolveSessionScope(sessionId);
      if (!scope) throw new OhPiChamberControlError('Session scope was not found', 404);
      return scope;
    }
    const directory = explicitDirectory || asNonEmptyString(contextDirectory);
    const listed = await workspaceScopes();
    let workspaceIds = listed.items.map((item) => item.workspaceId).filter((id) => isString(id));
    if (explicitProjectId) {
      const projectListing = await projects();
      const project = projectListing?.items?.find((item) => item?.projectId === explicitProjectId);
      workspaceIds = Array.isArray(project?.workspaceIds) ? [...project.workspaceIds] : [];
    }
    for (const workspaceId of workspaceIds) {
      const scope = await resolveWorkspaceScope(workspaceId);
      if (scope && (!explicitProjectId || scope.projectId === explicitProjectId) && (!directory || scope.cwd === directory)) {
        return scope;
      }
    }
    throw new OhPiChamberControlError('Workspace scope was not found', 404);
  };

  const resolveReadScope = async (
    input: ControlInput,
    contextDirectory: ControlInput['directory'],
    contextSessionId: string | null | undefined,
    sessionID = '',
  ): Promise<ControlScope> => {
    assertSingleScope(input);
    const actual = sessionID ? await resolveSessionScope(sessionID) : null;
    if (sessionID && !actual) throw new OhPiChamberControlError('Session scope was not found', 404);
    if (actual && !asNonEmptyString(input.projectId) && !asNonEmptyString(input.directory) && !asNonEmptyString(input.workspaceId)) {
      return actual;
    }
    const requested = await resolveWorkspaceFor(input, contextSessionId ?? '', asNonEmptyString(contextDirectory) ?? '');
    if (!actual) return requested;
    if ((asNonEmptyString(input.projectId) && actual.projectId !== input.projectId)
      || (asNonEmptyString(input.directory) && actual.cwd !== input.directory)
      || (requested.workspaceId && actual.workspaceId !== requested.workspaceId)) {
      throw new OhPiChamberControlError('Session is outside the requested scope', 403);
    }
    return actual;
  };

  const resolveSessionDirectory = async (sessionID: string): Promise<string | null> => {
    try {
      const scope = await resolveSessionScope(sessionID);
      return asNonEmptyString(scope?.cwd) || null;
    } catch {
      return null;
    }
  };

  return { projects, resolveProjectDirectory, resolveWorkspaceFor, resolveReadScope, resolveSessionDirectory };
};
