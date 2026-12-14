import React, { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';

import { Icon } from '@/components/icon/Icon';
import {
    SettingsCheckboxRow,
    SettingsChipGroup,
    SettingsFieldRow,
    SETTINGS_WIDTH_SELECT_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useI18n } from '@/lib/i18n';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { useConfigStore } from '@/stores/useConfigStore';
import { LocalTtsModelStatus } from './LocalVoiceModels';
import { LOCAL_TTS_MODEL_ID, useLocalVoiceModels, type DictationModelState } from './useLocalVoiceModels';
import { VoicePreview } from './VoicePreview';

const OPENAI_VOICE_OPTIONS = [
    { value: 'alloy', label: 'Alloy' },
    { value: 'ash', label: 'Ash' },
    { value: 'ballad', label: 'Ballad' },
    { value: 'coral', label: 'Coral' },
    { value: 'echo', label: 'Echo' },
    { value: 'fable', label: 'Fable' },
    { value: 'nova', label: 'Nova' },
    { value: 'onyx', label: 'Onyx' },
    { value: 'sage', label: 'Sage' },
    { value: 'shimmer', label: 'Shimmer' },
    { value: 'verse', label: 'Verse' },
    { value: 'marin', label: 'Marin' },
    { value: 'cedar', label: 'Cedar' },
];

interface VoiceChoice {
    value: string;
    label: string;
    language?: string;
}

function VoicePicker({ value, options, onChange, children }: {
    value: string;
    options: VoiceChoice[];
    onChange: (value: string) => void;
    children: React.ReactNode;
}) {
    const { t } = useI18n();
    if (options.length === 0) return null;

    return (
        <SettingsFieldRow label={t('settings.voice.page.field.voice')}>
            <Select value={value} onValueChange={onChange}>
                <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS} aria-label={t('settings.voice.page.field.voice')}>
                    <SelectValue placeholder={t('settings.voice.page.field.selectVoicePlaceholder')}>
                        {(selected) => options.find((option) => option.value === selected)?.label ?? selected}
                    </SelectValue>
                </SelectTrigger>
                <SelectContent>
                    {options.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                            {option.label}{option.language ? ` (${option.language})` : ''}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            {children}
        </SettingsFieldRow>
    );
}

const KOKORO_VOICE_OPTIONS = [
    { id: 0, label: 'Alloy (af)' },
    { id: 1, label: 'Bella (af)' },
    { id: 2, label: 'Nicole (af)' },
    { id: 3, label: 'Sarah (af)' },
    { id: 4, label: 'Sky (af)' },
    { id: 5, label: 'Adam (am)' },
    { id: 6, label: 'Michael (am)' },
    { id: 7, label: 'Emma (bf)' },
    { id: 8, label: 'Isabella (bf)' },
    { id: 9, label: 'George (bm)' },
    { id: 10, label: 'Lewis (bm)' },
];

const KOKORO_MULTI_LANG_MODEL_ID = 'kokoro-multi-lang-v1_1';
const KOKORO_MULTI_LANG_VOICE_OPTIONS = [
    { id: 0, label: 'Maple (af)' },
    { id: 1, label: 'Sol (af)' },
    { id: 2, label: 'Vale (bf)' },
    { id: 3, label: 'Xiaoxiao (zf)' },
    { id: 58, label: 'Yunxi (zm)' },
];

interface LocalTtsVoiceOption extends VoiceChoice {
    modelId: string;
    speakerId: number;
}

const localTtsVoiceKey = (modelId: string, speakerId: number): string => `${modelId}:${speakerId}`;

function buildLocalTtsVoiceOptions(models: DictationModelState[]): LocalTtsVoiceOption[] {
    const options: LocalTtsVoiceOption[] = [];
    const add = (modelId: string, speakerId: number, label: string) => {
        options.push({ value: localTtsVoiceKey(modelId, speakerId), modelId, speakerId, label });
    };
    for (const voice of KOKORO_VOICE_OPTIONS) {
        add(LOCAL_TTS_MODEL_ID, voice.id, voice.label);
    }
    for (const model of models) {
        if (model.id === LOCAL_TTS_MODEL_ID || !model.installed) continue;
        if (model.id === KOKORO_MULTI_LANG_MODEL_ID) {
            for (const voice of KOKORO_MULTI_LANG_VOICE_OPTIONS) {
                add(model.id, voice.id, `${voice.label} · Kokoro zh/en`);
            }
        } else {
            add(model.id, 0, model.description ?? model.id);
        }
    }
    return options;
}

function LocalVoicePicker() {
    const localTtsVoiceId = useConfigStore((state) => state.localTtsVoiceId);
    const localTtsModelId = useConfigStore((state) => state.localTtsModelId);
    const setLocalTtsModelId = useConfigStore((state) => state.setLocalTtsModelId);
    const setLocalTtsVoiceId = useConfigStore((state) => state.setLocalTtsVoiceId);
    const { models, request, requestingId } = useLocalVoiceModels('tts');
    const options = useMemo(() => buildLocalTtsVoiceOptions(models), [models]);
    const value = localTtsVoiceKey(localTtsModelId, localTtsVoiceId);
    const label = options.find((option) => option.value === value)?.label ?? String(localTtsVoiceId);
    const select = (next: string) => {
        const option = options.find((entry) => entry.value === next);
        if (!option) return;
        setLocalTtsModelId(option.modelId);
        setLocalTtsVoiceId(option.speakerId);
    };
    return (
        <>
            <LocalTtsModelStatus models={models} requestingId={requestingId} request={request} />
            <VoicePicker value={value} options={options} onChange={select}>
                <VoicePreview provider="local" label={label} />
            </VoicePicker>
        </>
    );
}

function BrowserVoicePicker() {
    const { t } = useI18n();
    const browserVoice = useConfigStore((state) => state.browserVoice);
    const setBrowserVoice = useConfigStore((state) => state.setBrowserVoice);
    const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

    useEffect(() => {
        const synthesis = window.speechSynthesis;
        if (!synthesis) return;
        const previous = synthesis.onvoiceschanged;
        const update = () => setVoices(synthesis.getVoices());
        synthesis.onvoiceschanged = update;
        update();
        return () => {
            if (synthesis.onvoiceschanged === update) synthesis.onvoiceschanged = previous;
        };
    }, []);

    const options = useMemo(() => {
        const choices: VoiceChoice[] = voices
            .filter(v => v.lang)
            .sort((a, b) => {
                const aIsEnglish = a.lang.startsWith('en');
                const bIsEnglish = b.lang.startsWith('en');
                if (aIsEnglish && !bIsEnglish) return -1;
                if (!aIsEnglish && bIsEnglish) return 1;
                const langCompare = a.lang.localeCompare(b.lang);
                if (langCompare !== 0) return langCompare;
                return a.name.localeCompare(b.name);
            })
            .map((voice) => ({ value: voice.name, label: voice.name, language: voice.lang }));
        if (choices.length > 0) choices.unshift({ value: '$auto', label: t('settings.voice.page.field.auto') });
        return choices;
    }, [voices, t]);

    return (
        <VoicePicker
            value={browserVoice || '$auto'}
            options={options}
            onChange={(value) => setBrowserVoice(value === '$auto' ? '' : value)}
        >
            <VoicePreview provider="browser" voice={voices.find((voice) => voice.name === browserVoice)} />
        </VoicePicker>
    );
}

const availability = z.object({ available: z.boolean() });
const systemSpeech = availability.extend({ voices: z.array(z.object({ name: z.string() })).default([]) });

function OpenAIVoicePicker() {
    const openaiVoice = useConfigStore((state) => state.openaiVoice);
    const setOpenaiVoice = useConfigStore((state) => state.setOpenaiVoice);
    const [available, setAvailable] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        runtimeFetch('/api/tts/status', { signal: controller.signal })
            .then(async (response) => response.ok && availability.parse(await response.json()).available)
            .then((enabled) => { if (!controller.signal.aborted) setAvailable(enabled); })
            .catch(() => setAvailable(false));
        return () => controller.abort();
    }, []);
    if (!available) return null;
    return (
        <VoicePicker value={openaiVoice} options={OPENAI_VOICE_OPTIONS} onChange={setOpenaiVoice}>
            <VoicePreview provider="openai" />
        </VoicePicker>
    );
}

function useSystemVoices() {
    const [options, setOptions] = useState<VoiceChoice[] | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        const load = async () => {
            const response = await runtimeFetch('/api/tts/say/status', { signal: controller.signal });
            if (!response.ok) return;
            const { available, voices } = systemSpeech.parse(await response.json());
            if (controller.signal.aborted || !available) return;
            const names = [...new Set(voices.map((voice) => voice.name))];
            setOptions(names.sort((a, b) => a.localeCompare(b)).map((name) => ({ value: name, label: name })));
        };
        void load().catch(() => setOptions(null));
        return () => controller.abort();
    }, []);
    return options;
}

export function VoicePlaybackProvider({ customServer, children }: {
    customServer: React.ReactNode;
    children: React.ReactNode;
}) {
    const { t } = useI18n();
    const voiceProvider = useConfigStore((state) => state.voiceProvider);
    const setVoiceProvider = useConfigStore((state) => state.setVoiceProvider);
    const sayVoice = useConfigStore((state) => state.sayVoice);
    const setSayVoice = useConfigStore((state) => state.setSayVoice);
    const ttsFollowTextLanguage = useConfigStore((state) => state.ttsFollowTextLanguage);
    const setTtsFollowTextLanguage = useConfigStore((state) => state.setTtsFollowTextLanguage);
    const ttsChunkedMode = useConfigStore((state) => state.ttsChunkedMode);
    const setTtsChunkedMode = useConfigStore((state) => state.setTtsChunkedMode);
    const sayVoices = useSystemVoices();

    return (
        <>
            <SettingsFieldRow
                label={t('settings.voice.page.field.provider')}
                info={(
                    <ul className="space-y-1">
                        <li><strong>{t('settings.voice.page.provider.browser')}</strong> {t('settings.voice.page.tooltip.browser')}</li>
                        <li><strong>{t('settings.voice.page.provider.local')}</strong> {t('settings.voice.page.tooltip.localTts')}</li>
                        <li><strong>{t('settings.voice.page.provider.openai')}</strong> {t('settings.voice.page.tooltip.openai')}</li>
                        <li><strong>{t('settings.voice.page.provider.custom')}</strong> {t('settings.voice.page.tooltip.custom')}</li>
                        <li><strong>{t('settings.voice.page.provider.say')}</strong> {t('settings.voice.page.tooltip.say')}</li>
                    </ul>
                )}
            >
                <SettingsChipGroup
                    value={voiceProvider}
                    onChange={setVoiceProvider}
                    aria-label={t('settings.voice.page.field.provider')}
                    options={[
                        { value: 'browser', label: t('settings.voice.page.provider.browser') },
                        { value: 'local', label: t('settings.voice.page.provider.local') },
                        { value: 'openai', label: t('settings.voice.page.provider.openai') },
                        { value: 'openai-compatible', label: t('settings.voice.page.provider.custom') },
                        ...(sayVoices !== null
                            ? [{
                                value: 'say' as const,
                                label: (
                                    <>
                                        <Icon name="apple" className="me-0.5 h-3.5 w-3.5" />
                                        {t('settings.voice.page.provider.say')}
                                    </>
                                ),
                            }]
                            : []),
                    ]}
                />
            </SettingsFieldRow>

            {voiceProvider === 'openai-compatible' && customServer}
            {voiceProvider === 'local' && <LocalVoicePicker />}
            {voiceProvider === 'browser' && <BrowserVoicePicker />}
            {voiceProvider === 'openai' && <OpenAIVoicePicker />}
            {voiceProvider === 'say' && sayVoices && (
                <VoicePicker value={sayVoice} options={sayVoices} onChange={setSayVoice}>
                    <VoicePreview provider="say" />
                </VoicePicker>
            )}

            {children}
            {(voiceProvider === 'local' || voiceProvider === 'say') && (
                <SettingsCheckboxRow
                    checked={ttsFollowTextLanguage}
                    onChange={setTtsFollowTextLanguage}
                    label={t('settings.voice.page.field.followTextLanguage')}
                    ariaLabel={t('settings.voice.page.field.followTextLanguageAria')}
                    info={t('settings.voice.page.field.followTextLanguageInfo')}
                />
            )}
            {(voiceProvider === 'openai' || voiceProvider === 'openai-compatible') && (
                <SettingsCheckboxRow
                    checked={ttsChunkedMode}
                    onChange={setTtsChunkedMode}
                    label={t('settings.voice.page.field.ttsChunkedMode')}
                    ariaLabel={t('settings.voice.page.field.ttsChunkedModeAria')}
                    info={t('settings.voice.page.tooltip.ttsChunked')}
                />
            )}
        </>
    );
}
