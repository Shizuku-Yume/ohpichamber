import type { createGlobalMessageStreamHub } from './lib/event-stream/index.js';
import type { createHostAgentRuntime } from './lib/host/agent-runtime.js';
import type { createSessionRuntime } from './lib/host/session-runtime.js';
import type { createCanonicalQueueRuntime } from './lib/message-queue/runtime.js';
import type { createCanonicalSessionService } from './lib/ohpichamber-sessions/canonical-session-service.js';
import type { createScheduledTasksRuntime } from './lib/scheduled-tasks/runtime.js';
import type { WorkflowsModule } from './lib/workflows/routes.js';

interface AgentLifecycleDependencies {
 getIsShuttingDown: () => boolean;
 hostAgentRuntime: Pick<ReturnType<typeof createHostAgentRuntime>, 'start' | 'stop' | 'service'>;
 globalMessageStreamHub: Pick<ReturnType<typeof createGlobalMessageStreamHub>, 'start' | 'stop'>;
 ohPiChamberSessionService: Pick<ReturnType<typeof createCanonicalSessionService>, 'list'>;
 workflowsModule: Pick<Extract<WorkflowsModule, { available: false }>, 'available'>
  | Pick<Extract<WorkflowsModule, { available: true }>, 'available' | 'deliverPending'>;
 convertLegacyQueue: () => Promise<void>;
 messageQueueRuntime: Pick<ReturnType<typeof createCanonicalQueueRuntime>, 'start' | 'stop'>;
 scheduledTasksRuntime: Pick<ReturnType<typeof createScheduledTasksRuntime>, 'start' | 'stop'>;
 sessionRuntime: Pick<ReturnType<typeof createSessionRuntime>, 'interruptBusySessionsAfterRestart'>;
}

export function createRuntimeAgentLifecycle({
 getIsShuttingDown,
 hostAgentRuntime,
 globalMessageStreamHub,
 ohPiChamberSessionService,
 workflowsModule,
 convertLegacyQueue,
 messageQueueRuntime,
 scheduledTasksRuntime,
 sessionRuntime,
}: AgentLifecycleDependencies) {
 const ensureGlobalWatcherStarted = async () => {
  if (hostAgentRuntime.service.getState().phase !== 'ready') return;
  await globalMessageStreamHub.start();
  const listed = await ohPiChamberSessionService.list();
  if (Object.keys(listed.errors).length > 0) {
   console.warn('[agent-events] persisted session discovery was partial:', Object.values(listed.errors).join(','));
  }
 };
 const startAgentService = async () => {
  await hostAgentRuntime.start();
  if (getIsShuttingDown()) return hostAgentRuntime.service.getState();
  await ensureGlobalWatcherStarted();
  if (workflowsModule.available) void workflowsModule.deliverPending();
  await convertLegacyQueue();
  await messageQueueRuntime.start();
  await scheduledTasksRuntime.start();
  return hostAgentRuntime.service.getState();
 };
 const stopAgentService = async () => {
  await scheduledTasksRuntime.stop();
  await messageQueueRuntime.stop();
  await globalMessageStreamHub.stop();
  await hostAgentRuntime.stop();
  sessionRuntime.interruptBusySessionsAfterRestart();
 };
 return { ensureGlobalWatcherStarted, startAgentService, stopAgentService };
}
