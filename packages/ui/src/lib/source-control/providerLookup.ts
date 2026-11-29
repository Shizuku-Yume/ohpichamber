import React from 'react';
import { create } from 'zustand';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { ChangeRequestTerm, SourceControlProviderDescriptor } from './providers/descriptor';
import { unknownProviderDescriptor } from './unknownProvider';

type SourceControlDescriptorLookup = (id: string | null | undefined) => SourceControlProviderDescriptor;

type ProviderLookupState = {
  runtimeKey: string;
  byId: ReadonlyMap<string, SourceControlProviderDescriptor>;
};

const useProviderLookupStore = create<ProviderLookupState>(() => ({
  runtimeKey: getRuntimeKey(),
  byId: new Map(),
}));

export const writeSourceControlProviderLookup = (
  runtimeKey: string,
  descriptors: readonly SourceControlProviderDescriptor[],
): void => {
  useProviderLookupStore.setState({
    runtimeKey,
    byId: new Map(descriptors.map((descriptor) => [descriptor.id, descriptor])),
  });
};

const lookupIn = (state: ProviderLookupState, id: string | null | undefined): SourceControlProviderDescriptor => {
  const held = id && state.runtimeKey === getRuntimeKey() ? state.byId.get(id) : undefined;
  return held ?? unknownProviderDescriptor(id ?? '');
};

export const readSourceControlProvider: SourceControlDescriptorLookup = (id) => (
  lookupIn(useProviderLookupStore.getState(), id)
);

export const useSourceControlDescriptorOf = (): SourceControlDescriptorLookup => {
  const state = useProviderLookupStore();
  return React.useCallback((id) => lookupIn(state, id), [state]);
};

export const useChangeRequestTerm = (id: string | null | undefined): ChangeRequestTerm => (
  useProviderLookupStore((state) => lookupIn(state, id).terminology.changeRequest)
);
