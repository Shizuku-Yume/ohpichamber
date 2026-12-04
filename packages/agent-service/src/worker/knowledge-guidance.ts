import type { ContextEvent } from '@oh-my-pi/pi-coding-agent/extensibility/extensions/types';

const PLAN_SAVE_NOTE_TYPE = 'ohpichamber-plan-save-note';

const PLAN_SAVE_NOTE = `<system-update>
In Plan mode, a plan the user asks to save goes to Project knowledge: call ohpichamber_knowledge with action "knowledge.save" and kind "plan", which Plan mode allows. Write a plan to local:// only when submitting via propose or when the user asks for a file; local:// files do not appear in Project knowledge.
</system-update>`;

type ContextMessage = ContextEvent['messages'][number];

const isPlanModeContextMessage = (message: ContextMessage): boolean =>
  message.role === 'custom' && message.customType === 'plan-mode-context';

const isPlanSaveNoteMessage = (message: ContextMessage | undefined): boolean =>
  message !== undefined && message.role === 'custom' && message.customType === PLAN_SAVE_NOTE_TYPE;

export function attachPlanSaveGuidance(messages: ContextMessage[]): ContextMessage[] | undefined {
  let changed = false;
  const next: ContextMessage[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    next.push(message);
    if (!isPlanModeContextMessage(message) || isPlanSaveNoteMessage(messages[index + 1])) continue;
    changed = true;
    next.push({
      role: 'custom',
      customType: PLAN_SAVE_NOTE_TYPE,
      content: PLAN_SAVE_NOTE,
      display: false,
      attribution: 'agent',
      timestamp: message.timestamp,
    });
  }
  return changed ? next : undefined;
}
