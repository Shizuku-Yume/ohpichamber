import type { ControlInput } from './contracts.js';
import { OhPiChamberControlError } from './error.js';
import type { createSessionHistory } from './session-history.js';

const DEFAULT_WAIT_TIMEOUT_SECONDS = 600;
const MAX_WAIT_TIMEOUT_SECONDS = 86_400;
const WAIT_POLL_INTERVAL_MS = 500;

export const normalizeWaitTimeoutMs = (value: ControlInput['timeout']): number => {
  const seconds = value === undefined || value === null ? DEFAULT_WAIT_TIMEOUT_SECONDS : Number(value);
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > MAX_WAIT_TIMEOUT_SECONDS) {
    throw new OhPiChamberControlError(`timeout must be from 1 to ${MAX_WAIT_TIMEOUT_SECONDS} seconds`, 400);
  }
  return seconds * 1000;
};

type WaitDependencies = ReturnType<typeof createSessionHistory> & {
  now: () => number;
  sleep: (duration: number) => Promise<void>;
};

export const createSessionWait = ({ now, sleep, sessionStatus, sessionMessages }: WaitDependencies) => {
  const wait = (duration: number, signal?: AbortSignal): Promise<void> => {
    if (!signal) return sleep(duration);
    if (signal.aborted) return Promise.reject(new OhPiChamberControlError('OhPiChamber action was cancelled', 499));
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        signal.removeEventListener('abort', onAbort);
        reject(new OhPiChamberControlError('OhPiChamber action was cancelled', 499));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      sleep(duration).then(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      });
    });
  };

  return async ({
    sessionID,
    timeoutMs,
    requireActivity,
    baselineMessageID,
    startedAt,
    signal,
  }: {
    sessionID: string;
    timeoutMs: number;
    requireActivity: boolean;
    baselineMessageID: string | undefined;
    startedAt: number;
    signal?: AbortSignal | undefined;
  }) => {
    const deadline = now() + timeoutMs;
    let observedActivity = false;
    while (true) {
      if (signal?.aborted) throw new OhPiChamberControlError('OhPiChamber action was cancelled', 499);
      const status = await sessionStatus(sessionID);
      if (status.type === 'busy') {
        observedActivity = true;
      } else if (status.type === 'idle' && (!requireActivity || observedActivity)) {
        return status;
      } else if (status.type === 'idle') {
        const message = (await sessionMessages(sessionID, 'assistant', 1))[0];
        if (message?.completedAt && (baselineMessageID ? message.id !== baselineMessageID : message.completedAt >= startedAt)) return status;
      }
      const remaining = deadline - now();
      if (remaining <= 0) throw new OhPiChamberControlError(`Session did not become idle within ${Math.ceil(timeoutMs / 1000)} seconds`, 500);
      await wait(Math.min(WAIT_POLL_INTERVAL_MS, remaining), signal);
    }
  };
};
