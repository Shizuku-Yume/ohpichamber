import { expect, test } from 'bun:test';
import { toDraft } from './scheduledTaskEditorDraft';
import { buildEditorPayload, validateDraft } from './scheduledTaskEditorForm';

const task = () => toDraft({
  id: 'daily-check',
  name: 'Check reviews',
  enabled: true,
  targetSessionId: 'review-session',
  schedule: { kind: 'daily', time: '09:30', timezone: 'Asia/Tokyo' },
  execution: { prompt: 'List new reviews', useDefaults: true },
  state: { createdAt: 1, updatedAt: 2, lastRunAt: 2 },
}, { providerID: '', modelID: '', variant: '', agent: '' });

test('editing an existing session upgrades its single daily time without copying run state', () => {
  const draft = task();
  expect(validateDraft(draft)).toBeNull();
  const payload = buildEditorPayload(draft);
  expect(payload.targetSessionId).toBe('review-session');
  expect(payload.schedule).toEqual({ kind: 'daily', times: ['09:30'], timezone: 'Asia/Tokyo' });
  expect(payload).not.toHaveProperty('state');
});

test('switching schedule types validates only the active controls', () => {
  const draft = task();
  draft.schedule.kind = 'weekly';
  draft.schedule.weekdays = [];
  expect(validateDraft(draft)).toBe('sessions.scheduledTasks.editor.validation.atLeastOneWeekday');
  draft.schedule.kind = 'cron';
  expect(validateDraft(draft)).toBe('sessions.scheduledTasks.editor.validation.cronRequired');
  draft.schedule.cronExpression = '61 * * * *';
  expect(validateDraft(draft)).toBe('sessions.scheduledTasks.editor.validation.cronInvalid');
  draft.schedule.kind = 'once';
  expect(validateDraft(draft)).toBeNull();
});
