import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker, TimePill } from '@/components/ui/date-time';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useCalendarPreferences } from '@/components/ui/useCalendarPreferences';
import { useI18n } from '@/lib/i18n';
import { canonicalizeTimezone } from '@/lib/timezones';
import { cn } from '@/lib/utils';
import type { ScheduledTaskDraft } from './scheduledTaskEditorDraft';
import { ScheduledTaskCronFields } from './ScheduledTaskCronFields';
import { FieldLabel } from './ScheduledTaskFieldLabel';

type Schedule = ScheduledTaskDraft['schedule'];
type ScheduleProps = {
  schedule: Schedule;
  onChange: (changes: Partial<Schedule>) => void;
};

const MOBILE_CALENDAR_LAYER = '[#mobile-overlay-root:has(&_[data-popup-open])~[data-base-ui-portal]>[role=presentation]]:z-[61]';

const TIMEZONES = Intl.supportedValuesOf?.('timeZone') ?? [
  'UTC', 'Europe/Kyiv', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo',
];
const TIMEZONE_OPTIONS = [...new Set(TIMEZONES.map(canonicalizeTimezone))];

export function ScheduleTypeField({ schedule, onChange }: ScheduleProps) {
  const { t } = useI18n();
  const labels = {
    daily: t('sessions.scheduledTasks.editor.scheduleType.daily'),
    weekly: t('sessions.scheduledTasks.editor.scheduleType.weekly'),
    once: t('sessions.scheduledTasks.editor.scheduleType.once'),
    cron: t('sessions.scheduledTasks.editor.scheduleType.cron'),
  };

  return (
    <div className="flex flex-col gap-1">
      <FieldLabel>{t('sessions.scheduledTasks.editor.scheduleType.label')}</FieldLabel>
      <Select
        value={schedule.kind}
        onValueChange={(kind: Schedule['kind']) => {
          onChange(kind === 'cron' && !schedule.cronExpression ? { kind, cronExpression: '0 * * * *' } : { kind });
        }}
      >
        <SelectTrigger className="w-fit max-w-full">
          <SelectValue>{labels[schedule.kind]}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {Object.entries(labels).map(([value, label]) => (
            <SelectItem key={value} value={value}>{label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function WeekdayField({ schedule, onChange }: ScheduleProps) {
  const { t } = useI18n();
  const { weekdays } = useCalendarPreferences();

  const toggle = (day: number, checked: boolean) => {
    const next = new Set(schedule.weekdays);
    if (checked) next.add(day);
    else next.delete(day);
    onChange({ weekdays: [...next].sort((a, b) => a - b) });
  };

  return (
    <div className="flex flex-col gap-1 sm:col-span-2">
      <FieldLabel>{t('sessions.scheduledTasks.editor.weekdays.label')}</FieldLabel>
      <div className="flex flex-wrap gap-x-3 gap-y-2">
        {weekdays.map(({ value, label }) => {
          const checked = schedule.weekdays.includes(value);
          return (
            <div
              key={value}
              className={cn(
                'group inline-flex items-center gap-1.5 px-0.5 py-0.5 typography-meta',
                checked ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              <Checkbox checked={checked} onChange={(next) => toggle(value, next)} ariaLabel={label} />
              <button type="button" onClick={() => toggle(value, !checked)} className="group-hover:text-foreground">
                {label}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ScheduleFields({ schedule, onChange }: ScheduleProps) {
  const { t } = useI18n();
  const { use24Hour } = useCalendarPreferences();
  const timezoneField = (
    <div className="flex flex-col gap-1">
      <FieldLabel>{t('sessions.scheduledTasks.editor.timezone.label')}</FieldLabel>
      <Select value={schedule.timezone} onValueChange={(timezone) => onChange({ timezone })}>
        <SelectTrigger className="w-fit max-w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          {TIMEZONE_OPTIONS.map((timezone) => (
            <SelectItem key={timezone} value={timezone}>{timezone}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  if (schedule.kind === 'cron') {
    return (
      <div className="flex flex-col gap-3">
        <ScheduledTaskCronFields
          expression={schedule.cronExpression}
          timezone={schedule.timezone}
          onChange={(cronExpression) => onChange({ cronExpression })}
        />
        {timezoneField}
      </div>
    );
  }

  const timeProps = {
    use24Hour,
    hourAriaLabel: t('sessions.scheduledTasks.editor.time.hourAria'),
    minuteAriaLabel: t('sessions.scheduledTasks.editor.time.minuteAria'),
    periodAriaLabel: t('sessions.scheduledTasks.editor.time.periodAria'),
    amLabel: t('sessions.scheduledTasks.editor.time.period.am'),
    pmLabel: t('sessions.scheduledTasks.editor.time.period.pm'),
  };

  if (schedule.kind === 'once') {
    return (
      <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
        <div className={cn('flex flex-col gap-1', MOBILE_CALENDAR_LAYER)}>
          <FieldLabel>{t('sessions.scheduledTasks.editor.date.label')}</FieldLabel>
          <DatePicker
            value={schedule.onceDate}
            onChange={(onceDate) => onChange({ onceDate })}
            placeholder={t('sessions.scheduledTasks.editor.date.placeholder')}
            ariaLabel={t('sessions.scheduledTasks.editor.date.label')}
            disablePast
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <FieldLabel>{t('sessions.scheduledTasks.editor.time.label')}</FieldLabel>
          <TimePill {...timeProps} value={schedule.onceTime} onChange={(onceTime) => onChange({ onceTime })} />
          <div className="mt-2">{timezoneField}</div>
        </div>
      </div>
    );
  }

  const { times } = schedule;
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
      {schedule.kind === 'weekly' ? <WeekdayField schedule={schedule} onChange={onChange} /> : null}
      <div className="flex flex-col gap-2">
        <FieldLabel>{t('sessions.scheduledTasks.editor.times.label')}</FieldLabel>
        <div className="flex flex-col gap-2">
          {times.map((time, index) => (
            <div key={index} className="flex items-center gap-2">
              <TimePill
                {...timeProps}
                value={time}
                onChange={(next) => onChange({ times: times.map((item, i) => i === index ? next : item) })}
              />
              {times.length > 1 ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={() => onChange({ times: times.filter((_, i) => i !== index) })}
                  aria-label={t('sessions.scheduledTasks.editor.times.removeAria')}
                >
                  <Icon name="close" className="h-4 w-4" />
                </Button>
              ) : null}
            </div>
          ))}
        </div>
        <div>
          <Button type="button" size="sm" variant="outline" onClick={() => onChange({ times: [...times, '12:00'] })}>
            <Icon name="add" className="mr-1 h-4 w-4" /> {t('sessions.scheduledTasks.editor.times.add')}
          </Button>
        </div>
      </div>
      {timezoneField}
    </div>
  );
}
