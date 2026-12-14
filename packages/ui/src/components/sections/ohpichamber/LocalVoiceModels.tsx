import React, { useState } from 'react';

import { Icon } from '@/components/icon/Icon';
import {
    SettingsDisclosure,
    SettingsRadioGroup,
    SettingsRadioOption,
    SettingsStackedField,
    SETTINGS_HELPER_CLASS,
    SETTINGS_ICON_BUTTON_CLASS,
    SETTINGS_WIDTH_LONG_TEXT_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { LOCAL_STT_MODELS, LOCAL_TTS_MODEL_ID, useLocalVoiceModels, type DictationModelState } from './useLocalVoiceModels';

type ModelControls = Pick<ReturnType<typeof useLocalVoiceModels>, 'requestingId' | 'request'>;

function ModelAction({ id, model, disabled, request }: {
    id: string;
    model?: DictationModelState;
    disabled: boolean;
    request: ModelControls['request'];
}) {
    const { t } = useI18n();
    if (model?.downloading && !model.installed) {
        return (
            <span className="flex items-center gap-1.5">
                <Spinner className="size-3.5 text-muted-foreground" />
                <span className="typography-micro tabular-nums text-muted-foreground">
                    {model.downloadProgress != null ? `${model.downloadProgress}%` : ''}
                </span>
            </span>
        );
    }
    const installed = model?.installed;
    const action = t(installed ? 'settings.voice.page.stt.modelDelete' : 'settings.voice.page.stt.modelDownload');
    return (
        <>
            {installed && (
                <Icon
                    name="checkbox-circle"
                    className="size-4 shrink-0 text-[var(--status-success)]"
                    aria-label={t('settings.voice.page.stt.modelInstalled')}
                />
            )}
            <Button
                type="button"
                variant="ghost"
                size="icon"
                className={cn(SETTINGS_ICON_BUTTON_CLASS, installed && 'hover:text-[var(--status-error)]')}
                disabled={disabled}
                onClick={() => void request(id, installed ? 'DELETE' : 'POST')}
                title={action}
                aria-label={action}
            >
                <Icon name={installed ? 'delete-bin' : 'download'} className="size-4" />
            </Button>
        </>
    );
}

const RatingBar = ({ value, label }: { value: number; label: string }) => (
    <span className="flex items-center gap-1.5" title={`${label}: ${value}/5`}>
        <span className="typography-micro text-muted-foreground">{label}</span>
        <span
            className="h-1.5 w-8 flex-shrink-0 overflow-hidden rounded-full bg-[var(--interactive-border)]"
            aria-hidden="true"
        >
            <span
                className="block h-full rounded-full bg-[var(--primary-base)]"
                style={{ width: `${(value / 5) * 100}%` }}
            />
        </span>
    </span>
);

export const LocalModelPicker = ({
    savedModelId,
    onSelect,
}: {
    savedModelId: string;
    onSelect: (modelId: string) => void;
}) => {
    const { t } = useI18n();
    const { models, activeModelId, requestingId, request } = useLocalVoiceModels('stt', savedModelId);
    const selectedModelId = LOCAL_STT_MODELS.some((entry) => entry.id === savedModelId) ? savedModelId : activeModelId;

    return (
        <SettingsStackedField label={t('settings.voice.page.field.model')} controlClassName="max-w-none">
            <SettingsRadioGroup aria-label={t('settings.voice.page.field.model')}>
                {LOCAL_STT_MODELS.map((entry) => {
                    const selected = selectedModelId === entry.id;
                    const state = models.find((model) => model.id === entry.id);
                    return (
                        <div key={entry.id} className="flex items-start justify-between gap-2 py-1.5">
                            <SettingsRadioOption
                                selected={selected}
                                onSelect={() => onSelect(entry.id)}
                                ariaLabel={t(entry.labelKey)}
                                className="min-w-0 flex-1"
                                label={(
                                    <span className="flex flex-wrap items-center gap-2">
                                        <span>{t(entry.labelKey)}</span>
                                        {entry.badgeKey ? (
                                            <span className="inline-block rounded-full bg-[var(--status-success)]/15 px-2 py-px typography-micro font-medium text-[var(--status-success)]">
                                                {t(entry.badgeKey)}
                                            </span>
                                        ) : null}
                                    </span>
                                )}
                                description={(
                                    <span className="flex flex-col gap-0.5">
                                        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                            <RatingBar value={entry.accuracy} label={t('settings.voice.page.stt.meta.accuracy')} />
                                            <RatingBar value={entry.speed} label={t('settings.voice.page.stt.meta.speed')} />
                                            <span className="typography-micro tabular-nums text-muted-foreground">{entry.size}</span>
                                        </span>
                                        {state?.downloadError ? (
                                            <span className="typography-meta text-[var(--status-error)]">{state.downloadError}</span>
                                        ) : null}
                                    </span>
                                )}
                            />
                            <div className="flex h-7 shrink-0 items-center gap-1">
                                <ModelAction
                                    id={entry.id}
                                    model={state}
                                    disabled={requestingId === entry.id}
                                    request={request}
                                />
                            </div>
                        </div>
                    );
                })}
            </SettingsRadioGroup>
        </SettingsStackedField>
    );
};

function LocalTtsModelRow({ model, requestingId, request }: ModelControls & { model: DictationModelState }) {
    return (
        <div className="flex items-center gap-2 py-1.5">
            <span className="typography-ui-label text-foreground">{model.description ?? model.id}</span>
            <ModelAction id={model.id} model={model} disabled={requestingId !== null} request={request} />
            {model.downloadError ? (
                <span className="typography-meta text-[var(--status-error)]">{model.downloadError}</span>
            ) : null}
        </div>
    );
}

export function LocalTtsModelStatus({ models, ...controls }: ModelControls & { models: DictationModelState[] }) {
    const { t } = useI18n();
    const [availableOpen, setAvailableOpen] = useState(false);
    const [filter, setFilter] = useState('');

    if (models.length === 0) {
        return null;
    }

    const inline: DictationModelState[] = [];
    const available: DictationModelState[] = [];
    for (const model of models) {
        if (model.id === LOCAL_TTS_MODEL_ID || model.installed || model.downloading || model.downloadError) {
            inline.push(model);
        } else {
            available.push(model);
        }
    }

    const query = filter.trim().toLowerCase();
    const filtered = query
        ? available.filter((m) =>
            (m.description ?? '').toLowerCase().includes(query) ||
            m.id.toLowerCase().includes(query))
        : available;

    return (
        <div className="flex flex-col">
            {inline.map((model) => (
                <LocalTtsModelRow key={model.id} model={model} {...controls} />
            ))}
            {available.length > 0 ? (
                <SettingsDisclosure
                    title={t('settings.voice.page.localTts.availableToDownload')}
                    secondary={`(${available.length})`}
                    expanded={availableOpen}
                    onToggle={() => setAvailableOpen((open) => !open)}
                >
                    <Input
                        type="text"
                        inputSize="compact"
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                        placeholder={t('settings.voice.page.localTts.filterPlaceholder')}
                        aria-label={t('settings.voice.page.localTts.filterPlaceholder')}
                        className={SETTINGS_WIDTH_LONG_TEXT_CLASS}
                    />
                    {filtered.length === 0 ? (
                        <div className={SETTINGS_HELPER_CLASS}>
                            {t('settings.voice.page.localTts.filterNoMatch')}
                        </div>
                    ) : (
                        <div className="flex flex-col">
                            {filtered.map((model) => (
                                <LocalTtsModelRow key={model.id} model={model} {...controls} />
                            ))}
                        </div>
                    )}
                </SettingsDisclosure>
            ) : null}
        </div>
    );
}
