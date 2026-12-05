import { EnvironmentPatchError, isProjectId, parseProjectPatch, parseUserPatch } from './store.js';
import type { EnvironmentStore } from './store.js';
import type { EnvironmentRuntime } from './runtime.js';
import type { Response } from '../shared/http-contracts.js';
import { problem } from '../shared/http-problem.js';
import { redactGitText } from '../git/redaction.js';

type ProjectView = ReturnType<EnvironmentStore['describeProject']> & { status: ReturnType<EnvironmentRuntime['projectStatus']> };
type EnvironmentResponseBody = ReturnType<EnvironmentStore['describeUser']> | ProjectView;
type EnvironmentResponse = Response<EnvironmentResponseBody>;
type EnvironmentRequest = { params: { projectId: string }; body: unknown };
type EnvironmentHandler = (req: EnvironmentRequest, res: EnvironmentResponse) =>
  EnvironmentResponse | undefined | Promise<EnvironmentResponse | undefined>;
export interface EnvironmentRouteApp {
  get: (path: string, handler: EnvironmentHandler) => void;
  put: (path: string, handler: EnvironmentHandler) => void;
  post: (path: string, handler: EnvironmentHandler) => void;
}

export const registerEnvironmentRoutes = (app: EnvironmentRouteApp, { store, runtime, listProjects }: {
  store: EnvironmentStore;
  runtime: Pick<EnvironmentRuntime, 'projectStatus' | 'invalidateProject' | 'reloadProject'>;
  listProjects: () => Promise<{ id: string; path: string }[]>;
}) => {
  const respondWithError = (res: EnvironmentResponse, cause: unknown, fallback: string) => {
    if (cause instanceof EnvironmentPatchError) return problem(res, 400, 'INVALID_REQUEST', cause.message);
    console.error(fallback, redactGitText(cause));
    return problem(res, 500, 'OPERATION_FAILED', fallback, { title: 'Host operation failed' });
  };

  const projectView = (projectId: string) => ({
    ...store.describeProject(projectId),
    status: runtime.projectStatus(projectId),
  });

  const requireProjectId = (req: EnvironmentRequest, res: EnvironmentResponse) => {
    const { projectId } = req.params;
    if (isProjectId(projectId)) return projectId;
    problem(res, 400, 'INVALID_REQUEST', 'Invalid project id');
    return null;
  };

  app.get('/api/environment', (_req, res) => {
    try {
      return res.json(store.describeUser());
    } catch (error) {
      return respondWithError(res, error, 'Failed to read environment variables');
    }
  });

  app.put('/api/environment', async (req, res) => {
    try {
      return res.json(await store.updateUser(parseUserPatch(req.body)));
    } catch (error) {
      return respondWithError(res, error, 'Failed to save environment variables');
    }
  });

  app.get('/api/environment/projects/:projectId', (req, res) => {
    const projectId = requireProjectId(req, res);
    if (!projectId) return undefined;
    try {
      return res.json(projectView(projectId));
    } catch (error) {
      return respondWithError(res, error, 'Failed to read project environment');
    }
  });

  app.put('/api/environment/projects/:projectId', async (req, res) => {
    const projectId = requireProjectId(req, res);
    if (!projectId) return undefined;
    try {
      await store.updateProject(projectId, parseProjectPatch(req.body));
      runtime.invalidateProject(projectId);
      return res.json(projectView(projectId));
    } catch (error) {
      return respondWithError(res, error, 'Failed to save project environment');
    }
  });

  app.post('/api/environment/projects/:projectId/reload', async (req, res) => {
    const projectId = requireProjectId(req, res);
    if (!projectId) return undefined;
    try {
      const project = (await listProjects()).find((entry) => entry.id === projectId);
      if (!project) return problem(res, 404, 'NOT_FOUND', 'Project not found');
      await runtime.reloadProject(projectId, project.path);
      return res.json(projectView(projectId));
    } catch (error) {
      return respondWithError(res, error, 'Failed to run the environment command');
    }
  });
};
