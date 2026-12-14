import * as React from 'react';
import { Input } from '@/components/ui/input';
import { CRON_EXAMPLES, getNextRuns, isValidCronExpression } from '@/lib/cron';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { FieldLabel } from './ScheduledTaskFieldLabel';

export function ScheduledTaskCronFields({ expression, timezone, onChange }: {
  expression: string;
  timezone: string;
  onChange: (expression: string) => void;
}) {
  const { t, locale } = useI18n();
  const valid = React.useMemo(() => isValidCronExpression(expression).valid, [expression]);
  const preview = React.useMemo(() => {
    if (!valid) return '';
    const runs = getNextRuns(expression, timezone);
    if (!runs.length) return '';
    const formatter = new Intl.DateTimeFormat(locale, {
      timeZone: timezone,
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    return runs.map(formatter.format).join(', ');
  }, [expression, locale, timezone, valid]);

  return (
    <>
      <div className="flex flex-col gap-1">
        <FieldLabel htmlFor="sched-cron" required>{t('sessions.scheduledTasks.editor.cronExpression.label')}</FieldLabel>
        <Input
          id="sched-cron"
          value={expression}
          onChange={(event) => onChange(event.target.value)}
          placeholder={t('sessions.scheduledTasks.editor.cronExpression.placeholder')}
          className="w-full max-w-xs font-mono"
        />
        {!valid && expression.trim() ? (
          <span className="typography-micro text-destructive">
            {t('sessions.scheduledTasks.editor.validation.cronInvalid')}
          </span>
        ) : null}
      </div>

      {preview ? (
        <div className="flex flex-col gap-1">
          <span className="typography-meta text-muted-foreground">{t('sessions.scheduledTasks.editor.cronExpression.nextRuns')}</span>
          <span className="typography-micro text-foreground">{preview}</span>
        </div>
      ) : null}

      <div className="flex flex-col gap-1">
        <span className="typography-meta text-muted-foreground">{t('sessions.scheduledTasks.editor.cronExpression.examples')}</span>
        <div className="flex flex-wrap gap-1.5">
          {CRON_EXAMPLES.map((example) => {
            // SAFETY: The fixed examples in lib/cron use the editor's cronExpression.examples translation keys.
            const label = t(example.labelKey as I18nKey);
            return (
              <button
                key={example.expression}
                type="button"
                className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 typography-micro text-foreground hover:bg-interactive-hover"
                onClick={() => onChange(example.expression)}
              >
                <span className="font-mono">{example.expression}</span>
                <span className="text-muted-foreground">{label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </>
  );
}
