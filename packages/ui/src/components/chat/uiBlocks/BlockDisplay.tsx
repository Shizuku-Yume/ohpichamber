import React from 'react';
import { z } from 'zod';
import { Icon } from '@/components/icon/Icon';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { seriesColor } from '../lib/visualKit';
import { MarkdownContent } from '../MarkdownRenderer';
import { MarkdownPresentationContext } from '../markdown/MarkdownPresentationContext';
import { blockProps, type tones } from './catalog';
import { formatNumber, InCardContext, useBlockProps, type NodeProps } from './blockPresentation';

type Tone = (typeof tones)[number];

const toneText = {
 neutral: 'text-muted-foreground',
 info: 'text-[var(--status-info)]',
 success: 'text-[var(--status-success)]',
 warning: 'text-[var(--status-warning)]',
 error: 'text-[var(--status-error)]',
} satisfies Record<Tone, string>;
const toneFill = {
 neutral: 'oc-tile',
 info: 'bg-[var(--status-info-background)]',
 success: 'bg-[var(--status-success-background)]',
 warning: 'bg-[var(--status-warning-background)]',
 error: 'bg-[var(--status-error-background)]',
} satisfies Record<Tone, string>;

const number = z.number();
const display = (value: string | number) => {
 const parsed = number.safeParse(value);
 return parsed.success ? formatNumber(parsed.data) : String(value);
};

export function Markdown({ source, className }: { source?: string; className?: string }) {
 const presentation = React.useContext(MarkdownPresentationContext);
 if (!source) return null;
 if (presentation?.purpose) return <MarkdownContent content={source} mode="static" settled directory={presentation.directory}
  className={className} purpose={presentation.purpose} theme={presentation.theme} enableFileReferences={false}
  preparedHighlights={presentation.preparedHighlights} onExportCode={presentation.onExportCode} />;
 return <ScopedMarkdown source={source} className={className} />;
}

function ScopedMarkdown({ source, className }: { source: string; className?: string }) {
 const directory = useEffectiveDirectory() ?? '';
 return <MarkdownContent content={source} mode="static" settled directory={directory} className={className} />;
}

export function Text({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Text, props);
 return value && <Markdown source={value.markdown} />;
}

export function Badge({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Badge, props);
 if (!value) return null;
 return (
  <span className="oc-badge w-fit" data-tone={value.tone && value.tone !== 'neutral' ? value.tone : undefined}>
   {value.label}
  </span>
 );
}

export function Callout({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Callout, props);
 if (!value) return null;
 const tone = value.tone ?? 'neutral';
 const icon = tone === 'error' || tone === 'warning' ? 'error-warning' : tone === 'success' ? 'checkbox-circle' : 'information';
 const banner = tone === 'error' || tone === 'warning';
 return (
  <div className={cn('flex gap-2', banner ? cn('rounded-xl px-3 py-2', toneFill[tone]) : 'px-1')}>
   <Icon name={icon} className={cn('mt-[3px] size-4 shrink-0', toneText[tone])} />
   <div className="min-w-0 flex-1">
    {value.title && <div className={cn('font-medium', banner && toneText[tone])}>{value.title}</div>}
    <Markdown source={value.markdown} />
   </div>
  </div>
 );
}

export function KeyValue({ props }: NodeProps) {
 const value = useBlockProps(blockProps.KeyValue, props);
 if (!value) return null;
 return (
  <dl className="m-0 grid max-w-lg grid-cols-[fit-content(55%)_minmax(0,1fr)] gap-y-0.5">
   {value.items.map((item, index) => (
    <React.Fragment key={index}>
     <dt className="flex min-w-0 items-baseline gap-3 text-muted-foreground">
      <span className="min-w-0 [overflow-wrap:anywhere]">{item.label}</span>
      <span aria-hidden className="min-w-4 flex-1 border-b border-dotted border-border" />
     </dt>
     <dd className="m-0 flex min-w-0 items-baseline">
      <span aria-hidden className="min-w-0 flex-1 border-b border-dotted border-border" />
      <span className="ps-3 text-end tabular-nums [overflow-wrap:anywhere]">{display(item.value)}</span>
     </dd>
    </React.Fragment>
   ))}
  </dl>
 );
}

const tableCell = (cell: string | number | undefined) => (cell === undefined ? '' : number.safeParse(cell).success
 ? display(cell)
 : String(cell).replace(/(\\*)\|/g, (match, slashes: string) => (slashes.length % 2 ? match : `${slashes}\\|`)).replace(/\r?\n/g, ' '));

export function Table({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Table, props);
 if (!value || value.columns.length === 0) return null;
 const numeric = value.columns.map((_, index) => value.rows.length > 0 && value.rows.every((row) => number.safeParse(row[index]).success));
 const lines = [
  `| ${value.columns.map((column) => tableCell(column)).join(' | ')} |`,
  `| ${numeric.map((isNumeric) => (isNumeric ? '---:' : '---')).join(' | ')} |`,
  ...value.rows.map((row) => `| ${value.columns.map((_, index) => tableCell(row[index])).join(' | ')} |`),
 ];
 return <TableMarkdown source={lines.join('\n')} />;
}

const TABLE_IN_CARD = [
 '[&_[data-streamdown=table-wrapper]]:w-full! [&_[data-streamdown=table]]:w-full!',
 '[&_[data-streamdown=table-wrapper]>div]:border-0! [&_[data-streamdown=table-wrapper]>div]:bg-transparent!',
 '[&_[data-streamdown=table-cell]]:border-e-0! [&_[data-streamdown=table-header-cell]]:border-e-0!',
 '[&_tr>*:first-child]:ps-0! [&_tr>*:last-child]:pe-0!',
].join(' ');

function TableMarkdown({ source }: { source: string }) {
 const inCard = React.useContext(InCardContext);
 return <Markdown source={source} className={inCard ? TABLE_IN_CARD : undefined} />;
}

const deltaDirection = (delta: string) => (/^\+/.test(delta) ? 'up' : /^[-\u2212]/.test(delta) ? 'down' : null);

export function Stat({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Stat, props);
 if (!value) return null;
 const direction = value.delta ? deltaDirection(value.delta) : null;
 return (
  <div className="oc-box flex w-fit min-w-[10rem] flex-col gap-1">
   <span className="typography-meta text-muted-foreground">{value.label}</span>
   <span className="text-[1.625rem] font-semibold leading-tight tracking-[-0.01em] tabular-nums">{display(value.value)}</span>
   {value.delta && (
    <span className="oc-badge w-fit gap-0.5 tabular-nums" data-tone={value.tone && value.tone !== 'neutral' ? value.tone : undefined}>
     {direction && <Icon name={direction === 'up' ? 'arrow-up' : 'arrow-down'} className="size-3" />}
     {direction ? value.delta.slice(1) : value.delta}
    </span>
   )}
  </div>
 );
}

export function Progress({ props }: NodeProps) {
 const { t } = useI18n();
 const value = useBlockProps(blockProps.Progress, props);
 if (!value) return null;
 const max = value.max ?? 100;
 const share = Math.max(0, Math.min(1, value.value / max));
 const done = share >= 1;
 const percent = done ? 100 : Math.max(0, Math.min(99, Math.floor((value.value * 100) / max)));
 return (
  <div className="flex flex-col gap-1.5">
   <div className="flex items-baseline justify-between gap-3">
    <span className="min-w-0 truncate">{value.label}</span>
    <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
     {max !== 100 && (
      <span className="typography-meta text-muted-foreground">
       {t('chat.uiBlock.progress.ofTotal', { value: formatNumber(value.value), max: formatNumber(max) })}
      </span>
     )}
     <span className={cn('flex items-center gap-0.5 font-semibold', done && 'text-[var(--status-success)]')}>
      {done && <Icon name="check" className="size-3.5" />}
      {percent}%
     </span>
    </span>
   </div>
   <div className="oc-track h-2 overflow-hidden rounded-full" role="progressbar" aria-valuenow={value.value} aria-valuemax={max} aria-label={value.label}>
    <div
     className="oc-bar-grow h-full rounded-full"
     style={{ width: `${share * 100}%`, background: done ? 'var(--status-success)' : seriesColor(0) }}
    />
   </div>
  </div>
 );
}

type StepStatus = z.infer<typeof blockProps.Steps>['items'][number]['status'];

function StepMark({ status, index }: { status: StepStatus; index: number }) {
 const base = 'flex size-[1.125rem] shrink-0 items-center justify-center rounded-full';
 if (status === 'done') {
  return <span className={cn(base, 'bg-[var(--status-success)] text-background')}><Icon name="check" className="size-3" /></span>;
 }
 if (status === 'blocked') {
  return <span className={cn(base, 'bg-[var(--status-error)] text-[0.6875rem] font-bold text-background')}>!</span>;
 }
 if (status === 'current') {
  return (
   <span className={cn(base, 'bg-[var(--primary)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--primary)_22%,transparent)]')}>
    <span className="size-1.5 rounded-full bg-background" />
   </span>
  );
 }
 return (
  <span className={cn(base, 'typography-micro tabular-nums shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--foreground)_22%,transparent)]', status === 'todo' ? 'text-muted-foreground' : 'text-foreground')}>
   {index + 1}
  </span>
 );
}

const stepTitleTone = {
 done: '',
 current: 'text-[var(--primary-text)]',
 blocked: 'text-[var(--status-error-text)]',
 todo: 'text-muted-foreground',
} satisfies Record<NonNullable<StepStatus>, string>;

const stepLine = (status: StepStatus) => (status === 'done' ? 'bg-[var(--status-success)]' : 'bg-[color-mix(in_srgb,var(--foreground)_12%,transparent)]');

const STEP_MIN_WIDTH_REM = 7;

function useStepsFitRow(count: number) {
 const ref = React.useRef<HTMLDivElement>(null);
 const [fits, setFits] = React.useState(true);
 React.useLayoutEffect(() => {
  const element = ref.current;
  const view = element?.ownerDocument.defaultView;
  if (!element || !view || count === 0) return;
  const check = () => {
   const rem = parseFloat(view.getComputedStyle(element.ownerDocument.documentElement).fontSize) || 16;
   setFits(element.clientWidth >= count * STEP_MIN_WIDTH_REM * rem);
  };
  check();
  const observer = new ResizeObserver(check);
  observer.observe(element);
  return () => observer.disconnect();
 }, [count]);
 return [ref, fits] as const;
}

export function Steps({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Steps, props);
 const [ref, fits] = useStepsFitRow(value?.direction === 'row' ? value.items.length : 0);
 if (!value) return null;
 return <div ref={ref} className="ps-[3px] pt-[3px]">{value.direction === 'row' && fits ? <StepsRow items={value.items} /> : <StepsColumn items={value.items} />}</div>;
}

type StepItems = z.infer<typeof blockProps.Steps>['items'];

function StepText({ item }: { item: StepItems[number] }) {
 return (
  <>
   <div className={cn('font-medium', item.status ? stepTitleTone[item.status] : '')}>{item.title}</div>
   <Markdown source={item.markdown} className="typography-meta text-muted-foreground" />
  </>
 );
}

function StepsRow({ items }: { items: StepItems }) {
 // Marks on one line joined left to right, each title under its mark.
 return (
  <div className="grid" role="list" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
   {items.map((item, index) => (
    <div key={index} className="flex min-w-0 flex-col gap-1.5" role="listitem">
     <div className="flex items-center">
      <StepMark status={item.status} index={index} />
      {index < items.length - 1 && <span className={cn('mx-1.5 h-0.5 flex-1 rounded-full', stepLine(item.status))} />}
     </div>
     <div className="min-w-0 pe-3"><StepText item={item} /></div>
    </div>
   ))}
  </div>
 );
}

function StepsColumn({ items }: { items: StepItems }) {
 // Plain divs: list styles from the surrounding Markdown would take over an ol.
 return (
  <div className="flex flex-col" role="list">
   {items.map((item, index) => (
    <div key={index} className="flex gap-2.5" role="listitem">
     <div className="flex flex-col items-center pt-[3px]">
      <StepMark status={item.status} index={index} />
      {index < items.length - 1 && <span className={cn('my-1 min-h-3 w-0.5 flex-1 rounded-full', stepLine(item.status))} />}
     </div>
     <div className={cn('min-w-0 flex-1', index < items.length - 1 && 'pb-3')}><StepText item={item} /></div>
    </div>
   ))}
  </div>
 );
}
