export const DELTA_COALESCE_WINDOW_MS = 50;
const MAX_DELTA_COALESCE_WINDOW_MS = 1000;

export function resolveDeltaCoalesceWindowMs(env: NodeJS.ProcessEnv = process.env, warn: (message: string) => void = console.warn) {
  const raw = (env.OHPICHAMBER_EVENT_DELTA_COALESCE_MS ?? '').trim();
  if (raw === '') return DELTA_COALESCE_WINDOW_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > MAX_DELTA_COALESCE_WINDOW_MS) {
    warn(`[event-stream] Ignoring OHPICHAMBER_EVENT_DELTA_COALESCE_MS=${JSON.stringify(raw)}: expected 0-${MAX_DELTA_COALESCE_WINDOW_MS}`);
    return DELTA_COALESCE_WINDOW_MS;
  }
  return value;
}
