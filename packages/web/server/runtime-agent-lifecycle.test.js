import { describe, expect, it } from 'vitest';
import { createRuntimeAgentLifecycle } from './runtime-agent-lifecycle.js';

function setup(inFlightShutdown = false, phase = 'ready') {
  const steps = [];
  const step = (name) => async () => { steps.push(name); };
  const state = { phase };
  const lifecycle = createRuntimeAgentLifecycle({
    getIsShuttingDown: () => inFlightShutdown,
    hostAgentRuntime: {
      start: step('agent start'),
      stop: step('agent stop'),
      service: { getState: () => state },
    },
    globalMessageStreamHub: { start: step('watcher start'), stop: step('watcher stop') },
    ohPiChamberSessionService: {
      list: async () => {
        steps.push('restore sessions');
        return { errors: {} };
      },
    },
    workflowsModule: { available: true, deliverPending: step('workflows deliver') },
    convertLegacyQueue: step('queue migrate'),
    messageQueueRuntime: { start: step('queue start'), stop: step('queue stop') },
    scheduledTasksRuntime: { start: step('scheduler start'), stop: step('scheduler stop') },
    sessionRuntime: { interruptBusySessionsAfterRestart: () => { steps.push('interrupt busy sessions'); } },
  });
  return { lifecycle, state, steps };
}

describe('Web runtime Agent Service lifecycle', () => {
  it('brings up one watcher and starts the scheduler after queue migration, then stops in reverse order', async () => {
    const { lifecycle, state, steps } = setup();
    await expect(lifecycle.startAgentService()).resolves.toBe(state);
    await lifecycle.stopAgentService();
    expect(steps).toEqual([
      'agent start', 'watcher start', 'restore sessions', 'workflows deliver', 'queue migrate',
      'queue start', 'scheduler start', 'scheduler stop', 'queue stop', 'watcher stop',
      'agent stop', 'interrupt busy sessions',
    ]);
  });

  it('does not start dependent services if shutdown began while the agent was starting', async () => {
    const { lifecycle, state, steps } = setup(true);
    await expect(lifecycle.startAgentService()).resolves.toBe(state);
    expect(steps).toEqual(['agent start']);
  });

  it('does not restore sessions while the Agent Service is not ready', async () => {
    const { lifecycle, steps } = setup(false, 'starting');
    await lifecycle.ensureGlobalWatcherStarted();
    expect(steps).toEqual([]);
  });
});
