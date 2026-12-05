import { HostGitStatusBatchEntrySchema } from '@ohpichamber/agent-contract';
import type { GitStatus } from '../api/types';
import { runtimeFetch } from '../runtime-fetch';
import { getRuntimeKey, subscribeRuntimeEndpointWillChange } from '../runtime-switch';
import { GIT_REPOSITORY_UNREADABLE, GitRepositoryUnreadableError } from '../gitRepositoryUnreadable';


type Read = {
  directory: string;
  mode?: 'light';
  runtime: string;
  single: (signal: AbortSignal) => Promise<GitStatus>;
  resolve: (result: { status: GitStatus; isGitRepository?: boolean }) => void;
  reject: (error: Error) => void;
};
let pending: Read[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
const active = new Set<AbortController>();
const withoutBatchRoute = new Set<string>();
const serverKey = (read: Read) => read.runtime;

const lacksBatchRoute = (response: Response) =>
  response.status === 404 || response.status === 405
  || (response.ok && (response.headers.get('content-type') ?? '').includes('text/html'));

subscribeRuntimeEndpointWillChange(({ runtimeKey, previousRuntimeKey }) => {
  if (runtimeKey === previousRuntimeKey) return;
  for (const controller of active) controller.abort();
  for (const read of pending) read.reject(new Error('Git status runtime changed'));
  pending = [];
});

async function* readStatusEntries(response: Response) {
  if (!response.ok || !response.body) throw new Error(`Git status batch failed (${response.status})`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (; ;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim()) yield HostGitStatusBatchEntrySchema.parse(JSON.parse(line));
      }
      if (done) break;
    }
    if (buffer.trim()) yield HostGitStatusBatchEntrySchema.parse(JSON.parse(buffer));
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function flush() {
  timer = null;
  if (active.size >= 2 || pending.length === 0) return;

  const first = pending[0];
  const limit = withoutBatchRoute.has(serverKey(first)) ? 1 : 200;
  const directories = new Set<string>();
  const batch = pending.filter((read) => {
    if (directories.size === limit || directories.has(read.directory) || read.runtime !== first.runtime || read.mode !== first.mode) return false;
    directories.add(read.directory);
    return true;
  });
  const selected = new Set(batch);
  pending = pending.filter((read) => !selected.has(read));

  const controller = new AbortController();
  active.add(controller);
  if (pending.length && active.size < 2) timer = setTimeout(() => { void flush(); }, 0);
  const unsettled = new Set(batch);
  try {
    if (first.runtime !== getRuntimeKey()) throw new Error('Git status runtime changed');
    if (batch.length === 1) {
      const status = await first.single(controller.signal);
      if (controller.signal.aborted) throw new Error('Git status runtime changed');
      first.resolve({ status });
      unsettled.delete(first);
    } else {
      const response = await runtimeFetch('/api/git/status/batch', {
        method: 'POST', query: { directory: first.directory }, signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ directories: [...directories], mode: first.mode }),
      });
      if (lacksBatchRoute(response)) {
        await response.body?.cancel().catch(() => undefined);
        if (controller.signal.aborted) throw new Error('Git status runtime changed');
        withoutBatchRoute.add(serverKey(first));
        pending = [...unsettled, ...pending];
        unsettled.clear();
        return;
      }
      for await (const entry of readStatusEntries(response)) {
        if (controller.signal.aborted) throw new Error('Git status runtime changed');
        for (const read of unsettled) {
          if (read.directory !== entry.directory) continue;
          unsettled.delete(read);
          if ('status' in entry) read.resolve(entry);
          else read.reject(entry.code === GIT_REPOSITORY_UNREADABLE ? new GitRepositoryUnreadableError(entry.error) : new Error(entry.error));
        }
      }
      if (unsettled.size) throw new Error('Git status stream ended before every directory answered');
    }
  } catch (error) {
    for (const read of unsettled) read.reject(error instanceof Error ? error : new Error('Git status batch failed'));
  } finally {
    active.delete(controller);
    if (pending.length && timer === null) timer = setTimeout(() => { void flush(); }, 0);
  }
}

export function readGitStatus(directory: string, mode: 'light' | undefined, single: Read['single']): Promise<{ status: GitStatus; isGitRepository?: boolean }> {
  return new Promise((resolve, reject) => {
    pending.push({ directory, mode, runtime: getRuntimeKey(), single, resolve, reject });
    if (active.size < 2 && timer === null) timer = setTimeout(() => { void flush(); }, 0);
  });
}
