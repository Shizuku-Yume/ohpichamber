import { AgentServiceReadySchema, ProblemDetailsSchema } from '@ohpichamber/agent-contract';
import { z } from 'zod';

const ANNOUNCEMENT_TYPE = 'agent-service.listening';
export const STARTUP_FAILURE_LINE = 'Agent Service startup failed: it must be launched by the Host supervisor over IPC';
export const SECRET_HEADER = 'X-Internal-Secret';

const AnnouncementSchema = z.object({
  type: z.literal(ANNOUNCEMENT_TYPE),
  port: z.number().int().min(1).max(65535),
});

export const serviceStderrSummary = (text: string): string | null => {
  const accessDenied = /\b(?:EACCES|permission denied)\b/i.test(text);
  if (accessDenied || /\b(?:EPERM|operation not permitted)\b/i.test(text)) {
    if (/\b(?:file lock|lock file|flock)\b/i.test(text)) return 'file lock denied';
    return accessDenied ? 'permission denied (EACCES)' : 'operation not permitted (EPERM)';
  }
  if (/\b(?:ERR_DLOPEN_FAILED|dlopen|invalid ELF header|NODE_MODULE_VERSION|cannot open shared object file|error (?:while )?loading shared librar(?:y|ies))\b/i.test(text)) {
    return 'native library failed to load';
  }
  if (/\b(?:(?:ERR_)?MODULE_NOT_FOUND|cannot find (?:module|package)|module not found)\b/i.test(text)) {
    return 'runtime module not found';
  }
  return null;
};

export const SpawnFailureSchema = z.object({
  code: z.enum(['ENOENT', 'EACCES', 'ENOEXEC', 'EPERM', 'EAGAIN', 'ENOMEM', 'EMFILE', 'ENFILE']),
}).nullable().catch(null).transform(failure =>
  new Error(failure ? `Agent service spawn failed (${failure.code})` : 'Agent service spawn failed'),
);

export const probeReadiness = async (fetchImpl: typeof fetch, port: number, secret: string, signal: AbortSignal) => {
  try {
    const response = await fetchImpl(`http://127.0.0.1:${port}/api/agent/v1/ready`, {
      method: 'GET',
      headers: { [SECRET_HEADER]: secret, Accept: 'application/json' },
      signal,
    });
    if ([401, 403, 404, 405].includes(response.status)) {
      void response.body?.cancel().catch(() => { void 0; });
      return new Error(`Agent service readiness rejected (HTTP ${response.status})`);
    }
    const body = await response.json().catch((error) => {
      if (error instanceof SyntaxError) return null;
      throw error;
    });
    if (response.status === 200) {
      const ready = AgentServiceReadySchema.safeParse(body);
      return ready.success ? ready.data : new Error('Agent service readiness incompatible (HTTP 200)');
    }
    const problem = ProblemDetailsSchema.safeParse(body);
    if (problem.success && problem.data.status === response.status && !problem.data.retryable) {
      return new Error(`Agent service readiness rejected (HTTP ${response.status}, ${problem.data.code})`);
    }
  } catch { return null; }
  return null;
};

export const waitWithin = async <Result>(
  operation: Promise<Result>,
  milliseconds: number,
  message: string,
  signal?: AbortSignal,
): Promise<Result> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<Result>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), milliseconds);
        if (signal) {
          onAbort = () => reject(signal.reason);
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
};

export const normalizeAnnouncement = (line: string): number | null => {
  try {
    const parsed = AnnouncementSchema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data.port : null;
  } catch {
    return null;
  }
};
