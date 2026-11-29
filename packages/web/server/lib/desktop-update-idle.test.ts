import { describe, expect, it } from 'vitest';

import { collectDesktopUpdateIdle, type DesktopUpdateIdleParts } from './desktop-update-idle-status.js';

const quiet = (live = false) => ({ load: async () => undefined, hasLiveWork: () => live });

const owners = (overrides: Partial<DesktopUpdateIdleParts> = {}): DesktopUpdateIdleParts => ({
  canReadSessions: () => true,
  sessionRuntime: {
    getSessionStateSnapshot: () => ({}),
    getSessionActivitySnapshot: () => ({}),
    getPendingBlockingRequestsSnapshot: () => ({}),
  },
  terminalRuntime: { listTerminals: () => [] },
  scheduledTasksRuntime: { getStatus: () => ({ runningScheduledTasksCount: 0, queuedScheduledTasksCount: 0 }) },
  workflowRuntime: { hasLiveRun: () => false },
  messageQueueRuntime: quiet(),
  autoReviewRuntime: quiet(),
  ...overrides,
});

describe('collectDesktopUpdateIdle', () => {
  const state = async (overrides: Partial<DesktopUpdateIdleParts> = {}) =>
    (await collectDesktopUpdateIdle(owners(overrides))).state;

  it('accepts verified idle sessions and blocks live, phase-active or unknown sessions', async () => {
    expect(await state()).toBe('idle');
    for (const [status, expected] of Object.entries({ idle: 'idle', running: 'busy', unavailable: 'idle', '': 'unknown' })) {
      expect(await state({ sessionRuntime: { ...owners().sessionRuntime, getSessionStateSnapshot: () => ({ s: { status } }) } })).toBe(expected);
    }
    expect(await state({
      sessionRuntime: { ...owners().sessionRuntime, getSessionActivitySnapshot: () => ({ s: { type: 'busy' } }) },
    })).toBe('busy');
    expect(await state({
      sessionRuntime: { ...owners().sessionRuntime, getSessionActivitySnapshot: () => ({ s: { type: 'cooldown' } }) },
    })).toBe('busy');
  });

  it('counts a pending approval or question as a running session', async () => {
    const status = await collectDesktopUpdateIdle(owners({
      sessionRuntime: {
        getSessionStateSnapshot: () => ({ s: { status: 'idle' } }),
        getSessionActivitySnapshot: () => ({}),
        getPendingBlockingRequestsSnapshot: () => ({ s: { approvals: [{}], questions: [] } }),
      },
    }));
    expect(status).toEqual({ state: 'busy' });
  });

  it('requires a readable terminal list and waits for running terminals', async () => {
    expect(await state({ terminalRuntime: null })).toBe('unknown');
    expect(await state({ terminalRuntime: { listTerminals: () => [{ status: 'running' }] } })).toBe('busy');
    for (const mode of ['command', 'interactive', '', 'other']) {
      expect(await state({ terminalRuntime: { listTerminals: () => [{ status: 'running', mode }] } })).toBe(mode === 'other' ? 'unknown' : 'busy');
    }
    expect(await state({ terminalRuntime: { listTerminals: () => [{ status: 'exited' }] } })).toBe('idle');
  });

  it('counts queued and running tasks and each live work catalog', async () => {
    for (const [runningScheduledTasksCount, queuedScheduledTasksCount] of [[1, 0], [0, 1], [NaN, 0]] as const) {
      expect(await state({ scheduledTasksRuntime: { getStatus: () => ({ runningScheduledTasksCount, queuedScheduledTasksCount }) } }))
        .toBe(Number.isNaN(runningScheduledTasksCount) ? 'unknown' : 'busy');
    }
    for (const key of ['messageQueueRuntime', 'autoReviewRuntime'] as const) {
      expect(await state({ [key]: quiet(true) })).toBe('busy');
    }
    expect(await state({ workflowRuntime: { hasLiveRun: () => true } })).toBe('busy');
  });

  it('cannot authorize an install when sessions are unreadable', async () => {
    expect(await collectDesktopUpdateIdle(owners({ canReadSessions: () => false })))
      .toEqual({ state: 'unknown' });
  });

  it('stays unknown when a catalog load fails, and sees work that arrives with that load', async () => {
    const failed = await collectDesktopUpdateIdle(owners({
      messageQueueRuntime: { load: async () => { throw new Error('unreadable'); }, hasLiveWork: () => false },
    }));
    expect(failed).toEqual({ state: 'unknown' });

    let loaded = false;
    const queued = await collectDesktopUpdateIdle(owners({
      messageQueueRuntime: {
        load: async () => { loaded = true; },
        hasLiveWork: () => loaded,
      },
    }));
    expect(queued).toEqual({ state: 'busy' });
  });
});
