import { create } from 'zustand';
import type { SourceControlAPI } from '@/lib/api/types';
import { getRuntimeKey } from '@/lib/runtime-switch';
import {
  sourceControlProviderListSchema,
  type SourceControlProviderDescriptor,
} from './descriptor';
import { unknownProviderDescriptor } from '../unknownProvider';
import { writeSourceControlProviderLookup } from '../providerLookup';
import { createRuntimeListSnapshot, listRetryDelayMs, sameList } from './runtimeList';

type SourceControlProviderRegistryStatus = 'idle' | 'loading' | 'ready' | 'stale' | 'error';

interface SourceControlProviderRegistryState {
  runtimeKey: string;
  byId: ReadonlyMap<string, SourceControlProviderDescriptor>;
  ordered: readonly SourceControlProviderDescriptor[];
  status: SourceControlProviderRegistryStatus;
  holdsList: boolean;
  refresh: (sourceControl: Pick<SourceControlAPI, 'providers'>) => Promise<void>;
  resetForRuntimeSwitch: (runtimeKey: string) => void;
}

const snapshot = createRuntimeListSnapshot('openchamber.sourceControlProviders.v1', sourceControlProviderListSchema);

const listState = (runtimeKey: string, descriptors: readonly SourceControlProviderDescriptor[]) => ({
  ordered: descriptors,
  byId: new Map(descriptors.map((descriptor) => [descriptor.id, descriptor])),
});

const EMPTY_LIST = { ordered: [], byId: new Map() };

const rememberedState = (runtimeKey: string) => {
  const remembered = snapshot.read(runtimeKey);
  if (remembered) {
    return { runtimeKey, ...listState(runtimeKey, remembered), status: 'stale' as const, holdsList: true };
  }
  return { runtimeKey, ...EMPTY_LIST, status: 'idle' as const, holdsList: false };
};

let generation = 0;
let inFlight: Promise<void> | null = null;
let followUp: Promise<void> | null = null;
let failures = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

const cancelRetry = (): void => {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
};

export const useSourceControlProviderRegistry = create<SourceControlProviderRegistryState>((set, get) => {
  const showRuntime = (runtimeKey: string): void => {
    generation += 1;
    inFlight = null;
    followUp = null;
    failures = 0;
    cancelRetry();
    set(rememberedState(runtimeKey));
  };

  return {
    ...rememberedState(getRuntimeKey()),
    refresh: (sourceControl) => {
      const runtimeKey = getRuntimeKey();
      if (runtimeKey !== get().runtimeKey) showRuntime(runtimeKey);
      if (inFlight) {
        if (!followUp) {
          const followUpGeneration = generation;
          const next: Promise<void> = inFlight.then(() => {
            if (followUp === next) followUp = null;
            if (followUpGeneration !== generation) return undefined;
            return get().refresh(sourceControl);
          });
          followUp = next;
        }
        return followUp;
      }
      cancelRetry();
      const requestGeneration = generation;
      const { holdsList, ordered: held } = get();
      set({ status: 'loading' });
      const read = async () => {
        try {
          const descriptors = sourceControlProviderListSchema.parse(await sourceControl.providers());
          if (requestGeneration !== generation) return;
          failures = 0;
          snapshot.remember(runtimeKey, descriptors);
          set(holdsList && sameList(held, descriptors)
            ? { status: 'ready' }
            : { ...listState(runtimeKey, descriptors), status: 'ready', holdsList: true });
        } catch {
          if (requestGeneration !== generation) return;
          if (holdsList) {
            set({ status: 'stale' });
            return;
          }
          set({ status: 'error' });
          failures += 1;
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (requestGeneration === generation) void get().refresh(sourceControl);
          }, listRetryDelayMs(failures));
        }
      };
      const request = read().finally(() => {
        if (inFlight === request) inFlight = null;
      });
      inFlight = request;
      return request;
    },
    resetForRuntimeSwitch: showRuntime,
  };
});

const mirrorLookup = (state: SourceControlProviderRegistryState): void => {
  writeSourceControlProviderLookup(state.runtimeKey, state.holdsList ? state.ordered : []);
};

mirrorLookup(useSourceControlProviderRegistry.getState());
useSourceControlProviderRegistry.subscribe((state, previous) => {
  if (state.ordered !== previous.ordered || state.runtimeKey !== previous.runtimeKey || state.holdsList !== previous.holdsList) {
    mirrorLookup(state);
  }
});

queueMicrotask(() => {
  const state = useSourceControlProviderRegistry.getState();
  const runtimeKey = getRuntimeKey();
  if (state.status === 'idle' && runtimeKey !== state.runtimeKey) state.resetForRuntimeSwitch(runtimeKey);
});

export { readSourceControlProvider, useChangeRequestTerm, useSourceControlDescriptorOf } from '../providerLookup';

export const useSourceControlProviders = (): readonly SourceControlProviderDescriptor[] => (
  useSourceControlProviderRegistry((state) => state.ordered)
);

export const useSourceControlProvider = (id: string | null | undefined): SourceControlProviderDescriptor => {
  const descriptor = useSourceControlProviderRegistry((state) => (id ? state.byId.get(id) : undefined));
  return descriptor ?? unknownProviderDescriptor(id ?? '');
};

type SourceControlProviderServing = 'served' | 'not-served' | 'unknown';
/**
 * Whether the server reads a provider's change-request diffs, which the
 * comparison view and walkthroughs show. A served provider can list and open
 * its change requests and still not serve their diff
 * (`features.changeRequestPatch` off); `unknown` while no list is held.
 */
export const useChangeRequestDiffServing = (id: string | null | undefined): SourceControlProviderServing => (
  useSourceControlProviderRegistry((state) => {
    const descriptor = id ? state.byId.get(id) : undefined;
    if (descriptor) return descriptor.features.changeRequestPatch ? 'served' : 'not-served';
    return state.holdsList ? 'not-served' : 'unknown';
  })
);

