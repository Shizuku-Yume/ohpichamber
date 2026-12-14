import { readFile } from 'node:fs/promises';
import { AgentLifecycleManager } from '@oh-my-pi/pi-coding-agent/registry/agent-lifecycle';
import { USER_INTERRUPT_LABEL } from '@oh-my-pi/pi-coding-agent/session/messages';
import type { AgentSessionHandle } from '@oh-my-pi/pi-coding-agent/session/agent-session-handle';
import { AgentRegistry, MAIN_AGENT_ID, type AgentRef } from '@oh-my-pi/pi-coding-agent/registry/agent-registry';
import type { Subagent, SubagentTranscriptEntry, SubagentTranscriptResponse } from '@ohpichamber/agent-contract';
import { sessionFileBelongsToRoot } from '@oh-my-pi/pi-coding-agent/registry/persisted-agents';
import { agentTranscriptSource } from '@oh-my-pi/pi-coding-agent/modes/agent-hub-runtime';
import type { WorkerOperation, WorkerOperationResult } from '../protocol.ts';
import { ProjectionError } from '../projection/journal.ts';
import type { SessionRuntime } from './session-runtime.ts';

type SubagentOwner = Pick<SessionRuntime, 'sessionFile' | 'liveSubagents' | 'sessionId' | 'activeTanSessions' | 'emit'>;

/** Live refs plus persisted ones, scoped to this session's artifact tree. */
function hubRefs(owner: SubagentOwner): AgentRef[] {
  return AgentRegistry.global().list().filter(ref => ref.id !== MAIN_AGENT_ID
    && (ref.sessionFile === null || sessionFileBelongsToRoot(ref.sessionFile, owner.sessionFile)));
}

function hubRoster(owner: SubagentOwner): Subagent[] {
  const nonNegativeInt = (value: number | undefined): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : undefined;
  return hubRefs(owner).map(ref => {
    const live = owner.liveSubagents.get(ref.id);
    const persisted = ref.sessionFile !== null && !owner.liveSubagents.has(ref.id);
    // Persisted refs derive timestamps from fs.stat `mtimeMs` (often floats);
    // canonical TimestampSchema requires safe integers, so truncate here.
    const createdAt = nonNegativeInt(live?.createdAt) ?? nonNegativeInt(ref.createdAt);
    const updatedAt = nonNegativeInt(live?.updatedAt) ?? nonNegativeInt(ref.lastActivity);
    const tokens = nonNegativeInt(live?.tokens);
    const contextTokens = nonNegativeInt(live?.contextTokens);
    const contextWindow = typeof live?.contextWindow === 'number' && Number.isFinite(live.contextWindow) && live.contextWindow > 0 ? Math.trunc(live.contextWindow) : undefined;
    const turnCount = nonNegativeInt(live?.turnCount);
    return {
      subagentId: ref.id,
      parentSessionId: owner.sessionId,
      ...(live?.childSessionId === undefined ? {} : { childSessionId: live.childSessionId }),
      ...(live?.toolCallId === undefined ? {} : { toolCallId: live.toolCallId }),
      name: live?.name ?? (ref.displayName || ref.id),
      role: live?.role ?? ref.displayName,
      ...(live?.solutionSpace === undefined ? {} : { solutionSpace: live.solutionSpace }),
      status: live?.status ?? (persisted ? 'parked' : 'idle'),
      ...(live?.activeTool === undefined ? {} : { activeTool: live.activeTool }),
      ...(live?.activeToolCallId === undefined ? {} : { activeToolCallId: live.activeToolCallId }),
      ...(live?.activeToolArgs === undefined ? {} : { activeToolArgs: live.activeToolArgs }),
      ...(live?.model === undefined ? {} : { model: live.model }),
      ...(tokens === undefined ? {} : { tokens }),
      ...(contextTokens === undefined ? {} : { contextTokens }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(live?.cost === undefined ? {} : { cost: live.cost }),
      ...(ref.history?.directCost === undefined ? {} : { directCost: ref.history.directCost }),
      ...(turnCount === undefined ? {} : { turnCount }),
      ...(live?.retryCountdown === undefined ? {} : { retryCountdown: live.retryCountdown }),
      ...(live?.depth === undefined ? {} : { depth: live.depth }),
      ...(live?.parentSubagentId !== undefined ? { parentSubagentId: live.parentSubagentId } : ref.parentId === undefined ? {} : { parentSubagentId: ref.parentId }),
      ...(live?.description === undefined ? {} : { description: live.description }),
      ...(live?.task === undefined ? {} : { task: live.task }),
      ...(live?.lastIntent === undefined ? {} : { lastIntent: live.lastIntent }),
      ...(live?.stage === undefined ? {} : { stage: live.stage }),
      ...(live?.completionPercent === undefined ? {} : { completionPercent: live.completionPercent }),
      ...(live?.recentOutput === undefined ? {} : { recentOutput: live.recentOutput }),
      ...(live?.durationMs === undefined ? {} : { durationMs: live.durationMs }),
      ...(ref.sessionFile === null ? {} : { sessionFile: ref.sessionFile }),
      ...(persisted ? { persisted: true } : {}),
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(updatedAt === undefined ? {} : { updatedAt }),
    };
  });
}

/** Direct spend plus every descendant's, walking the parent links. */
function hubTreeCost(owner: SubagentOwner): { sessionId: string; directCost: number; treeCost: number } {
  const rows = hubRefs(owner);
  const byId = new Map(rows.map(row => [row.id, row]));
  const own = new Map(rows.map(row => [row.id, row.history?.directCost ?? 0]));
  const children = new Map<string, AgentRef[]>();
  for (const row of rows) {
    if (row.parentId === undefined) continue;
    children.set(row.parentId, [...(children.get(row.parentId) ?? []), row]);
  }
  const directCost = rows.reduce((total, row) => total + (own.get(row.id) ?? 0), 0);
  const walked = new Set<string>();
  let treeCost = 0;
  const walk = (id: string): number => {
    if (walked.has(id)) return 0;
    walked.add(id);
    return (children.get(id) ?? []).reduce((total, child) => total + walk(child.id), own.get(id) ?? 0);
  };
  for (const row of rows) {
    if (row.parentId !== undefined && byId.has(row.parentId)) continue;
    treeCost += walk(row.id);
  }
  return { sessionId: owner.sessionId, directCost, treeCost };
}

async function hubTranscript(owner: SubagentOwner, subagentId: string): Promise<SubagentTranscriptResponse> {
  const ref = hubRefs(owner).find(candidate => candidate.id === subagentId);
  if (!ref || ref.sessionFile === null) throw new ProjectionError(404, 'SESSION_NOT_FOUND', 'The subagent transcript is unavailable');
  const text = await readFile(ref.sessionFile, 'utf8').catch(() => {
    throw new ProjectionError(404, 'SESSION_NOT_FOUND', 'The subagent transcript is unavailable');
  });
  const entries: SubagentTranscriptEntry[] = [];
  for (const entry of agentTranscriptSource.parseEntries(text)) {
    if (entry.type !== 'message') continue;
    // The parser returns the SDK message union, so blocks are read structurally.
    const message = entry.message as { role: string; content?: unknown; provider?: string; model?: string };
    const parts: Array<{ type?: string; text?: string; name?: string }> = Array.isArray(message.content) ? message.content : [];
    const textParts: string[] = [];
    const toolCalls: string[] = [];
    for (const part of parts) {
      if (part.type === 'text' && part.text) textParts.push(part.text);
      if (part.type === 'toolCall' && part.name) toolCalls.push(part.name);
    }
    if (textParts.length === 0 && toolCalls.length === 0) continue;
    const role = message.role === 'user' ? 'user' : message.role === 'assistant' ? 'assistant' : 'system';
    entries.push({
      entryId: String(entry.id ?? `${subagentId}-${entries.length}`),
      role,
      text: textParts.join('\n'),
      createdAt: typeof entry.timestamp === 'number' && entry.timestamp > 0 ? entry.timestamp : Date.now(),
      ...(message.provider === undefined ? {} : { providerId: message.provider }),
      ...(message.model === undefined ? {} : { modelId: message.model }),
      toolCalls,
    });
  }
  return { subagentId, sessionFile: ref.sessionFile, entries };
}

export async function runSubagentOperation(
  owner: SubagentOwner,
  operation: Extract<WorkerOperation, { type: 'subagent.steer' | 'subagent.cancel' | 'subagent.revive' | 'subagents.list' | 'subagents.transcript' | 'subagents.tree-cost' }>,
): Promise<WorkerOperationResult> {
  switch (operation.type) {
    case 'subagent.steer': {
      const owned = owner.liveSubagents.get(operation.subagentId);
      if (!owned || owned.parentSessionId !== owner.sessionId) {
        throw new ProjectionError(404, 'SESSION_NOT_FOUND', `Subagent not found in this session: ${operation.subagentId}`);
      }
      const notRunning = `Subagent not running: ${operation.subagentId}`;
      try {
        const session = await AgentLifecycleManager.global().ensureLive(operation.subagentId);
        const accepted = Promise.withResolvers<void>();
        const unsubscribe = session.subscribe(event => {
          if (event.type === 'agent_start') accepted.resolve();
        });
        session.prompt(operation.message, { streamingBehavior: 'steer', throwOnDrop: true }).then(
          () => accepted.resolve(),
          err => accepted.reject(err),
        );
        try {
          await accepted.promise;
        } finally {
          unsubscribe();
        }
        return { type: 'subagent.steer', subagentId: operation.subagentId, accepted: true };
      } catch (error) {
        throw new ProjectionError(404, 'SESSION_NOT_FOUND', error instanceof Error ? error.message : notRunning);
      }
    }
    case 'subagent.cancel': {
      const owned = owner.liveSubagents.get(operation.subagentId);
      if (!owned || owned.parentSessionId !== owner.sessionId) {
        return { type: 'subagent.cancel', subagentId: operation.subagentId, cancelled: false };
      }
      const tan = owner.activeTanSessions.get(operation.subagentId);
      if (tan) {
        await tan.abort();
        return { type: 'subagent.cancel', subagentId: operation.subagentId, cancelled: true };
      }
      const ref = AgentRegistry.global().get(operation.subagentId);
      if (!ref) {
        return { type: 'subagent.cancel', subagentId: operation.subagentId, cancelled: false };
      }
      await Promise.allSettled([
        AgentLifecycleManager.global().release(operation.subagentId, ref, { tombstone: true }),
        ref.session ? ref.session.abort({ reason: USER_INTERRUPT_LABEL }) : Promise.resolve(),
      ]);
      owned.status = 'cancelled';
      owner.emit([{ timestamp: Date.now(), transient: true, event: { type: 'subagent.updated', subagent: { ...owned } } }]);
      return { type: 'subagent.cancel', subagentId: operation.subagentId, cancelled: true };
    }
    case 'subagent.revive': {
      let revived: AgentSessionHandle;
      try { revived = await AgentLifecycleManager.global().ensureLive(operation.subagentId); }
      catch { throw new ProjectionError(404, 'SESSION_NOT_FOUND', 'The subagent is not revivable'); }
      // The instruction goes to the subagent's own session, so it is recorded
      // in that transcript and never attributed to the parent.
      if (operation.message !== undefined) await revived.prompt(operation.message, { streamingBehavior: 'steer', throwOnDrop: true });
      return { type: 'subagent.revive', subagentId: operation.subagentId, revived: true, prompted: operation.message !== undefined };
    }
    case 'subagents.list':
      return { type: 'subagents.list', subagents: hubRoster(owner) };
    case 'subagents.transcript':
      return { type: 'subagents.transcript', transcript: await hubTranscript(owner, operation.subagentId) };
    case 'subagents.tree-cost':
      return { type: 'subagents.tree-cost', cost: hubTreeCost(owner) };
  }
}
