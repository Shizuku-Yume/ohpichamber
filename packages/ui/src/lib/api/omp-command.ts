import { z } from 'zod';
import { runtimeFetch } from '@/lib/runtime-fetch';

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
    let serverCause: string | null = null;
    try {
      const body: unknown = await response.json();
      const parsed = z.object({ error: z.string() }).safeParse(body);
      if (parsed.success) serverCause = parsed.data.error;
    } catch {
      void 0;
    }
    throw serverCause === null ? new Error() : new Error(serverCause);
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
