import * as React from 'react';

import { useConfigStore } from '@/stores/useConfigStore';

export interface VoiceKeyProvider {
  providerId: string;
  name: string;
  matches: boolean;
}

const normalizeEndpoint = (value: string | null | undefined): string | null => {
  if (!value) return null;
  try {
    const parsed = new URL(value.trim());
    parsed.hash = '';
    parsed.search = '';
    const pathname = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.protocol}//${parsed.host}${pathname}`;
  } catch {
    return null;
  }
};


export interface VoiceKeyProviderSource {
  providerId: string;
  name: string;
  endpoint: string | null;
  auth: { status: string; method?: string };
}

export const voiceKeyProvidersFor = (catalog: readonly VoiceKeyProviderSource[], serverUrl: string): VoiceKeyProvider[] => {
  const serverEndpoint = normalizeEndpoint(serverUrl);
  const rows: VoiceKeyProvider[] = [];
  for (const provider of catalog) {
    if (provider.auth.status !== 'configured' || provider.auth.method !== 'api-key') continue;
    const endpoint = normalizeEndpoint(provider.endpoint);
    rows.push({
      providerId: provider.providerId,
      name: provider.name,
      matches: serverEndpoint !== null && endpoint === serverEndpoint,
    });
  }
  return rows;
};

export function useVoiceKeyProviders(serverUrl: string): {
  providers: readonly VoiceKeyProvider[];
  workspaceId: string;
} {
  const providers = useConfigStore((state) => state.providers);
  const workspaceId = useConfigStore((state) => state.workspaceId);

  return React.useMemo(() => ({ providers: voiceKeyProvidersFor(providers, serverUrl), workspaceId }), [providers, serverUrl, workspaceId]);
}

export const autoSelectedKeyProvider = (providers: readonly VoiceKeyProvider[]): VoiceKeyProvider | null => {
  const matching = providers.filter((provider) => provider.matches);
  return matching.length === 1 ? (matching[0] ?? null) : null;
};
