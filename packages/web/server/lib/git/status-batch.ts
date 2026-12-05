import { z } from 'zod';
import { HostGitStatusBatchEntrySchema } from '@ohpichamber/agent-contract';
import type { Application } from '../shared/http-contracts.js';
import { parseBody } from '../shared/http-problem.js';
import type { getStatus } from './status.js';

export type NonRepositoryStatus = { current: ''; tracking: null; unborn: false; ahead: 0; behind: 0; aheadBase: null; files: []; isClean: true };
export type StatusBatchDirectoryResult =
  | { isGitRepository: true; status: Awaited<ReturnType<typeof getStatus>> }
  | { isGitRepository: false; status: NonRepositoryStatus };

export type StatusBatchApp = Pick<Application, 'post'>;

const MAX_CONCURRENT_STATUS_READS = 4;

const requestSchema = z.object({
  directories: z.array(z.string().trim().min(1)).min(1).max(200),
  mode: z.literal('light').optional(),
});

export function registerGitStatusBatchRoute(
  app: StatusBatchApp,
  readDirectory: (directory: string, mode: 'light' | undefined) => Promise<StatusBatchDirectoryResult>,
) {
  app.post('/api/git/status/batch', async (req, res) => {
    const parsed = parseBody(requestSchema, req, res);
    if (!parsed) return;
    const directories = [...new Set(parsed.directories)];
    let closed = false;
    let next = 0;
    const onClose = () => { closed = true; };
    res.on('close', onClose);
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const worker = async () => {
      while (!closed && next < directories.length) {
        const directory = directories[next++];
        if (directory === undefined) return;
        let entry;
        try {
          entry = { directory, ...await readDirectory(directory, parsed.mode) };
        } catch (error) {
          if (!hasErrorFields(error)) throw new TypeError(`Cannot read properties of ${String(error)} (reading 'message')`);
          entry = { directory, error: error.message || 'Git status failed', code: error.code ?? null };
        }
        const validated = HostGitStatusBatchEntrySchema.safeParse(entry);
        if (!validated.success) {
          console.error(`Git status batch entry for ${directory} violates the wire contract:`, validated.error);
          entry = { directory, error: 'The git status could not be read.', code: null };
        }
        if (closed) return;
        if (!res.write(`${JSON.stringify(entry)}\n`)) {
          await new Promise<void>((resolve) => {
            const done = () => {
              res.off('drain', done);
              res.off('close', done);
              resolve();
            };
            res.once('drain', done);
            res.once('close', done);
          });
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_STATUS_READS, directories.length) }, worker));
      if (!closed) res.end();
    } finally {
      res.off('close', onClose);
    }
  });
}

const hasErrorFields = (value: unknown): value is { message?: unknown; code?: unknown } =>
  value !== null && value !== undefined;
