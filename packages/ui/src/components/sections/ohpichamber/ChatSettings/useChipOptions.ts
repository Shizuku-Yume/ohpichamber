import React from 'react';
import { useI18n, type I18nKey } from '@/lib/i18n';

export type ChipOption<T extends string> = { id: T; labelKey: I18nKey };

export const useChipOptions = <T extends string>(options: ChipOption<T>[]) => {
  const { t } = useI18n();
  return React.useMemo(() => options.map((option) => ({ value: option.id, label: t(option.labelKey) })), [options, t]);
};
