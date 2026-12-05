import { describe, expect, it, vi } from 'vitest';
import { createGlobalMessageStreamHub } from '../event-stream/global-hub.js';
import { deferred, encodeEvent, event, scope, streamBoundary } from '../event-stream/canonical-test-fixtures.js';
import { createHostEventPipeline } from './event-pipeline.js';

const COMPLETE_SCOPE = {
  projectId: 'project',
  workspaceId: 'workspace',
  cwd: '/private/workspace',
  agentDirectoryId: 'agent',
  agentDirectory: '/private/agent',
  rootSessionId: 'session',
};

const pipelineEvent = (sequence, fields = {}) => event(sequence, {
  type: 'run.started',
  runId: 'run-1',
  createdAt: sequence,
  ...fields,
});

const updatedSession = {
  sessionId: 'session',
  rootSessionId: 'session',
  projectId: 'project',
  workspaceId: 'workspace',
  displayPath: '.',
  createdAt: 1,
  updatedAt: 2,
  epoch: 'epoch',
  headSequence: '0',
  runtimeStatus: 'idle',
  activeRunId: null,
  mode: { kind: 'main' },
};

const createRecordingMembers = (record) => {
  const gates = new Map();
  const gateFor = (name) => {
    if (!gates.has(name)) gates.set(name, { entering: deferred(), continuing: deferred() });
    return gates.get(name);
  };
  const gateAll = async (name) => {
    record.push(`${name}:enter`);
    const gate = gateFor(name);
    gate.entering.resolve();
    await gate.continuing.promise;
    record.push(`${name}:exit`);
  };
  const release = async (name) => {
    await entered(name);
    gateFor(name).continuing.resolve();
    await vi.waitFor(() => {
      expect(record).toContain(`${name}:exit`);
    });
  };
  const entered = (name) => gateFor(name).entering.promise;
  const members = {
    unsubscribeSession: vi.fn(async () => {
      record.push('unsubscribe');
    }),
    sessionRuntime: {
      applySnapshot: vi.fn(),
      processCanonicalEvent: vi.fn(() => {
        record.push('sessionRuntime');
      }),
    },
    messageQueueRuntime: {
      observe: vi.fn(async () => {
        await gateAll('messageQueue');
      }),
    },
    sessionLineage: {
      observe: vi.fn(() => {
        record.push('lineage');
      }),
    },
    permissionAutoAcceptRuntime: {
      observeSession: vi.fn(() => {
        record.push('autoAccept');
      }),
    },
    turnDurationRuntime: {
      processCanonicalEvent: vi.fn(() => {
        record.push('turnDuration');
      }),
    },
    sessionAssistRuntime: {
      processCanonicalEvent: vi.fn(() => {
        record.push('assist');
      }),
    },
    sessionWorkRuntime: {
      processCanonicalEvent: vi.fn(() => {
        record.push('sessionWork');
      }),
    },
    contextObligatoryRuntime: {
      processCanonicalEvent: vi.fn(() => {
        record.push('contextObligatory');
      }),
    },
    linearSessionStatusRuntime: {
      processCanonicalEvent: vi.fn(() => {
        record.push('linearStatus');
      }),
    },
    dispatchResultsRuntime: {
      processCanonicalEvent: vi.fn(async () => {
        await gateAll('dispatchResults');
      }),
    },
    notificationTriggerRuntime: {
      processCanonicalEvent: vi.fn(async () => {
        await gateAll('notifications');
      }),
    },
  };
  return { members, release, entered };
};

const startPipeline = (members) => {
  const boundary = streamBoundary();
  const hub = createGlobalMessageStreamHub({
    service: boundary.service,
    resolveSessionScope: async () => scope,
  });
  const pipeline = createHostEventPipeline(members);
  hub.subscribeEvent(pipeline.processCanonicalEvent);
  return { boundary, hub };
};

const PREFIX_AT_QUEUE_ENTRY = [
  'sessionRuntime',
  'messageQueue:enter',
];

const MIDDLE_AFTER_QUEUE = [
  'messageQueue:exit',
  'lineage',
  'turnDuration',
  'assist',
  'sessionWork',
  'contextObligatory',
  'linearStatus',
];

describe('host event pipeline ordering', () => {
  it('fans one canonical event through session runtime, message queue, dispatch results, and notification triggers in order', async () => {
    const record = [];
    const { members, release, entered } = createRecordingMembers(record);
    const { boundary, hub } = startPipeline(members);
    await hub.start(['session']);
    boundary.push(encodeEvent(pipelineEvent(1)));
    await entered('messageQueue');
    expect(record).toEqual(PREFIX_AT_QUEUE_ENTRY);
    expect(members.dispatchResultsRuntime.processCanonicalEvent).not.toHaveBeenCalled();
    expect(members.notificationTriggerRuntime.processCanonicalEvent).not.toHaveBeenCalled();
    await release('messageQueue');
    await entered('dispatchResults');
    expect(record).toEqual([
      ...PREFIX_AT_QUEUE_ENTRY,
      ...MIDDLE_AFTER_QUEUE,
      'dispatchResults:enter',
    ]);
    expect(members.notificationTriggerRuntime.processCanonicalEvent).not.toHaveBeenCalled();
    expect(members.permissionAutoAcceptRuntime.observeSession).not.toHaveBeenCalled();
    await release('dispatchResults');
    await entered('notifications');
    expect(record).toEqual([
      ...PREFIX_AT_QUEUE_ENTRY,
      ...MIDDLE_AFTER_QUEUE,
      'dispatchResults:enter',
      'dispatchResults:exit',
      'notifications:enter',
    ]);
    await release('notifications');
    expect(record).toEqual([
      ...PREFIX_AT_QUEUE_ENTRY,
      ...MIDDLE_AFTER_QUEUE,
      'dispatchResults:enter',
      'dispatchResults:exit',
      'notifications:enter',
      'notifications:exit',
    ]);
    expect(members.sessionRuntime.processCanonicalEvent).toHaveBeenCalledTimes(1);
    expect(members.messageQueueRuntime.observe).toHaveBeenCalledTimes(1);
    expect(members.dispatchResultsRuntime.processCanonicalEvent).toHaveBeenCalledTimes(1);
    expect(members.notificationTriggerRuntime.processCanonicalEvent).toHaveBeenCalledTimes(1);
    const runtimeScope = members.sessionRuntime.processCanonicalEvent.mock.calls[0][1];
    expect(runtimeScope).toEqual(expect.objectContaining(COMPLETE_SCOPE));
    expect(runtimeScope.sessionId).toBeUndefined();
    const queueScope = members.messageQueueRuntime.observe.mock.calls[0][0];
    expect(queueScope).toMatchObject({ ...COMPLETE_SCOPE, sessionId: 'session' });
    const dispatchScope = members.dispatchResultsRuntime.processCanonicalEvent.mock.calls[0][1];
    expect(dispatchScope).toMatchObject({ ...COMPLETE_SCOPE, sessionId: 'session' });
    expect(members.notificationTriggerRuntime.processCanonicalEvent.mock.calls[0][1]).toEqual(expect.objectContaining(COMPLETE_SCOPE));
    await hub.stop();
  });

  it('unsubscribes every deleted session id before processing a session.deleted event', async () => {
    const record = [];
    const { members, release, entered } = createRecordingMembers(record);
    const { boundary, hub } = startPipeline(members);
    await hub.start(['session']);
    boundary.push(encodeEvent(event(1, {
      type: 'session.deleted',
      partId: undefined,
      delta: undefined,
      deletedSessionIds: ['session', 'session-child'],
    })));
    await entered('messageQueue');
    expect(record.indexOf('unsubscribe')).toBeLessThan(record.indexOf('sessionRuntime'));
    expect(record.slice(0, 3)).toEqual(['unsubscribe', 'unsubscribe', 'sessionRuntime']);
    expect(members.unsubscribeSession.mock.calls.map((call) => call[0])).toEqual(['session', 'session-child']);
    await release('messageQueue');
    await entered('dispatchResults');
    await release('dispatchResults');
    await entered('notifications');
    await release('notifications');
    await hub.stop();
  });

  it('observes the session projection for session.updated events after the queue settles and before downstream runtimes', async () => {
    const record = [];
    const { members, release, entered } = createRecordingMembers(record);
    const { boundary, hub } = startPipeline(members);
    await hub.start(['session']);
    boundary.push(encodeEvent(event(1, {
      type: 'session.updated',
      partId: undefined,
      delta: undefined,
      session: updatedSession,
    })));
    await entered('messageQueue');
    expect(record.indexOf('autoAccept')).toBe(-1);
    await release('messageQueue');
    await entered('dispatchResults');
    expect(record.indexOf('autoAccept')).toBeGreaterThan(record.indexOf('lineage'));
    expect(record.indexOf('autoAccept')).toBeLessThan(record.indexOf('turnDuration'));
    expect(record.indexOf('autoAccept')).toBeLessThan(record.indexOf('dispatchResults:enter'));
    expect(members.permissionAutoAcceptRuntime.observeSession).toHaveBeenCalledTimes(1);
    expect(members.permissionAutoAcceptRuntime.observeSession.mock.calls[0][0]).toMatchObject({ sessionId: 'session' });
    await release('dispatchResults');
    await entered('notifications');
    await release('notifications');
    await hub.stop();
  });
});
