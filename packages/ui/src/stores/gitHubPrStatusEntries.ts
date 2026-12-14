import { z } from 'zod';
import { sourceControlProviderIdSchema } from '@/lib/source-control/providerId';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { TrackedItemState } from '@/lib/trackedItems/model';
import type {
  ChangeRequest,
  ChangeRequestStatus,
  CI,
  CISummary,
  Project,
  RuntimeAPIs,
  SourceControlIdentity,
  SourceControlReadContext,
} from '@/lib/api/types';

export const PR_MAX_ENTRIES = 200;

const GITHUB_IDENTITY: SourceControlIdentity = { provider: 'github', instance: 'github.com' };
const statusKeySchema = z.union([
  z.tuple([z.string(), sourceControlProviderIdSchema, z.string(), z.string(), z.string(), z.number(), z.string(), z.string(), z.string()]),
  z.tuple([z.string(), sourceControlProviderIdSchema, z.string(), z.string(), z.string(), z.string()]),
  z.tuple([z.string(), z.string(), z.string(), z.string()]),
]);

export type SourceControlStatus = ChangeRequestStatus & {
  connected: boolean;
  pr: ChangeRequest | null;
  checks?: CISummary | null;
  repo: (Project & { repo: string }) | null;
} | {
  connected: boolean;
  identity?: SourceControlIdentity;
  fetchedAt?: number;
  project?: Project | null;
  branch?: string;
  changeRequest?: ChangeRequest | null;
  ci?: CI | null;
  canMerge?: boolean;
  defaultBranch?: string | null;
  resolvedRemoteName?: string | null;
  localRevision?: ChangeRequestStatus['localRevision'];
  stack?: ChangeRequestStatus['stack'];
  pr?: {
    number: number;
    title: string;
    body?: string;
    url: string;
    state: 'open' | 'closed' | 'merged';
    draft: boolean;
    base: string;
    head: string;
    headSha?: string;
    mergeable?: boolean | null;
    mergeableState?: string | null;
    isInMergeQueue?: boolean;
    mergeQueueEntry?: { state: string; position: number } | null;
    autoMergeRequest?: { enabledAt: string; mergeMethod: string } | null;
  } | null;
  checks?: CISummary | null;
  repo?: {
    owner: string;
    repo: string;
    url?: string;
    defaultBranch?: string;
    defaultBranchSha?: string | null;
    remoteName?: string | null;
  } | null;
};

type RefreshOptions = {
  force?: boolean;
  onlyExistingPr?: boolean;
  silent?: boolean;
  markInitialResolved?: boolean;
};

type PrTrackingTarget = {
  context?: SourceControlReadContext;
  identity?: SourceControlIdentity;
  directory?: string;
  branch: string;
  remoteName?: string | null;
};

export type PrRuntimeParams = {
  runtimeKey?: string;
  directory: string;
  branch: string;
  remoteName: string | null;
  canShow: boolean;
  identity?: SourceControlIdentity;
  readContext?: SourceControlReadContext;
  sourceControl?: Pick<RuntimeAPIs['sourceControl'], 'changeRequestStatus'>;
  authChecked?: boolean;
  connected?: boolean | null;
};

type PrEntryIdentity = {
  runtimeKey: string;
  provider?: SourceControlIdentity['provider'];
  instance?: string;
  directory: string;
  branch: string;
  remoteName: string | null;
  accountId?: string;
  repositoryId?: string;
  bindingRevision?: number;
};

export type BoundPrEntryIdentity = PrEntryIdentity & {
  provider: SourceControlIdentity['provider'];
  instance: string;
  accountId: string;
  repositoryId: string;
  bindingRevision: number;
};

export type PrStatusEntry = {
  status: SourceControlStatus | null;
  isLoading: boolean;
  error: string | null;
  isInitialStatusResolved: boolean;
  lastRefreshAt: number;
  lastDiscoveryPollAt: number;
  watchers: number;
  params: PrRuntimeParams | null;
  identity: PrEntryIdentity | null;
  resolvedRemoteName: string | null;
  paramsRevision: number;
};

export type ActiveContextsRegistration = {
  requestId: number;
  contexts: SourceControlReadContext[];
};

export type SourceControlStatusStore = {
  entries: Record<string, PrStatusEntry>;
  activeContextRegistrations: Record<string, Record<string, ActiveContextsRegistration>>;
  activeRequestCount: number;
  totalRequestCount: number;
  ensureEntry: (key: string) => void;
  beginActiveContextsLoad: (runtimeKey: string, directory: string, ownerId: string) => number;
  commitActiveContexts: (
    runtimeKey: string,
    directory: string,
    ownerId: string,
    requestId: number,
    contexts: SourceControlReadContext[],
  ) => boolean;
  releaseActiveContexts: (runtimeKey: string, directory: string, ownerId: string) => void;
  setParams: (key: string, params: PrRuntimeParams) => void;
  startWatching: (key: string) => void;
  stopWatching: (key: string) => void;
  noteBranchActivity: (directory: string) => void;
  noteWindowReturned: () => void;
  refresh: (key: string, options?: RefreshOptions) => Promise<void>;
  refreshTargets: (targets: PrTrackingTarget[], options?: RefreshOptions) => Promise<void>;
  applyTrackedPulls: (records: ReadonlyArray<{ key: string; record: TrackedItemState }>) => void;
  updateStatus: (key: string, updater: (prev: SourceControlStatus | null) => SourceControlStatus | null) => void;
  clearDirectoryStatus: (directory: string) => void;
  resetForRuntimeSwitch: () => void;
};

export const getGitHubPrStatusKey = (directory: string, branch: string, remoteName?: string | null): string =>
  JSON.stringify([getRuntimeKey(), GITHUB_IDENTITY.provider, GITHUB_IDENTITY.instance, directory, branch, remoteName ?? 'auto']);

export const getParamsIdentity = (params: PrRuntimeParams): SourceControlIdentity => params.identity ?? GITHUB_IDENTITY;

export const createBoundEntryIdentity = (
  context: SourceControlReadContext,
  branch: string,
  runtimeKey: string,
): BoundPrEntryIdentity => ({
  runtimeKey,
  provider: context.provider,
  instance: context.instance,
  accountId: context.accountId,
  repositoryId: context.repositoryId,
  bindingRevision: context.bindingRevision,
  directory: context.directory,
  branch,
  remoteName: context.primaryRemote,
});

export const serializeBoundStatusKey = (identity: BoundPrEntryIdentity): string => JSON.stringify([
  identity.runtimeKey,
  identity.provider,
  identity.instance,
  identity.accountId,
  identity.repositoryId,
  identity.bindingRevision,
  identity.directory,
  identity.branch,
  identity.remoteName ?? 'auto',
]);

export const getSourceControlStatusKey = (
  context: SourceControlReadContext,
  branch: string,
): string => serializeBoundStatusKey(createBoundEntryIdentity(context, branch, getRuntimeKey()));

export const getStatusChangeRequest = (status: SourceControlStatus | null | undefined) => status?.changeRequest ?? status?.pr ?? null;

export const createEntry = (): PrStatusEntry => ({
  status: null,
  isLoading: false,
  error: null,
  isInitialStatusResolved: false,
  lastRefreshAt: 0,
  lastDiscoveryPollAt: 0,
  watchers: 0,
  params: null,
  identity: null,
  resolvedRemoteName: null,
  paramsRevision: 0,
});

export const getIdentityFromEntry = (entry: PrStatusEntry | null | undefined): PrEntryIdentity | null => {
  if (entry?.params?.directory && entry.params.branch) {
    const runtimeKey = entry.params.runtimeKey ?? entry.identity?.runtimeKey ?? getRuntimeKey();
    if (entry.params.readContext) {
      return {
        ...createBoundEntryIdentity(entry.params.readContext, entry.params.branch, runtimeKey),
        remoteName: entry.params.remoteName ?? entry.resolvedRemoteName ?? entry.identity?.remoteName ?? null,
      };
    }

    const identity = getParamsIdentity(entry.params);
    return {
      provider: identity.provider,
      instance: identity.instance,
      directory: entry.params.directory,
      branch: entry.params.branch,
      runtimeKey,
      remoteName: entry.params.remoteName ?? entry.resolvedRemoteName ?? entry.identity?.remoteName ?? null,
    };
  }
  if (!entry?.identity?.directory || !entry.identity.branch) {
    return null;
  }
  return entry.identity;
};

export const parseStatusKey = (key: string): PrEntryIdentity & { remote: string } | null => {
  try {
    const parsed = statusKeySchema.safeParse(JSON.parse(key));
    if (!parsed.success) return null;
    if (parsed.data.length === 4) {
      const [runtimeKey, directory, branch, remote] = parsed.data;
      return { runtimeKey, ...GITHUB_IDENTITY, directory, branch, remote, remoteName: remote === 'auto' ? null : remote };
    }
    if (parsed.data.length === 9) {
      const [runtimeKey, provider, instance, accountId, repositoryId, bindingRevision, directory, branch, remote] = parsed.data;
      return { runtimeKey, provider, instance, accountId, repositoryId, bindingRevision, directory, branch, remote, remoteName: remote };
    }
    const [runtimeKey, provider, instance, directory, branch, remote] = parsed.data;
    return { runtimeKey, provider, instance, directory, branch, remote, remoteName: remote === 'auto' ? null : remote };
  } catch {
    return null;
  }
};

export const mergeParams = (entry: PrStatusEntry, next: PrRuntimeParams): PrStatusEntry => {
  const runtimeKey = next.runtimeKey ?? getRuntimeKey();
  const currentIdentity = entry.params ? getParamsIdentity(entry.params) : GITHUB_IDENTITY;
  const nextIdentity = getParamsIdentity(next);
  const remoteName = next.remoteName ?? entry.params?.remoteName ?? entry.resolvedRemoteName ?? entry.identity?.remoteName ?? null;
  const paramsChanged = !entry.params
    || entry.params.runtimeKey !== runtimeKey
    || entry.params.directory !== next.directory
    || entry.params.branch !== next.branch
    || entry.params.remoteName !== remoteName
    || entry.params.canShow !== next.canShow
    || entry.params.readContext?.accountId !== next.readContext?.accountId
    || entry.params.readContext?.repositoryId !== next.readContext?.repositoryId
    || entry.params.readContext?.bindingRevision !== next.readContext?.bindingRevision
    || entry.params.readContext?.primaryRemote !== next.readContext?.primaryRemote
    || currentIdentity.provider !== nextIdentity.provider
    || currentIdentity.instance !== nextIdentity.instance
    || entry.params.sourceControl !== next.sourceControl
    || entry.params.authChecked !== next.authChecked
    || entry.params.connected !== next.connected;
  const entryIdentity = next.readContext
    ? {
      ...createBoundEntryIdentity(next.readContext, next.branch, runtimeKey),
      remoteName,
    }
    : {
      runtimeKey,
      provider: nextIdentity.provider,
      instance: nextIdentity.instance,
      directory: next.directory,
      branch: next.branch,
      remoteName,
    };

  const updatedEntry = {
    ...entry,
    paramsRevision: paramsChanged ? entry.paramsRevision + 1 : entry.paramsRevision,
    params: entry.params
      ? {
        ...entry.params,
        ...next,
        runtimeKey,
        remoteName,
      }
      : {
        ...next,
        runtimeKey,
        remoteName,
      },
    identity: entryIdentity,
  };
  if (paramsChanged) {
    updatedEntry.isLoading = false;
    updatedEntry.error = null;
  }
  return updatedEntry;
};

export const boundEntries = (entries: Record<string, PrStatusEntry>, retainedKey: string): Record<string, PrStatusEntry> => {
  const all = Object.entries(entries);
  if (all.length <= PR_MAX_ENTRIES) return entries;
  const protectedEntries = all.filter(([key, entry]) => key === retainedKey || entry.watchers > 0 || entry.isLoading);
  const available = Math.max(0, PR_MAX_ENTRIES - protectedEntries.length);
  const recentEntries = all
    .filter(([key, entry]) => key !== retainedKey && entry.watchers === 0 && !entry.isLoading)
    .sort(([, left], [, right]) => Math.max(right.lastRefreshAt, right.lastDiscoveryPollAt)
      - Math.max(left.lastRefreshAt, left.lastDiscoveryPollAt))
    .slice(0, available);
  return Object.fromEntries([...protectedEntries, ...recentEntries]);
};
