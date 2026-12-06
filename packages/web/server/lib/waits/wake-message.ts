import type { z } from 'zod';
import type { waitArgsSchema } from './wait-args.js';

import { escapeAttribute } from '../dispatch-results/runtime.js';

export interface WaitSubject {
  title: string;
  label: string | null;
}

export interface WaitWake {
  outcome: 'fired' | 'ended';
  summary: string;
  messageID: string | null;
}

export interface WakingWait extends WaitSubject {
  id: string;
  type: string;
  args: WaitArgs;
  wake: WaitWake;
}

export type WaitArgs = z.output<ReturnType<typeof waitArgsSchema>>;

export const WAIT_WAKE_SOURCE = 'ohpichamber-wait';


const cleanText = (text: string) => text.replace(/[<>]/g, '').trim();
const escapeText = (text: string) => text.trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const subjectOf = (wait: WaitSubject) => (wait.label ? `${cleanText(wait.title)} (${cleanText(wait.label)})` : cleanText(wait.title));

export const buildWakeMessage = (wait: WakingWait) => {
  const subject = subjectOf(wait);
  const script = wait.type === 'script';
  const summary = script ? wait.wake.summary.trim() : cleanText(wait.wake.summary);
  const shown = script ? escapeText(summary) : summary;
  const fired = wait.wake.outcome === 'fired';
  const report = script
    ? [`${subject} fired. What your script returned:`, shown]
    : [`${subject} fired: ${summary}`];
  const lines = fired
    ? [...report, 'The wait is over. Act on it; call wait.start again when you need to wait once more.']
    : [
      `${subject} ended without firing: ${shown}.`,
      script
        ? 'Nothing will wake you for it any more. Go on without it, or fix the script and start it again.'
        : 'Nothing will wake you for it any more. Go on without it, or call wait.start again when you need to wait once more.',
    ];
  const firstLine = (summary.split('\n')[0] ?? '').slice(0, 160);
  return {
    text: `<ohpichamber-wait source="${escapeAttribute(wait.type)}" wait="${escapeAttribute(wait.id)}" outcome="${wait.wake.outcome}">\n${lines.join('\n')}\n</ohpichamber-wait>`,
    description: fired ? `${subject}: ${firstLine}` : `${subject} ended: ${firstLine}`,
    metadata: {
      source: WAIT_WAKE_SOURCE,
      waitId: wait.id,
      type: wait.type,
      title: wait.title,
      label: wait.label,
      outcome: wait.wake.outcome,
      minutes: wait.args.minutes ?? null,
      subject,
      summary,
    },
  };
};
