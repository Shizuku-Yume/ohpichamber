import { expect, test } from 'bun:test';
import {
  SessionMetadataPatchSchema,
  SessionMetadataSchema,
  SessionMetadataStateSchema,
  projectSessionMetadataForRead,
} from './metadata.ts';

test('metadata patches accept an optional decimal revision and reject malformed preconditions', () => {
  const patch = { expectedRevision: '0', changes: { notes: 'first' } };
  expect(SessionMetadataPatchSchema.parse(patch)).toEqual(patch);
  expect(SessionMetadataPatchSchema.parse({ changes: {} })).toEqual({ changes: {} });
  for (const expectedRevision of [0, -1, null, '01', '-1', '18446744073709551616']) {
    expect(SessionMetadataPatchSchema.safeParse({ expectedRevision, changes: {} }).success).toBe(false);
  }
});

const goal = {
  id: 'goal_1', objective: 'Ship it', objectiveFile: true, status: 'active', tokenBudget: 100,
  tokensUsed: 1, tokensBaseline: 2, tokensCommitted: 3, turnsUsed: 4, blockedStreak: 5,
  auditFailStreak: 6, note: 'note', statusReason: 'reason',
};
const links = [
  { kind: 'issue', id: 'link_1', title: 'Issue', url: 'https://example.test/i', linkedAt: 1, number: 1, author: 'A', authorAvatarUrl: 'avatar' },
  { kind: 'pull', id: 'link_2', title: 'Pull', url: 'https://example.test/p', linkedAt: 2, number: 2 },
  { kind: 'guest', id: 'link_4', title: 'Guest', url: 'https://example.test/g', linkedAt: 4, providerId: 'provider_1', identifier: 'guest_1', thread: 'issue', data: { ok: true } },
  { kind: 'external', id: 'link_5', title: 'External', url: 'https://example.test/e', linkedAt: 5, thread: 'change', identifier: 'ext_1' },
];
const multirun = {
  version: 1, sessionID: 'session_1', group: { kind: 'id', id: '550e8400-e29b-41d4-a716-446655440000' },
  groupSlug: 'group_1', runGroup: 'g1', providerID: 'provider_1', modelID: 'model_1', index: 1,
  role: 'run', title: 'Run', autoFusion: { providerID: 'provider_1', modelID: 'model_1', variant: 'v1', agent: 'agent_1', launcherId: 'launcher_1' },
};
const metadata = {
  folder: 'folder_1', isPinned: true, color: 'blue', icon: 'star', notes: 'Notes',
  ohpichamber: {
    knowledge_context_delivered: 'cursor', context_obligatory_last_compaction_message_id: 'message_1',
    project_context_pins: { notes: ['note_1'], plans: ['plan_1'] },
    context_obligatory_messages: [{ id: 'message_1', createdAt: 1, role: 'user' }], linked_issues: links,
    work: { state: 'done', openedAt: 1, openedBy: 'user', doneAt: 2, suggestDoneAt: null },
    reviewOffer: { at: 3 }, pinned: { at: 4 },
    workbench: { lastIdleAt: 5, viewedAt: 6, lastTurnOutcome: 'completed' },
    turn: { endedAt: 5, durationMs: 1_500 }, reviewSessionID: 'session_3', kind: 'review', originalSessionID: 'session_1', multirun,
  },
};

test('metadata preserves presentation and all operational shapes', () => {
  expect(SessionMetadataSchema.parse(metadata)).toEqual(metadata);
  const emptyAssist = { ohpichamber: { assist: { recap: '', suggestion: '', forMessageID: 'message_1', generatedAt: 1 } } };
  expect(SessionMetadataSchema.parse(emptyAssist)).toEqual(emptyAssist);
  expect(SessionMetadataSchema.parse({ ohpichamber: { knowledge_context_delivered: '' } })).toEqual({ ohpichamber: { knowledge_context_delivered: '' } });
  expect(SessionMetadataSchema.parse({ ohpichamber: { goal: { objective: 'partial' } } })).toEqual({ ohpichamber: { goal: { objective: 'partial' } } });
  const pausedGoal = { ohpichamber: { goal: { status: 'paused', statusReason: 'paused in fork' } } };
  expect(SessionMetadataSchema.parse(pausedGoal)).toEqual(pausedGoal);
  const legacyFusion = { ohpichamber: { multirun: { ...multirun, group: { kind: 'legacy', scope: 'opaque_scope' }, role: 'fusion' } } };
  expect(SessionMetadataSchema.parse(legacyFusion)).toEqual(legacyFusion);
  const multirunInitialNull = { ohpichamber: { multirun: { ...multirun, sessionID: null } } };
  expect(SessionMetadataSchema.parse(multirunInitialNull)).toEqual(multirunInitialNull);
  const multirunInitialOmitted = { ohpichamber: { multirun: { ...multirun, sessionID: undefined } } };
  expect(SessionMetadataSchema.parse(multirunInitialOmitted)).toEqual({ ohpichamber: { multirun: { ...multirun, sessionID: undefined } } });
});

test('metadata rejects host-owned and malformed values', () => {
  for (const invalid of [
    { ...metadata, ohpichamber: { ...metadata.ohpichamber, goal: 'goal' } },
    { ...metadata, directory: '/tmp' }, { ...metadata, projectID: 'project_1' },
    { ...metadata, ohpichamber: { ...metadata.ohpichamber, unknown: true } },
    { ...metadata, goal: 'scalar alias' },
    { ...metadata, ohpichamber: { ...metadata.ohpichamber, kind: 'other' } },
    { ...metadata, ohpichamber: { ...metadata.ohpichamber, goal: { ...goal, status: 'unknown' } } },
    { ...metadata, ohpichamber: { ...metadata.ohpichamber, goal: { ...goal, tokenBudget: 1.5 } } },
    { ...metadata, ohpichamber: { ...metadata.ohpichamber, linked_issues: [{ ...links[0], number: 0 }] } },
    { ...metadata, ohpichamber: { ...metadata.ohpichamber, linked_issues: [{ ...links[3], data: { unsupported: undefined } }] } },
    { ...metadata, ohpichamber: { ...metadata.ohpichamber, work: { state: 'bad' } } },
    { ...metadata, ohpichamber: { ...metadata.ohpichamber, multirun: { ...multirun, group: { kind: 'legacy', scope: '/absolute' }, role: 'fusion' } } },
    { ...metadata, ohpichamber: { ...metadata.ohpichamber, multirun: { ...multirun, group: { kind: 'legacy', scope: 'opaque' }, role: 'run' } } },
    { ...metadata, ohpichamber: { ...metadata.ohpichamber, multirun: { ...multirun, sessionID: '' } } },
    { ...metadata, ohpichamber: { ...metadata.ohpichamber, multirun: { ...multirun, sessionID: 123 } } },
  ]) expect(SessionMetadataSchema.safeParse(invalid).success).toBe(false);
});

test('metadata state distinguishes missing null revision zero from present empty object', () => {
  expect(SessionMetadataStateSchema.parse({ sessionId: 'session_1', revision: '0', metadata: null })).toEqual({ sessionId: 'session_1', revision: '0', metadata: null });
  expect(SessionMetadataStateSchema.parse({ sessionId: 'session_1', revision: '1', metadata: {} })).toEqual({ sessionId: 'session_1', revision: '1', metadata: {} });
  expect(SessionMetadataStateSchema.safeParse({ sessionId: 'session_1', revision: '0', metadata: {} }).success).toBe(false);
  expect(SessionMetadataStateSchema.safeParse({ sessionId: 'session_1', revision: '1', metadata: null }).success).toBe(false);
});

test('metadata patches support typed null deletion and reject malformed patch values', () => {
  const cleared = {
    changes: {
      folder: null, isPinned: null, color: null, icon: null, notes: null, ohpichamber: {
        goal: null, assist: null, knowledge_context_delivered: null, context_obligatory_last_compaction_message_id: null,
        project_context_pins: null, context_obligatory_messages: null, linked_issues: null, work: null, reviewOffer: null,
        pinned: null, workbench: null, turn: null,
        reviewSessionID: null, kind: null, originalSessionID: null, multirun: null,
      },
    }
  };
  expect(SessionMetadataPatchSchema.parse(cleared)).toEqual(cleared);
  for (const invalid of [
    { changes: { folder: 1 } }, { changes: { ohpichamber: { goal: 'bad' } } },
    { changes: { ohpichamber: { assist: { suggestion: 1 } } } },
    { changes: { ohpichamber: { reviewOffer: { at: 'bad' } } } },
    { changes: { ohpichamber: { knowledge_context_delivered: 1 } } },
    { changes: { ohpichamber: { unknown: null } } },
  ]) expect(SessionMetadataPatchSchema.safeParse(invalid).success).toBe(false);
  const nestedDeletion = {
    changes: {
      ohpichamber: {
        goal: { objective: null, note: null }, assist: { suggestion: null },
        project_context_pins: { notes: null }, work: { openedAt: null }, reviewOffer: { at: null },
      }
    }
  };
  expect(SessionMetadataPatchSchema.parse(nestedDeletion)).toEqual(nestedDeletion);
  expect(SessionMetadataSchema.safeParse({
    ohpichamber: {
      goal: { objective: null }, assist: { suggestion: null }, project_context_pins: { notes: null },
      work: { openedAt: null }, reviewOffer: { at: null },
    }
  }).success).toBe(false);
});

test('workbench metadata pins a session, carries the unread watermark and the last turn', () => {
  const operational = {
    pinned: { at: 1_700_000_000_000 },
    workbench: { lastIdleAt: 1_700_000_000_000, lastTurnOutcome: 'failed' },
    turn: { endedAt: 1_700_000_000_000, durationMs: 1_500.5 },
  };
  expect(SessionMetadataSchema.parse({ ohpichamber: operational })).toEqual({ ohpichamber: operational });
  // The view watermark is only written after the ending it acknowledges.
  const viewed = { ohpichamber: { workbench: { lastIdleAt: 9, viewedAt: 9 } } };
  expect(SessionMetadataSchema.parse(viewed)).toEqual(viewed);
  // A cancelled turn is an outcome too.
  const cancelled = { ohpichamber: { workbench: { lastTurnOutcome: 'cancelled' } } };
  expect(SessionMetadataSchema.parse(cancelled)).toEqual(cancelled);
  // A pin can name the list it sits in; the id bound matches the Host settings
  // schema's 64 characters.
  const listed = { ohpichamber: { pinned: { at: 1, list: 'a'.repeat(64) } } };
  expect(SessionMetadataSchema.parse(listed)).toEqual(listed);
  for (const invalid of [
    { ohpichamber: { pinned: { at: -1 } } },
    { ohpichamber: { pinned: {} } },
    { ohpichamber: { pinned: 1_700 } },
    { ohpichamber: { pinned: { at: 1, list: '' } } },
    { ohpichamber: { pinned: { at: 1, list: 'a'.repeat(65) } } },
    { ohpichamber: { workbench: { lastTurnOutcome: 'aborted' } } },
    { ohpichamber: { workbench: { lastIdleAt: 1.5 } } },
    { ohpichamber: { workbench: { viewedAt: 'now' } } },
    { ohpichamber: { turn: { endedAt: 5 } } },
    { ohpichamber: { turn: { endedAt: 5, durationMs: -1 } } },
    { ohpichamber: { turn: { durationMs: 5 } } },
  ]) expect(SessionMetadataSchema.safeParse(invalid).success).toBe(false);
});

test('workbench patches advance a watermark, replace a pin and delete each field', () => {
  const patch = {
    changes: {
      ohpichamber: {
        pinned: { at: 10 },
        workbench: { viewedAt: 9, lastTurnOutcome: null },
        turn: { endedAt: 9, durationMs: 2_000 },
      },
    },
  };
  expect(SessionMetadataPatchSchema.parse(patch)).toEqual(patch);
  expect(SessionMetadataPatchSchema.parse({ changes: { ohpichamber: { workbench: { viewedAt: null } } } }))
    .toEqual({ changes: { ohpichamber: { workbench: { viewedAt: null } } } });
  const pinListPatch = { changes: { ohpichamber: { pinned: { at: 1, list: 'b'.repeat(64) } } } };
  expect(SessionMetadataPatchSchema.parse(pinListPatch)).toEqual(pinListPatch);
  for (const invalid of [
    { changes: { ohpichamber: { pinned: { at: 'now' } } } },
    { changes: { ohpichamber: { pinned: { at: 1, list: 'b'.repeat(65) } } } },
    { changes: { ohpichamber: { workbench: { lastTurnOutcome: 'aborted' } } } },
    { changes: { ohpichamber: { workbench: { unknown: null } } } },
    { changes: { ohpichamber: { turn: { endedAt: 1 } } } },
    { changes: { ohpichamber: { turn: { endedAt: 1, durationMs: -5 } } } },
  ]) expect(SessionMetadataPatchSchema.safeParse(invalid).success).toBe(false);
});

test('the read projection drops unwritable linked entries and unknown keys instead of failing the read', () => {
  const legacyLinear = { kind: 'linear', id: 'linear:ENG-1', identifier: 'ENG-1', title: 'Spec', url: 'https://linear.app/x', linkedAt: 9, provider: 'linear' };
  const legacyTracker = { kind: 'tracker', id: 'tracker:OPS-7', identifier: 'OPS-7', title: 'Outage', url: 'https://tracker.example/OPS-7', linkedAt: 10 };
  const stored = {
    folder: 'folder_1',
    unknownTopLevel: { future: true },
    ohpichamber: {
      linked_issues: [legacyLinear, links[0], null, 42, legacyTracker, links[1]],
      custom_field: { text: 'kept in storage, dropped on the wire' },
      pinned: { at: 4 },
    },
  };
  expect(projectSessionMetadataForRead(stored)).toEqual({
    folder: 'folder_1',
    ohpichamber: { linked_issues: [links[0], links[1]], pinned: { at: 4 } },
  });
  expect(projectSessionMetadataForRead(null)).toEqual({});
  expect(projectSessionMetadataForRead({ ohpichamber: 'junk' })).toEqual({});
  expect(projectSessionMetadataForRead({ isPinned: 'yes' })).toEqual({});
  // Malformed values of known keys drop only their own key.
  expect(projectSessionMetadataForRead({ ohpichamber: { pinned: { at: 'never' }, turn: { endedAt: 5, durationMs: 4 } } }))
    .toEqual({ ohpichamber: { turn: { endedAt: 5, durationMs: 4 } } });
});
