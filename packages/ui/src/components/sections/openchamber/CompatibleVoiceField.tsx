import React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { SettingsFieldRow, SETTINGS_WIDTH_SELECT_CLASS } from '@/components/sections/shared/SettingsSection';
import { useCustomServerVoices, type VoiceListFailure } from '@/hooks/useCustomServerVoices';
import { LongVoicePicker } from './LongVoicePicker';
import { useI18n } from '@/lib/i18n';
import type { I18nKey } from '@/lib/i18n';
import { useConfigStore } from '@/stores/useConfigStore';
import { cn } from '@/lib/utils';

const CUSTOM_VOICE_ITEM = 'custom';
const VOICE_ITEM_PREFIX = 'voice:';
const LONG_VOICE_LIST = 100;

const VOICE_LIST_FAILURE_LINE = {
    invalid_base_url: { text: 'settings.voice.page.voiceList.invalidUrl', action: null },
    remote_disabled: { text: 'settings.voice.page.voiceList.remoteDisabled', action: null },
    enterprise_mode: { text: 'settings.voice.page.enterpriseMode', action: null },
    rejected_key: { text: 'settings.voice.page.voiceList.keyRejected', action: 'settings.voice.page.voiceList.retry' },
    unreachable: { text: 'settings.voice.page.voiceList.unreachable', action: 'settings.voice.page.voiceList.retry' },
    redirected: { text: 'settings.voice.page.voiceList.redirected', action: null },
    list_too_large: { text: 'settings.voice.page.voiceList.tooLarge', action: null },
    credential_unavailable: { text: 'settings.voice.page.voiceList.credentialUnavailable', action: null },
    upstream_error: { text: 'settings.voice.page.voiceList.failed', action: 'settings.voice.page.voiceList.retry' },
} satisfies Record<VoiceListFailure, { text: I18nKey; action: I18nKey | null }>;

type CompatibleVoiceFieldProps = {
    committedUrl: string;
    children: React.ReactNode;
};

export function CompatibleVoiceField({ committedUrl, children }: CompatibleVoiceFieldProps) {
    const { t } = useI18n();
    const serverUrl = useConfigStore((state) => state.openaiCompatibleUrl);
    const voice = useConfigStore((state) => state.openaiCompatibleVoice);
    const setVoice = useConfigStore((state) => state.setOpenaiCompatibleVoice);
    const { list, retry } = useCustomServerVoices(serverUrl, committedUrl);
    const [customFor, setCustomFor] = React.useState<string | null>(null);
    const [inputFocused, setInputFocused] = React.useState(false);

    const baseURL = serverUrl.trim();
    const voices = list.kind === 'listed' ? list.voices : null;
    const showInput = voices === null || customFor === baseURL || inputFocused || !voices.includes(voice);
    const failure = list.kind === 'failed' ? VOICE_LIST_FAILURE_LINE[list.code] : null;

    const pickCustom = () => setCustomFor(baseURL);
    const pickVoice = (id: string) => {
        setCustomFor(null);
        setVoice(id);
    };

    return (
        <SettingsFieldRow
            label={t('settings.voice.page.field.voice')}
            info={t('settings.voice.page.field.voiceIdentifierHint')}
        >
            {voices && voices.length > LONG_VOICE_LIST ? (
                <LongVoicePicker
                    voices={voices}
                    value={showInput ? null : voice}
                    onPick={pickVoice}
                    onPickCustom={pickCustom}
                />
            ) : voices ? (
                <Select
                    value={showInput ? CUSTOM_VOICE_ITEM : `${VOICE_ITEM_PREFIX}${voice}`}
                    onValueChange={(item) => {
                        if (item === CUSTOM_VOICE_ITEM) pickCustom();
                        else pickVoice(item.slice(VOICE_ITEM_PREFIX.length));
                    }}
                >
                    <SelectTrigger
                        className={cn(SETTINGS_WIDTH_SELECT_CLASS)}
                        aria-label={t('settings.voice.page.field.voice')}>
                        <SelectValue>
                            {showInput ? t('settings.voice.page.field.voiceCustom') : voice}
                        </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                        {voices.map((id) => (
                            <SelectItem key={id} value={`${VOICE_ITEM_PREFIX}${id}`}>{id}</SelectItem>
                        ))}
                        <SelectSeparator />
                        <SelectItem value={CUSTOM_VOICE_ITEM}>{t('settings.voice.page.field.voiceCustom')}</SelectItem>
                    </SelectContent>
                </Select>
            ) : null}
            {showInput ? (
                <Input
                    type="text"
                    inputSize="compact"
                    value={voice}
                    onFocus={() => setInputFocused(true)}
                    onBlur={() => {
                        setInputFocused(false);
                        if (voices !== null) setCustomFor(baseURL);
                    }}
                    onChange={(event) => {
                        setCustomFor(baseURL);
                        setVoice(event.target.value);
                    }}
                    placeholder="af_sky"
                    aria-label={t(voices ? 'settings.voice.page.field.voiceCustomInput' : 'settings.voice.page.field.voice')}
                    dir="ltr"
                />
            ) : null}
            {children}
            {failure ? (
                <span role="status" className="flex min-w-0 items-start gap-2 typography-meta text-[var(--status-error)]">
                    <span className="min-w-0 break-words">{t(failure.text)}</span>
                    {failure.action ? (
                        <Button type="button" variant="link" size="xs" className="h-auto shrink-0 p-0 typography-meta" onClick={retry}>{t(failure.action)}</Button>
                    ) : null}
                </span>
            ) : null}
        </SettingsFieldRow>
    );
}
