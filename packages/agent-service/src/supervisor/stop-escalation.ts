import type { ChildProcess } from 'node:child_process';
import { cleanupWorkerDescendants, snapshotWorkerDescendants, stopWorkerProcess, terminateWorkerProcessTree, type WindowsWorkerProcess } from './workers.ts';
import type { WorkerDiagnostic } from './workers.ts';

export type StopEscalationInput = {
  child: ChildProcess;
  exited: Promise<void>;
  stopMessage: object;
  cooperativeGraceMs: number;
  stopTimeoutMs: number;
  platform: NodeJS.Platform;
};

export type StopEscalationOutcome = {
  successful: boolean;
  neededEscalation: boolean;
  failure: string;
  stopFailure: unknown;
  descendantsStopped: boolean;
  aliveAtEnd: boolean;
};

const settleWithin = async (operation: Promise<void>, milliseconds: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, milliseconds);
  try {
    await Promise.race([operation.then(() => { }, () => { }), promise]);
  } finally {
    clearTimeout(timer);
  }
};

export const stopWorkerWithEscalation = async (input: StopEscalationInput): Promise<StopEscalationOutcome> => {
  const alive = () => input.child.exitCode === null && input.child.signalCode === null;
  let descendants: WindowsWorkerProcess[] = [];
  let descendantsStopped = true;
  if (input.platform === 'win32' && input.cooperativeGraceMs > 0) {
    try { descendants = await snapshotWorkerDescendants(input.child.pid); } catch { descendantsStopped = false; }
  }
  if (input.child.connected) input.child.send(input.stopMessage);
  let stopFailure: unknown;
  let survivedToSigkill = false;
  try {
    await stopWorkerProcess(input.child, input.exited, {
      cooperativeGraceMs: input.cooperativeGraceMs, stopTimeoutMs: input.stopTimeoutMs,
      terminateTree: async (pid, signal) => {
        if (signal === 'SIGKILL') survivedToSigkill = true;
        return terminateWorkerProcessTree(pid, signal);
      },
    });
  } catch (error) {
    stopFailure = error;
  }
  let killSent = false;
  if (alive()) {
    survivedToSigkill = true;
    killSent = await terminateWorkerProcessTree(input.child.pid, 'SIGKILL').catch(() => false);
    if (!killSent && alive()) {
      try { input.child.kill('SIGKILL'); killSent = true; } catch { killSent = false; }
    }
    if (killSent) await settleWithin(input.exited, 500);
  }
  const cleaned = await cleanupWorkerDescendants(descendants);
  descendantsStopped = descendantsStopped && cleaned;
  const aliveAtEnd = alive();
  const successful = !aliveAtEnd && !survivedToSigkill && descendantsStopped && stopFailure === undefined;
  const failure = stopFailure instanceof Error
    ? stopFailure.name
    : aliveAtEnd
      ? 'the worker survived the process-tree kill'
      : descendantsStopped
        ? 'the worker required a forced kill'
        : 'descendant cleanup incomplete';
  return { successful, neededEscalation: survivedToSigkill, failure, stopFailure, descendantsStopped, aliveAtEnd };
};

export const workerStopFailureDiagnostic = (
  rootSessionId: string,
  workerGeneration: string,
  outcome: StopEscalationOutcome,
): WorkerDiagnostic => ({
  level: 'error', rootSessionId, workerGeneration,
  message: outcome.neededEscalation
    ? `Worker stop failed after escalation to a process-tree kill (${outcome.failure})`
    : `Worker stop failed (${outcome.failure})`,
});

export const callerStopFailureDiagnostic = (
  rootSessionId: string,
  workerGeneration: string,
  context: string,
  cause?: unknown,
): WorkerDiagnostic => ({
  level: 'error', rootSessionId, workerGeneration,
  message: `Worker stop failed or was rejected after ${context}${cause instanceof Error ? ` (${cause.name})` : ''}`,
});

export const reportWorkerStopFailure = (
  report: ((entry: WorkerDiagnostic) => void) | undefined,
  diagnostic: WorkerDiagnostic,
): void => {
  try { report?.(diagnostic); } catch { return; }
};

export const watchCallerStop = (
  stop: Promise<boolean>,
  report: ((entry: WorkerDiagnostic) => void) | undefined,
  rootSessionId: string,
  workerGeneration: string,
  context: string,
  cause?: unknown,
): void => {
  const emit = () => reportWorkerStopFailure(report, callerStopFailureDiagnostic(rootSessionId, workerGeneration, context, cause));
  void stop.then(
    stopped => { if (!stopped) emit(); },
    () => { emit(); },
  );
};

export const reapLeftoverWorkers = (children: Iterable<ChildProcess>): void => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL'); } catch { continue; }
    }
  }
};
