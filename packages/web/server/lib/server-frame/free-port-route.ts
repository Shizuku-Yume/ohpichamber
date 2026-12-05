import { createServer } from 'node:net';
import { z } from 'zod';
import { problem } from '../shared/http-problem.js';
import type { Application, RequestHandler } from '../shared/http-contracts.js';

export const FREE_PORT_PATH = '/api/system/free-port';

export interface FreePortRouteDependencies {
  app: Application;
  requireAuth: RequestHandler;
}

const addressPortSchema = z.object({ port: z.number() });

const allocateLoopbackPort = async () => {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      try {
        const parsedAddress = addressPortSchema.safeParse(server.address());
        const port = parsedAddress.success ? parsedAddress.data.port : 0;
        server.close(() => {
          resolve(port);
        });
      } catch (error) {
        try {
          server.close();
        } catch {
          void 0;
        }
        reject(error);
      }
    });
  });
};

export const registerFreePortRoute = ({ app, requireAuth }: FreePortRouteDependencies) => {
  app.get(FREE_PORT_PATH, requireAuth, async (_req, res) => {
    try {
      const port = await allocateLoopbackPort();
      if (!Number.isFinite(port) || port <= 0) {
        return problem(res, 500, 'OPERATION_FAILED', 'Failed to allocate port', { title: 'Host operation failed' });
      }
      return res.json({ port });
    } catch (error) {
      console.error('Failed to allocate a loopback port:', error);
      return problem(res, 500, 'OPERATION_FAILED', 'Failed to allocate port', { title: 'Host operation failed' });
    }
  });
};
