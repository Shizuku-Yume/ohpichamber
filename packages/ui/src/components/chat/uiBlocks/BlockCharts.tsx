import React from 'react';
import type { z } from 'zod';
import { useI18n } from '@/lib/i18n';
import { afterDelay } from '@/lib/timing/afterDelay';
import { cn } from '@/lib/utils';
import { seriesColor } from '../lib/visualKit';
import { axisTicks } from './axisTicks';
import { blockNode, blockProps, type BlockValue } from './catalog';
import { formatNumber, formatWithUnit, InCardContext, unitLeads, unitSuffix, useBlockProps, type NodeProps } from './blockPresentation';

type Series = z.infer<typeof blockProps.Series>;

const seriesOf = (nodes: BlockValue[]): Series[] => nodes.flatMap((node) => {
 const series = blockProps.Series.safeParse(blockNode.safeParse(node).data?.props);
 return series.success ? [series.data] : [];
});

type SeriesFocus = {
 focused: number | null;
 picked: number | null;
 hover: (index: number | null) => void;
 rest: (index: number | null) => void;
 toggle: (index: number) => void;
};

const LINE_FOCUS_DELAY_MS = 200;
const LINE_UNFOCUS_DELAY_MS = 120;

function useSeriesFocus(count: number): SeriesFocus {
 const [hovered, setHovered] = React.useState<number | null>(null);
 const [picked, setPicked] = React.useState<number | null>(null);
 const cancelDelay = React.useRef<(() => void) | null>(null);
 const cancel = () => {
  cancelDelay.current?.();
  cancelDelay.current = null;
 };
 React.useEffect(() => cancel, []);
 const inRange = (index: number | null) => (index !== null && index < count ? index : null);
 return {
  focused: inRange(hovered) ?? inRange(picked),
  picked: inRange(picked),
  hover: (index) => {
   cancel();
   setHovered(index);
  },
  rest: (index) => {
   cancel();
   if (index === hovered) return;
   cancelDelay.current = afterDelay(index === null ? LINE_UNFOCUS_DELAY_MS : LINE_FOCUS_DELAY_MS, () => setHovered(index));
  },
  toggle: (index) => setPicked((current) => (current === index ? null : index)),
 };
}

function ChartHeader({ series, focus }: { series: Series[]; focus?: SeriesFocus }) {
 if (series.length < 2) return null;
 return (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 typography-meta text-muted-foreground">
   {series.length > 1 && series.map((item, index) => {
    const content = (
     <>
      <span className="size-2 shrink-0 rounded-full" style={{ background: seriesColor(index) }} />
      {item.name}
     </>
    );
    if (!focus) return <span key={index} className="inline-flex items-center gap-1.5">{content}</span>;
    const dimmed = focus.focused !== null && focus.focused !== index;
    return (
     <button
      key={index}
      type="button"
      aria-pressed={focus.picked === index}
      className={cn(
       'inline-flex items-center gap-1.5 transition-[opacity,color] duration-150 hover:text-foreground',
       focus.focused === index && 'text-foreground',
       dimmed && 'opacity-40',
      )}
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') focus.hover(index); }}
      onPointerLeave={(event) => { if (event.pointerType === 'mouse') focus.hover(null); }}
      onClick={() => focus.toggle(index)}
     >
      {content}
     </button>
    );
   })}
  </div>
 );
}

function ChartFrame({ className, ...props }: React.ComponentProps<'div'>) {
 const inCard = React.useContext(InCardContext);
 return <div {...props} className={cn(className, !inCard && 'oc-box')} />;
}

function HeadlineUnit({ unit, leading = false }: { unit?: string; leading?: boolean }) {
 if (!unit || unitLeads(unit) !== leading) return null;
 if (leading) return unit;
 return <span className="typography-meta font-normal text-muted-foreground">{unitSuffix(unit)}</span>;
}

const formatShare = (share: number) => (share > 0 && share < 0.005 ? '<1%' : `${Math.round(share * 100)}%`);

const pointsOf = (series: Series[]) => series.flatMap((item) => item.values.filter((point) => point !== null));

function BarSummary({ points, unit, total }: { points: number[]; unit?: string; total: number | null }) {
 const { t } = useI18n();
 const average = points.reduce((sum, point) => sum + point, 0) / points.length;
 const figure = (label: string, value: number) => (
  <span className="flex flex-col">
   <span className="typography-meta text-muted-foreground">{label}</span>
   <span className="text-xl font-semibold tabular-nums"><HeadlineUnit unit={unit} leading />{formatNumber(value)}<HeadlineUnit unit={unit} /></span>
  </span>
 );
 // Sum and shares only for parts of a whole, which the agent says: a chart of
 // percentages or averages would show false ones.
 if (total !== null) {
  return (
   <div className="flex items-start gap-5">
    {figure(t('chat.uiBlock.chart.total'), total)}
    {figure(t('chat.uiBlock.chart.largest'), Math.max(...points))}
   </div>
  );
 }
 return (
  <div className="flex items-start gap-5">
   {figure(t('chat.uiBlock.chart.largest'), Math.max(...points))}
   {/* Four significant digits: 69.25 and 0.015 stay as they are, a long fraction does not run on. */}
   {figure(t('chat.uiBlock.chart.average'), Math.abs(average) >= 1000 ? Math.round(average) : Number(average.toPrecision(4)))}
  </div>
 );
}

export function BarChart({ props }: NodeProps) {
 const value = useBlockProps(blockProps.BarChart, props);
 if (!value) return null;
 const series = seriesOf(value.series);
 const points = pointsOf(series);
 if (points.length === 0) return null;
 // The scale runs to the round value above the largest bar, the last tick an axis would have.
 const ticks = axisTicks(0, Math.max(0, ...points));
 const scale = ticks[ticks.length - 1] || 1;
 const single = series.length === 1;
 const largest = Math.max(...points);
 const smallest = Math.min(...points);
 const width = (point: number) => `${Math.max(0, Math.min(1, point / scale)) * 100}%`;
 // From a third of the colour at the smallest value to all of it at the largest.
 const strength = (point: number) => (largest === smallest ? 100 : Math.round(30 + (70 * (point - smallest)) / (largest - smallest)));
 // Parts of a whole: each bar is its share of the total, so the track stands
 // for the whole. Negative parts or several series make no whole.
 const sum = points.reduce((total, point) => total + point, 0);
 const total = value.whole && single && smallest >= 0 && sum > 0 ? sum : null;
 const barWidth = (point: number) => (total === null ? width(point) : `${(point / total) * 100}%`);
 return (
  <ChartFrame className="flex flex-col gap-3">
   {single ? <BarSummary points={points} unit={value.unit} total={total} /> : <ChartHeader series={series} />}
   <div className="flex flex-col gap-3">
    {value.labels.map((label, labelIndex) => {
     const values = series.map((item) => item.values[labelIndex] ?? null);
     const top = single && values[0] === largest;
     return (
      <div key={labelIndex} className="group/bar flex flex-col gap-1.5">
       <div className="flex items-baseline justify-between gap-3 typography-meta">
        <span
         className={cn('min-w-0 truncate transition-colors duration-150', top ? 'font-semibold text-foreground' : 'text-muted-foreground group-hover/bar:text-foreground')}
         title={label}
        >
         {label}
        </span>
        <span className="flex shrink-0 items-baseline gap-2.5 tabular-nums">
         {values.map((point, seriesIndex) => (
          <span key={seriesIndex} className={cn(top && 'font-semibold')} style={single ? undefined : { color: seriesColor(seriesIndex) }}>
           {point === null ? '–' : formatWithUnit(point, value.unit)}
          </span>
         ))}
         {total !== null && values[0] !== null && (
          <span className="min-w-[2.5em] text-end font-normal text-muted-foreground">{formatShare(values[0] / total)}</span>
         )}
        </span>
       </div>
       {values.map((point, seriesIndex) => (
        <div key={seriesIndex} className="oc-track h-1.5 rounded-full">
         {point !== null && (
          <div
           className="oc-bar-grow h-full rounded-full transition-[filter] duration-150 group-hover/bar:brightness-125"
           style={{
            width: barWidth(point),
            animationDelay: `${Math.min(labelIndex, 12) * 45}ms`,
            background: single
             ? `color-mix(in srgb, ${seriesColor(0)} ${strength(point)}%, transparent)`
             : seriesColor(seriesIndex),
           }}
          />
         )}
        </div>
       ))}
      </div>
     );
    })}
   </div>
  </ChartFrame>
 );
}

const segmentsOf = (values: Array<number | null>): Array<Array<{ index: number; point: number }>> => {
 const segments: Array<Array<{ index: number; point: number }>> = [];
 let current: Array<{ index: number; point: number }> = [];
 values.forEach((point, index) => {
  if (point === null) {
   if (current.length) segments.push(current);
   current = [];
  } else {
   current.push({ index, point });
  }
 });
 if (current.length) segments.push(current);
 return segments;
};

const MAX_DOTTED_POINTS = 12;

const lastPoint = (values: Array<number | null>) => {
 for (let index = values.length - 1; index >= 0; index--) {
  const point = values[index];
  if (point !== null && point !== undefined) return { index, point };
 }
 return null;
};

function TrendHeader({ series, labels, unit }: { series: Series; labels: string[]; unit?: string }) {
 const { t } = useI18n();
 const values = series.values.slice(0, labels.length);
 const first = values.findIndex((point) => point !== null);
 const last = lastPoint(values);
 if (first < 0 || !last) return null;
 const start = values[first] ?? 0;
 const change = start === 0 || last.index === first ? null : ((last.point - start) / Math.abs(start)) * 100;
 return (
  <div className="flex items-baseline">
   <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
    <span className="text-2xl font-semibold tabular-nums"><HeadlineUnit unit={unit} leading />{formatNumber(last.point)}<HeadlineUnit unit={unit} /></span>
    {change !== null && (
     <span className="typography-meta text-muted-foreground tabular-nums">
      {t('chat.uiBlock.chart.changeSince', { change: `${change > 0 ? '+' : ''}${formatNumber(Math.round(change))}%`, label: labels[first] })}
     </span>
    )}
   </span>
  </div>
 );
}

export function LineChart({ props }: NodeProps) {
 const value = useBlockProps(blockProps.LineChart, props);
 const [pointed, setHovered] = React.useState<number | null>(null);
 const focus = useSeriesFocus(value ? seriesOf(value.series).length : 0);
 const gradientId = `oc-area-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
 if (!value) return null;
 const { labels } = value;
 // A tap stays until the next one, so a block that now draws fewer labels
 // (a streamed edit, another tab's chart) must not point past its end.
 const hovered = pointed !== null && pointed < labels.length ? pointed : null;
 const series = seriesOf(value.series);
 // One series draws as an area: a trend, read on an axis that spans its own
 // values. Several stay lines on an axis from zero, so they compare.
 const area = series.length === 1;
 const points = pointsOf(series);
 if (points.length === 0) return null;
 const ticks = area ? axisTicks(Math.min(...points), Math.max(...points)) : axisTicks(Math.min(...points, 0), Math.max(...points, 0));
 const end = area ? lastPoint(series[0].values.slice(0, labels.length)) : null;
 const low = ticks[0];
 const span = ticks[ticks.length - 1] - low || 1;
 const width = 600;
 const height = 140;
 // Shares of the plot box: the SVG stretches to it, the HTML overlays use them as percentages.
 const xShare = (index: number) => (labels.length < 2 ? 0.5 : index / (labels.length - 1));
 const yShare = (point: number) => 1 - (point - low) / span;
 // Up to six labels under the plot, spread evenly and always with both ends.
 const step = Math.max(1, Math.ceil((labels.length - 1) / 5));
 const axisLabels = labels.map((label, index) => ({ label, index }))
  .filter(({ index }) => index % step === 0 || index === labels.length - 1);
 const dotted = labels.length <= MAX_DOTTED_POINTS;
 const pointAt = (event: React.PointerEvent<HTMLDivElement>) => {
  const box = event.currentTarget.getBoundingClientRect();
  if (box.width <= 0 || labels.length === 0) return;
  const share = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
  setHovered(labels.length < 2 ? 0 : Math.round(share * (labels.length - 1)));
 };
 const hoveredShare = hovered === null ? 0 : xShare(hovered);
 const dimmedSeries = (index: number) => !area && focus.focused !== null && focus.focused !== index;
 // Several lines have no headline figure, so the top tick carries the unit.
 const tickLabel = (tick: number) => (!area && tick === ticks[ticks.length - 1] ? formatWithUnit(tick, value.unit) : formatNumber(tick));
 // Time runs left to right in every UI language, so the plot and its labels stay LTR.
 return (
  <ChartFrame className="flex flex-col gap-2" dir="ltr">
   {area ? <TrendHeader series={series[0]} labels={labels} unit={value.unit} /> : <ChartHeader series={series} focus={focus} />}
   {/* The top tick's label rises half its height above the plot; the padding keeps it off the header. */}
   <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1.5 pt-2">
    <div className="relative h-[140px] typography-meta text-muted-foreground tabular-nums">
     {ticks.map((tick) => (
      <span key={tick} className="block whitespace-nowrap text-end leading-none opacity-0" aria-hidden="true">{tickLabel(tick)}</span>
     ))}
     {ticks.map((tick) => (
      <span key={tick} className="absolute end-0 -translate-y-1/2 whitespace-nowrap leading-none" style={{ top: `${yShare(tick) * 100}%` }}>
       {tickLabel(tick)}
      </span>
     ))}
    </div>
    <div
     className="relative h-[140px] touch-pan-y"
     onPointerMove={pointAt}
     onPointerDown={pointAt}
     onPointerLeave={(event) => { if (event.pointerType === 'mouse') setHovered(null); }}
    >
     <svg viewBox={`0 0 ${width} ${height}`} className="absolute inset-0 h-full w-full overflow-visible" preserveAspectRatio="none" aria-hidden="true">
      {ticks.map((tick) => (
       <line
        key={tick}
        x1={0} x2={width} y1={yShare(tick) * height} y2={yShare(tick) * height}
        stroke="var(--interactive-border)" strokeWidth={1} strokeOpacity={tick === 0 && !area ? 1 : 0.5} vectorEffect="non-scaling-stroke"
       />
      ))}
      {area && (
       <>
        <defs>
         <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={seriesColor(0)} stopOpacity={0.28} />
          <stop offset="100%" stopColor={seriesColor(0)} stopOpacity={0} />
         </linearGradient>
        </defs>
        {segmentsOf(series[0].values.slice(0, labels.length)).map((segment, segmentIndex) => (
         <polygon
          key={segmentIndex}
          fill={`url(#${gradientId})`}
          points={[
           `${xShare(segment[0].index) * width},${height}`,
           ...segment.map(({ index, point }) => `${xShare(index) * width},${yShare(point) * height}`),
           `${xShare(segment[segment.length - 1].index) * width},${height}`,
          ].join(' ')}
         />
        ))}
       </>
      )}
      {hovered !== null && (
       <line x1={hoveredShare * width} x2={hoveredShare * width} y1={0} y2={height} stroke="var(--muted-foreground)" strokeWidth={1} strokeOpacity={0.6} vectorEffect="non-scaling-stroke" />
      )}
      {series.map((item, seriesIndex) => (
       // Brought forward, a series stays; the others step back. The wide
       // clear stroke under each line is what the pointer finds.
       <g
        key={seriesIndex}
        className="transition-opacity duration-150"
        opacity={dimmedSeries(seriesIndex) ? 0.15 : 1}
        onPointerEnter={area ? undefined : (event) => { if (event.pointerType === 'mouse') focus.rest(seriesIndex); }}
        onPointerLeave={area ? undefined : (event) => { if (event.pointerType === 'mouse') focus.rest(null); }}
       >
        {segmentsOf(item.values.slice(0, labels.length)).map((segment, segmentIndex) => {
         const line = segment.map(({ index, point }) => `${xShare(index) * width},${yShare(point) * height}`).join(' ');
         return (
          <React.Fragment key={segmentIndex}>
           {!area && <polyline fill="none" stroke="transparent" strokeWidth={14} vectorEffect="non-scaling-stroke" points={line} />}
           <polyline
            fill="none"
            stroke={seriesColor(seriesIndex)}
            strokeWidth={area ? 2.5 : 2}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            points={line}
           />
          </React.Fragment>
         );
        })}
       </g>
      ))}
     </svg>
     {/* Dots are HTML: in the stretched SVG a circle would turn into an ellipse. A
              point with no neighbour draws no line, so it always gets one. */}
     {series.map((item, seriesIndex) => item.values.slice(0, labels.length).map((point, index) => {
      if (point === null) return null;
      const alone = (item.values[index - 1] ?? null) === null && (item.values[index + 1] ?? null) === null;
      const isEnd = end?.index === index;
      if (!dotted && !alone && !isEnd && hovered !== index) return null;
      // On an area the points are hollow and the end is solid, so the eye lands where the trend ended.
      const hollow = area && !isEnd && hovered !== index;
      return (
       <span
        key={`${seriesIndex}-${index}`}
        className={cn(
         'pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full',
         hovered === index || isEnd ? 'size-2.5 ring-2 ring-[var(--surface-elevated)]' : hollow ? 'size-2' : 'size-1.5',
        )}
        style={{
         opacity: dimmedSeries(seriesIndex) ? 0.15 : 1,
         left: `${xShare(index) * 100}%`,
         top: `${yShare(point) * 100}%`,
         background: hollow ? 'var(--surface-elevated)' : seriesColor(seriesIndex),
         border: hollow ? `1.5px solid ${seriesColor(seriesIndex)}` : undefined,
        }}
       />
      );
     }))}
     {end && hovered === null && (
      <span
       className={cn(
        // Near the top the label goes under its point, inside the plot.
        'pointer-events-none absolute typography-meta font-semibold tabular-nums',
        yShare(end.point) < 0.2 ? 'pt-2' : '-translate-y-full pb-2',
        xShare(end.index) > 0.9 ? '-translate-x-full' : '-translate-x-1/2',
       )}
       style={{ left: `${xShare(end.index) * 100}%`, top: `${yShare(end.point) * 100}%` }}
      >
       {formatWithUnit(end.point, value.unit)}
      </span>
     )}
     {hovered !== null && (
      <div
       className={cn(
        'pointer-events-none absolute top-0 z-10 flex flex-col gap-0.5 rounded-lg border border-[var(--interactive-border)] bg-[var(--surface-elevated)] px-2 py-1.5 typography-meta shadow-md',
        hoveredShare > 0.5 ? '-translate-x-full -ms-2' : 'ms-2',
       )}
       // It opens toward the wider side and never past the plot's edge.
       style={{ left: `${hoveredShare * 100}%`, width: 'max-content', maxWidth: `calc(${Math.max(hoveredShare, 1 - hoveredShare) * 100}% - 0.5rem)` }}
      >
       <span className="font-medium">{labels[hovered]}</span>
       {series.map((item, seriesIndex) => {
        const point = item.values[hovered];
        return (
         <span key={seriesIndex} className={cn('flex items-center gap-1.5', dimmedSeries(seriesIndex) && 'opacity-40')}>
          <span className="size-2 shrink-0 rounded-full" style={{ background: seriesColor(seriesIndex) }} />
          {series.length > 1 && <span className="min-w-0 truncate text-muted-foreground">{item.name}</span>}
          <span className="ms-auto ps-2 tabular-nums">
           {point === null || point === undefined ? '–' : formatWithUnit(point, value.unit)}
          </span>
         </span>
        );
       })}
      </div>
     )}
    </div>
    <span />
    <div className="relative h-4 typography-meta text-muted-foreground">
     {axisLabels.map(({ label, index }) => {
      const edge = index === 0 ? 'translate-x-0' : index === labels.length - 1 ? '-translate-x-full' : '-translate-x-1/2';
      return <span key={index} className={cn('absolute top-0 whitespace-nowrap', edge)} style={{ left: `${xShare(index) * 100}%` }}>{label}</span>;
     })}
    </div>
   </div>
  </ChartFrame>
 );
}
