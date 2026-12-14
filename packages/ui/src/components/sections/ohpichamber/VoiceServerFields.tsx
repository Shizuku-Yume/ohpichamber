import React, { useCallback, useState } from 'react';

import { Icon } from '@/components/icon/Icon';
import {
    SettingsFieldRow,
    SETTINGS_ICON_BUTTON_CLASS,
    SETTINGS_WIDTH_LONG_TEXT_CLASS,
    SETTINGS_WIDTH_SHORT_TEXT_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCustomServerAddress } from '@/hooks/useCustomServerAddress';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useConfigStore } from '@/stores/useConfigStore';
import { CompatibleVoiceField } from './CompatibleVoiceField';
import { CompatibleKeyProviderField } from './KeyProviderField';
import { VoicePreview } from './VoicePreview';

function TranscriptionKeyField() {
    const { t } = useI18n();
    const saved = useConfigStore((state) => state.voiceApiKeys.stt);
    const setVoiceApiKey = useConfigStore((state) => state.setVoiceApiKey);
    const [draft, setDraft] = useState('');
    const [isSaving, setIsSaving] = useState(false);

    const save = useCallback(async (value: string | null) => {
        setIsSaving(true);
        const ok = await setVoiceApiKey('stt', value);
        setIsSaving(false);
        if (ok) {
            setDraft('');
        } else {
            toast.error(t('settings.voice.page.toast.apiKeySaveFailed'));
        }
    }, [setVoiceApiKey, t]);

    const commitDraft = useCallback(() => {
        const value = draft.trim();
        if (value) void save(value);
    }, [draft, save]);

    return (
        <div className={cn('relative', SETTINGS_WIDTH_LONG_TEXT_CLASS)}>
            <Input
                type="password"
                inputSize="compact"
                value={draft}
                disabled={isSaving}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitDraft}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') commitDraft();
                }}
                placeholder={saved ? t('settings.voice.page.field.apiKeySavedPlaceholder') : 'sk-...'}
                className={saved && !draft ? 'pe-8' : undefined}
                aria-label={t('settings.voice.page.field.apiKey')}
            />
            {saved && !draft && (
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => void save(null)}
                    disabled={isSaving}
                    aria-label={t('settings.voice.page.field.apiKeyRemove')}
                    title={t('settings.voice.page.field.apiKeyRemove')}
                    className={cn(SETTINGS_ICON_BUTTON_CLASS, 'absolute inset-e-0 top-1/2 -translate-y-1/2')}
                >
                    <Icon name="close" className="size-3.5" />
                </Button>
            )}
        </div>
    );
}

type VoiceServerFieldsProps =
    | { kind: 'stt'; settingsItem: 'voice.stt-endpoint-path' }
    | { kind: 'tts'; settingsItem: 'voice.tts-endpoint-path' };

export function VoiceServerFields({ kind, settingsItem }: VoiceServerFieldsProps) {
    const { t } = useI18n();
    const speech = kind === 'tts';
    const url = useConfigStore((state) => speech ? state.openaiCompatibleUrl : state.sttServerUrl);
    const setUrl = useConfigStore((state) => speech ? state.setOpenaiCompatibleUrl : state.setSttServerUrl);
    const model = useConfigStore((state) => speech ? state.openaiCompatibleTtsModel : state.sttModel);
    const setModel = useConfigStore((state) => speech ? state.setOpenaiCompatibleTtsModel : state.setSttModel);
    const path = useConfigStore((state) => speech ? state.openaiCompatibleTtsEndpointPath : state.sttEndpointPath);
    const setPath = useConfigStore((state) => speech ? state.setOpenaiCompatibleTtsEndpointPath : state.setSttEndpointPath);
    const { committedUrl, commitUrl } = useCustomServerAddress(speech ? url : '');

    return (
        <div>
            <SettingsFieldRow
                label={(
                    <span className={cn(!url.trim() && 'text-[var(--status-error)]')}>
                        {t('settings.voice.page.field.serverUrl')}
                    </span>
                )}
                info={t(speech ? 'settings.voice.page.field.serverUrlHint' : 'settings.voice.page.field.sttServerUrlHint')}
            >
                <div className={cn('relative', SETTINGS_WIDTH_LONG_TEXT_CLASS)}>
                    <Input
                        type="text"
                        inputSize="compact"
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        onBlur={(e) => { if (speech && document.activeElement !== e.currentTarget) commitUrl(url); }}
                        onKeyDown={(e) => { if (speech && e.key === 'Enter') commitUrl(url); }}
                        placeholder={speech ? 'http://localhost:8880/v1' : 'http://localhost:8001/v1'}
                        aria-label={t('settings.voice.page.field.serverUrl')}
                        className={url ? 'pe-8' : undefined}
                    />
                    {url && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => { setUrl(''); if (speech) commitUrl(''); }}
                            aria-label={t('settings.common.actions.clear')}
                            title={t('settings.common.actions.clear')}
                            className={cn(SETTINGS_ICON_BUTTON_CLASS, 'absolute inset-e-0 top-1/2 -translate-y-1/2')}
                        >
                            <Icon name="close" className="size-3.5" />
                        </Button>
                    )}
                </div>
            </SettingsFieldRow>
            {speech ? <CompatibleKeyProviderField /> : (
                <SettingsFieldRow
                    label={t('settings.voice.page.field.apiKey')}
                    info={t('settings.voice.page.field.apiKeyOptional')}
                >
                    <TranscriptionKeyField />
                </SettingsFieldRow>
            )}
            <SettingsFieldRow label={t('settings.voice.page.field.model')}>
                <Input
                    type="text"
                    inputSize="compact"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder={speech ? 'speaches-ai/Kokoro-82M-v1.0-ONNX' : 'deepdml/faster-whisper-large-v3-turbo-ct2'}
                    aria-label={t('settings.voice.page.field.model')}
                    className={SETTINGS_WIDTH_LONG_TEXT_CLASS}
                />
            </SettingsFieldRow>
            <SettingsFieldRow
                settingsItem={settingsItem}
                label={t('settings.voice.page.field.endpointPath')}
                info={t('settings.voice.page.field.endpointPathHint')}
            >
                <Input
                    type="text"
                    inputSize="compact"
                    value={path}
                    aria-label={t('settings.voice.page.field.endpointPath')}
                    dir="ltr"
                    onChange={(e) => setPath(e.target.value)}
                    placeholder={speech ? '/audio/speech' : '/audio/transcriptions'}
                    className={SETTINGS_WIDTH_SHORT_TEXT_CLASS}
                />
            </SettingsFieldRow>
            {speech && (
                <CompatibleVoiceField committedUrl={committedUrl}>
                    <VoicePreview provider="openai-compatible" disabled={!url.trim()} />
                </CompatibleVoiceField>
            )}
        </div>
    );
}
