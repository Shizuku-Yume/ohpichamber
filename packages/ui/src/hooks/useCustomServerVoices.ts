import * as React from 'react';
import { z } from 'zod';

import { runtimeFetch } from '@/lib/runtime-fetch';
import { autoSelectedKeyProvider, voiceKeyProvidersFor } from '@/hooks/useVoiceKeyProviders';
import { useConfigStore } from '@/stores/useConfigStore';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { hostProblemDetailString, parseHostProblemText } from '@/lib/hostProblem';

const VOICE_LIST_FAILURES = ['invalid_base_url', 'remote_disabled', 'rejected_key', 'unreachable', 'redirected', 'list_too_large', 'credential_unavailable', 'upstream_error'] as const;
export type VoiceListFailure = (typeof VOICE_LIST_FAILURES)[number];

type CustomServerVoiceList =
  | { kind: 'none' }
  | { kind: 'listed'; voices: readonly string[] }
  | { kind: 'failed'; code: VoiceListFailure };

type VoiceListAnswer = { baseURL: string; runtimeKey: string; list: CustomServerVoiceList };

const NO_LIST = { kind: 'none' } satisfies CustomServerVoiceList;
const LOAD_FAILED = { kind: 'failed', code: 'upstream_error' } satisfies CustomServerVoiceList;

const voiceListAnswerSchema = z.object({ voices: z.array(z.string()) });
const voiceListFailureSchema = z.enum(VOICE_LIST_FAILURES);

const parseJson = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const ROUTE_MISSING_STATUSES = new Set([404, 405]);

export const readVoiceListAnswer = (status: number, text: string): CustomServerVoiceList => {
  const body = parseJson(text);
  const voices = voiceListAnswerSchema.safeParse(body);
  if (voices.success) return voices.data.voices.length > 0 ? { kind: 'listed', voices: voices.data.voices } : NO_LIST;
  const problem = parseHostProblemText(text);
  if (problem) {
    const reason = voiceListFailureSchema.safeParse(hostProblemDetailString(problem, 'reason'));
    if (reason.success) return { kind: 'failed', code: reason.data };
  }
  return ROUTE_MISSING_STATUSES.has(status) ? NO_LIST : LOAD_FAILED;
};

export interface VoiceListSelection {
  workspaceId?: string | undefined;
  providerId?: string | undefined;
  credentialRef?: string | undefined;
}

const fetchCustomServerVoices = async (baseURL: string, selection: VoiceListSelection, runtimeKey: string, signal: AbortSignal): Promise<CustomServerVoiceList> => {
  try {
    const response = await runtimeFetch('/api/tts/voices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ baseURL, ...selection }),
      signal,
    });
    const text = await response.text();
    return readVoiceListAnswer(response.status, text);
  } catch {
    return LOAD_FAILED;
  }
};

export function useCustomServerVoices(serverUrl: string, committedUrl: string) {
  const baseURL = serverUrl.trim();
  const requestedURL = committedUrl.trim();
  const runtimeKey = React.useSyncExternalStore(subscribeRuntimeEndpointChanged, getRuntimeKey, getRuntimeKey);
  const workspaceId = useConfigStore((state) => state.workspaceId);
  const keyProviderId = useConfigStore((state) => state.openaiCompatibleKeyProvider);
  const providers = useConfigStore((state) => state.providers);
  const [answer, setAnswer] = React.useState<VoiceListAnswer | null>(null);
  const [retries, setRetries] = React.useState(0);

  const selection = React.useMemo<VoiceListSelection>(() => {
    const autoProvider = autoSelectedKeyProvider(voiceKeyProvidersFor(providers, requestedURL));
    return {
      workspaceId: workspaceId || undefined,
      providerId: keyProviderId || autoProvider?.providerId || undefined,
    };
  }, [workspaceId, keyProviderId, providers, requestedURL]);
  const selectionKey = `${selection.workspaceId ?? ''}\n${selection.providerId ?? ''}\n${selection.credentialRef ?? ''}`;

  React.useEffect(() => {
    if (!requestedURL || baseURL !== requestedURL) return;
    const controller = new AbortController();
    void fetchCustomServerVoices(requestedURL, selection, runtimeKey, controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) setAnswer({ baseURL: requestedURL, runtimeKey, list });
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseURL, requestedURL, runtimeKey, selectionKey, retries]);

  const retry = React.useCallback(() => setRetries((count) => count + 1), []);

  const list = answer !== null && answer.baseURL === baseURL && answer.runtimeKey === runtimeKey ? answer.list : NO_LIST;
  return { list, retry };
}
