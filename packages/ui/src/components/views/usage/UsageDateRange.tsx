import React from 'react';

import { SettingsChipGroup } from '@/components/sections/shared/SettingsSection';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { type I18nKey, useI18n } from '@/lib/i18n';
import { dateKey, isPreset, USAGE_RANGES, validCustomRange, type CustomRange, type UsagePresetRange } from './usageStatsModel';
import { useUsageStatsStore } from './usageStatsStore';

const labels = {
  '1d': 'usageStats.range.1d',
  '7d': 'usageStats.range.7d',
  '30d': 'usageStats.range.30d',
  '90d': 'usageStats.range.90d',
  all: 'usageStats.range.all',
} satisfies Record<UsagePresetRange, I18nKey>;

export function UsageDateRange({ format }: { format: Intl.DateTimeFormat }) {
  const { t } = useI18n();
  const range = useUsageStatsStore((state) => state.range);
  const lastCustom = useUsageStatsStore((state) => state.lastCustom);
  const setRange = useUsageStatsStore((state) => state.setRange);
  const [draft, setDraft] = React.useState<CustomRange | null>(null);
  const today = dateKey(new Date());
  const custom = t('settings.mcp.page.advanced.custom');
  const dateLabel = t('sessions.scheduledTasks.editor.date.label');
  const selected = isPreset(range) ? range : 'custom';
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <SettingsChipGroup<UsagePresetRange | 'custom'>
        aria-label={t('usageStats.range.label')}
        value={selected}
        options={[
          ...USAGE_RANGES.map((value) => ({ value, label: t(labels[value]) })),
          {
            value: 'custom',
            label: isPreset(range) ? custom : format.formatRange(new Date(range.start), new Date(range.end)),
          },
        ]}
        onChange={(value) => {
          if (value === 'custom') {
            setDraft(draft ? null : lastCustom ?? { start: today, end: today });
          } else {
            setDraft(null);
            setRange(value);
          }
        }}
      />
      {draft ? (
        <form
          aria-label={custom}
          className="flex flex-wrap items-center gap-2"
          onKeyDown={(event) => { if (event.key === 'Escape') setDraft(null); }}
          onSubmit={(event) => {
            event.preventDefault();
            if (!validCustomRange(draft, new Date())) return;
            setRange(draft);
            setDraft(null);
          }}
        >
          <Input
            type="date" inputSize="compact" required min="1970-01-01" max={draft.end || today}
            aria-label={dateLabel + ' 1'} className="w-auto max-w-full"
            value={draft.start} onChange={(event) => setDraft({ ...draft, start: event.currentTarget.value })}
          />
          <span aria-hidden="true" className="text-muted-foreground">→</span>
          <Input
            type="date" inputSize="compact" required min={draft.start || '1970-01-01'} max={today}
            aria-label={dateLabel + ' 2'} className="w-auto max-w-full"
            value={draft.end} onChange={(event) => setDraft({ ...draft, end: event.currentTarget.value })}
          />
          <Button type="submit" size="sm" disabled={!validCustomRange(draft, new Date())}>
            {t('settings.omp.modelRoles.presets.applyButton')}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>{t('gitView.common.cancel')}</Button>
        </form>
      ) : null}
    </div>
  );
}
