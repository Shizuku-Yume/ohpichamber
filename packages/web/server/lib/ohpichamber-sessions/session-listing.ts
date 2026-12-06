import { z } from 'zod';
import {
  RuntimeSessionSchema,
  SessionSchema,
  projectSessionMetadataForRead,
  ProblemCodeSchema,
} from '@ohpichamber/agent-contract';
import type {
  ProblemCode,
  Session,
} from '@ohpichamber/agent-contract';
import { OhPiChamberControlError } from '../ohpichamber-control/error.js';
import type { JsonValue } from '../shared/json-values.js';
import type {
  HostWorkspaceScope,
  OhPiChamberSessionServiceDependencies,
  SessionArchiveStorePort,
  SessionMetadataStorePort,
} from './session-service-types.js';

const NativeSessionListSchema = z.strictObject({
  items: z.array(RuntimeSessionSchema),
  errors: z.array(z.strictObject({ sessionId: z.string().min(1), code: ProblemCodeSchema })),
});

export interface SessionListingDependencies {
  resolveWorkspaceScope: OhPiChamberSessionServiceDependencies['resolveWorkspaceScope'];
  listWorkspaceScopes: OhPiChamberSessionServiceDependencies['listWorkspaceScopes'];
  registerSessionScope: OhPiChamberSessionServiceDependencies['registerSessionScope'];
  sessionMetadataStore: SessionMetadataStorePort;
  archiveStore: SessionArchiveStorePort;
  request: (pathname: string, init?: RequestInit) => Promise<JsonValue | null>;
  speculativeSessions: { values(): IterableIterator<{ sessionId: string | null }> };
  withSessionAdmission: <T>(
    scope: HostWorkspaceScope,
    operation: 'create' | 'fork' | 'reopen' | 'discovery',
    rootSessionId: string,
    work: (settled: () => void) => Promise<T>,
    readOnly?: boolean,
  ) => Promise<T>;
}

export const createSessionListing = (dependencies: SessionListingDependencies) => {
  const {
    resolveWorkspaceScope,
    listWorkspaceScopes,
    registerSessionScope,
    sessionMetadataStore,
    archiveStore,
    request,
    speculativeSessions,
    withSessionAdmission,
  } = dependencies;

  const list = async (
    workspaceId?: string,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<{ items: Session[]; errors: Record<string, ProblemCode> }> => {
    const scopePage = workspaceId
      ? { items: [{ workspaceId }], errors: {} }
      : await (listWorkspaceScopes
        ? listWorkspaceScopes()
        : Promise.reject(new OhPiChamberControlError('Workspace enumeration is unavailable', 503)));
    const parsedScopes = z.strictObject({
      items: z.array(z.strictObject({ workspaceId: z.string().min(1) })),
      errors: z.record(z.string(), ProblemCodeSchema),
    }).parse(scopePage);

    const pages = await Promise.all(parsedScopes.items.map(async ({ workspaceId: id }) => {
      try {
        const workspace = await resolveWorkspaceScope(id);
        if (!workspace) {
          throw new OhPiChamberControlError(
            'Workspace scope is unavailable during global session listing',
            workspaceId ? 404 : 503,
            { code: workspaceId ? 'SESSION_NOT_FOUND' : 'SERVICE_UNAVAILABLE' },
          );
        }
        return await withSessionAdmission(workspace, 'discovery', id, async () => {
          const init: RequestInit = {};
          if (signal !== undefined) init.signal = signal;
          const raw = NativeSessionListSchema.parse(
            await request(`/api/agent/v1/sessions?workspaceId=${encodeURIComponent(id)}`, init),
          );
          const ids = raw.items.map((session) => session.sessionId);
          const metadataPage = await sessionMetadataStore.getStates(ids);
          const archivePage = await archiveStore.getStates(ids);
          const missing = new Error('Host metadata store omitted a requested session');
          type SessionEntryResult =
            | { item: Session; error?: never }
            | { error: { sessionId: string; code: ProblemCode }; item?: never };
          const sessionResults: SessionEntryResult[] = await Promise.all(raw.items.map(async (session): Promise<SessionEntryResult> => {
            try {
              if (session.projectId !== workspace.projectId || session.workspaceId !== id) {
                throw new OhPiChamberControlError('Agent service returned an out-of-scope session', 502, { code: 'INTERNAL_ERROR' });
              }
              if (!metadataPage.entries.has(session.sessionId) && !metadataPage.errors.has(session.sessionId)) throw missing;
              if (!archivePage.entries.has(session.sessionId) && !archivePage.errors.has(session.sessionId)) throw missing;
              if (metadataPage.errors.has(session.sessionId)) {
                throw new OhPiChamberControlError('Session metadata is corrupt', 503, { code: metadataPage.errors.get(session.sessionId) });
              }
              if (archivePage.errors.has(session.sessionId)) {
                throw new OhPiChamberControlError('Session archive state is corrupt', 503, { code: archivePage.errors.get(session.sessionId) });
              }
              const metadataState = metadataPage.entries.get(session.sessionId) ?? null;
              const archiveState = archivePage.entries.get(session.sessionId) ?? null;
              if (!await registerSessionScope(session)) {
                throw new OhPiChamberControlError('Session scope registration failed', 500, { code: 'INTERNAL_ERROR' });
              }
              const projectedInput: z.input<typeof SessionSchema> = {
                ...session,
                metadata: metadataState?.metadata == null ? null : projectSessionMetadataForRead(metadataState.metadata),
                metadataRevision: metadataState?.revision ?? '0',
                archiveRevision: archiveState?.revision ?? '0',
              };
              if (archiveState?.archivedAt != null) projectedInput.archivedAt = archiveState.archivedAt;
              return { item: SessionSchema.parse(projectedInput) };
            } catch (error) {
              const parsedError = error instanceof OhPiChamberControlError ? ProblemCodeSchema.safeParse(error.code) : null;
              return { error: { sessionId: session.sessionId, code: parsedError?.success ? parsedError.data : 'SERVICE_UNAVAILABLE' } };
            }
          }));
          const unadopted = new Set([...speculativeSessions.values()].map((entry) => entry.sessionId));
          const items = sessionResults.flatMap((result) => (result.item && !unadopted.has(result.item.sessionId) ? [result.item] : []));
          const sessionErrors = sessionResults.flatMap((result) => (result.error ? [result.error] : []));
          return {
            items,
            errors: Object.fromEntries([...raw.errors, ...sessionErrors].map((error) => [error.sessionId, error.code])),
          };
        }, true);
      } catch (error) {
        const parsedError = error instanceof OhPiChamberControlError ? ProblemCodeSchema.safeParse(error.code) : null;
        return { items: [], errors: { [id]: parsedError?.success ? parsedError.data : 'SERVICE_UNAVAILABLE' } };
      }
    }));

    return z.strictObject({
      items: z.array(SessionSchema),
      errors: z.record(z.string(), ProblemCodeSchema),
    }).parse({
      items: pages.flatMap((page) => page.items),
      errors: Object.assign({}, parsedScopes.errors, ...pages.map((page) => page.errors)),
    });
  };

  return list;
};
