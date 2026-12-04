import type { CanonicalEvent } from '@ohpichamber/agent-contract';
import type { HubSessionScope } from '../event-stream/global-hub.js';
import type { CanonicalQueueScope } from '../message-queue/canonical-runtime.js';
import type { SessionLineage } from '../session-lineage.js';
import type { ObservedPermissionSession } from '../permission-auto-accept/runtime.js';

export interface HostEventPipelineDependencies {
  unsubscribeSession: (sessionId: string) => Promise<void>;
  sessionRuntime: {
    processCanonicalEvent: (event: CanonicalEvent, scope: HubSessionScope) => void;
  };
  messageQueueRuntime: {
    observe: (scope: CanonicalQueueScope, input: CanonicalEvent) => Promise<void>;
  };
  sessionLineage: Pick<SessionLineage, 'observe'>;
  permissionAutoAcceptRuntime: {
    observeSession: (session: ObservedPermissionSession | null | undefined) => void;
  };
  turnDurationRuntime: {
    processCanonicalEvent: (event: CanonicalEvent, scope?: { cwd?: string | undefined } | null) => void;
  };
  sessionAssistRuntime: {
    processCanonicalEvent: (event: CanonicalEvent, scope?: (HubSessionScope & { sessionId: string }) | null) => void;
  };
  sessionWorkRuntime: {
    processCanonicalEvent: (event: CanonicalEvent, scope?: (HubSessionScope & { sessionId: string }) | null) => void;
  };
  contextObligatoryRuntime: {
    processCanonicalEvent: (event: CanonicalEvent, scope?: (HubSessionScope & { sessionId: string }) | null) => Promise<void> | undefined;
  };
  linearSessionStatusRuntime: {
    processCanonicalEvent: (event: CanonicalEvent) => void;
  };
  dispatchResultsRuntime: {
    processCanonicalEvent: (event: CanonicalEvent, scope?: (HubSessionScope & { sessionId: string }) | null) => void;
  };
  notificationTriggerRuntime: {
    processCanonicalEvent: (event: CanonicalEvent, scope: HubSessionScope) => void | Promise<void>;
  };
}

export interface HostEventPipeline {
  processCanonicalEvent: (event: CanonicalEvent, scope: HubSessionScope) => Promise<void>;
}

export const createHostEventPipeline = ({
  unsubscribeSession,
  sessionRuntime,
  messageQueueRuntime,
  sessionLineage,
  permissionAutoAcceptRuntime,
  turnDurationRuntime,
  sessionAssistRuntime,
  sessionWorkRuntime,
  contextObligatoryRuntime,
  linearSessionStatusRuntime,
  dispatchResultsRuntime,
  notificationTriggerRuntime,
}: HostEventPipelineDependencies): HostEventPipeline => ({
  processCanonicalEvent: async (event: CanonicalEvent, scope: HubSessionScope) => {
    if (event.type === 'session.deleted') {
      for (const id of event.deletedSessionIds ?? []) {
        void unsubscribeSession(id).catch(() => { });
      }
    }
    sessionRuntime.processCanonicalEvent(event, scope);
    await messageQueueRuntime.observe({ ...scope, sessionId: event.sessionId }, event);
    sessionLineage.observe(event);
    if (event.type === 'session.updated' && event.session) permissionAutoAcceptRuntime.observeSession(event.session);
    turnDurationRuntime.processCanonicalEvent(event, scope);
    const eventSessionId = scope.sessionId ?? event.sessionId;
    const eventScope = eventSessionId ? { ...scope, sessionId: eventSessionId } : undefined;
    sessionAssistRuntime.processCanonicalEvent(event, eventScope);
    sessionWorkRuntime.processCanonicalEvent(event, eventScope);
    contextObligatoryRuntime.processCanonicalEvent(event, eventScope);
    linearSessionStatusRuntime.processCanonicalEvent(event);
    await dispatchResultsRuntime.processCanonicalEvent(event, eventScope);
    await notificationTriggerRuntime.processCanonicalEvent(event, scope);
  },
});
