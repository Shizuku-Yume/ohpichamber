import type { PersistOptions } from 'zustand/middleware';
import { z } from 'zod';
import { sourceControlProviderIdSchema } from '@/lib/source-control/providerId';
import { createDeferredSafeJSONStorage } from './utils/safeStorage';
import {
  PR_MAX_ENTRIES,
  createEntry,
  getIdentityFromEntry,
  parseStatusKey,
  serializeBoundStatusKey,
  type BoundPrEntryIdentity,
  type PrStatusEntry,
  type SourceControlStatusStore,
} from './gitHubPrStatusEntries';

const PR_PERSIST_TTL_MS = 12 * 60 * 60_000;
const PR_STATUS_STORAGE_KEY = 'ohpichamber.source-control-status';
const LEGACY_PR_STATUS_STORAGE_KEY = 'ohpichamber.github-pr-status';

type PersistedPrStatusEntry = Pick<
  PrStatusEntry,
  'status' | 'isInitialStatusResolved' | 'lastRefreshAt' | 'lastDiscoveryPollAt' | 'identity' | 'resolvedRemoteName'
>;

const isTerminalPrState = (state: string | null | undefined): boolean => state === 'closed' || state === 'merged';

const toPersistedEntry = (entry: PrStatusEntry): PersistedPrStatusEntry | null => {
  const parsed = persistedPrStatusEntrySchema.safeParse({
    status: entry.status,
    isInitialStatusResolved: entry.isInitialStatusResolved,
    lastRefreshAt: entry.lastRefreshAt,
    lastDiscoveryPollAt: entry.lastDiscoveryPollAt,
    identity: getIdentityFromEntry(entry),
    resolvedRemoteName: entry.resolvedRemoteName ?? entry.status?.resolvedRemoteName ?? null,
  });
  return parsed.success ? parsed.data : null;
};

const hydrateEntry = (entry: PersistedPrStatusEntry | undefined): PrStatusEntry => {
  const hasTerminalPr = isTerminalPrState(entry?.status?.pr?.state);
  return {
    ...createEntry(),
    status: entry?.status ?? null,
    isInitialStatusResolved: entry?.isInitialStatusResolved ?? false,
    lastRefreshAt: entry?.lastRefreshAt ?? 0,
    lastDiscoveryPollAt: hasTerminalPr ? 0 : (entry?.lastDiscoveryPollAt ?? 0),
    identity: entry?.identity ?? null,
    resolvedRemoteName: entry?.resolvedRemoteName ?? entry?.status?.resolvedRemoteName ?? null,
  };
};

const persistedPrStatusEntrySchema = z.object({
  status: z.object({
    connected: z.boolean(),
    fetchedAt: z.number().optional(),
    branch: z.string().optional(),
    canMerge: z.boolean().optional(),
    defaultBranch: z.string().nullable().optional(),
    resolvedRemoteName: z.string().nullable().optional(),
    pr: z.object({
      number: z.number(),
      title: z.string(),
      body: z.string().optional(),
      url: z.string(),
      state: z.enum(['open', 'closed', 'merged']),
      draft: z.boolean(),
      base: z.string(),
      head: z.string(),
      headSha: z.string().optional(),
      mergeable: z.boolean().nullable().optional(),
      mergeableState: z.string().nullable().optional(),
      isInMergeQueue: z.boolean().optional(),
      mergeQueueEntry: z.object({ state: z.string(), position: z.number().int().nonnegative() }).nullish(),
      autoMergeRequest: z.object({ enabledAt: z.string(), mergeMethod: z.string() }).nullish(),
    }).strip().nullable().optional(),
    checks: z.object({
      state: z.enum(['success', 'failure', 'pending', 'unknown']),
      total: z.number(),
      success: z.number(),
      failure: z.number(),
      pending: z.number(),
      inProgress: z.number().optional(),
      queued: z.number().optional(),
      startedAt: z.string().optional(),
    }).strip().nullable().optional(),
    repo: z.object({
      owner: z.string(),
      repo: z.string(),
      url: z.string().optional(),
      defaultBranch: z.string().optional(),
      defaultBranchSha: z.string().nullable().optional(),
      remoteName: z.string().nullable().optional(),
    }).strip().nullable().optional(),
  }).strip().nullable().default(null),
  isInitialStatusResolved: z.boolean(),
  lastRefreshAt: z.number(),
  lastDiscoveryPollAt: z.number(),
  identity: z.object({
    runtimeKey: z.string(),
    provider: sourceControlProviderIdSchema,
    instance: z.string(),
    accountId: z.string(),
    repositoryId: z.string(),
    bindingRevision: z.number().int().nonnegative(),
    directory: z.string(),
    branch: z.string(),
    remoteName: z.string().nullable(),
  }).nullable().default(null),
  resolvedRemoteName: z.string().nullable().default(null),
});
const persistedStatusStateSchema = z.object({
  entries: z.record(z.string(), z.unknown()).optional(),
});

const migratePersistedStatus = (persistedState: z.output<typeof persistedStatusStateSchema>) => {
  const entries = persistedState.entries ?? {};
  return {
    entries: Object.fromEntries(Object.entries(entries).flatMap(([key, rawEntry]) => {
      const parsedEntry = persistedPrStatusEntrySchema.safeParse(rawEntry);
      if (!parsedEntry.success) return [];
      const entry = parsedEntry.data;
      const parsed = parseStatusKey(key);
      if (!parsed?.accountId || !parsed.repositoryId || !parsed.bindingRevision || !entry.identity) return [];
      if (parsed.runtimeKey !== entry.identity.runtimeKey
        || parsed.provider !== entry.identity.provider
        || parsed.instance !== entry.identity.instance
        || parsed.accountId !== entry.identity.accountId
        || parsed.repositoryId !== entry.identity.repositoryId
        || parsed.bindingRevision !== entry.identity.bindingRevision
        || parsed.directory !== entry.identity.directory
        || parsed.branch !== entry.identity.branch
        || parsed.remoteName !== entry.identity.remoteName) return [];
      if (entry.status?.branch !== undefined && entry.status.branch !== parsed.branch) return [];
      const identity: BoundPrEntryIdentity = {
        ...entry.identity,
        remoteName: entry.identity.remoteName ?? parsed.remoteName,
      };
      const normalizedKey = serializeBoundStatusKey(identity);
      return [[normalizedKey, { ...entry, identity }]];
    })),
  };
};

const createPrStatusStorage = () => {
  const storage = createDeferredSafeJSONStorage<{ entries: Record<string, PersistedPrStatusEntry> }>();
  if (!storage) return undefined;
  return {
    ...storage,
    getItem: (name: string) => {
      const current = storage.getItem(name);
      if (current instanceof Promise) {
        return current.then((value) => value ?? storage.getItem(LEGACY_PR_STATUS_STORAGE_KEY));
      }
      return current ?? storage.getItem(LEGACY_PR_STATUS_STORAGE_KEY);
    },
  };
};

export const prStatusPersistence: PersistOptions<SourceControlStatusStore, { entries: Record<string, PersistedPrStatusEntry> }> = {
  name: PR_STATUS_STORAGE_KEY,
  storage: createPrStatusStorage(),
  version: 3,
  migrate: (persistedState) => {
    const parsed = persistedStatusStateSchema.safeParse(persistedState);
    return migratePersistedStatus(parsed.success ? parsed.data : {});
  },
  partialize: (state) => ({
    entries: Object.fromEntries(
      Object.entries(state.entries)
        .filter(([, entry]) => {
          const identity = getIdentityFromEntry(entry);
          if (!identity?.directory || !identity.branch || !identity.accountId || !identity.repositoryId || !identity.bindingRevision) {
            return false;
          }
          const freshness = Math.max(entry.lastRefreshAt, entry.lastDiscoveryPollAt);
          return freshness > 0 && Date.now() - freshness < PR_PERSIST_TTL_MS;
        })
        .sort(([, left], [, right]) => Math.max(right.lastRefreshAt, right.lastDiscoveryPollAt)
          - Math.max(left.lastRefreshAt, left.lastDiscoveryPollAt))
        .slice(0, PR_MAX_ENTRIES)
        .flatMap(([key, entry]) => {
          const persisted = toPersistedEntry(entry);
          return persisted ? [[key, persisted]] : [];
        }),
    ),
  }),
  merge: (persistedState, currentState) => {
    const parsed = persistedStatusStateSchema.safeParse(persistedState);
    const persistedEntries = migratePersistedStatus(parsed.success ? parsed.data : {}).entries;
    return {
      ...currentState,
      entries: Object.fromEntries(
        Object.entries(persistedEntries)
          .filter(([, entry]) => Boolean(
            entry.identity?.runtimeKey
            && Math.max(entry.lastRefreshAt, entry.lastDiscoveryPollAt) > 0
            && Date.now() - Math.max(entry.lastRefreshAt, entry.lastDiscoveryPollAt) < PR_PERSIST_TTL_MS,
          ))
          .slice(0, PR_MAX_ENTRIES)
          .map(([key, entry]) => [key, hydrateEntry(entry)]),
      ),
    };
  },
};
