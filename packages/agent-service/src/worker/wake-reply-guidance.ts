import type { ExtensionFactory } from '@oh-my-pi/pi-coding-agent/sdk';
import type { ContextEvent } from '@oh-my-pi/pi-coding-agent/extensibility/extensions/types';

export const WAKE_REPLY_NOTE_TYPE = 'ohpichamber-wake-reply-note';

export const WAKE_REPLY_NOTE = `<system-update>
A wait wake continues the conversation in place: your reply to it joins the turn the user is already reading instead of opening one of its own, and the wake itself is never shown. So the reply you end such a turn with repeats what still waits on the user: an unanswered question, a decision, a step only they can take.
</system-update>`;

type ContextMessage = ContextEvent['messages'][number];
type UserContextMessage = Extract<ContextMessage, { role: 'user' }>;

const userText = (content: UserContextMessage['content']): string => {
  if (!Array.isArray(content)) return content;
  return content.filter((block) => block.type === 'text').map((block) => block.text).join('\n');
};

const WAKE_TAG = /<ohpichamber-(wait|pull-request|session|workflow|page-answer|share-answer)[\s>]/;

const isWakeUserMessage = (message: ContextMessage): message is UserContextMessage =>
  message.role === 'user' && WAKE_TAG.test(userText(message.content));

const isWakeReplyNoteMessage = (message: ContextMessage | undefined): boolean =>
  message !== undefined && message.role === 'custom' && message.customType === WAKE_REPLY_NOTE_TYPE;

export function attachWakeReplyGuidance(messages: ContextMessage[]): ContextMessage[] | undefined {
  let changed = false;
  const next: ContextMessage[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    next.push(message);
    if (!isWakeUserMessage(message) || isWakeReplyNoteMessage(messages[index + 1])) continue;
    changed = true;
    next.push({
      role: 'custom',
      customType: WAKE_REPLY_NOTE_TYPE,
      content: WAKE_REPLY_NOTE,
      display: false,
      attribution: 'agent',
      timestamp: message.timestamp,
    });
  }
  return changed ? next : undefined;
}

export const wakeReplyGuidanceExtension: ExtensionFactory = api => {
  api.on?.('context', event => {
    const messages = attachWakeReplyGuidance(event.messages);
    return messages ? { messages } : undefined;
  });
};
