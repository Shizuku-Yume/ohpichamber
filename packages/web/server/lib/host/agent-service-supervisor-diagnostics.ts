import type { ChildProcess } from 'node:child_process';
import { z } from 'zod';
import { normalizeAnnouncement, serviceStderrSummary, STARTUP_FAILURE_LINE } from './agent-service-process.js';
import type { AgentServiceDiagnostic, AgentServiceDiagnosticLevel, AgentServicePhase } from './agent-service-supervisor.js';

const DIAGNOSTIC_MAX_MESSAGE = 2_048;
const DIAGNOSTIC_MAX_CHUNK = 8_192;
const DIAGNOSTIC_MAX_PER_SECOND = 20;
export const DIAGNOSTICS_LEVEL_ENV = 'OHPICHAMBER_AGENT_DIAGNOSTICS_LEVEL';
const DiagnosticLevelSchema = z.enum(['off', 'error', 'warn', 'info']);
const DiagnosticMessageSchema = z.object({
  type: z.literal('agent-service.diagnostic'),
  level: z.enum(['error', 'warn', 'info']),
  message: z.string(),
  rootSessionId: z.string().optional(),
  workerGeneration: z.string().optional(),
});

const diagnosticLevelValue = (level: AgentServiceDiagnosticLevel): number => {
  switch (level) {
    case 'off': return 0;
    case 'error': return 1;
    case 'warn': return 2;
    case 'info': return 3;
  }
};

const redactDiagnostic = (message: string): string => message
  .replace(/(authorization\s*[:=]\s*)(?:bearer\s+)?[^\r\n]*/gi, '$1[REDACTED]')
  .replace(/\bbearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
  .replace(/((?:api[_-]?key|token|secret|password)\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[REDACTED]')
  .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
  .replace(/\b[a-f0-9]{64}\b/gi, '[REDACTED]');

export const createServiceDiagnostics = (
  diagnosticsLevel: string,
  maxDiagnostics: number,
  logDiagnostic: ((message: string) => void) | null,
) => {
  const diagnostics: AgentServiceDiagnostic[] = [];
  const parsedDiagnosticLevel = DiagnosticLevelSchema.safeParse(diagnosticsLevel);
  const resolvedDiagnosticLevelName: AgentServiceDiagnosticLevel = parsedDiagnosticLevel.success ? parsedDiagnosticLevel.data : 'error';
  const diagnosticLevel = diagnosticLevelValue(resolvedDiagnosticLevelName);
  let diagnosticWindowStart = 0;
  let diagnosticWindowCount = 0;
  let diagnosticSuppressed = 0;
  let suppressionFlushTimer: ReturnType<typeof setTimeout> | null = null;
  const pushDiagnostic = (entry: Omit<AgentServiceDiagnostic, 'at'>): void => {
    const message = redactDiagnostic(String(entry.message)).slice(0, DIAGNOSTIC_MAX_MESSAGE);
    const record: AgentServiceDiagnostic = { at: new Date().toISOString(), ...entry, message };
    diagnostics.push(record);
    while (diagnostics.length > maxDiagnostics) diagnostics.shift();
    const prefix = record.source === 'worker'
      ? `[agent-service] worker ${record.rootSessionId ?? 'unknown'}/${record.workerGeneration ?? 'unknown'}: `
      : '[agent-service] ';
    try { (logDiagnostic ?? console.error)(`${prefix}${record.message}`); } catch { void 0; }
  };
  const flushSuppressedDiagnostics = (): void => {
    if (suppressionFlushTimer) { clearTimeout(suppressionFlushTimer); suppressionFlushTimer = null; }
    const suppressed = diagnosticSuppressed;
    diagnosticSuppressed = 0;
    diagnosticWindowStart = Date.now();
    diagnosticWindowCount = 0;
    if (suppressed > 0 && diagnosticLevel >= diagnosticLevelValue('warn')) {
      pushDiagnostic({ source: 'service', level: 'warn', message: `${suppressed} diagnostics suppressed by the rate limit` });
    }
  };
  const recordDiagnostic = (entry: Omit<AgentServiceDiagnostic, 'at'>): void => {
    if (diagnosticLevel === 0 || diagnosticLevelValue(entry.level) > diagnosticLevel) return;
    const now = Date.now();
    if (now - diagnosticWindowStart >= 1_000) flushSuppressedDiagnostics();
    if (diagnosticWindowCount >= DIAGNOSTIC_MAX_PER_SECOND) {
      diagnosticSuppressed += 1;
      if (!suppressionFlushTimer) {
        suppressionFlushTimer = setTimeout(flushSuppressedDiagnostics, 1_000);
        suppressionFlushTimer.unref?.();
      }
      return;
    }
    diagnosticWindowCount += 1;
    pushDiagnostic(entry);
  };

  const clearSuppressionTimer = (): void => {
    if (suppressionFlushTimer) { clearTimeout(suppressionFlushTimer); suppressionFlushTimer = null; }
  };

  const observeServiceOutput = (
    launched: ChildProcess,
    controller: AbortController,
    isStarting: () => boolean,
    getPhase: () => AgentServicePhase,
  ) => {
    let listening = false;
    const maxStderrBuffer = 8_192;
    let stderrBuffer = '';
    const recordServiceLine = (line: string): void => {
      const text = line.trim();
      if (!text) return;
      if (text === STARTUP_FAILURE_LINE && isStarting()) {
        const stage = listening ? 'readiness' : 'listening';
        const message = `Agent service reported startup failure before ${stage}`;
        recordDiagnostic({ source: 'service', level: 'error', message });
        controller.abort(new Error(message));
        return;
      }
      const parsed = DiagnosticMessageSchema.safeParse((() => { try { return JSON.parse(text); } catch { return null; } })());
      if (parsed.success) {
        recordDiagnostic({
          source: 'worker',
          level: parsed.data.level,
          rootSessionId: parsed.data.rootSessionId,
          workerGeneration: parsed.data.workerGeneration,
          message: parsed.data.message,
        });
      } else {
        const summary = serviceStderrSummary(text);
        const message = summary ? `Agent Service (${getPhase()}): ${summary}` : 'Agent Service wrote unstructured stderr';
        recordDiagnostic({ source: 'service', level: 'error', message });
      }
    };
    launched.stderr?.on('data', (chunk: Buffer | string) => {
      const bounded = Buffer.isBuffer(chunk) ? chunk.subarray(0, DIAGNOSTIC_MAX_CHUNK) : Buffer.from(String(chunk).slice(0, DIAGNOSTIC_MAX_CHUNK));
      stderrBuffer += bounded.toString();
      const lines = stderrBuffer.split(/\r?\n/);
      stderrBuffer = lines.pop() ?? '';
      if (stderrBuffer.length >= maxStderrBuffer) {
        recordServiceLine(stderrBuffer.slice(0, DIAGNOSTIC_MAX_MESSAGE));
        stderrBuffer = '';
        return;
      }
      for (const line of lines) recordServiceLine(line);
    });
    launched.once('close', () => { if (stderrBuffer) { recordServiceLine(stderrBuffer); stderrBuffer = ''; } });
    const announced = new Promise<number>((resolve) => {
      let announcement = '';
      launched.stdout?.on('data', (chunk: Buffer | string) => {
        if (listening) return;
        announcement += chunk.toString();
        const lines = announcement.split(/\r?\n/);
        announcement = lines.pop() ?? '';
        for (const line of lines) {
          const discovered = normalizeAnnouncement(line);
          if (!discovered) continue;
          listening = true;
          resolve(discovered);
          return;
        }
      });
    });
    return { announced, isListening: () => listening };
  };

  return {
    resolvedDiagnosticLevelName,
    observeServiceOutput,
    clearSuppressionTimer,
    getDiagnostics: () => diagnostics.slice(),
  };
};
