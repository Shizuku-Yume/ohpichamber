import React from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { getCurrentIntlLocale } from '@/lib/i18n';
import type { ModelMetadata } from '@/types';
import type { ModelPickerListProps } from './modelPicker';

const formatUsdCurrency = (value: number) => new Intl.NumberFormat(getCurrentIntlLocale(), {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 4,
  minimumFractionDigits: 2,
}).format(value);

const formatCost = (value?: number | null) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return formatUsdCurrency(value);
};

const hasTooltipMetadata = (metadata?: ModelMetadata) => {
  if (!metadata) return false;
  return Boolean(
    metadata.tool_call ||
    metadata.reasoning ||
    metadata.cost?.input !== undefined ||
    metadata.cost?.output !== undefined ||
    (metadata.modalities?.input?.length ?? 0) > 0 ||
    (metadata.modalities?.output?.length ?? 0) > 0,
  );
};

const ROW_TOOLTIP_OFFSET = 20;

const pickRowTooltipPlacement = (row: Element | null, hasRail: boolean) => {
  if (!row) return null;
  const rect = row.getBoundingClientRect();
  const railSide = hasRail ? (getComputedStyle(row).direction === 'rtl' ? 'right' : 'left') : null;
  for (const side of ['right', 'left'] as const) {
    const offset = ROW_TOOLTIP_OFFSET + (side === railSide ? 44 : 0);
    const space = side === 'right' ? window.innerWidth - rect.right : rect.left;
    if (space >= 320 + offset) return { side, offset };
  }
  return null;
};

const ModelPickerCardBody: React.FC<{
  metadata?: ModelMetadata;
  providerName: string | null;
  labels: ModelPickerListProps['labels'];
}> = ({ metadata, providerName, labels }) => {
  const inputModalities = metadata?.modalities?.input ?? [];
  const outputModalities = metadata?.modalities?.output ?? [];
  const capabilities = [
    metadata?.tool_call ? labels.capabilityToolCalling : null,
    metadata?.reasoning ? labels.capabilityReasoning : null,
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-2 text-start text-xs">
      {providerName ? (
        <div className="flex items-center justify-between gap-3 text-muted-foreground">
          <span className="typography-meta font-medium">{labels.provider}</span>
          <span className="typography-meta text-foreground">{providerName}</span>
        </div>
      ) : null}
      {capabilities.length > 0 ? (
        <div className="flex items-center justify-between gap-3 text-muted-foreground">
          <span className="typography-meta font-medium">{labels.capabilities}</span>
          <span className="typography-meta text-foreground">{capabilities.join(', ')}</span>
        </div>
      ) : null}
      {inputModalities.length > 0 ? (
        <div className="flex items-center justify-between gap-3 text-muted-foreground">
          <span className="typography-meta font-medium">{labels.input}</span>
          <span className="typography-meta text-foreground">{inputModalities.join(', ')}</span>
        </div>
      ) : null}
      {outputModalities.length > 0 ? (
        <div className="flex items-center justify-between gap-3 text-muted-foreground">
          <span className="typography-meta font-medium">{labels.output}</span>
          <span className="typography-meta text-foreground">{outputModalities.join(', ')}</span>
        </div>
      ) : null}
      {(metadata?.cost?.input !== undefined || metadata?.cost?.output !== undefined) ? (
        <div className="flex items-center justify-between gap-3 text-muted-foreground">
          <span className="typography-meta font-medium">{labels.costPerMillion}</span>
          <span className="typography-meta text-foreground">{labels.input} {formatCost(metadata?.cost?.input)} · {labels.output} {formatCost(metadata?.cost?.output)}</span>
        </div>
      ) : null}
    </div>
  );
};

export const ModelPickerRowTooltip: React.FC<{
  metadata?: ModelMetadata;
  /** Display name of the provider serving the model; null for rows that have none (Auto). */
  providerName: string | null;
  active: boolean;
  hasRail: boolean;
  labels: ModelPickerListProps['labels'];
  children: React.ReactElement;
}> = ({ metadata, providerName, active, hasRail, labels, children }) => {
  const triggerRef = React.useRef<Element | null>(null);
  const setTriggerRef = React.useCallback((node: Element | null) => { triggerRef.current = node; }, []);
  // Null until the hover delay passes, then the side the card fits on.
  const [placement, setPlacement] = React.useState<ReturnType<typeof pickRowTooltipPlacement>>(null);

  React.useEffect(() => {
    if (!active) {
      setPlacement(null);
      return;
    }
    const timeout = window.setTimeout(() => setPlacement(pickRowTooltipPlacement(triggerRef.current, hasRail)), 450);
    return () => window.clearTimeout(timeout);
  }, [active, hasRail]);

  // The provider line alone is worth a card: it tells apart same-named models
  // from different providers, including ones without capability or cost data.
  if (!providerName && !hasTooltipMetadata(metadata)) return children;

  return (
    <Tooltip delayDuration={0} open={active && placement !== null} onOpenChange={() => { }}>
      <TooltipTrigger asChild ref={setTriggerRef}>{children}</TooltipTrigger>
      {active && placement ? (
        <TooltipContent side={placement.side} sideOffset={placement.offset} className="max-w-xs text-start transition-none data-[starting-style]:opacity-100 data-[starting-style]:scale-100 data-[ending-style]:opacity-100 data-[ending-style]:scale-100">
          <ModelPickerCardBody metadata={metadata} providerName={providerName} labels={labels} />
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
};
