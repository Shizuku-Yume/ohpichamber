import { modelRefKey as formatCanonicalModelRefKey, type RuntimeSession } from '@ohpichamber/agent-contract';
import { asNonEmptyString, isString } from '../shared/guards.js';
import type { PublicSessionStatus, TextMessage } from './contracts.js';
import { OhPiChamberControlError } from './error.js';
import type { ControlHistoryMessage, ControlHistoryTurn, ControlSessionService } from './service-types.js';

const MESSAGE_PAGE_LIMIT = 100;

export const asPublicStatus = (runtimeStatus: RuntimeSession['runtimeStatus'] | string | undefined): PublicSessionStatus | { type: 'unknown' } => {
  if (runtimeStatus === 'running' || runtimeStatus === 'awaiting_approval' || runtimeStatus === 'awaiting_input') return { type: 'busy' };
  if (runtimeStatus === 'idle') return { type: 'idle' };
  return { type: 'unknown' };
};

const messageText = (message: ControlHistoryMessage): string => (Array.isArray(message?.parts) ? message.parts : [])
  .filter((part) => part?.type === 'text' && isString(part.content))
  .map((part) => part.content ?? '')
  .join('')
  .trim();

export const createSessionHistory = (sessionService: Pick<ControlSessionService, 'open' | 'history'>) => {
  const sessionStatus = async (sessionID: string) => {
    const snapshot = await sessionService.open(sessionID);
    return asPublicStatus(snapshot?.session?.runtimeStatus);
  };

  const sessionMessages = async (sessionID: string, role: string, limit: number | undefined): Promise<TextMessage[]> => {
    const collected: ControlHistoryMessage[] = [];
    const turns = new Map<string, ControlHistoryTurn>();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    while (true) {
      const query = new URLSearchParams({ limit: String(MESSAGE_PAGE_LIMIT) });
      if (cursor) query.set('cursor', cursor);
      const page = await sessionService.history(sessionID, query.toString());
      for (const turn of Array.isArray(page?.turns) ? page.turns : []) turns.set(turn.turnId, turn);
      const pageMessages = Array.isArray(page?.messages) ? page.messages : [];
      collected.push(...pageMessages);
      const next = asNonEmptyString(page?.nextCursor);
      if (!next) break;
      if (seenCursors.has(next)) throw new OhPiChamberControlError('History cursor repeated', 500);
      seenCursors.add(next);
      cursor = next;
    }
    const result: TextMessage[] = [];
    for (const message of collected) {
      if ((message.role !== 'user' && message.role !== 'assistant') || (role !== 'all' && message.role !== role)) continue;
      const text = messageText(message);
      if (!text) continue;
      const turn = turns.get(message.turnId);
      const finishedAt = turn?.finishedAt;
      result.push({
        id: asNonEmptyString(message.messageId) || '',
        role: message.role,
        createdAt: message.createdAt !== undefined && Number.isFinite(message.createdAt) ? message.createdAt : null,
        completedAt: finishedAt !== undefined && Number.isFinite(finishedAt) ? finishedAt : null,
        model: formatCanonicalModelRefKey(message.providerId, message.modelId) || null,
        text,
      });
    }
    result.sort((left, right) => (left.createdAt || 0) - (right.createdAt || 0));
    return limit === undefined ? result : result.slice(-limit);
  };

  return { sessionStatus, sessionMessages };
};
