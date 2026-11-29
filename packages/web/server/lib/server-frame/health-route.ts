import { z } from 'zod';
import type { Application, Request } from '../shared/http-contracts.js';

export interface HealthSnapshot {
  agentService?: {
    ompVersion?: string | null;
    phase?: string;
    ready?: boolean;
    status?: string;
    pid?: number | null;
    port?: number | null;
  };
  desktopNotifyEnabled?: boolean;
  planModeExperimentalEnabled?: boolean;
  apiOnly?: boolean;
}

export interface HealthCompatibility {
  apiVersion: number;
  minClientApiVersion: number;
  capabilities: readonly string[];
}

export interface HealthRouteDependencies {
  app: Application;
  getHealthSnapshot: () => HealthSnapshot;
  resolveServerId: () => Promise<string | null>;
  openchamberVersion: string;
  runtimeName: string;
  compatibility: HealthCompatibility;
  isLocalPeer: (req: Request) => boolean;
}
interface HealthLiveness {
  status: string;
  timestamp: string;
  openchamberVersion: string;
  runtime: string;
  compatibility: HealthCompatibility;
  serverId?: string;
}


const publicHealthSchema = z.object({});

export const registerHealthRoute = ({
  app,
  getHealthSnapshot,
  resolveServerId,
  openchamberVersion,
  runtimeName,
  compatibility,
  isLocalPeer,
}: HealthRouteDependencies) => {
  app.get('/health', async (req, res) => {
    const serverId = await resolveServerId();
    const liveness: HealthLiveness = {
      status: 'ok',
      timestamp: new Date().toISOString(),
      openchamberVersion,
      runtime: runtimeName,
      compatibility,
    };
    if (serverId) liveness.serverId = serverId;
    const snapshot = getHealthSnapshot();
    if (isLocalPeer(req)) {
      return res.json({ ...liveness, ...snapshot });
    }
    return res.json({ ...liveness, ...publicHealthSchema.parse(snapshot) });
  });
};
