import type { SourceControlReadContext } from '@/lib/api/types';
import { getRuntimeKey } from '@/lib/runtime-switch';
import {
  getSourceControlStatusKey,
  parseStatusKey,
  type ActiveContextsRegistration,
  type PrStatusEntry,
  type SourceControlStatus,
  type SourceControlStatusStore,
} from './gitHubPrStatusEntries';

export const getActiveContextsDirectoryKey = (runtimeKey: string, directory: string): string => (
  JSON.stringify([runtimeKey, directory])
);

export const getActiveContexts = (
  registrations: Record<string, ActiveContextsRegistration> | undefined,
): SourceControlReadContext[] => {
  let latest: ActiveContextsRegistration | null = null;
  for (const registration of Object.values(registrations ?? {})) {
    if (!latest || registration.requestId > latest.requestId) {
      latest = registration;
    }
  }
  return latest?.contexts ?? [];
};

export const findResolvedSiblingEntry = (
  entries: Record<string, PrStatusEntry>,
  key: string,
): PrStatusEntry | null => {
  const target = parseStatusKey(key);
  if (!target) {
    return null;
  }

  let fallback: PrStatusEntry | null = null;
  for (const [entryKey, entry] of Object.entries(entries)) {
    if (entryKey === key || !entry.isInitialStatusResolved || !entry.status) {
      continue;
    }
    const parsed = parseStatusKey(entryKey);
    if (!parsed
      || parsed.runtimeKey !== target.runtimeKey
      || parsed.provider !== target.provider
      || parsed.instance !== target.instance
      || parsed.accountId !== target.accountId
      || parsed.repositoryId !== target.repositoryId
      || parsed.bindingRevision !== target.bindingRevision
      || parsed.directory !== target.directory
      || parsed.branch !== target.branch) {
      continue;
    }
    const resolvedRemote = entry.resolvedRemoteName ?? entry.status.resolvedRemoteName ?? null;
    if (target.remote !== 'auto' && resolvedRemote && resolvedRemote !== target.remote) {
      continue;
    }
    if (parsed.remote === 'auto') {
      return entry;
    }
    fallback = fallback ?? entry;
  }

  return fallback;
};

const getFreshestBoundPrEntryForBranch = (
  entries: Record<string, PrStatusEntry>,
  context: SourceControlReadContext,
  branch: string,
): PrStatusEntry | null => {
  const runtimeKey = getRuntimeKey();
  let best: PrStatusEntry | null = null;
  for (const [key, entry] of Object.entries(entries)) {
    if (!entry.status) {
      continue;
    }
    const parsed = parseStatusKey(key);
    if (!parsed
      || parsed.runtimeKey !== runtimeKey
      || parsed.provider !== context.provider
      || parsed.instance !== context.instance
      || parsed.accountId !== context.accountId
      || parsed.repositoryId !== context.repositoryId
      || parsed.bindingRevision !== context.bindingRevision
      || parsed.directory !== context.directory
      || parsed.branch !== branch
      || parsed.remoteName !== context.primaryRemote) {
      continue;
    }
    if (!best || entry.lastRefreshAt > best.lastRefreshAt) {
      best = entry;
    }
  }
  return best;
};

export const getFreshestSourceControlEntryForBranch = (
  entries: Record<string, PrStatusEntry>,
  contexts: SourceControlReadContext[],
  branch: string,
): PrStatusEntry | null => {
  let bestWithChangeRequest: PrStatusEntry | null = null;
  let bestEmpty: PrStatusEntry | null = null;
  for (const context of contexts) {
    const entry = getFreshestBoundPrEntryForBranch(entries, context, branch);
    if (!entry) continue;
    if (entry.status?.changeRequest || entry.status?.pr) {
      if (!bestWithChangeRequest || entry.lastRefreshAt > bestWithChangeRequest.lastRefreshAt) bestWithChangeRequest = entry;
    } else if (!bestEmpty || entry.lastRefreshAt > bestEmpty.lastRefreshAt) {
      bestEmpty = entry;
    }
  }
  return bestWithChangeRequest ?? bestEmpty;
};

export const getFreshestSourceControlStatusForBranch = (
  entries: Record<string, PrStatusEntry>,
  context: SourceControlReadContext,
  branch: string,
): SourceControlStatus | null => {
  return getFreshestBoundPrEntryForBranch(entries, context, branch)?.status ?? null;
};

export const getFreshestActiveSourceControlStatusForBranch = (
  entries: Record<string, PrStatusEntry>, contexts: SourceControlReadContext[], branch: string,
): SourceControlStatus | null => getFreshestSourceControlEntryForBranch(entries, contexts, branch)?.status ?? null;

export const getActiveSourceControlStatusKeys = (
  registrations: SourceControlStatusStore['activeContextRegistrations'],
  targets: Iterable<{ directory: string; branch: string }>,
): string[] => {
  const runtimeKey = getRuntimeKey();
  const keys = new Set<string>();
  for (const { directory, branch } of targets) {
    for (const context of getActiveContexts(registrations[getActiveContextsDirectoryKey(runtimeKey, directory)])) {
      keys.add(getSourceControlStatusKey(context, branch));
    }
  }
  return [...keys];
};

const getSoleBindingEntries = (
  entries: Record<string, PrStatusEntry>,
  runtimeKey: string,
  directory: string,
  branch: string,
): Array<[string, PrStatusEntry]> => {
  const matching: Array<[string, PrStatusEntry]> = [];
  const bindings = new Set<string>();
  for (const [key, entry] of Object.entries(entries)) {
    const parsed = parseStatusKey(key);
    if (!parsed?.accountId || parsed.runtimeKey !== runtimeKey || parsed.directory !== directory || parsed.branch !== branch) continue;
    bindings.add(JSON.stringify([parsed.provider, parsed.instance, parsed.accountId, parsed.repositoryId, parsed.bindingRevision]));
    matching.push([key, entry]);
  }
  return bindings.size === 1 ? matching : [];
};

export const getBoundStatusKeysForBranches = (
  state: Pick<SourceControlStatusStore, 'entries' | 'activeContextRegistrations'>,
  targets: ReadonlyArray<{ directory: string; branch: string }>,
): string[] => {
  const runtimeKey = getRuntimeKey();
  return targets.flatMap(({ directory, branch }) => {
    const registrations = state.activeContextRegistrations[getActiveContextsDirectoryKey(runtimeKey, directory)];
    if (registrations) return getActiveContexts(registrations).map((context) => getSourceControlStatusKey(context, branch));
    return getSoleBindingEntries(state.entries, runtimeKey, directory, branch).map(([key]) => key);
  });
};

export const getFreshestBranchStatusForDirectory = (
  state: Pick<SourceControlStatusStore, 'entries' | 'activeContextRegistrations'>,
  directory: string,
  branch: string,
): SourceControlStatus | null => {
  const runtimeKey = getRuntimeKey();
  const registrations = state.activeContextRegistrations[getActiveContextsDirectoryKey(runtimeKey, directory)];
  if (registrations) return getFreshestSourceControlEntryForBranch(state.entries, getActiveContexts(registrations), branch)?.status ?? null;
  let best: PrStatusEntry | null = null;
  for (const [, entry] of getSoleBindingEntries(state.entries, runtimeKey, directory, branch)) {
    if (entry.status && (!best || entry.lastRefreshAt > best.lastRefreshAt)) best = entry;
  }
  return best?.status ?? null;
};
