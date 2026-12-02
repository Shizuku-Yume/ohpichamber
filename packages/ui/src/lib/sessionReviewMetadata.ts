import type { Session, SessionMetadata } from '@ohpichamber/agent-contract';
import { omitKeys } from '@/lib/omitKeys';

export type SessionMetadataRecord = SessionMetadata;

export const getSessionMetadata = (session: Pick<Session, 'metadata'> | null | undefined): SessionMetadataRecord => session?.metadata ?? {};

export const getReviewSessionID = (session: Pick<Session, 'metadata'> | null | undefined): string | null => session?.metadata?.ohpichamber?.reviewSessionID ?? null;
export const getOriginalSessionID = (session: Pick<Session, 'metadata'> | null | undefined): string | null => session?.metadata?.ohpichamber?.originalSessionID ?? null;
export const isReviewSession = (session: Pick<Session, 'metadata'> | null | undefined): boolean => session?.metadata?.ohpichamber?.kind === 'review' && getOriginalSessionID(session) !== null;

export const withReviewSessionLink = (metadata: SessionMetadata, reviewSessionID: string): SessionMetadata => ({
  ...metadata,
  ohpichamber: { ...(metadata.ohpichamber ?? {}), reviewSessionID },
});

export const withReviewSessionMarker = (metadata: SessionMetadata, originalSessionID: string): SessionMetadata => ({
  ...metadata,
  ohpichamber: { ...(metadata.ohpichamber ?? {}), kind: 'review', originalSessionID },
});

export const withoutReviewSessionLink = (metadata: SessionMetadata, reviewSessionID: string): SessionMetadata => {
  if (metadata.ohpichamber?.reviewSessionID !== reviewSessionID) return metadata;
  const rest = omitKeys(metadata.ohpichamber, ['reviewSessionID']);
  if (Object.keys(rest).length > 0) return { ...metadata, ohpichamber: rest };
  const without = omitKeys(metadata, ['ohpichamber']);
  return without;
};
