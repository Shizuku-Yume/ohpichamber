import { isRecord as isObjectRecord } from '../shared/guards.js';
import { z } from 'zod';
import { createProjectIdFromPath } from './project-id.js';
import { actionPlatformOf, isProjectSetupValidationError } from './project-setup.js';
import type { Application, Response } from '../shared/http-contracts.js';
import { problem } from '../shared/http-problem.js';
import type { DirectoryValidation, SessionProject } from './contracts.js';
import type { FormattedSettings, SettingsDocument } from '../settings/settings-helpers.js';
import type { createProjectConfigRuntime } from './project-config.js';

export interface ProjectDirectoryDependencies {
  fsPromises: Pick<typeof import('node:fs/promises'), 'mkdir'>;
  validateDirectoryPath: (directory: string, options?: { fresh?: boolean }) => Promise<DirectoryValidation>;
  readSettingsFromDisk: () => Promise<SettingsDocument>;
  sanitizeProjects: (projects: SettingsDocument[string]) => SessionProject[] | null | undefined;
  persistSettings: (settings: { projects: SessionProject[]; activeProjectId: string; lastDirectory: string }) => Promise<FormattedSettings | SettingsDocument>;
}

export interface ProjectSetupDependencies {
  projectConfigRuntime: Pick<ReturnType<typeof createProjectConfigRuntime>, 'readProjectSetup' | 'updateSharedProjectSetup' | 'updateProjectSetup'>;
}

const hasReadableMessage = (value: unknown): value is { message?: unknown } => value !== null && value !== undefined;

const directoryRequestSchema = z.object({
  path: z.string().trim().catch(''),
  create: z.literal(true).catch(false),
}).catch({ path: '', create: false });

const respondWithError = (res: Response, cause: unknown, fallbackMessage: string) => {
  if (isProjectSetupValidationError(cause) && cause instanceof Error) {
    return problem(res, 400, 'INVALID_REQUEST', cause.message);
  }
  console.error('Project config operation failed:', cause);
  return problem(res, 500, 'OPERATION_FAILED', fallbackMessage, { title: 'Host operation failed' });
};

export const registerProjectDirectoryRoutes = (app: Application, dependencies: ProjectDirectoryDependencies) => {
  const { fsPromises, validateDirectoryPath, readSettingsFromDisk, sanitizeProjects, persistSettings } = dependencies;

  app.post('/api/ohpichamber/directory', async (req, res) => {
    try {
      const { path: requestedPath, create } = directoryRequestSchema.parse(req.body);
      if (!requestedPath) {
        return problem(res, 400, 'INVALID_REQUEST', 'Path is required');
      }

      let validated = await validateDirectoryPath(requestedPath);
      if (create && !validated.ok && validated.reason === 'not-found' && validated.requestedDirectory) {
        await fsPromises.mkdir(validated.requestedDirectory, { recursive: true });
        validated = await validateDirectoryPath(requestedPath, { fresh: true });
      }
      if (!validated.ok) {
        return problem(res, 400, 'INVALID_REQUEST', validated.error);
      }

      const resolvedPath = validated.directory;
      const currentSettings = await readSettingsFromDisk();
      const existingProjects = sanitizeProjects(currentSettings.projects) || [];
      const existing = existingProjects.find((project) => project.path === resolvedPath) || null;

      const nextProjects = existing
        ? existingProjects
        : [
          ...existingProjects,
          {
            id: createProjectIdFromPath(resolvedPath),
            path: resolvedPath,
            addedAt: Date.now(),
            lastOpenedAt: Date.now(),
          },
        ];

      const activeProjectId = existing ? existing.id : createProjectIdFromPath(resolvedPath);

      const updated = await persistSettings({
        projects: nextProjects,
        activeProjectId,
        lastDirectory: resolvedPath,
      });

      return res.json({
        success: true,
        restarted: false,
        path: resolvedPath,
        settings: updated,
      });
    } catch (error) {
      console.error('Failed to update project directory:', error);
      if (!hasReadableMessage(error)) throw new TypeError(`Cannot read properties of ${error} (reading 'message')`);
      return problem(res, 500, 'OPERATION_FAILED', 'Failed to update working directory', { title: 'Host operation failed' });
    }
  });
};

export const registerProjectSetupRoutes = (app: Application, dependencies: ProjectSetupDependencies) => {
  const { projectConfigRuntime } = dependencies;

  app.get('/api/projects/:projectId/config', async (req, res) => {
    try {
      return res.json({ ...await projectConfigRuntime.readProjectSetup(req.params.projectId), platform: actionPlatformOf(process.platform) ?? null });
    } catch (error) {
      return respondWithError(res, error, 'Failed to read project config');
    }
  });

  app.put('/api/projects/:projectId/config/shared', async (req, res) => {
    if (!isObjectRecord(req.body)) {
      return problem(res, 400, 'INVALID_REQUEST', 'Body must be an object');
    }
    try {
      return res.json(await projectConfigRuntime.updateSharedProjectSetup(req.params.projectId, req.body));
    } catch (error) {
      return respondWithError(res, error, 'Failed to save the shared project config');
    }
  });

  app.put('/api/projects/:projectId/config', async (req, res) => {
    if (!isObjectRecord(req.body)) {
      return problem(res, 400, 'INVALID_REQUEST', 'Body must be an object');
    }
    try {
      return res.json(await projectConfigRuntime.updateProjectSetup(req.params.projectId, req.body));
    } catch (error) {
      return respondWithError(res, error, 'Failed to save project config');
    }
  });
};
