import { z } from 'zod';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { readHostProblem } from '@/lib/hostProblem';

const OmpCommandStateSchema = z.looseObject({
  state: z.enum(['installed', 'outdated', 'absent', 'other-omp', 'foreign-file', 'path-missing']),
  launcherPath: z.string(),
  binDir: z.string(),
  otherOmpPath: z.string().optional(),
  pathHint: z.string().optional(),
  installedVersion: z.string().optional(),
  runtimeVersion: z.string(),
});

export type OmpCommandState = z.infer<typeof OmpCommandStateSchema>;

const requestOmpCommand = async (path: string, init?: RequestInit): Promise<OmpCommandState> => {
  const response = await runtimeFetch(path, {
    ...init,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    const problem = await readHostProblem(response);
    throw problem === undefined ? new Error() : new Error(problem.detail);
  }
  const data: unknown = await response.json();
  return OmpCommandStateSchema.parse(data);
};

export const fetchOmpCommandState = (): Promise<OmpCommandState> =>
  requestOmpCommand('/api/ohpichamber/omp-command/state', { method: 'GET' });

export const installOmpCommand = (): Promise<OmpCommandState> =>
  requestOmpCommand('/api/ohpichamber/omp-command/install', { method: 'POST' });

export const removeOmpCommand = (): Promise<OmpCommandState> =>
  requestOmpCommand('/api/ohpichamber/omp-command/remove', { method: 'POST' });
