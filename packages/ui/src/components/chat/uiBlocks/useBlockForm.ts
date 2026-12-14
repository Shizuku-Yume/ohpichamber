import React from 'react';
import { useReplyDraftPersistence, type ReplyDraftStorage } from '@/hooks/useReplyDraftPersistence';
import { useI18n } from '@/lib/i18n';
import {
 describeUiBlockAnswer, describeUiBlockReplyAnswer, type UiBlockAnswer, type UiBlockAnswerData,
 type UiBlockFieldValue, type UiBlockReplyAnswerData,
} from './answer';
import { blockDecisions, blockFields, decisionTitles, noteSlot, type BlockValue } from './catalog';

export type UiBlockHost =
 | { kind: 'page'; submit: ((answer: UiBlockAnswer) => Promise<void>) | null; answered: UiBlockAnswerData | null }
 | {
  kind: 'reply';
  submit: ((answer: UiBlockReplyAnswerData, text: string) => Promise<void>) | null;
  answered: UiBlockReplyAnswerData | null;
 };

type Chosen = ReadonlyMap<string, string | null>;
type Notes = ReadonlyMap<string, string>;

const chosenFrom = (host: UiBlockHost): Chosen => {
 if (!host.answered) return new Map();
 if (host.kind === 'page') return new Map([[host.answered.value ?? '', host.answered.button]]);
 return new Map(host.answered.picks.map((pick) => [pick.value ?? '', pick.button ?? null]));
};

const notesFrom = (host: UiBlockHost): Notes => (host.kind === 'reply' && host.answered
 ? new Map(host.answered.picks.flatMap((pick) => (pick.note ? [[pick.value ?? '', pick.note]] : [])))
 : new Map());

type FormState = {
 values: Record<string, UiBlockFieldValue>;
 setValue: (name: string, value: UiBlockFieldValue) => void;
 press: (button: string, value?: string) => void;
 disabled: boolean;
 chosen: Chosen;
 folds: boolean;
 titles: ReadonlySet<string>;
 notes: Notes;
 setNote: (decision: string, note: string) => void;
 answerWithNote: (decision: string) => void;
 reopen: (decision: string) => void;
};

export const FormContext = React.createContext<FormState>({
 values: {},
 setValue: () => { },
 press: () => { },
 disabled: true,
 chosen: new Map(),
 folds: false,
 titles: new Set(),
 notes: new Map(),
 setNote: () => { },
 answerWithNote: () => { },
 reopen: () => { },
});

type Delivery = 'idle' | 'sending' | 'sent' | 'failed';

const pageNote = (answer: UiBlockHost['answered']) => (answer && 'note' in answer ? answer.note ?? '' : '');

export function useBlockForm(root: BlockValue, complete: boolean, host: UiBlockHost, draft?: ReplyDraftStorage) {
 const { t } = useI18n();
 const [restored] = React.useState(() => draft?.load());
 const [values, setValues] = React.useState<Record<string, UiBlockFieldValue>>(() => host.answered?.values ?? restored?.values ?? {});
 const [chosen, setChosen] = React.useState<Chosen>(() => host.answered ? chosenFrom(host) : new Map(restored?.chosen));
 const [notes, setNotes] = React.useState<Notes>(() => host.answered ? notesFrom(host) : new Map(restored?.notes));
 const [delivery, setDelivery] = React.useState<Delivery>(host.answered ? 'sent' : 'idle');
 const sent = delivery === 'sent';
 const failed = delivery === 'failed';
 const [note, setNote] = React.useState(() => host.answered ? pageNote(host.answered) : restored?.note ?? '');
 const [noteOpen, setNoteOpen] = React.useState(() => pageNote(host.answered) !== '');
 useReplyDraftPersistence(draft, values, chosen, notes, note, sent, host.answered !== null);
 // An answer stored after this block mounted (given on another device, or
 // read back after a reload) shows here too and freezes the block.
 const [shownAnswer, setShownAnswer] = React.useState(host.answered);
 if (host.answered !== shownAnswer) {
  setShownAnswer(host.answered);
  if (host.answered) {
   setValues(host.answered.values);
   setChosen(chosenFrom(host));
   setNotes(notesFrom(host));
   setNote(pageNote(host.answered));
   setNoteOpen(pageNote(host.answered) !== '');
   setDelivery('sent');
  }
 }
 const fields = React.useMemo(() => (root && complete ? blockFields(root) : []), [root, complete]);
 const decisions = React.useMemo(() => (root ? blockDecisions(root) : []), [root]);
 const titles = React.useMemo(() => (root ? decisionTitles(root) : new Set<string>()), [root]);
 const answerValues = React.useMemo<Record<string, UiBlockFieldValue>>(() => {
  if (host.answered) return host.answered.values;
  const initial = Object.fromEntries(fields.flatMap((field) => (
   field.initial === undefined ? [] : [[field.name, field.initial] as const]
  )));
  return Object.fromEntries(Object.entries({ ...initial, ...values }).filter(([, value]) => value.length > 0));
 }, [fields, values, host.answered]);
 const disabled = !host.submit || !complete || delivery === 'sending' || sent;

 // State arrives a render late, and a press can answer twice within one.
 // Taken until a send fails: an answered block stays answered.
 const delivering = React.useRef(false);
 const deliver = React.useCallback(async (send: () => Promise<void>) => {
  if (delivering.current) return;
  delivering.current = true;
  setDelivery('sending');
  try {
   await send();
   setDelivery('sent');
  } catch {
   delivering.current = false;
   setDelivery((current) => current === 'sent' ? 'sent' : 'failed');
  }
 }, []);
 const replyAnswer = React.useCallback((choices: Chosen) => {
  const answer: UiBlockReplyAnswerData = {
   picks: [],
   values: answerValues,
   skipped: [],
  };
  // A note written on a card answers it even when no button was pressed.
  for (const decision of decisions) {
   const pick: UiBlockReplyAnswerData['picks'][number] = {};
   const button = choices.get(decision);
   const decisionNote = notes.get(decision)?.trim();
   if (button) pick.button = button;
   if (decision) pick.value = decision;
   if (decisionNote) pick.note = decisionNote;
   if (pick.button || pick.note) answer.picks.push(pick);
   else answer.skipped.push(decision);
  }
  return answer;
 }, [decisions, answerValues, notes]);
 const sendReply = React.useCallback((choices: Chosen) => {
  if (host.kind !== 'reply' || !host.submit) return;
  const { submit } = host;
  const answer = replyAnswer(choices);
  void deliver(() => submit(answer, describeUiBlockReplyAnswer(fields, answer)));
 }, [host, replyAnswer, fields, deliver]);

 const form = React.useMemo<FormState>(() => ({
  values: answerValues,
  disabled,
  chosen,
  folds: host.kind === 'reply',
  titles,
  notes,
  setValue: (name, value) => setValues((previous) => ({ ...previous, [name]: value })),
  setNote: (decision, text) => setNotes((previous) => new Map(previous).set(decision, text)),
  answerWithNote: (decision) => {
   if (disabled || delivering.current) return;
   const next = new Map(chosen).set(decision, null);
   setChosen(next);
   if (decisions.every((item) => next.has(item))) sendReply(next);
  },
  reopen: (decision) => {
   if (disabled || delivering.current) return;
   const next = new Map(chosen);
   next.delete(decision);
   setChosen(next);
  },
  press: (button, value) => {
   if (disabled || delivering.current) return;
   const decision = value ?? '';
   if (host.kind === 'page') {
    if (!host.submit) return;
    const { submit } = host;
    const trimmedNote = note.trim();
    const data: UiBlockAnswerData = { button, values: answerValues };
    if (value) data.value = value;
    if (trimmedNote) data.note = trimmedNote;
    setChosen(new Map([[decision, button]]));
    void deliver(() => submit({ summary: describeUiBlockAnswer(fields, data, t('chat.uiBlock.note.label')), data }));
    return;
   }
   // A press chooses; pressing the chosen button again clears the choice.
   const next = new Map(chosen);
   if (next.get(decision) === button) next.delete(decision);
   else next.set(decision, button);
   setChosen(next);
   if (decisions.every((item) => next.has(item))) sendReply(next);
  },
 }), [answerValues, disabled, chosen, titles, notes, host, fields, decisions, deliver, sendReply, note, t]);

 const showNote = host.kind === 'page' && Boolean(host.submit || (sent && note));
 const slotPlace = React.useMemo(() => (root && showNote ? noteSlot(root) : null), [root, showNote]);
 const waiting = host.kind === 'page' && Boolean(host.submit || sent);
 const page = host.kind === 'page' ? {
  waiting,
  sendButton: waiting && complete && decisions.length === 0
   ? { label: host.answered?.button ?? t('chat.uiBlock.send'), variant: 'primary' }
   : null,
  note: showNote && (noteOpen || !disabled) ? {
   open: noteOpen, text: note, setText: setNote, expand: () => setNoteOpen(true), slotPlace,
  } : null,
 } : null;
 const fieldOnly = complete && decisions.length === 0 && fields.length > 0;
 const reply = host.kind === 'reply' && (host.submit || sent) && (fieldOnly || decisions.length > 0) ? {
  fieldOnly,
  hasValue: Object.values(answerValues).some((value) => (Array.isArray(value) ? value.length > 0 : value.trim() !== '')),
  total: decisions.length,
  canSendChosen: !sent && chosen.size > 0 && (chosen.size < decisions.length || failed),
  send: () => sendReply(chosen),
 } : null;
 return { form, page, reply, sent, failed };
}
