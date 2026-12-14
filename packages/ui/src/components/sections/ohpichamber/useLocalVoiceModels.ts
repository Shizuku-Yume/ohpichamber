import { useEffect, useReducer, useState } from 'react';
import { z } from 'zod';

import { runtimeFetch } from '@/lib/runtime-fetch';
import { afterDelay } from '@/lib/timing/afterDelay';

export const LOCAL_STT_MODELS = [
    {
        id: 'parakeet-tdt-0.6b-v2-int8',
        labelKey: 'settings.voice.page.stt.model.parakeetV2',
        badgeKey: 'settings.voice.page.stt.badge.bestForEnglish',
        accuracy: 5,
        speed: 5,
        size: '460 MB',
        languageHint: false,
    },
    {
        id: 'parakeet-ultra-int8',
        labelKey: 'settings.voice.page.stt.model.parakeetUltra',
        badgeKey: 'settings.voice.page.stt.badge.bestForMultilingual',
        accuracy: 5,
        speed: 4,
        size: '485 MB',
        languageHint: false,
    },
    {
        id: 'parakeet-tdt-0.6b-v3-int8',
        labelKey: 'settings.voice.page.stt.model.parakeetV3',
        badgeKey: null,
        accuracy: 4,
        speed: 4,
        size: '465 MB',
        languageHint: false,
    },
    {
        id: 'whisper-large-v3-turbo-int8',
        labelKey: 'settings.voice.page.stt.model.whisperTurbo',
        badgeKey: null,
        accuracy: 4,
        speed: 1,
        size: '1 GB',
        languageHint: true,
    },
    {
        id: 'qwen3-asr-0.6b-int8',
        labelKey: 'settings.voice.page.stt.model.qwen3Asr',
        badgeKey: null,
        accuracy: 4,
        speed: 3,
        size: '1 GB',
        languageHint: true,
    },
    {
        id: 'whisper-tiny-int8',
        labelKey: 'settings.voice.page.stt.model.whisperTiny',
        badgeKey: null,
        accuracy: 2,
        speed: 4,
        size: '115 MB',
        languageHint: true,
    },
] as const;

export const supportsLanguageHint = (modelId: string) =>
    LOCAL_STT_MODELS.some((entry) => entry.id === modelId && entry.languageHint);

export const LOCAL_TTS_MODEL_ID = 'kokoro-en-v0_19';

const modelState = z.object({
    id: z.string(),
    description: z.string().optional(),
    installed: z.boolean(),
    downloading: z.boolean(),
    downloadProgress: z.number().nullish(),
    downloadError: z.string().nullish(),
});

export type DictationModelState = z.infer<typeof modelState>;
const transcriptionStatus = z.object({ activeModel: z.string().nullish(), models: z.array(modelState) });
const playbackStatus = z.object({ ttsModels: z.array(modelState) });

export function useLocalVoiceModels(kind: 'stt' | 'tts', savedModelId?: string) {
    const [models, setModels] = useState<DictationModelState[]>([]);
    const [activeModelId, setActiveModelId] = useState<string | null>(null);
    const [requestingId, setRequestingId] = useState<string | null>(null);
    const [revision, refresh] = useReducer((value: number) => value + 1, 0);

    useEffect(() => {
        const controller = new AbortController();
        let cancelPoll: (() => void) | undefined;
        let downloading = false;
        const readStatus = async () => {
            const response = await runtimeFetch('/api/dictation/status', {
                query: { provider: 'local', localModel: savedModelId },
                signal: controller.signal,
            });
            if (!response.ok) return;
            const data = await response.json();
            if (controller.signal.aborted) return;
            const status = kind === 'stt' ? transcriptionStatus.parse(data) : playbackStatus.parse(data);
            const catalog = 'models' in status ? status.models : status.ttsModels;
            if ('models' in status) setActiveModelId(status.activeModel ?? null);
            setModels(catalog);
            downloading = catalog.some((model) => model.downloading);
        };
        const poll = () => {
            void readStatus().catch(() => undefined).finally(() => {
                if (!controller.signal.aborted && downloading) cancelPoll = afterDelay(2000, poll);
            });
        };
        poll();
        return () => {
            controller.abort();
            cancelPoll?.();
        };
    }, [kind, savedModelId, revision]);

    const request = async (modelId: string, method: 'POST' | 'DELETE') => {
        setRequestingId(modelId);
        const path = `/api/dictation/models/${encodeURIComponent(modelId)}`;
        try {
            await runtimeFetch(method === 'POST' ? `${path}/download` : path, { method });
        } catch {
            return;
        } finally {
            setRequestingId(null);
            refresh();
        }
    };

    return { models, activeModelId, requestingId, request };
}
