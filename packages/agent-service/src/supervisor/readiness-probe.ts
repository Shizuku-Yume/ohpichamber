import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkerRegistry } from './workers.ts';

export const probeWorkerReadiness = async (workers: WorkerRegistry): Promise<void> => {
  let profile: string | undefined;
  try {
    profile = await mkdtemp(join(tmpdir(), 'ohpichamber-agent-ready-'));
    const cwd = join(profile, 'workspace');
    const agentDirectory = join(profile, 'agent');
    const sessionsDirectory = join(profile, 'sessions');
    await Promise.all([cwd, agentDirectory, sessionsDirectory].map(path => mkdir(path, { mode: 0o700 })));
    const rootSessionId = randomUUID();
    await workers.start({
      rootSessionId, projectId: randomUUID(), workspaceId: randomUUID(), cwd, agentDirectory, sessionsDirectory,
      env: { HOME: profile, XDG_CONFIG_HOME: join(profile, 'config'), XDG_DATA_HOME: join(profile, 'data') },
    });
    if (!await workers.stop(rootSessionId, { cooperativeGraceMs: process.platform === 'win32' ? 1_000 : 0 })) throw new Error('SDK readiness disposal failed');
  } finally {
    if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => { });
  }
};
