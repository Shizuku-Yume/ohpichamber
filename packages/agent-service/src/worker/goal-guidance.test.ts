import { describe, expect, test } from 'bun:test';
import type { CustomMessage } from '@oh-my-pi/pi-agent-core/compaction/messages';
import type { UserMessage } from '@oh-my-pi/pi-ai';
import { attachGoalMissionGuidance, GOAL_MISSION_NOTE, GOAL_MISSION_NOTE_TYPE, goalGuidanceExtension } from './goal-guidance.ts';

const goalModeContext: CustomMessage = { role: 'custom', customType: 'goal-mode-context', content: '<goal_context>Goal mode active.</goal_context>', display: false, timestamp: 100 };
const userPrompt: UserMessage = { role: 'user', content: 'Continue active goal.', timestamp: 101 };

describe('goal mission guidance', () => {
  test('the mission steering carries the finish-other-parts-first instruction', () => {
    expect(GOAL_MISSION_NOTE).toContain('When one part needs the user, finish every other part first.');
  });

  test('the goal prompt the worker sends carries the mission note right after the goal-mode-context message', () => {
    const result = attachGoalMissionGuidance([goalModeContext, userPrompt]);
    expect(result).toHaveLength(3);
    expect(result?.[0]).toBe(goalModeContext);
    expect(result?.[1]).toMatchObject({
      role: 'custom',
      customType: GOAL_MISSION_NOTE_TYPE,
      display: false,
      content: expect.stringContaining('When one part needs the user, finish every other part first.'),
    });
    expect(result?.[2]).toBe(userPrompt);
  });

  test('turns without a goal-mode-context message stay untouched, and the note is never duplicated', () => {
    expect(attachGoalMissionGuidance([userPrompt])).toBeUndefined();
    const once = attachGoalMissionGuidance([goalModeContext, userPrompt]);
    expect(once).toBeDefined();
    expect(attachGoalMissionGuidance(once!)).toBeUndefined();
  });

  test('the extension hook rewrites the context event messages', () => {
    const handlers: Array<(event: { type: 'context'; messages: unknown[] }) => { messages?: unknown[] } | undefined> = [];
    // SAFETY: minimal ExtensionAPI test stub implementing only on('context'), as the host-tool tests do.
    goalGuidanceExtension({ on: (event: string, handler: (event: { type: 'context'; messages: unknown[] }) => { messages?: unknown[] } | undefined) => { if (event === 'context') handlers.push(handler); } } as never);
    expect(handlers).toHaveLength(1);
    const result = handlers[0]!({ type: 'context', messages: [goalModeContext, userPrompt] });
    expect(result?.messages).toHaveLength(3);
    expect(result?.messages?.[1]).toMatchObject({ content: expect.stringContaining('finish every other part first') });
    expect(handlers[0]!({ type: 'context', messages: [userPrompt] })).toBeUndefined();
  });
});
