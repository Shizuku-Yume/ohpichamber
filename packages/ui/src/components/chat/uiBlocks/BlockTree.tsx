import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button as UiButton } from '@/components/ui/button';
import { SortableTabsStrip } from '@/components/ui/sortable-tabs-strip';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { dispatchTabStep } from '../lib/scroll/timelineScrollIntent';
import { BarChart, LineChart } from './BlockCharts';
import { Badge, Callout, KeyValue, Markdown, Progress, Stat, Steps, Table, Text } from './BlockDisplay';
import { Button, Choice, DateInput, Input, ShortTextarea, Slider } from './BlockForm';
import { CardTitleContext, InCardContext, SlotContext, WaitingFormContext, useBlockProps, type NodeProps } from './blockPresentation';
import { blockName, blockNode, blockPath, blockProps, cardDecision, noteSlot, type BlockName, type BlockPath, type BlockValue } from './catalog';
import { FormContext } from './useBlockForm';

const isButtonNode = (value: BlockValue) => blockNode.safeParse(value).data?.typeName === 'Button';

const PathContext = React.createContext<BlockPath>('');
const RowTrailingContext = React.createContext<React.ReactNode>(null);

function Children({ nodes, skip = 0 }: { nodes: BlockValue[]; skip?: number }) {
 const path = React.useContext(PathContext);
 const slot = React.useContext(SlotContext);
 const groups: Array<Array<{ node: BlockValue; index: number }>> = [];
 nodes.forEach((node, index) => {
  if (index < skip) return;
  const last = groups.at(-1);
  if (last && isButtonNode(node) && isButtonNode(last[0].node)) last.push({ node, index });
  else groups.push([{ node, index }]);
 });
 const child = ({ node, index }: { node: BlockValue; index: number }) => (
  <PathContext.Provider key={index} value={blockPath(path, index)}><BlockNode value={node} /></PathContext.Provider>
 );
 return (
  <>
   {groups.map((group) => {
    const here = slot && slot.parent === path && slot.index === group[0].index ? slot : null;
    const trailing = here?.trailing;
    const drawn = group.length > 1 || (trailing && isButtonNode(group[0].node))
     ? <div className="flex flex-wrap items-center gap-2">{group.map(child)}{trailing}</div>
     : trailing ? <RowTrailingContext.Provider value={trailing}>{child(group[0])}</RowTrailingContext.Provider> : child(group[0]);
    return (
     <React.Fragment key={group[0].index}>
      {here?.element}
      {drawn}
     </React.Fragment>
    );
   })}
  </>
 );
}

function Stack({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Stack, props);
 return value && <div className="flex flex-col gap-3"><Children nodes={value.children} /></div>;
}

function Row({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Row, props);
 const trailing = React.useContext(RowTrailingContext);
 if (!value) return null;
 const stats = value.children.length > 0 && value.children.every((child) => blockNode.safeParse(child).data?.typeName === 'Stat');
 return (
  <div
   className={stats
    ? 'grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3 [&>div]:w-full'
    : 'flex flex-wrap items-stretch gap-3 [&>div]:min-w-[12rem] [&>div]:flex-1 [&>button]:self-center [&>span]:self-center'}
  >
   <RowTrailingContext.Provider value={null}><Children nodes={value.children} /></RowTrailingContext.Provider>
   {trailing}
  </div>
 );
}

const isBadgeNode = (value: BlockValue) => blockNode.safeParse(value).data?.typeName === 'Badge';

function CardTitle({ title, className }: { title: string; className?: string }) {
 return <Markdown source={title} className={cn('font-medium', className)} />;
}

function Card({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Card, props);
 const form = React.useContext(FormContext);
 const path = React.useContext(PathContext);
 if (!value) return null;
 const card: BlockValue = { type: 'element', typeName: 'Card', props: { title: value.title, children: value.children } };
 const decision = form.folds ? cardDecision(card, form.titles) : null;
 if (decision !== null && form.chosen.has(decision)) return <AnsweredCard title={value.title} decision={decision} />;
 // Badges the card opens with sit on its title line.
 const badges = value.title ? value.children.findIndex((child) => !isBadgeNode(child)) : 0;
 const headerBadges = badges === -1 ? value.children.length : badges;
 const body = <Children nodes={value.children} skip={headerBadges} />;
 return (
  <div className="oc-box flex flex-col gap-2">
   {value.title && (
    <div className="flex items-start gap-2">
     <CardTitle title={value.title} className="min-w-0 flex-1" />
     {headerBadges > 0 && (
      <span className="flex shrink-0 flex-wrap justify-end gap-1">
       {value.children.slice(0, headerBadges).map((child, index) => (
        <PathContext.Provider key={index} value={blockPath(path, index)}><BlockNode value={child} /></PathContext.Provider>
       ))}
      </span>
     )}
    </div>
   )}
   <InCardContext.Provider value>
    <CardTitleContext.Provider value={value.title}>
     {decision === null ? body : <CardNoteSlot decision={decision} card={card}>{body}</CardNoteSlot>}
    </CardTitleContext.Provider>
   </InCardContext.Provider>
  </div>
 );
}

function CardNoteSlot({ decision, card, children }: { decision: string; card: BlockValue; children: React.ReactNode }) {
 const { t } = useI18n();
 const form = React.useContext(FormContext);
 const path = React.useContext(PathContext);
 const note = form.notes.get(decision) ?? '';
 const [open, setOpen] = React.useState(note !== '');
 const [opened, setOpened] = React.useState(false);
 const place = noteSlot(card);
 if (!place || (form.disabled && !note)) return <>{children}</>;
 const element = open ? (
  <ShortTextarea
   value={note}
   placeholder={t('chat.uiBlock.note.placeholder')}
   aria-label={t('chat.uiBlock.note.label')}
   disabled={form.disabled}
   onChange={(event) => form.setNote(decision, event.target.value)}
   rows={1}
   autoFocus={opened}
  />
 ) : null;
 const trailing = form.disabled ? null : !open ? (
  <UiButton
   type="button"
   variant="ghost"
   size="icon"
   className="text-muted-foreground hover:bg-transparent hover:text-foreground"
   aria-label={t('chat.uiBlock.note.add')}
   title={t('chat.uiBlock.note.add')}
   onClick={() => {
    setOpen(true);
    setOpened(true);
   }}
  >
   <Icon name="sticky-note" className="size-4" />
  </UiButton>
 ) : (
  <UiButton
   type="button"
   variant="ghost"
   className="text-muted-foreground hover:bg-transparent hover:text-foreground"
   disabled={!note.trim()}
   onClick={() => form.answerWithNote(decision)}
  >
   {t('chat.uiBlock.note.answerOnly')}
  </UiButton>
 );
 const slot = { parent: place.parent ? `${path}/${place.parent}` : path, index: place.index, element, trailing };
 return <SlotContext.Provider value={slot}>{children}</SlotContext.Provider>;
}

function AnsweredCard({ title, decision }: { title: string; decision: string }) {
 const { t } = useI18n();
 const form = React.useContext(FormContext);
 const button = form.chosen.get(decision) ?? null;
 const note = form.notes.get(decision)?.trim() ?? '';
 return (
  <div className="oc-box flex flex-col gap-0.5 py-2">
   <div className="flex items-center gap-2">
    <Icon name="checkbox-circle" className="size-4 shrink-0 text-[var(--status-success)]" />
    <CardTitle title={title} className="min-w-0 flex-1 truncate" />
    <span className="max-w-[50%] shrink-0 truncate typography-ui-label font-medium text-[var(--primary-text)]">
     {button ?? t('chat.uiBlock.note.label')}
    </span>
    {!form.disabled && (
     <UiButton
      type="button"
      variant="ghost"
      size="xs"
      className="shrink-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
      onClick={() => form.reopen(decision)}
     >
      {t('chat.uiBlock.change')}
     </UiButton>
    )}
   </div>
   {note && <div className="line-clamp-2 ps-6 typography-meta text-muted-foreground">{note}</div>}
  </div>
 );
}

function Tabs({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Tabs, props);
 const waiting = React.useContext(WaitingFormContext);
 const path = React.useContext(PathContext);
 const slot = React.useContext(SlotContext);
 const { t } = useI18n();
 const [active, setActive] = React.useState('0');
 const panel = React.useRef<HTMLDivElement>(null);
 const block = React.useRef<HTMLDivElement>(null);
 // Next takes focus to the tab it opens: on Next, the next Tab key would
 // leave the box, and the last tab replaces Next with the form's Send. The
 // timeline owns the scroll, so it brings the new tab's start into view.
 const stepped = React.useRef(false);
 React.useEffect(() => {
  if (!stepped.current) return;
  stepped.current = false;
  panel.current?.focus({ preventScroll: true });
  dispatchTabStep(block.current);
 }, [active]);
 if (!value) return null;
 const tabs = value.tabs.flatMap((node) => {
  const tab = blockProps.Tab.safeParse(blockNode.safeParse(node).data?.props);
  return tab.success ? [{ ...tab.data, node }] : [];
 });
 const activeIndex = Number(active) < tabs.length ? Number(active) : 0;
 const current = tabs[activeIndex];
 const next = !waiting || activeIndex >= tabs.length - 1 ? null : (
  <UiButton
   type="button"
   variant="outline"
   className="w-fit"
   onClick={() => {
    stepped.current = true;
    setActive(String(activeIndex + 1));
   }}
  >
   {t('chat.questionCard.next')}
  </UiButton>
 );
 // A tab that ends with buttons of its own takes Next on their line (`noteSlot`
 // finds them); otherwise, buttons in a card or a closed Details included, under its content.
 const run = next && current ? noteSlot(current.node) : null;
 const tabSlot = run?.parent === '' ? { parent: path, index: run.index, element: null, trailing: next } : null;
 const footer = tabSlot ? null : next ?? (waiting?.endPath === path ? waiting.end : null);
 return (
  <div ref={block} className="flex flex-col gap-2">
   <SortableTabsStrip
    items={tabs.map((tab, index) => ({ id: String(index), label: tab.label }))}
    activeId={current ? String(activeIndex) : null}
    onSelect={setActive}
    variant="active-pill"
    layoutMode="scrollable"
    intrinsicWidth
    pillSize="toolbar"
    className="h-7 max-w-full flex-none self-start"
   />
   {/* In a tile, so the tab's content does not run into the reply's text after the block. */}
   {/* It frames what it holds as a card does: a chart or table inside takes no frame of its own. */}
   {/* Drawn with no tab too, so a form's Send placed here is never lost. */}
   {(current || footer) && (
    <div ref={panel} tabIndex={-1} className="oc-box flex flex-col gap-3 outline-none">
     {current && (
      <InCardContext.Provider value>
       <SlotContext.Provider value={tabSlot || slot}><Children nodes={current.children} /></SlotContext.Provider>
      </InCardContext.Provider>
     )}
     {footer}
    </div>
   )}
  </div>
 );
}

function Details({ props }: NodeProps) {
 const value = useBlockProps(blockProps.Details, props);
 const [open, setOpen] = React.useState(false);
 const panelId = React.useId();
 if (!value || value.children.length === 0) return null;
 return (
  <div className="flex flex-col gap-2">
   <button
    type="button"
    aria-expanded={open}
    aria-controls={panelId}
    onClick={() => setOpen((current) => !current)}
    className="flex w-fit items-center gap-1 text-start font-medium text-foreground/80 transition-colors hover:text-foreground"
   >
    <Icon name="arrow-right-s" className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-150', open && 'rotate-90 rtl:-rotate-90')} />
    <Markdown source={value.title} />
   </button>
   {/* Kept mounted while closed, so a field inside keeps what the user typed. */}
   <div id={panelId} hidden={!open} className="flex flex-col gap-3 ps-5">
    <Children nodes={value.children} />
   </div>
  </div>
 );
}

const renderers = {
 Stack, Row, Card, Tabs, Details, Text, Badge, Callout, KeyValue, Table, Stat, Progress, Steps, BarChart, LineChart, Choice, Input,
 DateInput, Slider, Button,
} satisfies Partial<Record<BlockName, React.FC<NodeProps>>>;
const drawn = blockName.extract([
 'Stack', 'Row', 'Card', 'Tabs', 'Details', 'Text', 'Badge', 'Callout', 'KeyValue', 'Table', 'Stat', 'Progress', 'Steps', 'BarChart',
 'LineChart', 'Choice', 'Input', 'DateInput', 'Slider', 'Button',
]);

export function BlockNode({ value }: { value: BlockValue }) {
 const node = blockNode.safeParse(value);
 const name = drawn.safeParse(node.data?.typeName);
 if (!node.success || !name.success) return null;
 const Renderer = renderers[name.data];
 return <Renderer props={node.data.props} />;
}
