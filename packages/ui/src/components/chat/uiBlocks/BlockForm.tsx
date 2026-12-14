import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button as UiButton } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Radio } from '@/components/ui/radio';
import { DatePicker, TimePill } from '@/components/ui/date-time';
import { Input as FieldInput } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useCalendarPreferences } from '@/components/ui/useCalendarPreferences';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { CardTitleContext, SlotContext, WaitingFormContext, formatWithUnit, useBlockProps, type NodeProps } from './blockPresentation';
import { blockNode, blockPath, blockProps, choiceOption, DEFAULT_TIME, decisionOf, sliderStart, type BlockValue } from './catalog';
import { FormContext, type useBlockForm } from './useBlockForm';

export function Choice({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Choice, props);
 const form = React.useContext(FormContext);
 if (!value) return null;
 const current = form.values[value.name];
 const chosen = Array.isArray(current) ? current : current ? [current] : [];
 const toggle = (option: string) => {
  if (form.disabled) return;
  if (!value.multiple) {
   form.setValue(value.name, chosen.includes(option) ? '' : option);
   return;
  }
  form.setValue(value.name, chosen.includes(option) ? chosen.filter((item) => item !== option) : [...chosen, option]);
 };
 return (
  <div className="flex flex-col gap-0.5">
   {value.label && <span className="typography-meta font-medium text-foreground">{value.label}</span>}
   <div className="flex flex-col" role="group" aria-label={value.label || value.name}>
    {value.options.map((entry) => {
     const { label: option, description } = choiceOption.parse(entry);
     const selected = chosen.includes(option);
     // The control is the focusable part; a click anywhere on the option
     // toggles too, and the control stops its own click from bubbling here.
     return (
      <div
       key={option}
       onClick={() => toggle(option)}
       className={cn('px-1.5 py-1', form.disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}
      >
       <div className="flex items-center gap-2">
        {value.multiple
         ? <Checkbox checked={selected} onChange={() => toggle(option)} disabled={form.disabled} ariaLabel={option} />
         : <Radio deselectable checked={selected} onChange={() => toggle(option)} disabled={form.disabled} ariaLabel={option} />}
        <span className={cn('typography-meta min-w-0', selected ? 'font-medium text-foreground' : 'text-foreground/80')}>{option}</span>
       </div>
       {/* Under the label, as the question tool hangs an option's description. */}
       {description && <div className="typography-micro break-words ps-[22px] text-muted-foreground">{description}</div>}
      </div>
     );
    })}
   </div>
  </div>
 );
}

export function ShortTextarea(props: React.ComponentProps<typeof Textarea>) {
 return <Textarea className="min-h-10" maxLength={4000} {...props} />;
}

export function Input({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Input, props);
 const form = React.useContext(FormContext);
 if (!value) return null;
 const current = form.values[value.name];
 const text = Array.isArray(current) ? current.join(', ') : current ?? '';
 const onChange = (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => form.setValue(value.name, event.target.value);
 return (
  <label className="flex flex-col gap-1">
   {value.label && <span className="typography-meta font-medium text-foreground">{value.label}</span>}
   {value.multiline
    ? <ShortTextarea rows={2} value={text} placeholder={value.placeholder} disabled={form.disabled} onChange={onChange} />
    : <FieldInput value={text} placeholder={value.placeholder} disabled={form.disabled} onChange={onChange} />}
  </label>
 );
}

export function DateInput({ props }: NodeProps) {
 const value = useBlockProps(blockProps.DateInput, props);
 const form = React.useContext(FormContext);
 const { t } = useI18n();
 const { use24Hour } = useCalendarPreferences();
 const current = value ? form.values[value.name] : undefined;
 const text = Array.isArray(current) ? '' : current ?? '';
 const date = text.slice(0, 10);
 const [pendingTime, setPendingTime] = React.useState(DEFAULT_TIME);
 if (!value) return null;
 const time = text.slice(11, 16) || pendingTime;
 const set = (nextDate: string, nextTime: string) => {
  if (!form.disabled) form.setValue(value.name, value.time ? `${nextDate}T${nextTime}` : nextDate);
 };
 return (
  <div className="flex flex-col gap-1">
   {value.label && <span className="typography-meta font-medium text-foreground">{value.label}</span>}
   <fieldset disabled={form.disabled} className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0">
    <DatePicker
     value={date}
     onChange={(nextDate) => set(nextDate, time)}
     placeholder={t('sessions.scheduledTasks.editor.date.placeholder')}
     ariaLabel={value.label || value.name}
     disabled={form.disabled}
    />
    {value.time && (
     <TimePill
      value={time}
      use24Hour={use24Hour}
      hourAriaLabel={t('sessions.scheduledTasks.editor.time.hourAria')}
      minuteAriaLabel={t('sessions.scheduledTasks.editor.time.minuteAria')}
      periodAriaLabel={t('sessions.scheduledTasks.editor.time.periodAria')}
      amLabel={t('sessions.scheduledTasks.editor.time.period.am')}
      pmLabel={t('sessions.scheduledTasks.editor.time.period.pm')}
      onChange={(nextTime) => {
       setPendingTime(nextTime);
       if (date) set(date, nextTime);
      }}
     />
    )}
   </fieldset>
  </div>
 );
}

const SLIDER_CLASS = 'h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[var(--interactive-border)] disabled:cursor-not-allowed disabled:opacity-50 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[var(--primary-base)] [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-[var(--primary-base)]';

export function Slider({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Slider, props);
 const form = React.useContext(FormContext);
 if (!value) return null;
 const stored = Number(form.values[value.name]);
 const position = Number.isFinite(stored) ? stored : sliderStart(value);
 return (
  <label className="flex max-w-md flex-col gap-1.5">
   <span className="flex items-baseline justify-between gap-3 typography-meta">
    <span className="font-medium text-foreground">{value.label || value.name}</span>
    <span className="font-semibold tabular-nums text-foreground">{formatWithUnit(position, value.unit)}</span>
   </span>
   <input
    type="range"
    min={value.min}
    max={value.max}
    step={value.step ?? 1}
    value={position}
    disabled={form.disabled}
    onChange={(event) => form.setValue(value.name, event.target.value)}
    className={SLIDER_CLASS}
   />
   <span className="flex justify-between typography-micro tabular-nums text-muted-foreground">
    <span>{formatWithUnit(value.min, value.unit)}</span>
    <span>{formatWithUnit(value.max, value.unit)}</span>
   </span>
  </label>
 );
}

export function Button({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Button, props);
 const form = React.useContext(FormContext);
 const cardTitle = React.useContext(CardTitleContext);
 if (!value) return null;
 const decision = form.folds ? decisionOf(form.titles, cardTitle, value.value) : value.value ?? '';
 const chosen = form.chosen.get(decision) === value.label;
 const recommended = value.variant === 'primary' && !form.chosen.has(decision);
 return (
  <UiButton
   type="button"
   variant={chosen || recommended ? 'default' : 'outline'}
   className="w-fit"
   aria-pressed={chosen}
   disabled={form.disabled}
   onClick={() => form.press(value.label, form.folds ? decision : value.value)}
  >
   {chosen && <Icon name="check" className="size-3.5" />}
   {value.label}
  </UiButton>
 );
}

function NoteToggle({ onOpen }: { onOpen: () => void }) {
 const { t } = useI18n();
 return (
  <UiButton
   type="button"
   variant="ghost"
   size="xs"
   className="w-fit px-0 has-[>svg]:px-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
   onClick={onOpen}
  >
   <Icon name="add" className="size-3.5" />
   {t('chat.uiBlock.note.add')}
  </UiButton>
 );
}

export type BlockActions = (note: string, field: React.RefObject<HTMLTextAreaElement | null>) => React.ReactNode;

export function BlockForm({ root, controller, actions, children }: {
 root: BlockValue;
 controller: ReturnType<typeof useBlockForm>;
 actions?: BlockActions;
 children: React.ReactNode;
}) {
 const { t } = useI18n();
 const { form, page, reply, sent, failed } = controller;
 const { disabled, chosen } = form;
 const note = page?.note;
 const noteRef = React.useRef<HTMLTextAreaElement>(null);
 const noteElement = !note ? null : note.open ? (
  <ShortTextarea
   ref={noteRef}
   value={note.text}
   placeholder={t('chat.uiBlock.note.placeholder')}
   aria-label={t('chat.uiBlock.note.label')}
   disabled={disabled}
   onChange={(event) => note.setText(event.target.value)}
   rows={2}
   autoFocus={!sent}
  />
 ) : <NoteToggle onOpen={note.expand} />;
 const slot = note?.slotPlace ? { ...note.slotPlace, element: noteElement } : null;
 const sendButton = page?.sendButton ?? null;
 const rootChildren = sendButton ? blockProps.Stack.safeParse(blockNode.safeParse(root).data?.props).data?.children ?? [] : [];
 const sendInTabs = sendButton !== null && blockNode.safeParse(rootChildren.at(-1)).data?.typeName === 'Tabs';
 const sendBelow = sendInTabs ? null : sendButton;
 const waitingForm = page?.waiting ? {
  endPath: sendInTabs ? blockPath('', rootChildren.length - 1) : null,
  end: sendInTabs ? <div className="flex flex-col gap-2">{noteElement}<Button props={sendButton} /></div> : null,
 } : null;
 return (
  <FormContext.Provider value={form}>
   <SlotContext.Provider value={slot}>
    <WaitingFormContext.Provider value={waitingForm}>{children}</WaitingFormContext.Provider>
   </SlotContext.Provider>
   {!slot && noteElement && !sendInTabs ? <div className="mt-2">{noteElement}</div> : null}
   {sendBelow || actions ? (
    <div className="mt-2 flex flex-wrap items-center gap-2">
     {sendBelow ? <Button props={sendBelow} /> : null}
     {actions ? <fieldset disabled={disabled} className="contents">{actions(note?.text ?? '', noteRef)}</fieldset> : null}
    </div>
   ) : null}
   {reply?.fieldOnly && !sent ? (
    <div className="mt-2">
     <UiButton type="button" className="w-fit" disabled={disabled || !reply.hasValue} onClick={reply.send}>
      {t('chat.uiBlock.send')}
     </UiButton>
    </div>
   ) : null}
   {reply ? (
    <div className="mt-1 flex min-h-6 items-center gap-2 typography-meta text-muted-foreground" aria-live="polite" data-export-ignore>
     {failed && (!reply.fieldOnly || reply.hasValue) ? <span className="text-[var(--status-error)]">{t('chat.uiBlock.sendFailed')}</span>
      : sent ? <span>{t('chat.uiBlock.sent')}</span>
       : chosen.size > 0 && reply.total > 1
        ? <span>{t('chat.uiBlock.chosenCount', { count: chosen.size, total: reply.total })}</span>
        : null}
     {reply.canSendChosen ? (
      <UiButton type="button" variant="ghost" size="xs" className="text-foreground/80 hover:bg-transparent hover:text-foreground" disabled={disabled} onClick={reply.send}>
       {t('chat.uiBlock.sendChosen')}
      </UiButton>
     ) : null}
    </div>
   ) : null}
  </FormContext.Provider>
 );
}
