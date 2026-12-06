import { describe, expect, it, vi } from 'vitest';
import { createSessionObservation } from './session-observation.js';

const fixture = ({ retainSession } = {}) => {
  const hub = {
    retainSession,
    subscribeSession: vi.fn(async () => { }),
    unsubscribeSession: vi.fn(async () => { }),
  };
  const controlService = { stopProjectActionRuns: vi.fn(async () => 0) };
  const agentScopeStore = { removeSessionFamily: vi.fn(async () => 0) };
  const observation = createSessionObservation({ hub, controlService, agentScopeStore });
  return { observation, hub, controlService, agentScopeStore };
};

describe('session observation', () => {
  it('retains accepted runs through the lease api when available', async () => {
    const lease = { release: vi.fn(async () => { }) };
    const retainSession = vi.fn(async () => lease);
    const { observation, hub } = fixture({ retainSession });
    await observation.observeAcceptedRun('session');
    expect(retainSession).toHaveBeenCalledWith('session', 'run');
    expect(hub.subscribeSession).not.toHaveBeenCalled();
  });

  it('falls back to plain subscription when the lease api is absent', async () => {
    const { observation, hub } = fixture();
    await observation.observeAcceptedRun('session');
    expect(hub.subscribeSession).toHaveBeenCalledWith('session');
  });

  it('swallows observation failures with a warning instead of rejecting the prompt acceptance', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    const retainSession = vi.fn(async () => { throw Object.assign(new Error('refused'), { code: 'SESSION_GONE' }); });
    const { observation } = fixture({ retainSession });
    await expect(observation.observeAcceptedRun('session')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('[agent-events] session observation failed:', 'SESSION_GONE');
    warn.mockRestore();
  });

  it('warns with the fallback code when the failure carries no code', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    const retainSession = vi.fn(async () => { throw new Error('plain'); });
    const { observation } = fixture({ retainSession });
    await observation.observeAcceptedRun('session');
    expect(warn).toHaveBeenCalledWith('[agent-events] session observation failed:', 'SERVICE_UNAVAILABLE');
    warn.mockRestore();
  });

  it('retains then immediately releases session-created observations through the lease api', async () => {
    const lease = { release: vi.fn(async () => { }) };
    const retainSession = vi.fn(async () => lease);
    const { observation } = fixture({ retainSession });
    observation.publishSessionEvent({ type: 'ohpichamber:session-created', properties: { sessionId: 'session' } });
    await vi.waitFor(() => expect(lease.release).toHaveBeenCalled());
    expect(retainSession).toHaveBeenCalledWith('session', 'session-created');
  });

  it('ignores lifecycle events without a string session id', async () => {
    const { observation, hub } = fixture();
    observation.publishSessionEvent({ type: 'ohpichamber:session-created', properties: {} });
    observation.publishSessionEvent({ type: 'ohpichamber:session-metadata', properties: { sessionId: 42 } });
    expect(hub.subscribeSession).not.toHaveBeenCalled();
  });

  it('removes the archived family scope before unsubscribing the deleted archive stream', async () => {
    const order = [];
    const { observation, hub, agentScopeStore } = fixture();
    agentScopeStore.removeSessionFamily.mockImplementation(async () => { order.push('remove'); return 1; });
    hub.unsubscribeSession.mockImplementation(async () => { order.push('unsubscribe'); });
    await observation.onArchiveDeleted({ rootSessionId: 'root' }, { sessionId: 'session' });
    expect(agentScopeStore.removeSessionFamily).toHaveBeenCalledWith('root');
    expect(order).toEqual(['remove', 'unsubscribe']);
  });

  it('stops project action runs for every retired session', async () => {
    const { observation, controlService } = fixture();
    observation.onSessionsRetired(['a', 'b']);
    await vi.waitFor(() => expect(controlService.stopProjectActionRuns).toHaveBeenCalledTimes(2));
    expect(controlService.stopProjectActionRuns).toHaveBeenCalledWith('a');
    expect(controlService.stopProjectActionRuns).toHaveBeenCalledWith('b');
  });
});
