import type { Part } from '@openchamber/agent-contract';

import { isHiddenUserMessage } from '../../message/hiddenUserMessage';
import { filterVisibleParts, isEmptyTextPart } from '../../message/partUtils';
import { isActivityRowDrawn, segmentActivity, visibleMessageParts, type ActivitySegment } from './activityGroups';
import { answerChunkCuts } from './answerChunks';
import { getLiveFinalMessage, getShownPages, hasLiveActivity } from './liveActivity';
import type { TimelineEntry } from './timelineEntries';
import type { ChatMessageEntry } from './types';

type TurnEntry = Extract<TimelineEntry, { kind: 'turn' }>;
type UngroupedEntry = Extract<TimelineEntry, { kind: 'ungrouped' }>;

export type TextCut = { partId: string; offset: number };

export type MessageSlice = {
 from?: TextCut;
 to?: TextCut;
 index: number;
 count: number;
};

export type TimelineRow =
 | { kind: 'ungrouped'; key: string; entry: UngroupedEntry }
 | ({ kind: 'turn-head'; key: string } & TurnRowFields)
 | ({ kind: 'turn-fold'; key: string } & TurnRowFields)
 | ({ kind: 'turn-pages'; key: string } & TurnRowFields)
 | ({ kind: 'turn-group'; key: string; parts: Part[]; messageIds: string[]; open: boolean } & TurnRowFields)
 | ({
  kind: 'turn-message';
  key: string;
  messageId: string;
  slice: MessageSlice | null;
  final: boolean;
 } & TurnRowFields);

type TurnRowFields = {
 entry: TurnEntry;
 underFold: boolean;
 finalMessageId: string | undefined;
 gapBelow: boolean;
 depth: number;
};

export type TimelineRowsOptions = {
 activeStreamingMessageId?: string | null;
 collapsedActivity: boolean;
 groupedActivity?: boolean;
 working?: boolean;
 expandedTurns: ReadonlyMap<string, boolean>;
 showReasoningTraces: boolean;
};

const PARTS_PER_ROW = 24;

const messageCuts = (message: ChatMessageEntry, showReasoningTraces: boolean, streaming: boolean): TextCut[] => {

 const cuts: TextCut[] = [];
 let partsInRow = 0;
 for (const part of filterVisibleParts(message.parts, { includeReasoning: showReasoningTraces })) {
  if (isEmptyTextPart(part)) continue;
  const partId = part.partId;
  if (partsInRow === PARTS_PER_ROW) {
   cuts.push({ partId, offset: 0 });
   partsInRow = 0;
  }
  partsInRow += 1;
  const text = 'content' in part && typeof part.content === 'string' ? part.content : ('text' in part && typeof part.text === 'string' ? part.text : '');
  if (streaming || part.type !== 'text' || !text) continue;
  const textCuts = answerChunkCuts(text);
  for (const offset of textCuts) cuts.push({ partId, offset });
  if (textCuts.length > 0) partsInRow = 1;
 }
 return cuts;
};

const sliceKey = (cut: TextCut) => `${cut.partId}:${cut.offset}`;
const LIVE_GROUP_ROWS = 7;

export const AFTER_LAST_PART: TextCut = { partId: 'after-last-part', offset: 0 };

const liveGroupPartIds = (segment: ActivitySegment, doneMessageIds: ReadonlySet<string>): ReadonlySet<string> => {
 const liveRows = segment.parts.filter((part) => isActivityRowDrawn(part) && !doneMessageIds.has(segment.messageIdByPart.get(part.partId) ?? ''));
 return new Set(liveRows.slice(-LIVE_GROUP_ROWS).map((part) => part.partId));
};

type Piece = { from?: TextCut; to?: TextCut; segment: ActivitySegment | undefined; partIds: string[] };

const messagePieces = (message: ChatMessageEntry, segmentByPart: ReadonlyMap<string, ActivitySegment>, showReasoningTraces: boolean, streaming: boolean): Piece[] => {
 const parts = visibleMessageParts(message, showReasoningTraces);
 const innerCuts = messageCuts(message, showReasoningTraces, streaming);
 const pieces: Piece[] = [];
 parts.forEach((part, index) => {
  const segment = segmentByPart.get(part.partId);
  const previous = pieces.at(-1);
  const cutHere = innerCuts.some((cut) => cut.partId === part.partId && cut.offset === 0);
  const sameLine = previous !== undefined && (previous.segment === segment || (!previous.segment?.phase && !segment?.phase));
  if (!sameLine || cutHere) {
   const from = index === 0 ? undefined : { partId: part.partId, offset: 0 };
   if (previous) previous.to = from;
   pieces.push({ from, segment, partIds: [] });
  }
  pieces.at(-1)?.partIds.push(part.partId);
  for (const cut of innerCuts) {
   if (cut.partId !== part.partId || cut.offset === 0) continue;
   const open = pieces.at(-1);
   if (open) open.to = cut;
   pieces.push({ from: cut, segment, partIds: [part.partId] });
  }
 });
 return pieces.length > 0 ? pieces : [{ segment: undefined, partIds: [] }];
};

const groupedRows = (entry: TurnEntry, options: TimelineRowsOptions, fields: TurnRowFields): TimelineRow[] => {
 const { assistantMessages } = entry.turn;
 const live = entry.isLastTurn && options.working === true && !getLiveFinalMessage(assistantMessages);
 const segments = segmentActivity(assistantMessages, options.showReasoningTraces, live);
 const segmentByPart = new Map(segments.flatMap((segment) => segment.parts.map((part) => [part.partId, segment] as const)));
 const lastSegment = segments.at(-1);
 const doneMessageIds = new Set(assistantMessages.filter((message) => message.timing?.completedAt !== undefined).map((message) => message.messageId));
 const livePartIds = live && lastSegment ? liveGroupPartIds(lastSegment, doneMessageIds) : new Set<string>();
 const started = new Set<string>();
 const rows: TimelineRow[] = [];
 assistantMessages.forEach((message, messageIndex) => {
  const messageId = message.messageId;
  const isLast = messageIndex === assistantMessages.length - 1;
  const pieces = messagePieces(message, segmentByPart, options.showReasoningTraces, messageId === options.activeStreamingMessageId);
  const emitted: Array<{ row: Extract<TimelineRow, { kind: 'turn-message' }>; piece: Pick<Piece, 'from' | 'to'>; keyFrom?: TextCut }> = [];
  pieces.forEach((piece, index) => {
   const { segment } = piece;
   const open = segment?.grouped ? options.expandedTurns.get(segment.key) === true : true;
   if (segment?.grouped && !started.has(segment.key)) {
    started.add(segment.key);
    rows.push({ kind: 'turn-group', ...fields, key: segment.key, parts: segment.parts, messageIds: segment.messageIds, open });
   }
   const running = live && segment !== undefined && segment === lastSegment && piece.partIds.some((partId) => livePartIds.has(partId));
   const firstLive = running && !open ? piece.partIds.findIndex((partId) => livePartIds.has(partId)) : 0;
   const endsTurn = isLast && index === pieces.length - 1 && (live || message.role !== 'assistant' || message.timing?.completedAt !== undefined);
   if (!open && !running && !endsTurn) return;
   const row: Extract<TimelineRow, { kind: 'turn-message' }> = {
    kind: 'turn-message',
    ...fields,
    depth: segment?.grouped && (open || running) ? 1 : 0,
    key: `step:${messageId}`,
    messageId,
    slice: null,
    final: false,
   };
   const shownFrom = firstLive > 0 ? { partId: piece.partIds[firstLive], offset: 0 } : piece.from;
   emitted.push(open || running ? { row, piece: { from: shownFrom, to: piece.to }, keyFrom: piece.from } : { row, piece: { from: AFTER_LAST_PART }, keyFrom: AFTER_LAST_PART });
   rows.push(row);
  });
  emitted.forEach(({ row, piece: { from, to }, keyFrom }, index) => {
   if (!from && !to) return;
   row.key = keyFrom ? `step:${messageId}:${sliceKey(keyFrom)}` : row.key;
   row.slice = { from, to, index, count: emitted.length };
  });
 });
 return rows;
};



const turnRows = (entry: TurnEntry, options: TimelineRowsOptions): TimelineRow[] => {
 const { turn } = entry;
 const underFold = options.collapsedActivity && hasLiveActivity(turn, options.showReasoningTraces);
 const finalMessage = underFold ? getLiveFinalMessage(turn.assistantMessages) : undefined;
 const finalMessageId = finalMessage?.messageId;
 const fields = { entry, underFold, finalMessageId, gapBelow: false, depth: 0 };
 const rows: TimelineRow[] = [{ kind: 'turn-head', key: entry.key, ...fields }];
 const addMessage = (message: ChatMessageEntry, final = false) => {
  const messageId = message.messageId;
  const cuts = messageCuts(message, options.showReasoningTraces, message.messageId === options.activeStreamingMessageId);
  if (cuts.length === 0) {
   rows.push({ kind: 'turn-message', key: `step:${messageId}`, ...fields, messageId, slice: null, final });
   return;
  }
  cuts.forEach((cut, index) => {
   const from = index === 0 ? undefined : cuts[index - 1];
   rows.push({
    kind: 'turn-message',
    key: from ? `step:${messageId}:${sliceKey(from)}` : `step:${messageId}`,
    ...fields,
    messageId,
    slice: from ? { from, to: cut, index, count: cuts.length + 1 } : { to: cut, index, count: cuts.length + 1 },
    final,
   });
  });
  const last = cuts[cuts.length - 1];
  rows.push({ kind: 'turn-message', key: `step:${messageId}:${sliceKey(last)}`, ...fields, messageId, slice: { from: last, index: cuts.length, count: cuts.length + 1 }, final });
 };

 if (options.groupedActivity === true) {
  rows.push(...groupedRows(entry, options, fields));
 } else if (underFold) {
  const activityMessages = finalMessage ? turn.assistantMessages.filter((message) => message !== finalMessage) : turn.assistantMessages;
  rows.push({ kind: 'turn-fold', key: `fold:${turn.turnId}`, ...fields });
  if (options.expandedTurns.get(turn.turnId) === true) {
   const pages = finalMessage ? [] : getShownPages(turn.assistantMessages);
   const lastPagePartId = pages[pages.length - 1]?.partId;
   const lastPageMessageId = lastPagePartId
    ? activityMessages.find((message) => message.parts.some((part) => part.partId === lastPagePartId))?.messageId
    : undefined;
   const split = lastPageMessageId ? activityMessages.findIndex((message) => message.messageId === lastPageMessageId) + 1 : 0;
   activityMessages.slice(0, split > 0 ? split : activityMessages.length).forEach((message) => addMessage(message));
   if (pages.length > 0) rows.push({ kind: 'turn-pages', key: `pages:${turn.turnId}`, ...fields });
   if (split > 0) activityMessages.slice(split).forEach((message) => addMessage(message));
  }
  if (finalMessage) addMessage(finalMessage, true);
 } else {
  turn.assistantMessages.forEach((message) => addMessage(message));
 }

 const last = rows[rows.length - 1];
 if (last.kind !== 'ungrouped' && !isHiddenUserMessage(entry.nextEntryFirstMessage)) rows[rows.length - 1] = { ...last, gapBelow: true };
 return rows;
};

const isSameSlice = (previous: MessageSlice | null, next: MessageSlice | null): boolean => (
 previous?.from?.partId === next?.from?.partId && previous?.from?.offset === next?.from?.offset
 && previous?.to?.partId === next?.to?.partId && previous?.to?.offset === next?.to?.offset
 && previous?.count === next?.count
);

const sameItems = <T,>(previous: readonly T[], next: readonly T[]): boolean => (
 previous.length === next.length && previous.every((item, index) => item === next[index])
);

const isSameRow = (previous: TimelineRow, next: TimelineRow): boolean => {
 if (previous.kind !== next.kind || previous.entry !== next.entry) return false;
 if (previous.kind === 'ungrouped' || next.kind === 'ungrouped') return true;
 if (previous.depth !== next.depth || previous.gapBelow !== next.gapBelow || previous.underFold !== next.underFold || previous.finalMessageId !== next.finalMessageId) return false;
 if (previous.kind === 'turn-message' && next.kind === 'turn-message') {
  return previous.messageId === next.messageId && previous.final === next.final && isSameSlice(previous.slice, next.slice);
 }
 if (previous.kind === 'turn-group' && next.kind === 'turn-group') {
  return previous.open === next.open && sameItems(previous.parts, next.parts);
 }
 return true;
};

export const buildTimelineRows = (
 entries: readonly TimelineEntry[],
 options: TimelineRowsOptions,
 previous: TimelineRow[],
): TimelineRow[] => {
 const previousByKey = new Map<string, TimelineRow>();
 for (const row of previous) previousByKey.set(row.key, row);
 const rows: TimelineRow[] = [];
 for (const entry of entries) {
  const built: TimelineRow[] = entry.kind === 'turn' ? turnRows(entry, options) : [{ kind: 'ungrouped', key: entry.key, entry }];
  for (const row of built) {
   const reusable = previousByKey.get(row.key);
   rows.push(reusable && isSameRow(reusable, row) ? reusable : row);
  }
 }
 const unchanged = rows.length === previous.length && rows.every((row, index) => row === previous[index]);
 return unchanged ? previous : rows;
};
