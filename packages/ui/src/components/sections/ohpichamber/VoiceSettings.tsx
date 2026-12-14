import React, { useEffect } from 'react';

import {
    SettingsCheckboxRow,
    SettingsChipGroup,
    SettingsFieldRow,
    SettingsSection,
    SETTINGS_NUMBER_STEPPER_ROW_CLASS,
    SETTINGS_SPACE_ROW_CLASS,
    SETTINGS_WIDTH_LONG_TEXT_CLASS,
    SETTINGS_WIDTH_NUMBER_CLASS,
    SETTINGS_WIDTH_SHORT_TEXT_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { Input } from '@/components/ui/input';
import { NumberInput } from '@/components/ui/number-input';
import { useDeviceInfo } from '@/lib/device';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useConfigStore } from '@/stores/useConfigStore';
import { AgentSpeechSettings } from './AgentSpeechSettings';
import { LocalModelPicker } from './LocalVoiceModels';
import { TranscriptCorrectionRow } from './TranscriptCorrectionRow';
import { TranscriptionPromptField } from './TranscriptionPromptField';
import { supportsLanguageHint } from './useLocalVoiceModels';
import { VoicePlaybackProvider } from './VoicePlaybackProvider';
import { VoiceServerFields } from './VoiceServerFields';

function SpeechRecognitionSettings() {
    const { t } = useI18n();
    const dictationEnabled = useConfigStore((state) => state.dictationEnabled);
    const setDictationEnabled = useConfigStore((state) => state.setDictationEnabled);
    const dictationAutoSend = useConfigStore((state) => state.dictationAutoSend);
    const setDictationAutoSend = useConfigStore((state) => state.setDictationAutoSend);
    const sttProvider = useConfigStore((state) => state.sttProvider);
    const setSttProvider = useConfigStore((state) => state.setSttProvider);
    const sttLocalModel = useConfigStore((state) => state.sttLocalModel);
    const setSttLocalModel = useConfigStore((state) => state.setSttLocalModel);
    const sttLanguage = useConfigStore((state) => state.sttLanguage);
    const setSttLanguage = useConfigStore((state) => state.setSttLanguage);
    const refreshVoiceApiKeys = useConfigStore((state) => state.refreshVoiceApiKeys);
    const custom = sttProvider === 'openai-compatible';

    useEffect(() => {
        void refreshVoiceApiKeys({ force: true });
    }, [refreshVoiceApiKeys]);

    return (
        <SettingsSection
            settingsItem="voice.speech-recognition"
            title={t('settings.voice.page.section.speechRecognition')}
            contentClassName={SETTINGS_SPACE_ROW_CLASS}
            divider={false}
        >
            <SettingsCheckboxRow
                checked={dictationEnabled}
                onChange={setDictationEnabled}
                label={t('settings.voice.page.field.enableVoiceInput')}
                ariaLabel={t('settings.voice.page.field.enableVoiceInputAria')}
            />
            <SettingsCheckboxRow
                checked={dictationAutoSend}
                onChange={setDictationAutoSend}
                label={t('settings.voice.page.field.dictationAutoSend')}
                ariaLabel={t('settings.voice.page.field.dictationAutoSendAria')}
                info={t('settings.voice.page.field.dictationAutoSendInfo')}
                settingsItem="voice.dictation-auto-send"
            />

            {dictationEnabled && (
                <>
                    <SettingsFieldRow
                        label={t('settings.voice.page.field.provider')}
                        info={(
                            <ul className="space-y-1">
                                <li><strong>{t('settings.voice.page.provider.local')}</strong> {t('settings.voice.page.tooltip.sttLocal')}</li>
                                <li><strong>{t('settings.voice.page.provider.server')}</strong> {t('settings.voice.page.tooltip.sttServer')}</li>
                            </ul>
                        )}
                    >
                        <SettingsChipGroup
                            value={sttProvider}
                            onChange={setSttProvider}
                            aria-label={t('settings.voice.page.field.provider')}
                            options={[
                                { value: 'local', label: t('settings.voice.page.provider.local') },
                                { value: 'openai-compatible', label: t('settings.voice.page.provider.server') },
                            ]}
                        />
                    </SettingsFieldRow>
                    {custom ? (
                        <VoiceServerFields kind="stt" settingsItem="voice.stt-endpoint-path" />
                    ) : (
                        <LocalModelPicker savedModelId={sttLocalModel} onSelect={setSttLocalModel} />
                    )}

                    {(custom || supportsLanguageHint(sttLocalModel)) && (
                        <SettingsFieldRow
                            label={t('settings.voice.page.field.language')}
                            info={t('settings.voice.page.field.sttLanguageHint')}
                        >
                            <Input
                                type="text"
                                inputSize="compact"
                                className={SETTINGS_WIDTH_SHORT_TEXT_CLASS}
                                value={sttLanguage}
                                onChange={(e) => setSttLanguage(e.target.value)}
                                placeholder="auto"
                                aria-label={t('settings.voice.page.field.language')}
                            />
                        </SettingsFieldRow>
                    )}
                    {custom && <TranscriptionPromptField />}
                    <TranscriptCorrectionRow />
                </>
            )}
        </SettingsSection>
    );
}

const sliderClass = 'min-w-0 flex-1 h-1.5 bg-[var(--interactive-border)] rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[var(--primary-base)] [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-[var(--primary-base)] [&::-moz-range-thumb]:border-0 disabled:opacity-50';
const sliderValueClass = 'typography-ui-label w-12 shrink-0 text-end tabular-nums text-muted-foreground';

interface SpeechAdjustmentProps {
    field: 'speechRate' | 'speechPitch' | 'speechVolume';
    value: number;
    onChange: (value: number) => void;
}

function SpeechAdjustment({ field, value, onChange }: SpeechAdjustmentProps) {
    const { t } = useI18n();
    const { isMobile } = useDeviceInfo();
    const labelKey = `settings.voice.page.field.${field}` as const;
    const volume = field === 'speechVolume';
    const min = volume ? 0 : 0.5;
    const percent = Math.round(value * 100);
    const display = volume ? `${percent}%` : `${value.toFixed(1)}${field === 'speechRate' ? '×' : ''}`;

    return (
        <SettingsFieldRow label={t(labelKey)}>
            {isMobile ? (
                <div className={SETTINGS_NUMBER_STEPPER_ROW_CLASS}>
                    <NumberInput
                        value={volume ? percent : value}
                        onValueChange={(next) => onChange(volume ? next / 100 : next)}
                        min={min}
                        max={volume ? 100 : 2}
                        step={volume ? 10 : 0.1}
                        aria-label={t(labelKey)}
                        className={cn(SETTINGS_WIDTH_NUMBER_CLASS, 'tabular-nums')}
                    />
                </div>
            ) : (
                <div className={cn(SETTINGS_WIDTH_LONG_TEXT_CLASS, 'flex h-8 items-center gap-2')}>
                    <input
                        type="range"
                        min={min}
                        max={volume ? 1 : 2}
                        step={0.1}
                        value={value}
                        onChange={(e) => onChange(Number(e.target.value))}
                        className={sliderClass}
                        aria-label={t(labelKey)}
                    />
                    <span className={sliderValueClass}>{display}</span>
                </div>
            )}
        </SettingsFieldRow>
    );
}

function PlaybackControls() {
    const { t } = useI18n();
    const speechRate = useConfigStore((state) => state.speechRate);
    const setSpeechRate = useConfigStore((state) => state.setSpeechRate);
    const speechPitch = useConfigStore((state) => state.speechPitch);
    const setSpeechPitch = useConfigStore((state) => state.setSpeechPitch);
    const speechVolume = useConfigStore((state) => state.speechVolume);
    const setSpeechVolume = useConfigStore((state) => state.setSpeechVolume);
    const ttsInputMode = useConfigStore((state) => state.ttsInputMode);
    const setTtsInputMode = useConfigStore((state) => state.setTtsInputMode);

    return (
        <div>
            <SpeechAdjustment field="speechRate" value={speechRate} onChange={setSpeechRate} />
            <SpeechAdjustment field="speechPitch" value={speechPitch} onChange={setSpeechPitch} />
            <SpeechAdjustment field="speechVolume" value={speechVolume} onChange={setSpeechVolume} />
            <SettingsFieldRow label={t('settings.voice.page.field.ttsInputMode')}>
                <SettingsChipGroup
                    value={ttsInputMode}
                    onChange={setTtsInputMode}
                    aria-label={t('settings.voice.page.field.ttsInputMode')}
                    options={[
                        { value: 'sanitized', label: t('settings.voice.page.field.ttsInputModeSanitized') },
                        { value: 'raw', label: t('settings.voice.page.field.ttsInputModeRaw') },
                        { value: 'summarized', label: t('settings.voice.page.field.ttsInputModeSummarized') },
                    ]}
                />
            </SettingsFieldRow>
        </div>
    );
}

function VoicePlaybackSettings() {
    const { t } = useI18n();
    const showMessageTTSButtons = useConfigStore((state) => state.showMessageTTSButtons);
    const autoReadAloudEnabled = useConfigStore((state) => state.autoReadAloudEnabled);
    const setShowMessageTTSButtons = useConfigStore((state) => state.setShowMessageTTSButtons);
    const setAutoReadAloudEnabled = useConfigStore((state) => state.setAutoReadAloudEnabled);
    const voicePlaybackEnabled = showMessageTTSButtons || autoReadAloudEnabled;

    return (
        <SettingsSection
            settingsItem="voice.playback"
            title={t('settings.voice.page.section.playbackAndSummary')}
            contentClassName={SETTINGS_SPACE_ROW_CLASS}
        >
            <SettingsCheckboxRow
                checked={showMessageTTSButtons}
                onChange={setShowMessageTTSButtons}
                label={t('settings.voice.page.field.messageReadAloudButton')}
                ariaLabel={t('settings.voice.page.field.messageReadAloudButtonAria')}
            />

            <SettingsCheckboxRow
                checked={autoReadAloudEnabled}
                onChange={setAutoReadAloudEnabled}
                label={t('settings.voice.page.field.autoReadAloud')}
                ariaLabel={t('settings.voice.page.field.autoReadAloudAria')}
                info={t('settings.voice.page.tooltip.autoReadAloud')}
                settingsItem="voice.auto-read-aloud"
            />

            {voicePlaybackEnabled && (
                <VoicePlaybackProvider
                    customServer={<VoiceServerFields kind="tts" settingsItem="voice.tts-endpoint-path" />}
                >
                    <PlaybackControls />
                </VoicePlaybackProvider>
            )}
        </SettingsSection>
    );
}

export const VoiceSettings: React.FC = () => (
    <>
        <SpeechRecognitionSettings />
        <VoicePlaybackSettings />
        <AgentSpeechSettings />
    </>
);
