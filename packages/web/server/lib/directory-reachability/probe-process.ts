import { spawn } from 'node:child_process';
import os from 'node:os';
import readline from 'node:readline';
import { z } from 'zod';

const PROBE_THREADS = '256';

const PROBE_PROGRAM = `
const fs = require('fs');
const end = () => process.kill(process.pid, 'SIGKILL');
require('readline').createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, path } = JSON.parse(line);
  const answer = (code) => process.stdout.write(JSON.stringify({ id, code }) + '\\n');
  let opened = false;
  try {
    if (process.platform === 'win32') {
      const handle = await fs.promises.open(path, 'r');
      opened = true;
      await handle.close();
    } else {
      const directory = await fs.promises.opendir(path, { bufferSize: 1 });
      opened = true;
      try { await directory.read(); } finally { await directory.close(); }
    }
    answer(null);
  } catch (error) {
    if (opened) return answer('DIRECTORY_UNREACHABLE');
    if (error?.code !== 'ENOTDIR') return answer(error?.code || 'UNKNOWN');
    fs.stat(path, (failure) => answer(failure ? failure.code || 'UNKNOWN' : null));
  }
}).on('close', end);
process.stdout.on('error', end);
`;

const ProbeAnswerSchema = z.object({
  id: z.number(),
  code: z.string().nullable(),
});

export interface ProbeProcess {
  touch: (path: string) => Promise<string | null | undefined>;
  stop: () => void;
}

export type StartProbeProcess = (onExit: (failed: boolean) => void) => ProbeProcess;

export const startProbeProcess: StartProbeProcess = (onExit) => {
  const pending = new Map<number, (code: string | null | undefined) => void>();
  let nextId = 1;
  let stopped = false;
  const child = spawn(process.execPath, ['-e', PROBE_PROGRAM], {
    cwd: os.tmpdir(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', UV_THREADPOOL_SIZE: PROBE_THREADS, NODE_OPTIONS: '' },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  child.unref();
  const killWithParent = () => { child.kill('SIGKILL'); };
  process.once('exit', killWithParent);

  const finish = (failed: boolean) => {
    if (stopped) return;
    stopped = true;
    process.off('exit', killWithParent);
    for (const resolve of pending.values()) resolve(undefined);
    pending.clear();
    onExit(failed);
  };
  child.on('error', () => finish(true));
  child.on('exit', () => finish(true));
  child.stdin.on('error', () => { });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const parsed = ProbeAnswerSchema.safeParse(JSON.parse(line));
    if (!parsed.success) return;
    pending.get(parsed.data.id)?.(parsed.data.code);
    pending.delete(parsed.data.id);
  });

  return {
    touch: (path) => new Promise((resolve) => {
      if (stopped) {
        resolve(undefined);
        return;
      }
      const id = nextId;
      nextId += 1;
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ id, path })}\n`);
    }),
    stop: () => {
      child.kill('SIGKILL');
      finish(false);
    },
  };
};
