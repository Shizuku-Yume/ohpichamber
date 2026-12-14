import type { Model } from '@ohpichamber/agent-contract';
import type { IconName } from '@/components/icon/icons';
import type { I18nKey } from '@/lib/i18n';
import { formatCompactNumber } from '@/lib/numberFormat';
import type { ModelMetadata } from '@/types';

type Translate = (key: I18nKey) => string;
type Badge = { key: string; icon: IconName; label: string };

const modalities = new Map<string, { icon: IconName; label: I18nKey }>([
    ['text', { icon: 'text', label: 'chat.modelControls.modality.text' }],
    ['image', { icon: 'file-image', label: 'chat.modelControls.modality.image' }],
    ['video', { icon: 'file-video', label: 'chat.modelControls.modality.video' }],
    ['audio', { icon: 'file-music', label: 'chat.modelControls.modality.audio' }],
    ['pdf', { icon: 'file-pdf', label: 'chat.modelControls.modality.pdf' }],
]);

const modalityBadges = (values: string[] | undefined, t: Translate) => {
    const badges: Badge[] = [];
    for (const key of new Set(values?.map((value) => value.trim().toLowerCase()))) {
        const entry = modalities.get(key);
        if (entry) badges.push({ key, icon: entry.icon, label: t(entry.label) });
    }
    return badges;
};

const modelBadges = (metadata: ModelMetadata | undefined, t: Translate, liveModel?: Model) => {
    const capabilities: Badge[] = [];
    if (metadata?.tool_call) {
        capabilities.push({ key: 'tool_call', icon: 'tools', label: t('chat.modelControls.capability.toolCalling') });
    }
    if (metadata && (liveModel ? liveModel.reasoningEffortSupported || liveModel.reasoningOptions.length > 0 : metadata.reasoning)) {
        capabilities.push({ key: 'reasoning', icon: 'brain-ai-3', label: t('chat.modelControls.capability.reasoning') });
    }
    return {
        capabilities,
        inputs: modalityBadges(metadata?.modalities?.input, t),
        outputs: modalityBadges(metadata?.modalities?.output, t),
    };
};

export const modelRowBadges = (metadata: ModelMetadata | undefined, t: Translate) => {
    const { capabilities, inputs, outputs } = modelBadges(metadata, t);
    const unique = new Map([...capabilities, ...inputs, ...outputs].map((badge) => [badge.key, badge]));
    return [...unique.values()];
};

export const formatTokens = (value?: number | null) => {
    if (value == null || Number.isNaN(value)) return '—';
    if (value === 0) return '0';
    const formatted = formatCompactNumber(value);
    return formatted.endsWith('.0') ? formatted.slice(0, -2) : formatted;
};

const formatKnowledge = (value: string | undefined, locale: string) => {
    if (!value) return '—';
    const match = value.match(/^(\d{4})-(\d{2})$/);
    if (!match) return value;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
    return new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date);
};

const formatRelease = (value: string | undefined, locale: string) => {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
};

export const modelDetails = (metadata: ModelMetadata | undefined, liveModel: Model | undefined, t: Translate, locale: string) => {
    const currency = new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: 4,
        minimumFractionDigits: 2,
    });
    const cost = (value?: number) => value != null && Number.isFinite(value) ? currency.format(value) : '—';
    return {
        ...modelBadges(metadata, t, liveModel),
        costRows: [
            { label: t('chat.modelControls.input'), value: cost(metadata?.cost?.input) },
            { label: t('chat.modelControls.output'), value: cost(metadata?.cost?.output) },
            { label: t('contextSidebar.tokens.cacheRead'), value: cost(metadata?.cost?.cache_read) },
            { label: t('contextSidebar.tokens.cacheWrite'), value: cost(metadata?.cost?.cache_write) },
        ],
        limitRows: [
            { label: t('chat.modelControls.context'), value: formatTokens(liveModel?.contextWindow) },
            { label: t('chat.modelControls.output'), value: formatTokens(liveModel?.maxOutputTokens) },
        ],
        knowledge: formatKnowledge(metadata?.knowledge, locale),
        release: formatRelease(metadata?.release_date, locale),
    };
};
