import type { ProblemCode, PromptReceipt, PromptReceiptOperation, Run } from '@ohpichamber/agent-contract';
import type { WorkerOperation } from '../protocol.ts';
import { SessionJournal } from '../projection/journal.ts';
import { WorkerOperationError } from '../supervisor/workers.ts';
import { PROMPT_RECEIPT_RETENTION_MS, SessionReferenceError } from './references.ts';
import type { PromptOperation, RegistryState } from './registry-state.ts';
import { coldRoot, coldProjection } from './registry-history.ts';

const REJECTION_DETAIL = {
  RUN_ACTIVE: 'The session already has an active or pending run',
  RUN_NOT_FOUND: 'The session has no active run',
  SERVICE_UNAVAILABLE: 'The session runtime is unavailable',
  SESSION_READ_ONLY: 'The session is read-only',
  COMMAND_IN_FLIGHT: 'A conflicting command is in flight for the session',
  INVALID_REQUEST: 'The prompt request is invalid',
  UNAUTHORIZED: 'The prompt is outside the authorized session scope',
  SESSION_NOT_FOUND: 'The session is not registered',
  CATALOG_CONFLICT: 'The session catalog is mid-mutation',
} satisfies Partial<Record<ProblemCode, string>>;

const REJECTION_DETAILS = new Map<string, string>(Object.entries(REJECTION_DETAIL));
const rejectionDetailFor = (code: ProblemCode): string =>
  REJECTION_DETAILS.get(code) ?? 'The prompt admission was refused';

export async function promptSession(registry: RegistryState, sessionId: string, operation: PromptOperation) {
  registry.ensureOpen();
  if (operation.correlationId !== undefined) {
    const existing = registry.references.receipt(sessionId, operation.correlationId);
    if (existing?.outcome === 'accepted' && existing.operation === 'send') return replayedSendRun(registry, sessionId, existing);
  }
  try {
    registry.assertWritable(sessionId);
    registry.assertControlAvailable(sessionId);
  } catch (error) {
    if (error instanceof WorkerOperationError || error instanceof SessionReferenceError) throw await receiptRejection(registry, sessionId, operation.correlationId, 'send', error);
    throw error;
  }
  // Reserve admission before any runtime check or await. The idle predicate
  // reads this set, so a prompt that starts between an eviction probe and its
  // root-locked recheck is still observable as busy. Once the worker admits
  // the run it emits run.started before the prompt reply, so releasing this
  // reservation exposes the active run to the same predicate.
  if (registry.pendingRuns.has(sessionId)) throw await receiptRejection(registry, sessionId, operation.correlationId, 'send', new WorkerOperationError(409, 'RUN_ACTIVE', 'The same session already has a prompt in flight'));
  registry.pendingRuns.add(sessionId);
  try {
    const child = [...registry.subagents.values()].find(record => record.childSessionId === sessionId);
    const rootSessionId = child?.rootSessionId ?? sessionId;
    const pendingOpening = registry.openings.get(rootSessionId);
    if (pendingOpening) await pendingOpening;
    let runtime;
    try {
      runtime = registry.runtime(sessionId);
    } catch (error) {
      if (error instanceof WorkerOperationError || error instanceof SessionReferenceError) throw await receiptRejection(registry, sessionId, operation.correlationId, 'send', error);
      throw error;
    }
    if (runtime.runtimeStatus === 'unavailable') {
      const reason = registry.journal(sessionId).reasonUnavailable();
      throw await receiptRejection(registry, sessionId, operation.correlationId, 'send', new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', reason ? `The session runtime is unavailable: ${reason}` : 'The session runtime is unavailable'));
    }
    if (runtime.activeRunId !== null || runtime.continuationPending === true) throw await receiptRejection(registry, sessionId, operation.correlationId, 'send', new WorkerOperationError(409, 'RUN_ACTIVE', 'The session already has an active or continuation run'));
    const result = await registry.workers.request(sessionId, operation);
    if (result.type !== 'prompt') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested prompt operation.');
    await receiptAccepted(registry, sessionId, operation.correlationId, 'send', result.run.runId);
    return result.run;
  } finally { registry.pendingRuns.delete(sessionId); }
}

export async function streamingPrompt(registry: RegistryState, sessionId: string, operation: Extract<WorkerOperation, { type: 'steer' | 'follow-up' }>) {
  registry.ensureOpen();
  const receiptOperation = operation.type === 'steer' ? 'steer' as const : 'followUp' as const;
  if (operation.correlationId !== undefined) {
    const existing = registry.references.receipt(sessionId, operation.correlationId);
    if (existing?.outcome === 'accepted' && existing.operation === receiptOperation) {
      if (operation.type === 'steer') {
        if (existing.userMessageId === undefined || existing.queuedAt === undefined) {
          throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The accepted steer receipt does not record the admitted message identity');
        }
        return { sessionId, runId: existing.runId, acceptedAt: existing.acceptedAt, messageId: existing.userMessageId, queuedAt: existing.queuedAt };
      }
      return { sessionId, followUpId: existing.userMessageId ?? existing.correlationId, acceptedAt: existing.acceptedAt };
    }
  }
  try {
    registry.assertWritable(sessionId);
  } catch (error) {
    if (error instanceof WorkerOperationError || error instanceof SessionReferenceError) throw await receiptRejection(registry, sessionId, operation.correlationId, receiptOperation, error);
    throw error;
  }
  let runtime;
  try {
    runtime = registry.runtime(sessionId);
  } catch (error) {
    if (error instanceof WorkerOperationError || error instanceof SessionReferenceError) throw await receiptRejection(registry, sessionId, operation.correlationId, receiptOperation, error);
    throw error;
  }
  if (runtime.runtimeStatus === 'unavailable') throw await receiptRejection(registry, sessionId, operation.correlationId, receiptOperation, new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'The session runtime is unavailable'));
  if (runtime.activeRunId === null) throw await receiptRejection(registry, sessionId, operation.correlationId, receiptOperation, new WorkerOperationError(404, 'RUN_NOT_FOUND', 'The session has no active run'));
  const result = await registry.workers.request(sessionId, operation);
  if (result.type !== 'steer' && result.type !== 'follow-up') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested steer or follow-up operation');
  if (result.type !== operation.type || result.ack.sessionId !== sessionId) throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested operation');
  if (result.type === 'steer' && result.ack.runId !== runtime.activeRunId) throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The steer reply named a different run');
  await receiptAccepted(
    registry, sessionId, operation.correlationId, receiptOperation,
    result.type === 'steer' ? result.ack.runId : runtime.activeRunId,
    result.type === 'steer' ? result.ack.messageId : result.ack.followUpId,
    result.type === 'steer' ? result.ack.queuedAt : undefined,
  );
  return result.ack;
}

export function promptReceipt(registry: RegistryState, sessionId: string, correlationId: string): PromptReceipt | null {
  registry.ensureOpen();
  const child = [...registry.subagents.values()].some(record => record.childSessionId === sessionId);
  if (!registry.entries.has(sessionId) && !child && !registry.references.get(sessionId) && !registry.nativeCold.has(sessionId)) {
    throw new WorkerOperationError(404, 'SESSION_NOT_FOUND', 'The session is not registered');
  }
  registry.assertControlAvailable(sessionId);
  return registry.references.receipt(sessionId, correlationId);
}

async function receiptAccepted(registry: RegistryState, sessionId: string, correlationId: string | undefined, operation: PromptReceiptOperation, runId: string, userMessageId?: string, queuedAt?: number): Promise<void> {
  if (correlationId === undefined) return;
  const now = Date.now();
  const receipt: Extract<PromptReceipt, { outcome: 'accepted' }> = {
    outcome: 'accepted', correlationId, sessionId, operation, runId,
    acceptedAt: now, expiresAt: now + PROMPT_RECEIPT_RETENTION_MS,
  };
  if (userMessageId !== undefined) receipt.userMessageId = userMessageId;
  if (queuedAt !== undefined) receipt.queuedAt = queuedAt;
  try {
    await registry.references.putReceipt(receipt);
  } catch (error) {
    if (error instanceof SessionReferenceError) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The accepted prompt receipt could not be persisted');
    throw error;
  }
}

async function replayedSendRun(registry: RegistryState, sessionId: string, existing: Extract<PromptReceipt, { outcome: 'accepted' }>) {
  const entry = registry.entries.get(existing.sessionId);
  let known = entry?.state === 'live'
    ? entry.opened.journal.run(existing.runId)
    : undefined;
  if (!known && entry?.state !== 'live') {
    try {
      const { reference } = coldRoot(registry, existing.sessionId);
      const { projection, manager } = await coldProjection(registry, existing.sessionId);
      try {
        const journal = new SessionJournal({
          sessionId: existing.sessionId,
          rootSessionId: reference.rootSessionId,
          projectId: reference.projectId, workspaceId: reference.workspaceId,
          displayPath: reference.displayPath,
        }, projection.seed());
        known = journal.run(existing.runId);
        journal.close();
      } finally { await manager.close(); }
    } catch (coldReadFailure) {
      if (!(coldReadFailure instanceof Error && 'code' in coldReadFailure && coldReadFailure.code === 'ENOENT')) {
        if (coldReadFailure instanceof WorkerOperationError) throw coldReadFailure;
        throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session transcript could not be read for the receipt replay');
      }
    }
  }
  const run: Run = { runId: existing.runId, sessionId, origin: 'host', status: known?.status ?? 'running', createdAt: known?.createdAt ?? existing.acceptedAt };
  if (known?.finishedAt !== undefined) run.finishedAt = known.finishedAt;
  if (known?.error !== undefined) run.error = known.error;
  return run;
}

async function receiptRejection(registry: RegistryState, sessionId: string, correlationId: string | undefined, operation: PromptReceiptOperation, error: WorkerOperationError | SessionReferenceError): Promise<WorkerOperationError | SessionReferenceError> {
  if (correlationId === undefined) return error;
  if (registry.references.receipt(sessionId, correlationId)?.outcome === 'accepted') return error;
  if (error.code === 'SESSION_RESTORE_FAILED' || error.code === 'INTERNAL_ERROR') return error;
  const now = Date.now();
  try {
    await registry.references.putReceipt({
      outcome: 'rejected', correlationId, sessionId, operation,
      code: error.code, detail: rejectionDetailFor(error.code),
      rejectedAt: now, expiresAt: now + PROMPT_RECEIPT_RETENTION_MS,
    });
  } catch (writeFailure) {
    if (writeFailure instanceof SessionReferenceError) return new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The rejected prompt receipt could not be persisted');
    throw writeFailure;
  }
  return error;
}
