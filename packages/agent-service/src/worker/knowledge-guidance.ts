import type { ContextEvent } from '@oh-my-pi/pi-coding-agent/extensibility/extensions/types';

export const KNOWLEDGE_TOOL_DESCRIPTION = "The project's Notes, Todos and Plans, shown in OhPiChamber's Project knowledge panel and shared by its sessions. One action per call. "
  + 'knowledge.list returns everything unless planId or ready narrows it; read it before answering a question the project notes may hold. '
  + 'knowledge.save requires kind and body; with id it replaces, and an update may send only completed, planId or dependsOn. '
  + "Notes are short facts the user wants at hand; your own learnings go to memory. Todos are the user's backlog: add one when asked or when you stop with work left, never for the steps of your current task. "
  + 'Plans are markdown files: list gives their paths, and read or edit one with your file tools; save creates or replaces one whole. '
  + 'A new plan the user asks to save goes through knowledge.save with kind plan, in Plan mode too: the Project knowledge panel does not show session-local local:// plan files. Write a plan in local:// only for Plan mode proposals or when the user asks for a file. '
  + 'knowledge.show opens a plan for the user. knowledge.delete requires kind and id.';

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
