import { z } from 'zod';
import {
  folderSnapshotSchema,
  type FolderChange,
  type FolderSnapshot,
} from '@/lib/sessionFolders/folderChanges';
import type { SessionFoldersMap } from './useSessionFoldersStore';
import type { LoadPhase } from './loadPhase';

export type FolderServerResult =
  | { kind: 'snapshot'; snapshot: FolderSnapshot }
  | { kind: 'legacy' }
  | { kind: 'rejected' }
  | { kind: 'failed' };

export const folderTombstonesSchema = z.record(z.string(), z.number().finite());
export type FolderTombstones = z.infer<typeof folderTombstonesSchema>;

export const readFolderServerResult = async (request: Promise<Response>): Promise<FolderServerResult> => {
  const response = await request.catch(() => null);
  if (!response) return { kind: 'failed' };
  if (response.status === 404 || response.status === 405) return { kind: 'legacy' };
  if (response.status === 400 || response.status === 413) return { kind: 'rejected' };
  if (!response.ok) return { kind: 'failed' };
  const body: unknown = await response.json().catch(() => null);
  const parsed = folderSnapshotSchema.safeParse(body);
  return parsed.success ? { kind: 'snapshot', snapshot: parsed.data } : { kind: 'failed' };
};

export interface FolderHydrationDeps {
  isServerSyncAvailable: () => boolean;
  isHydrated: () => boolean;
  getRuntimeKey: () => string;
  getGeneration: () => number;
  isCurrent: (runtimeKey: string, generation: number) => boolean;
  isFolderSharingDone: (runtimeKey: string) => boolean;
  markFolderSharingDone: (runtimeKey: string) => void;
  getFoldersMap: () => SessionFoldersMap;
  getServerPhase: () => LoadPhase;
  setServerPhase: (serverPhase: LoadPhase) => void;
  readLegacyDeletions: (runtimeKey: string) => FolderTombstones;
  getPendingChanges: () => FolderChange[];
  setPendingChanges: (runtimeKey: string, changes: FolderChange[]) => void;
  sendChanges: (changes: readonly unknown[]) => Promise<FolderServerResult>;
  sendLegacySnapshot: (foldersMap: SessionFoldersMap, deletedFolderIds: FolderTombstones) => Promise<boolean>;
  markLegacyServer: () => void;
  readServerResult: (request: Promise<Response>) => Promise<FolderServerResult>;
  fetchServer: (path: string) => Promise<Response>;
  adoptServerSnapshot: (snapshot: FolderSnapshot) => void;
  markHydrated: () => void;
  resetRetryAttempt: () => void;
  scheduleRetry: () => void;
  scheduleFlush: () => void;
}

/**
 * First contact with this server: once per server, this device's own folders
 * from the time each device kept its own go to the server, which merges them
 * in; then the server's folders replace the local copy. Until that succeeds
 * the local copy stays as it is and changes wait.
 */
export const hydrateSessionFolders = async (deps: FolderHydrationDeps): Promise<void> => {
  if (!deps.isServerSyncAvailable() || deps.isHydrated()) return;
  const runtimeKey = deps.getRuntimeKey();
  const generation = deps.getGeneration();
  if (!deps.isFolderSharingDone(runtimeKey)) {
    const localFolders = deps.getFoldersMap();
    const localDeletions = deps.readLegacyDeletions(runtimeKey);
    // Folders made, renamed, filed or deleted before this first contact are
    // already in the copy the import sends, deletions as tombstones. Sent
    // again as changes, a new folder the server joins by name would come
    // back as a second one under its local id, taking the chats with it.
    const importedAt = Date.now();
    for (const change of deps.getPendingChanges()) {
      if (change.type === 'delete') for (const folderId of change.folderIds) localDeletions[folderId] = importedAt;
    }
    const coveredByImport = new Set<FolderChange>(deps.getPendingChanges().filter((change) => (
      change.type === 'create' || change.type === 'rename' || change.type === 'assign' || change.type === 'delete'
    )));
    const hasLocal = Object.values(localFolders).some((folders) => folders.length > 0) || Object.keys(localDeletions).length > 0;
    const dropCoveredChanges = (): void => {
      if (coveredByImport.size === 0) return;
      deps.setPendingChanges(runtimeKey, deps.getPendingChanges().filter((change) => !coveredByImport.has(change)));
    };
    if (hasLocal) {
      const result = await deps.sendChanges([{ type: 'import', foldersMap: localFolders, deletedFolderIds: localDeletions }]);
      if (!deps.isCurrent(runtimeKey, generation)) return;
      if (result.kind === 'legacy') {
        deps.markLegacyServer();
        const stored = await deps.sendLegacySnapshot(localFolders, localDeletions);
        if (!deps.isCurrent(runtimeKey, generation)) return;
        if (!stored) {
          deps.scheduleRetry();
          return;
        }
      } else if (result.kind !== 'snapshot') {
        // A rejected import would never pass; the folders stay on this device.
        if (result.kind === 'failed') deps.scheduleRetry();
        return;
      }
    }
    dropCoveredChanges();
    deps.markFolderSharingDone(runtimeKey);
  }

  const result = await deps.readServerResult(deps.fetchServer('/api/session-folders'));
  if (!deps.isCurrent(runtimeKey, generation)) return;
  if (result.kind !== 'snapshot') {
    // A failed read keeps this device's copy and never claims it is the
    // server's; the next connection reads again.
    if (deps.getServerPhase() === 'unknown') deps.setServerPhase('error');
    deps.scheduleRetry();
    throw new Error('Session folders could not be read from the server');
  }
  // A missing file on a server that stores shared folders is an empty
  // folder list: this device's folders are already on it.
  deps.adoptServerSnapshot(result.snapshot);
  deps.markHydrated();
  deps.resetRetryAttempt();
  deps.setServerPhase('ready');
  deps.scheduleFlush();
};

export const createSharedHydration = (run: () => Promise<void>): (() => Promise<void>) => {
  let hydrationPromise: Promise<void> | null = null;
  return (): Promise<void> => {
    if (hydrationPromise) return hydrationPromise;
    const promise = run();
    hydrationPromise = promise;
    void promise.then(
      () => { if (hydrationPromise === promise) hydrationPromise = null; },
      () => { if (hydrationPromise === promise) hydrationPromise = null; },
    );
    return promise;
  };
};
