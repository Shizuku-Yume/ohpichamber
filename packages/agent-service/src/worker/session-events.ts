import { randomUUID } from 'node:crypto';
import type { AgentSession } from '@oh-my-pi/pi-coding-agent/session/agent-session';
import type { AdvisorNote } from '@ohpichamber/agent-contract';
import { settleUsageSession } from './usage.ts';
import type { SessionRuntime } from './session-runtime.ts';

type EventOwner = Pick<SessionRuntime,
  | 'modeController' | 'publishContinuationPending' | 'session' | 'projection' | 'subagentProjector'
  | 'lastEmittedCompaction' | 'emit' | 'syncTodoAutoClear' | 'bind' | 'closed' | 'failed' | 'fail'
  | 'scheduleAutoTitle' | 'suggestionDriver' | 'sessionFile' | 'loop' | 'pendingAdvisorNotes'
>;

export function handleSessionEvent(owner: EventOwner, event: Parameters<Parameters<AgentSession['subscribe']>[0]>[0]): void {
  try {
    owner.modeController.observe(event);
    owner.publishContinuationPending();
    if (event.type === 'todo_auto_clear' && owner.session.getTodoPhases().length > 0) {
      owner.session.setTodoPhases([]);
    }
    const projected = owner.projection.consume(event);
    owner.subagentProjector.observeSessionEvent(event, text => owner.projection.publicText(text));
    for (const input of projected) {
      if (input.event.type === 'session.compacted') {
        owner.lastEmittedCompaction = { compactionId: input.event.compactionId, completedAt: input.event.completedAt };
      }
    }
    owner.emit(projected);
    if (event.type === 'goal_updated' || (event.type === 'agent_end' && !owner.modeController.isTransitioning())) {
      owner.emit([{ timestamp: Date.now(), event: { type: 'session.updated', mode: owner.modeController.mode() } }]);
    }
    if (event.type === 'thinking_level_changed') {
      const model = owner.session.model;
      owner.emit([{
        timestamp: Date.now(), event: {
          type: 'session.updated', selection: {
            model: model ? { providerId: model.provider, modelId: model.id } : null,
            thinkingLevel: event.configured ?? event.thinkingLevel ?? null,
          }
        }
      }]);
    }
    if (event.type === 'tool_execution_end' && !event.isError && (event.toolName === 'todo' || event.toolName === 'eval')) {
      if (event.toolName === 'eval') {
        const todoUpdate = owner.projection.syncTodosIfChanged(Date.now());
        if (todoUpdate) owner.emit([todoUpdate]);
      }
      owner.syncTodoAutoClear();
    }
    if (event.type === 'auto_compaction_end' || event.type === 'manual_compaction_end' || event.type === 'todo_auto_clear') {
      owner.syncTodoAutoClear();
    }
    if (event.type === 'message_end' || event.type === 'turn_end' || event.type === 'agent_pause' || event.type === 'agent_end') {
      const isTodoToolResultEnd =
        event.type === 'message_end' &&
        event.message.role === 'toolResult' &&
        (event.message.toolName === 'todo' || event.message.toolName === 'eval') &&
        !event.message.isError;
      void owner.bind().then(() => {
        if (owner.closed || owner.failed) return;
        if (isTodoToolResultEnd) {
          const todoUpdate = owner.projection.syncTodosIfChanged(Date.now());
          if (todoUpdate) owner.emit([todoUpdate]);
        }
        if (isTodoToolResultEnd || event.type === 'turn_end' || event.type === 'agent_pause' || event.type === 'agent_end') {
          owner.syncTodoAutoClear();
        }
      }).catch(error => owner.fail(error));
    }
    if (event.type === 'agent_end') {
      owner.scheduleAutoTitle();
      void owner.suggestionDriver.handleAgentEnd(event);
      // Settle this turn's spend into `stats.db`; the analytics index must
      // follow live work instead of waiting for an offline rescan.
      void settleUsageSession(owner.sessionFile).catch(() => undefined);
      if (owner.loop.active) void owner.loop.handleTurnEnd();
    }
    if (
      (event.type === 'message_start' || event.type === 'message_end') &&
      event.message.role === 'custom' &&
      (event.message as { customType?: string }).customType === 'advisor'
    ) {
      const detailsNotes = (event.message as { details?: { notes?: Array<{ note?: string; text?: string; severity?: string; advisor?: string }> } }).details?.notes;
      if (Array.isArray(detailsNotes)) {
        for (const item of detailsNotes) {
          const text = item.note ?? item.text ?? '';
          if (text && !owner.pendingAdvisorNotes.some(p => p.text === text)) {
            owner.pendingAdvisorNotes.push({
              noteId: randomUUID(),
              severity: ['blocker', 'concern', 'nit'].includes(item.severity ?? '') ? (item.severity as 'blocker' | 'concern' | 'nit') : 'concern',
              text,
              timestamp: Date.now(),
              advisorName: item.advisor ?? 'advisor',
            });
          }
        }
      }
    }
    if ((event as { type: string }).type === 'advisor_yielded') {
      const incomingNotes: AdvisorNote[] = [];
      const eventNotes = (event as { notes?: unknown }).notes;
      if (Array.isArray(eventNotes)) {
        for (const item of eventNotes) {
          if (typeof item === 'object' && item !== null) {
            const cast = item as { noteId?: string; severity?: string; text?: string; note?: string; timestamp?: number; advisorName?: string; advisor?: string };
            incomingNotes.push({
              noteId: cast.noteId ?? randomUUID(),
              severity: ['blocker', 'concern', 'nit'].includes(cast.severity ?? '') ? (cast.severity as 'blocker' | 'concern' | 'nit') : 'concern',
              text: cast.text ?? cast.note ?? '',
              timestamp: cast.timestamp ?? Date.now(),
              advisorName: cast.advisorName ?? cast.advisor ?? 'advisor',
            });
          }
        }
      }
      const queued = [
        ...owner.session.agent.peekSteeringQueue(),
        ...owner.session.agent.peekFollowUpQueue(),
      ];
      for (const msg of queued) {
        if (msg.role === 'custom' && (msg as { customType?: string }).customType === 'advisor') {
          const detailsNotes = (msg as { details?: { notes?: Array<{ note?: string; text?: string; severity?: string; advisor?: string }> } }).details?.notes;
          if (Array.isArray(detailsNotes)) {
            for (const item of detailsNotes) {
              incomingNotes.push({
                noteId: randomUUID(),
                severity: ['blocker', 'concern', 'nit'].includes(item.severity ?? '') ? (item.severity as 'blocker' | 'concern' | 'nit') : 'concern',
                text: item.note ?? item.text ?? '',
                timestamp: Date.now(),
                advisorName: item.advisor ?? 'advisor',
              });
            }
          }
        }
      }
      for (const n of incomingNotes) {
        if (n.text && !owner.pendingAdvisorNotes.some(p => p.text === n.text)) {
          owner.pendingAdvisorNotes.push(n);
        }
      }
      if (owner.pendingAdvisorNotes.length > 0) {
        const notesToEmit = [...owner.pendingAdvisorNotes];
        owner.pendingAdvisorNotes = [];
        owner.emit([{
          timestamp: Date.now(),
          transient: true,
          event: {
            type: 'advisor_yielded',
            notes: notesToEmit,
          },
        }]);
      }
    }
  } catch (error) { owner.fail(error); }
}
