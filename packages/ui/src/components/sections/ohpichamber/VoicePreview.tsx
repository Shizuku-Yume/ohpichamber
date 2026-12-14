import React, { useEffect, useRef } from 'react';

import { Icon } from '@/components/icon/Icon';
import { SETTINGS_ICON_BUTTON_CLASS } from '@/components/sections/shared/SettingsSection';
import { Button } from '@/components/ui/button';
import { useLocalTTS } from '@/hooks/useLocalTTS';
import { autoSelectedKeyProvider, voiceKeyProvidersFor } from '@/hooks/useVoiceKeyProviders';
import { useI18n } from '@/lib/i18n';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { useIsReading } from '@/lib/voice/activeReading';
import { browserVoiceService } from '@/lib/voice/browserVoiceService';
import { startFocusedReading } from '@/lib/voice/readingAudioFocus';
import { useConfigStore } from '@/stores/useConfigStore';
import { disposePreviewAudio } from './voicePreviewAudio';

const PREVIEW_KEY = 'voice-settings-preview';

type PreviewSource =
    | { provider: 'browser'; voice: SpeechSynthesisVoice | undefined }
    | { provider: 'local'; label: string }
    | { provider: 'openai-compatible'; disabled: boolean }
    | { provider: 'say' | 'openai' };

interface SpeechRequest {
    text: string;
    voice: string;
    speed: number;
    model?: string;
    baseURL?: string;
    endpointPath?: string;
    workspaceId?: string;
    providerId?: string;
}

type AudioPreviewRequest =
    | { path: '/api/tts/say/speak'; body: { text: string; voice: string; rate: number } }
    | { path: '/api/tts/speak'; body: SpeechRequest };

export function VoicePreview(source: PreviewSource) {
    const { t } = useI18n();
    const local = useLocalTTS();
    const playing = useIsReading(PREVIEW_KEY);
    const previewRef = useRef<ReturnType<typeof startFocusedReading> | null>(null);
    useEffect(() => () => previewRef.current?.stop(), [source.provider]);

    const beginPreview = (stopPlayback: () => void) => {
        const preview = startFocusedReading(PREVIEW_KEY, stopPlayback);
        previewRef.current = preview;
        return preview;
    };

    const playAudioPreview = async ({ path, body }: AudioPreviewRequest) => {
        let audio: HTMLAudioElement | null = null;
        const preview = beginPreview(() => disposePreviewAudio(audio));
        const finish = () => {
            preview.finish();
            disposePreviewAudio(audio);
        };
        let started = false;
        try {
            const response = await runtimeFetch(path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!response.ok) throw new Error('Preview failed');
            const blob = await response.blob();
            const player = new Audio(URL.createObjectURL(blob));
            audio = player;
            player.onended = finish;
            player.onerror = finish;
            let interruption = 0;
            const play = async () => {
                const attempt = interruption;
                try {
                    await player.play();
                } catch (error) {
                    // external: https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/play#exceptions Pausing rejects pending play; a later gain can already be resuming the same player.
                    if (error instanceof Error && error.name === 'AbortError' && attempt !== interruption) return;
                    throw error;
                }
            };
            await preview.beforePlayback({
                pause: () => { interruption += 1; player.pause(); },
                resume: async () => { if (started) await play(); },
            });
            started = true;
            await play();
        } catch {
            finish();
        }
    };

    const togglePreview = async () => {
        if (playing) {
            previewRef.current?.stop();
            return;
        }
        const state = useConfigStore.getState();
        const { speechRate, speechPitch, speechVolume } = state;
        const voiceLine = (voiceName: string) => t('settings.voice.page.preview.voiceLine', { voiceName });

        switch (source.provider) {
            case 'local': {
                const preview = beginPreview(local.stop);
                await local.speak(voiceLine(source.label), {
                    model: state.localTtsModelId,
                    speakerId: state.localTtsVoiceId,
                    speed: speechRate,
                    beforePlayback: preview.beforePlayback,
                    onEnd: preview.finish,
                    onError: preview.finish,
                });
                break;
            }
            case 'browser': {
                const preview = beginPreview(() => browserVoiceService.cancelSpeech());
                const text = voiceLine(source.voice?.name ?? t('settings.voice.page.preview.browserVoiceFallback'));
                try {
                    await browserVoiceService.speakText(text, source.voice?.lang ?? navigator.language, preview.finish, {
                        rate: speechRate,
                        pitch: speechPitch,
                        volume: speechVolume,
                        voiceName: state.browserVoice || undefined,
                        beforePlayback: preview.beforePlayback,
                        onError: preview.finish,
                    });
                } catch {
                    preview.finish();
                }
                break;
            }
            case 'say':
                await playAudioPreview({
                    path: '/api/tts/say/speak',
                    body: {
                        text: voiceLine(state.sayVoice),
                        voice: state.sayVoice,
                        rate: Math.round(100 + (speechRate - 0.5) * 200),
                    },
                });
                break;
            case 'openai':
                await playAudioPreview({
                    path: '/api/tts/speak',
                    body: { text: voiceLine(state.openaiVoice), voice: state.openaiVoice, speed: speechRate },
                });
                break;
            case 'openai-compatible': {
                const { workspaceId, openaiCompatibleKeyProvider, providers, openaiCompatibleUrl } = state;
                if (!openaiCompatibleUrl.trim()) return;
                const providerId = openaiCompatibleKeyProvider
                    || autoSelectedKeyProvider(voiceKeyProvidersFor(providers, openaiCompatibleUrl))?.providerId;
                await playAudioPreview({
                    path: '/api/tts/speak',
                    body: {
                        text: t('settings.voice.page.preview.customServerLine'),
                        voice: state.openaiCompatibleVoice,
                        model: state.openaiCompatibleTtsModel || undefined,
                        speed: speechRate,
                        baseURL: openaiCompatibleUrl,
                        endpointPath: state.openaiCompatibleTtsEndpointPath || undefined,
                        workspaceId: workspaceId || undefined,
                        providerId: providerId || undefined,
                    },
                });
                break;
            }
        }
    };

    return (
        <>
            <Button
                type="button"
                size="icon"
                variant="ghost"
                className={SETTINGS_ICON_BUTTON_CLASS}
                onClick={() => void togglePreview()}
                title={t('settings.voice.page.actions.preview')}
                aria-label={t('settings.voice.page.actions.preview')}
                aria-pressed={playing}
                disabled={source.provider === 'openai-compatible' && source.disabled && !playing}
            >
                <Icon name={playing ? 'stop' : 'play'} className="size-3.5" />
            </Button>
            {source.provider === 'local' && local.error && (
                <span className="typography-meta text-[var(--status-error)]">{local.error}</span>
            )}
        </>
    );
}
