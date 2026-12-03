import type { SessionMetadata } from '@ohpichamber/agent-contract';
import { omitKeys } from '@/lib/omitKeys';

/** Forks do not inherit source-bound links or retired Host goal metadata. */
export function withoutSourceOwnedLinks(metadata: SessionMetadata): SessionMetadata {
  const namespace = metadata.ohpichamber;
  if (!namespace) return metadata;
  const cleaned = omitKeys(namespace, ['reviewSessionID', 'goal', 'kind', 'originalSessionID']);
  if (JSON.stringify(cleaned) === JSON.stringify(namespace)) return metadata;
  return Object.keys(cleaned).length > 0 ? { ...metadata, ohpichamber: cleaned } : omitKeys(metadata, ['ohpichamber']);
}
