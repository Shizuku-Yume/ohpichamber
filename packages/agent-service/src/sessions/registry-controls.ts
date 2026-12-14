import { SessionBranchRequestSchema, type SessionBranchRequest } from '@ohpichamber/agent-contract';
import type { WorkerOperation } from '../protocol.ts';
import { WorkerOperationError } from '../supervisor/workers.ts';
import { subagentKey } from './subagent-lifecycle.ts';
import type { Entry, RegistryState } from './registry-state.ts';

export async function setMode(registry: RegistryState, sessionId: string, mode: 'main' | 'plan' | 'vibe') {
  registry.ensureOpen();
  registry.assertWritable(sessionId);
  registry.assertControlAvailable(sessionId);
  const child = [...registry.subagents.values()].find(record => record.childSessionId === sessionId);
  const rootSessionId = child?.rootSessionId ?? sessionId;
  const pendingOpening = registry.openings.get(rootSessionId);
  if (pendingOpening) await pendingOpening;
  const runtime = registry.runtime(sessionId);
  const isDeferredPlan = mode === 'plan' && runtime.activeRunId !== null;
  const isDisarming = mode === 'main' && runtime.mode?.kind === 'plan' && runtime.mode.status === 'armed';
  if (!isDeferredPlan && !isDisarming && (runtime.activeRunId !== null || runtime.continuationPending === true || registry.pendingRuns.has(sessionId))) {
    throw new WorkerOperationError(409, 'RUN_ACTIVE', 'The session has an active run');
  }
  registry.controls.add(sessionId);
  try {
    const result = await registry.workers.request(sessionId, { type: 'mode.set', mode });
    if (result.type !== 'mode.set') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested mode.set operation.');
    return result.mode;
  } finally { registry.controls.delete(sessionId); }
}

export async function sessionGoal(registry: RegistryState, sessionId: string, operation: Extract<WorkerOperation, { type: 'goal' }>) {
  registry.ensureOpen();
  registry.assertWritable(sessionId);
  registry.assertControlAvailable(sessionId);
  const child = [...registry.subagents.values()].find(record => record.childSessionId === sessionId);
  const rootSessionId = child?.rootSessionId ?? sessionId;
  const pendingOpening = registry.openings.get(rootSessionId);
  if (pendingOpening) await pendingOpening;
  const runtime = registry.runtime(sessionId);
  if ((operation.op === 'create' || operation.op === 'resume') && (runtime.activeRunId !== null || runtime.continuationPending === true || registry.pendingRuns.has(sessionId))) {
    throw new WorkerOperationError(409, 'RUN_ACTIVE', 'The goal needs an idle session');
  }
  registry.controls.add(sessionId);
  try {
    const result = await registry.workers.request(sessionId, operation);
    if (result.type !== 'goal') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested goal operation.');
    return result;
  } finally { registry.controls.delete(sessionId); }
}

export async function branchSession(registry: RegistryState, sessionId: string, input: SessionBranchRequest) {
  registry.assertWritable(sessionId);
  registry.assertControlAvailable(sessionId);
  const request = SessionBranchRequestSchema.parse(input);
  const entry = registry.get(sessionId);
  if (entry.state === 'unloaded' || !entry.opened) throw new WorkerOperationError(503, 'SESSION_RESTORE_FAILED', 'The session is unloaded and has no opened projection');
  const opened = entry.opened;
  const journal = opened.journal;
  if (journal.runtime().activeRunId !== null || registry.pendingRuns.has(sessionId)) throw new WorkerOperationError(409, 'RUN_ACTIVE', 'The session already has an active or pending run');
  if (registry.openings.has(sessionId)) throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'A session opening is already in flight');
  registry.controls.add(sessionId);
  try {
    const result = await registry.workers.request(sessionId, { type: 'branch', request });
    if (result.type !== 'branch' || result.result.sessionId !== sessionId) throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The branch reply did not match the requested branch');
    registry.interactions.invalidate(sessionId);
    journal.replace(result.seed);
    registry.openInteractions(sessionId, opened, entry.input.workspaceId);
    return result.result;
  } finally { registry.controls.delete(sessionId); }
}

export async function abortRun(registry: RegistryState, sessionId: string, runId: string) {
  registry.ensureOpen();
  registry.assertWritable(sessionId);
  if (registry.runtime(sessionId).activeRunId !== runId) throw new WorkerOperationError(404, 'RUN_NOT_FOUND', 'The run is not the active run');
  registry.interactions.invalidate(sessionId);
  const result = await registry.workers.request(sessionId, { type: 'abort', runId });
  if (result.type !== 'abort') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested abort operation.');
  return result.run;
}

export async function compactSession(registry: RegistryState, sessionId: string, instructions?: string) {
  registry.ensureOpen();
  registry.assertWritable(sessionId);
  registry.assertControlAvailable(sessionId);
  const runtime = registry.runtime(sessionId);
  if (runtime.activeRunId !== null || registry.pendingRuns.has(sessionId)) throw new WorkerOperationError(409, 'RUN_ACTIVE', 'The session already has an active or pending run');
  registry.controls.add(sessionId);
  try {
    const result = await registry.workers.request(sessionId, instructions === undefined ? { type: 'compact' } : { type: 'compact', instructions });
    if (result.type !== 'compact') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested compact operation.');
    return result;
  } finally { registry.controls.delete(sessionId); }
}

export async function abortCompaction(registry: RegistryState, sessionId: string) {
  registry.ensureOpen();
  registry.assertWritable(sessionId);
  const result = await registry.workers.request(sessionId, { type: 'compact.abort' });
  if (result.type !== 'compact.abort') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match compaction cancellation.');
  return result;
}

export async function sessionCommand(registry: RegistryState, sessionId: string, text: string) {
  registry.ensureOpen();
  registry.assertWritable(sessionId);
  registry.assertControlAvailable(sessionId);
  registry.controls.add(sessionId);
  try {
    const result = await registry.workers.request(sessionId, { type: 'command', text });
    if (result.type !== 'command') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested command operation.');
    return result;
  } finally { registry.controls.delete(sessionId); }
}

export async function btwAsk(registry: RegistryState, sessionId: string, question: string, recordId?: string) {
  registry.ensureOpen(); registry.assertWritable(sessionId);
  const result = await registry.workers.request(sessionId, recordId === undefined ? { type: 'btw.ask', question } : { type: 'btw.ask', question, recordId });
  if (result.type !== 'btw.ask') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested btw.ask operation.');
  return result;
}

export async function btwCancel(registry: RegistryState, sessionId: string, recordId?: string) {
  registry.ensureOpen(); registry.assertWritable(sessionId);
  const result = await registry.workers.request(sessionId, recordId === undefined ? { type: 'btw.cancel' } : { type: 'btw.cancel', recordId });
  if (result.type !== 'btw.cancel') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested btw.cancel operation.');
  return result;
}

export async function btwBranch(registry: RegistryState, sessionId: string, recordId: string) {
  registry.ensureOpen(); registry.assertWritable(sessionId);
  registry.assertControlAvailable(sessionId);
  registry.controls.add(sessionId);
  let targetSessionId = sessionId;
  try {
    const result = await registry.workers.request(sessionId, { type: 'btw.branch', recordId });
    if (result.type !== 'btw.branch') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested btw.branch operation.');
    targetSessionId = result.sessionId ?? sessionId;
    const entry = registry.entries.get(sessionId);
    if (entry?.state === 'live' && result.sessionFile) {
      entry.opened.sessionFile = result.sessionFile;
      // The branch seed re-mints the journal epoch, so it has to land before
      // the owners below re-register: a request minted against the retired
      // epoch cannot be published by a snapshot taken under the new one, and
      // `GET /snapshot` answered 503 on the pending-request contract for every
      // poll between a Promote to Branch and the next request's resolution.
      if (result.seed) entry.opened.journal.replace(result.seed);
      if (targetSessionId !== sessionId) {
        // The native branch rekeys the session in place. Every owner keyed by
        // the root id has to move with it: the worker registration, the live
        // entry and its interaction callbacks, the journal, the durable
        // reference and its subagent index, any cold state, and the parent id
        // the branch records. A stale id made the stateful owners answer
        // "Session scope was not found" while the Host still bound the old
        // identity, so the composer lost its chat after a Promote to Branch.
        const previousReference = registry.references.get(sessionId);
        rekeyKeyedState(registry, sessionId, targetSessionId, entry);
        registry.workers.rekey(sessionId, targetSessionId);
        if (previousReference) {
          // The branch is its own root: the identity moves to the minted
          // native session, so the retired id names no session left to be a
          // parent. `?? sessionId` recorded it anyway, and every parent-chain
          // reader (the archive manifest, the roster's root/child split, the
          // runtime a restart restores) then addressed an id the same write
          // retired. A root has no parent; a pre-branch parent that still
          // exists stays, because the branch continues that lineage.
          await registry.references.rekey(sessionId, {
            ...previousReference,
            rootSessionId: targetSessionId,
            sessionFile: result.sessionFile,
          });
        }
        await registry.onSessionRekeyed?.(sessionId, targetSessionId);
      }
      if (result.seed && targetSessionId === sessionId) {
        // A branch seed re-mints the journal epoch, so the interaction owner
        // must follow it exactly as a branch selection does. Without this the
        // manager kept the retired epoch and every request minted after the
        // branch (a plan review, a question) was published under an epoch the
        // snapshot does not carry; `GET /snapshot` then answered 503 on the
        // pending-request contract until that request was resolved.
        registry.openInteractions(targetSessionId, entry.opened, entry.input.workspaceId);
      }
    }
    // The projection seed is already applied to the journal above; the public
    // control ack is strict and carries no seed, so returning it turned a
    // completed branch into a 503 the client could not act on.
    const { seed: _seed, ...ack } = result;
    return ack;
  } finally {
    registry.controls.delete(sessionId);
    registry.controls.delete(targetSessionId);
  }
}

/**
 * Move every registry index keyed by a root session id when a completed
 * `/btw` branch rekeys that session in place. The entry, its subagent
 * records, the cold-read state, in-flight control reservations and the
 * interaction callbacks all name the root, so none may keep the retired id:
 * a later root-addressed read would answer 404 for a session the Host binds.
 */
function rekeyKeyedState(registry: RegistryState, previousSessionId: string, sessionId: string, entry: Extract<Entry, { state: 'live' }>): void {
  registry.entries.delete(previousSessionId);
  entry.input.rootSessionId = sessionId;
  entry.opened.journal.rekey(sessionId);
  for (const [id, value] of registry.openings) if (id === previousSessionId) { registry.openings.delete(id); registry.openings.set(sessionId, value); }
  if (registry.pendingRuns.delete(previousSessionId)) registry.pendingRuns.add(sessionId);
  if (registry.controls.delete(previousSessionId)) registry.controls.add(sessionId);
  registry.entries.set(sessionId, entry);
  for (const [key, record] of registry.subagents) {
    if (record.rootSessionId === previousSessionId) {
      registry.subagents.delete(key);
      const next = { ...record, rootSessionId: sessionId, parentSessionId: record.parentSessionId === previousSessionId ? sessionId : record.parentSessionId };
      registry.subagents.set(subagentKey(sessionId, next.subagentId), next);
    }
  }
  const nativeCold = registry.nativeCold.get(previousSessionId);
  if (nativeCold) { registry.nativeCold.delete(previousSessionId); registry.nativeCold.set(sessionId, { ...nativeCold, identity: { ...nativeCold.identity, rootSessionId: sessionId } }); }
  registry.interactions.rekey(previousSessionId, sessionId);
  registry.openInteractions(sessionId, entry.opened, entry.input.workspaceId);
}

export async function stopLoop(registry: RegistryState, sessionId: string) {
  registry.ensureOpen(); registry.assertWritable(sessionId);
  const result = await registry.workers.request(sessionId, { type: 'loop.stop' });
  if (result.type !== 'loop.stop') throw new WorkerOperationError(503, 'INTERNAL_ERROR', 'The worker reply did not match the requested loop.stop operation.');
  return result;
}
