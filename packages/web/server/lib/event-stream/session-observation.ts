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

export interface SessionExtensionEvents {
  runAccepted: (accepted: { sessionId: string; runId?: string | undefined; directory?: string | null }) => void;
  sessionCreated: (created: { sessionId: string; directory?: string | null; parentId?: string | null }) => void;
  sessionArchived: (archived: { sessionId: string; archivedAt: number; directory?: string | null }) => void;
  sessionUnarchived: (restored: { sessionId: string }) => void;
  sessionDeleted: (deleted: { sessionIds: readonly string[]; directory?: string | null }) => void;
}

export interface SessionControlService {
  stopProjectActionRuns: (sessionId: string) => Promise<number>;
}

export interface SessionArchiveScopeStore {
  removeSessionFamily: (rootSessionId: string) => Promise<number>;
}

export interface SessionObservationDependencies {
  hub: SessionObservationHub;
  extensionSessionEvents: SessionExtensionEvents;
  controlService: SessionControlService;
  agentScopeStore: SessionArchiveScopeStore;
}

export interface SessionObservation {
  observeAcceptedRun: (sessionId: string) => Promise<void>;
  publishSessionEvent: (event: SessionLifecycleUiEvent) => void;
  onArchiveDeleted: (scope: { rootSessionId: string }, ack: { sessionId: string }) => Promise<void>;
  onSessionsRetired: (sessionIds: readonly string[]) => void;
  onSessionArchiveChanged: (change: { archived: Array<{ id: string; archivedAt: number | null; directory: string | null }> }) => void;
  onSessionDeleted: (deleted: { sessionIds: readonly string[]; directory: string | null }) => void;
  notifyRunAccepted: (input: { sessionId: string; runId?: string | undefined; directory?: string | null }) => void;
}

const warnObservationFailure = (code: string): void => {
  console.warn('[agent-events] session observation failed:', code);
};

export const createSessionObservation = ({
  hub,
  extensionSessionEvents,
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
      if (event?.type === 'ohpichamber:session-created') {
        const properties = z.object({ directory: z.string().optional(), parentSessionId: z.string().optional() }).passthrough().safeParse(event?.properties).data;
        extensionSessionEvents.sessionCreated({
          sessionId,
          directory: properties?.directory ?? null,
          parentId: properties?.parentSessionId ?? null,
        });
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

  const onSessionArchiveChanged = ({ archived }: { archived: Array<{ id: string; archivedAt: number | null; directory: string | null }> }): void => {
    for (const entry of archived) {
      if (entry.archivedAt === null) extensionSessionEvents.sessionUnarchived({ sessionId: entry.id });
      else extensionSessionEvents.sessionArchived({ sessionId: entry.id, archivedAt: entry.archivedAt, directory: entry.directory ?? null });
    }
  };

  const onSessionDeleted = ({ sessionIds, directory }: { sessionIds: readonly string[]; directory: string | null }): void => {
    extensionSessionEvents.sessionDeleted({ sessionIds, directory });
  };

  const notifyRunAccepted = (input: { sessionId: string; runId?: string | undefined; directory?: string | null }): void => {
    extensionSessionEvents.runAccepted(input);
  };

  return {
    observeAcceptedRun,
    publishSessionEvent,
    onArchiveDeleted,
    onSessionsRetired,
    onSessionArchiveChanged,
    onSessionDeleted,
    notifyRunAccepted,
  };
};

