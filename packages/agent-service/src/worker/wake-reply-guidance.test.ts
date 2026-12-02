import { describe, expect, test } from 'bun:test';
import type { CustomMessage } from '@oh-my-pi/pi-agent-core/compaction/messages';
import type { UserMessage } from '@oh-my-pi/pi-ai';
import { attachWakeReplyGuidance, WAKE_REPLY_NOTE, WAKE_REPLY_NOTE_TYPE, wakeReplyGuidanceExtension } from './wake-reply-guidance.ts';

const wakeMessage: UserMessage = {
  role: 'user',
  content: '<ohpichamber-wait source="ohpichamber-wait" wait="w1" outcome="fired">\nTimer fired: 5 minutes passed.\nThe wait is over. Act on it.\n</ohpichamber-wait>',
  synthetic: true,
  timestamp: 100,
};
const userPrompt: UserMessage = { role: 'user', content: 'What do you think?', timestamp: 101 };

describe('wake reply guidance', () => {
  test('the note carries the repeat-what-waits instruction', () => {
    expect(WAKE_REPLY_NOTE).toContain('repeats what still waits on the user');
  });

  test('a wake user message gains the note right after it', () => {
    const result = attachWakeReplyGuidance([userPrompt, wakeMessage]);
    expect(result).toHaveLength(3);
    expect(result?.[0]).toBe(userPrompt);
    expect(result?.[1]).toBe(wakeMessage);
    expect(result?.[2]).toMatchObject({
      role: 'custom',
      customType: WAKE_REPLY_NOTE_TYPE,
      display: false,
      content: expect.stringContaining('repeats what still waits on the user'),
    });
  });

  test('turns without a wake stay untouched, and the note is never duplicated', () => {
    expect(attachWakeReplyGuidance([userPrompt])).toBeUndefined();
    const once = attachWakeReplyGuidance([wakeMessage]);
    expect(once).toBeDefined();
    expect(attachWakeReplyGuidance(once!)).toBeUndefined();
  });

  test('the extension hook rewrites the context event messages', () => {
    const handlers: Array<(event: { type: 'context'; messages: unknown[] }) => { messages?: unknown[] } | undefined> = [];
    // SAFETY: minimal ExtensionAPI test stub implementing only on('context'), as the host-tool tests do.
    wakeReplyGuidanceExtension({ on: (event: string, handler: (event: { type: 'context'; messages: unknown[] }) => { messages?: unknown[] } | undefined) => { if (event === 'context') handlers.push(handler); } } as never);
    expect(handlers).toHaveLength(1);
    const result = handlers[0]!({ type: 'context', messages: [wakeMessage] });
    expect(result?.messages).toHaveLength(2);
    expect(result?.messages?.[1]).toMatchObject({ content: expect.stringContaining('repeats what still waits on the user') });
    expect(handlers[0]!({ type: 'context', messages: [userPrompt] })).toBeUndefined();
  });

  test('array-shaped user content is read for the wake marker', () => {
    const arrayContent: UserMessage = { role: 'user', content: [{ type: 'text', text: '<ohpichamber-wait source="x" wait="w" outcome="fired">' }], timestamp: 102 };
    expect(attachWakeReplyGuidance([arrayContent])).toBeDefined();
    const plain: CustomMessage = { role: 'custom', customType: 'other', content: '<ohpichamber-wait not a user message', display: false, timestamp: 103 };
    expect(attachWakeReplyGuidance([plain])).toBeUndefined();
  });
});
