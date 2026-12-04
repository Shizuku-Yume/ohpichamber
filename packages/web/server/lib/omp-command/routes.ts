import { z } from 'zod';
import type { Application, Response } from '../shared/http-contracts.js';
import { problem } from '../shared/http-problem.js';
import type {
  OmpCommandContext,
  OmpCommandState,
} from './index.js';
import {
  getOmpCommandState,
  installOmpCommand,
  removeOmpCommand,
  OmpCommandError,
} from './index.js';

export const OMP_COMMAND_STATE_PATH = '/api/ohpichamber/omp-command/state';
export const OMP_COMMAND_INSTALL_PATH = '/api/ohpichamber/omp-command/install';
export const OMP_COMMAND_REMOVE_PATH = '/api/ohpichamber/omp-command/remove';

export interface OmpCommandRouteDependencies {
  buildContext: () => OmpCommandContext | null;
}

class OmpCommandRuntimeUnavailableError extends Error {
  constructor() {
    super('The bundled Agent runtime is not available on this install');
    this.name = 'OmpCommandRuntimeUnavailableError';
  }
}

const StateSchema = z.enum(['installed', 'outdated', 'absent', 'other-omp', 'foreign-file', 'path-missing']);

const OmpCommandStateSchema = z.looseObject({
  state: StateSchema,
  launcherPath: z.string(),
  binDir: z.string(),
  otherOmpPath: z.string().optional(),
  pathHint: z.string().optional(),
  installedVersion: z.string().optional(),
  runtimeVersion: z.string(),
});

type SerializedState = z.infer<typeof OmpCommandStateSchema>;

const serializeState = (state: OmpCommandState): SerializedState => {
  const serialized: SerializedState = {
    state: state.state,
    launcherPath: state.launcherPath,
    binDir: state.binDir,
    runtimeVersion: state.runtimeVersion,
  };
  if (state.otherOmpPath !== undefined) serialized.otherOmpPath = state.otherOmpPath;
  if (state.pathHint !== undefined) serialized.pathHint = state.pathHint;
  if (state.installedVersion !== undefined) serialized.installedVersion = state.installedVersion;
  return serialized;
};

const readState = async (buildContext: () => OmpCommandContext | null): Promise<SerializedState> => {
  const context = buildContext();
  if (!context) throw new OmpCommandRuntimeUnavailableError();
  const state = await getOmpCommandState(context);
  return OmpCommandStateSchema.parse(serializeState(state));
};

const ErrorMessageSchema = z.object({ message: z.string() });

const errorStatus = (cause: unknown): number => {
  if (cause instanceof OmpCommandRuntimeUnavailableError) return 503;
  if (cause instanceof OmpCommandError) {
    if (cause.code === 'runtime-copy-not-ready') return 503;
    if (cause.code === 'foreign-file') return 409;
  }
  return 500;
};

const respondError = (res: Response, cause: unknown, fallback: string): void => {
  const parsed = cause instanceof Error ? ErrorMessageSchema.safeParse({ message: cause.message }) : { success: false as const };
  const status = errorStatus(cause);
  problem(res, status, status === 409 ? 'CONFLICT' : 'OPERATION_FAILED', parsed.success ? parsed.data.message : fallback, { title: 'Host operation failed' });
};

export const registerOmpCommandRoutes = (app: Application, dependencies: OmpCommandRouteDependencies): void => {
  const { buildContext } = dependencies;

  app.get(OMP_COMMAND_STATE_PATH, async (_req, res) => {
    try {
      res.json(await readState(buildContext));
    } catch (error) {
      respondError(res, error, 'Failed to read the omp command state');
    }
  });

  app.post(OMP_COMMAND_INSTALL_PATH, async (_req, res) => {
    try {
      const context = buildContext();
      if (!context) throw new OmpCommandRuntimeUnavailableError();
      await installOmpCommand(context);
      res.json(await readState(buildContext));
    } catch (error) {
      respondError(res, error, 'Failed to install the omp command');
    }
  });

  app.post(OMP_COMMAND_REMOVE_PATH, async (_req, res) => {
    try {
      const context = buildContext();
      if (!context) throw new OmpCommandRuntimeUnavailableError();
      await removeOmpCommand(context);
      res.json(await readState(buildContext));
    } catch (error) {
      respondError(res, error, 'Failed to remove the omp command');
    }
  });
};
