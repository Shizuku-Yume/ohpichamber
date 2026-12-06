import { z } from 'zod';
import { isString } from '../shared/object-guards.js';
import type { JsonObject } from '../shared/json-values.js';
import type { CanonicalSessionLease } from '../canonical-session-state.js';

const errorDetailsSchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
});

export interface SessionObservationHub {
  retainSession?: ((sessionId: string, leaseKey?: string) => Promise<CanonicalSessionLease>) | undefined;
  subscribeSession: (sessionId: string) => Promise<void>;
  unsubscribeSession: (sessionId: string) => Promise<void>;
}

export interface SessionLifecycleUiEvent {
  type?: string | undefined;
  properties?: JsonObject | undefined;
}

export interface SessionControlService {
  stopProjectActionRuns: (sessionId: string) => Promise<number>;
}

export interface SessionArchiveScopeStore {
  removeSessionFamily: (rootSessionId: string) => Promise<number>;
}

export interface SessionObservationDependencies {
  hub: SessionObservationHub;
  controlService: SessionControlService;
  agentScopeStore: SessionArchiveScopeStore;
}

export interface SessionObservation {
  observeAcceptedRun: (sessionId: string) => Promise<void>;
  publishSessionEvent: (event: SessionLifecycleUiEvent) => void;
  onArchiveDeleted: (scope: { rootSessionId: string }, ack: { sessionId: string }) => Promise<void>;
  onSessionsRetired: (sessionIds: readonly string[]) => void;
}

const warnObservationFailure = (code: string): void => {
  console.warn('[agent-events] session observation failed:', code);
};

export const createSessionObservation = ({
  hub,
  controlService,
  agentScopeStore,
}: SessionObservationDependencies): SessionObservation => {
  const observeAcceptedRun = async (sessionId: string): Promise<void> => {
    try {
      if (hub.retainSession) {
        await hub.retainSession(sessionId, 'run');
      } else {
        await hub.subscribeSession(sessionId);
      }
    } catch (error) {
      warnObservationFailure(errorDetailsSchema.safeParse(error).data?.code ?? 'SERVICE_UNAVAILABLE');
    }
  };

  const publishSessionEvent = (event: SessionLifecycleUiEvent): void => {
    const sessionId = event?.properties?.sessionId;
    if (isString(sessionId)) {
      if (hub.retainSession) {
        void hub.retainSession(sessionId, 'session-created')
          .then((lease) => lease?.release?.())
          .catch((error) => warnObservationFailure(errorDetailsSchema.safeParse(error).data?.code ?? 'SERVICE_UNAVAILABLE'));
      } else {
        void hub.subscribeSession(sessionId)
          .catch((error) => warnObservationFailure(errorDetailsSchema.safeParse(error).data?.code ?? 'SERVICE_UNAVAILABLE'));
      }
    }
  };

  const onArchiveDeleted = async (
    scope: { rootSessionId: string },
    ack: { sessionId: string },
  ): Promise<void> => {
    await agentScopeStore.removeSessionFamily(scope.rootSessionId);
    void hub.unsubscribeSession(ack.sessionId).catch(() => { });
  };

  const onSessionsRetired = (sessionIds: readonly string[]): void => {
    for (const sessionId of sessionIds) {
      void controlService.stopProjectActionRuns(sessionId).catch(() => { });
    }
  };

  return {
    observeAcceptedRun,
    publishSessionEvent,
    onArchiveDeleted,
    onSessionsRetired,
  };
};
