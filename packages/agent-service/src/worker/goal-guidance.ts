import type { ExtensionFactory } from '@oh-my-pi/pi-coding-agent/sdk';
import type { ContextEvent } from '@oh-my-pi/pi-coding-agent/extensibility/extensions/types';

export const GOAL_MISSION_NOTE_TYPE = 'ohpichamber-goal-mission-note';

export const GOAL_MISSION_NOTE = `<system-update>
Goal mode runs autonomously: the user is away and is not reading progress updates. When a step is finished, start the next one in the same run. Decide open questions yourself with the most sensible default, note the choice, and go on. When one part needs the user, finish every other part first. Autonomy covers the objective's own work; leave out irreversible or outward-facing actions it does not ask for.
</system-update>`;

type ContextMessage = ContextEvent['messages'][number];

export function attachGoalMissionGuidance(messages: ContextMessage[]): ContextMessage[] | undefined {
  let changed = false;
  const next: ContextMessage[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    next.push(message);
    const following = messages[index + 1];
    const alreadyNoted = following !== undefined && following.role === 'custom' && following.customType === GOAL_MISSION_NOTE_TYPE;
    if (message.role !== 'custom' || message.customType !== 'goal-mode-context' || alreadyNoted) continue;
    changed = true;
    next.push({
      role: 'custom',
      customType: GOAL_MISSION_NOTE_TYPE,
      content: GOAL_MISSION_NOTE,
      display: false,
      attribution: 'agent',
      timestamp: message.timestamp,
    });
  }
  return changed ? next : undefined;
}

export const goalGuidanceExtension: ExtensionFactory = api => {
  api.on?.('context', event => {
    const messages = attachGoalMissionGuidance(event.messages);
    return messages ? { messages } : undefined;
  });
};
