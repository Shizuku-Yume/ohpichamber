import { isValidCronExpression } from '@/lib/cron';
import type { I18nKey } from '@/lib/i18n';
import { buildScheduledTaskPayload, type ScheduledTaskDraft } from './scheduledTaskEditorDraft';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateDraft({ sessionMode, targetSessionId, name, execution, schedule }: ScheduledTaskDraft): I18nKey | null {
  if (sessionMode === 'existing' && !targetSessionId) return 'sessions.scheduledTasks.editor.targetRequired';
  if (!name.trim()) return 'sessions.scheduledTasks.editor.validation.taskNameRequired';
  if (!execution.prompt.trim()) return 'sessions.scheduledTasks.editor.validation.promptRequired';
  if (!execution.useDefaults && (!execution.providerID.trim() || !execution.modelID.trim())) {
    return 'sessions.scheduledTasks.editor.validation.modelRequired';
  }

  if (schedule.kind === 'once') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(schedule.onceDate)) return 'sessions.scheduledTasks.editor.validation.dateFormat';
    if (!TIME.test(schedule.onceTime)) return 'sessions.scheduledTasks.editor.validation.timeFormat';
  } else if (schedule.kind === 'cron') {
    if (!schedule.cronExpression.trim()) return 'sessions.scheduledTasks.editor.validation.cronRequired';
    if (!isValidCronExpression(schedule.cronExpression).valid) return 'sessions.scheduledTasks.editor.validation.cronInvalid';
  } else {
    if (!schedule.times.some((value) => TIME.test(value))) return 'sessions.scheduledTasks.editor.validation.atLeastOneTime';
    if (schedule.kind === 'weekly' && !schedule.weekdays.length) return 'sessions.scheduledTasks.editor.validation.atLeastOneWeekday';
  }

  return schedule.timezone.trim() ? null : 'sessions.scheduledTasks.editor.validation.timezoneRequired';
}

export function buildEditorPayload(draft: ScheduledTaskDraft) {
  const payload = buildScheduledTaskPayload(draft);
  delete payload.runInWorktree;
  delete payload.baseBranch;
  delete payload.cleanupWorktree;
  if (payload.execution) delete payload.execution.agent;
  if (draft.state && draft.sessionMode === 'new') payload.state = draft.state;
  return payload;
}
