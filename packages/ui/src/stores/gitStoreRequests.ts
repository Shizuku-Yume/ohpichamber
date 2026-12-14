import { getRuntimeKey } from '@/lib/runtime-switch';
import { subscribeGitStatusInvalidations } from '@/lib/gitStatusInvalidation';
import { abortAllInFlightDiffFetches } from '@/stores/gitDiffPrefetch';
import type { GitStatusFetchMode } from './gitStoreModel';

export const inFlightStatusFetches = new Map<string, { promise: Promise<boolean>; statusMutationRevision: number }>();
export const inFlightEnsureAllByDirectory = new Map<string, Promise<void>>();
export const unreadableReadsInARow = new Map<string, number>();
export const directoriesAskingRemotes = new Set<string>();
export const inFlightNestedRepoDiscovery = new Map<string, Promise<void>>();
const requestGenerationByChannel = new Map<string, number>();
const statusMutationRevisionByDirectory = new Map<string, number>();
export let gitRuntimeGeneration = 0;
let activeGitRuntimeKey = getRuntimeKey();

export const runtimeDirectoryKey = (runtimeKey: string, directory: string) =>
  JSON.stringify([runtimeKey, directory.trim()]);
export const getStatusFetchKey = (runtimeKey: string, directory: string, mode: GitStatusFetchMode): string =>
  JSON.stringify([runtimeKey, directory, mode]);
const channelKey = (runtimeKey: string, directory: string, channel: string) =>
  JSON.stringify([runtimeKey, directory, channel]);

type GitRequestToken = {
  runtimeKey: string;
  runtimeGeneration: number;
  channelKey: string;
  requestGeneration: number;
  statusMutationRevision?: number;
};

export const startRequest = (directory: string, channel: string, includeStatusMutation = false): GitRequestToken => {
  const runtimeKey = getRuntimeKey();
  const key = channelKey(runtimeKey, directory, channel);
  const requestGeneration = (requestGenerationByChannel.get(key) ?? 0) + 1;
  requestGenerationByChannel.set(key, requestGeneration);
  return {
    runtimeKey,
    runtimeGeneration: gitRuntimeGeneration,
    channelKey: key,
    requestGeneration,
    ...(includeStatusMutation
      ? { statusMutationRevision: statusMutationRevisionByDirectory.get(runtimeDirectoryKey(runtimeKey, directory)) ?? 0 }
      : {}),
  };
};

export const isRequestCurrent = (token: GitRequestToken, directory: string): boolean => (
  token.runtimeKey === getRuntimeKey()
  && token.runtimeKey === activeGitRuntimeKey
  && token.runtimeGeneration === gitRuntimeGeneration
  && requestGenerationByChannel.get(token.channelKey) === token.requestGeneration
  && (token.statusMutationRevision === undefined
    || token.statusMutationRevision === (statusMutationRevisionByDirectory.get(runtimeDirectoryKey(token.runtimeKey, directory)) ?? 0))
);

export const bumpStatusMutationRevision = (runtimeKey: string, directory: string): void => {
  const key = runtimeDirectoryKey(runtimeKey, directory);
  statusMutationRevisionByDirectory.set(key, (statusMutationRevisionByDirectory.get(key) ?? 0) + 1);
};

export const getStatusMutationRevision = (runtimeKey: string, directory: string): number =>
  statusMutationRevisionByDirectory.get(runtimeDirectoryKey(runtimeKey, directory)) ?? 0;

subscribeGitStatusInvalidations((directory) => {
  bumpStatusMutationRevision(getRuntimeKey(), directory);
});

export const initialGitRuntimeKey = activeGitRuntimeKey;

export const resetGitRequests = (runtimeKey: string): void => {
  gitRuntimeGeneration += 1;
  activeGitRuntimeKey = runtimeKey;
  requestGenerationByChannel.clear();
  statusMutationRevisionByDirectory.clear();
  inFlightStatusFetches.clear();
  inFlightEnsureAllByDirectory.clear();
  directoriesAskingRemotes.clear();
  inFlightNestedRepoDiscovery.clear();
  unreadableReadsInARow.clear();
  abortAllInFlightDiffFetches();
};
