import {
    Select,
    SelectContent,
    SelectItem,
    SelectSeparator,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { SettingsStackedField } from '@/components/sections/shared/SettingsSection';
import { useVoiceKeyProviders, autoSelectedKeyProvider } from '@/hooks/useVoiceKeyProviders';
import { useI18n } from '@/lib/i18n';
import { useConfigStore } from '@/stores/useConfigStore';
import { cn } from '@/lib/utils';

const NONE_ITEM = 'none';
const PROVIDER_ITEM_PREFIX = 'provider:';
const SELECT_WIDTH_CLASS = 'w-full max-w-md';

export function CompatibleKeyProviderField() {
    const { t } = useI18n();
    const serverUrl = useConfigStore((state) => state.openaiCompatibleUrl);
    const chosen = useConfigStore((state) => state.openaiCompatibleKeyProvider);
    const choose = useConfigStore((state) => state.setOpenaiCompatibleKeyProvider);
    const { providers } = useVoiceKeyProviders(serverUrl);

    if (!serverUrl.trim()) return null;

    const selected = providers.find((provider) => provider.providerId === chosen);
    const autoSelected = !chosen && autoSelectedKeyProvider(providers) !== null;
    const unavailable = chosen !== '' && selected === undefined;
    const mismatched = selected !== undefined && !selected.matches;

    const line = unavailable
        ? t('settings.voice.page.providerKey.unavailable', { provider: chosen })
        : mismatched
            ? t('settings.voice.page.providerKey.mismatch')
            : autoSelected
                ? t('settings.voice.page.providerKey.auto')
                : null;

    return (
        <SettingsStackedField
            label={t('settings.voice.page.field.providerKey')}
            info={t('settings.voice.page.providerKey.info')}
            descriptionPlacement="after"
            description={line ? <span role="status" className="break-words">{line}</span> : null}
        >
            <Select
                value={chosen === '' ? NONE_ITEM : `${PROVIDER_ITEM_PREFIX}${chosen}`}
                onValueChange={(item) => {
                    choose(item === NONE_ITEM ? '' : item.slice(PROVIDER_ITEM_PREFIX.length));
                }}
            >
                <SelectTrigger className={cn(SELECT_WIDTH_CLASS)} aria-label={t('settings.voice.page.field.providerKey')}>
                    <SelectValue>
                        {chosen === '' ? t('settings.voice.page.providerKey.none') : (selected?.name ?? chosen)}
                    </SelectValue>
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value={NONE_ITEM}>{t('settings.voice.page.providerKey.none')}</SelectItem>
                    <SelectSeparator />
                    {providers.map((provider) => (
                        <SelectItem key={provider.providerId} value={`${PROVIDER_ITEM_PREFIX}${provider.providerId}`}>{provider.name}</SelectItem>
                    ))}
                    {unavailable ? <SelectItem value={`${PROVIDER_ITEM_PREFIX}${chosen}`}>{chosen}</SelectItem> : null}
                </SelectContent>
            </Select>
        </SettingsStackedField>
    );
}
