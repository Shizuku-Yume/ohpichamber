import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { cn } from '@/lib/utils';
import type { PickerSection, ModelPickerModel } from './modelPicker';
import { SortablePickerItems, type PickerDragHandle } from './SortablePickerItems';

type ModelPickerRailSection = Pick<PickerSection<ModelPickerModel>, 'sectionKey' | 'label' | 'providerId'>;

const computeRailSubLabels = (sections: readonly ModelPickerRailSection[]): Map<string, string> => {
  const map = new Map<string, string>();
  const byFirstWord = new Map<string, Array<{ sectionKey: string; tokens: string[] }>>();
  for (const section of sections) {
    if (!section.providerId) continue;
    const tokens = section.label.replace(/[()]/g, ' ').trim().split(/[\s_/-]+/).filter(Boolean);
    const first = (tokens[0] ?? section.providerId).toLowerCase();
    const bucket = byFirstWord.get(first);
    if (bucket) bucket.push({ sectionKey: section.sectionKey, tokens });
    else byFirstWord.set(first, [{ sectionKey: section.sectionKey, tokens }]);
  }
  for (const bucket of byFirstWord.values()) {
    if (bucket.length < 2) continue;
    const candidates = bucket.map((item) => {
      const uniqueToken = item.tokens.slice(1).find((token, idx) => (
        bucket.some((other) => other !== item && other.tokens[idx + 1]?.toLowerCase() !== token.toLowerCase())
      ));
      const raw = uniqueToken ?? item.tokens[item.tokens.length - 1] ?? '';
      return { sectionKey: item.sectionKey, raw };
    });
    const used = new Map<string, number>();
    for (const candidate of candidates) {
      const short = candidate.raw.slice(0, 4);
      const key = short.toLowerCase();
      used.set(key, (used.get(key) ?? 0) + 1);
    }
    for (const candidate of candidates) {
      const short = candidate.raw.slice(0, 4);
      const label = (used.get(short.toLowerCase()) ?? 0) > 1
        ? candidate.raw.slice(-4)
        : short;
      if (label) map.set(candidate.sectionKey, label);
    }
  }
  return map;
};

const RailButtonGlyph: React.FC<{
  section: ModelPickerRailSection;
  isActive: boolean;
  subLabel?: string;
}> = ({ section, isActive, subLabel }) => (
  <>
    {section.sectionKey === 'favorites' ? (
      <Icon name="star-fill" className="size-4" />
    ) : section.sectionKey === 'recent' ? (
      <Icon name="time" className="size-4" />
    ) : section.providerId ? (
      <ProviderLogo
        providerId={section.providerId}
        alt=""
        fallback={<span className="typography-micro uppercase">{section.label.slice(0, 2)}</span>}
        className={cn('size-4 transition-opacity', isActive ? 'opacity-100' : 'opacity-70 group-hover/rail:opacity-100')}
      />
    ) : null}
    {subLabel ? (
      <span className="text-[9px] leading-none font-medium tracking-tight max-w-full truncate px-0.5">
        {subLabel}
      </span>
    ) : null}
  </>
);

export function ModelPickerSectionRail({
  sections, activeSectionKey, ariaLabel, onJump, onReorderProvider,
}: {
  sections: ModelPickerRailSection[];
  activeSectionKey: string | null;
  ariaLabel: string;
  onJump: (key: string) => void;
  onReorderProvider?: (from: string, to: string) => void;
}) {
  const activeButton = React.useRef<HTMLButtonElement>(null);
  const subLabels = React.useMemo(() => computeRailSubLabels(sections), [sections]);
  const pinned = sections.filter((section) => !section.providerId);
  const providers = sections.filter((section): section is ModelPickerRailSection & { providerId: string } => Boolean(section.providerId));

  React.useLayoutEffect(() => {
    const button = activeButton.current;
    const rail = button?.closest<HTMLElement>('[data-model-picker-rail]');
    if (!button || !rail) return;
    // Only scroll the rail, not the surrounding popup.
    const bounds = rail.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    if (rect.top < bounds.top) rail.scrollTop += rect.top - bounds.top;
    else if (rect.bottom > bounds.bottom) rail.scrollTop += rect.bottom - bounds.bottom;
  }, [activeSectionKey, sections]);

  const renderButton = (section: ModelPickerRailSection, handle?: PickerDragHandle) => {
    const active = section.sectionKey === activeSectionKey;
    const subLabel = subLabels.get(section.sectionKey);
    return (
      <Button
        key={section.sectionKey}
        variant="ghost"
        size="icon"
        ref={(element) => {
          handle?.setActivatorNodeRef(element);
          if (active) activeButton.current = element;
        }}
        {...handle?.attributes}
        {...handle?.listeners}
        data-model-picker-rail-section={section.sectionKey}
        aria-label={section.label}
        aria-current={active ? 'true' : undefined}
        title={section.label}
        onMouseDown={(event) => {
          handle?.listeners?.onMouseDown?.(event);
          event.preventDefault();
        }}
        onClick={() => onJump(section.sectionKey)}
        className={cn(
          'group/rail flex-col gap-0.5 text-muted-foreground',
          handle && 'touch-none cursor-grab active:cursor-grabbing',
          subLabel && 'h-9',
          active && 'bg-interactive-selection text-interactive-selection-foreground hover:bg-interactive-selection hover:text-interactive-selection-foreground',
        )}
      >
        <RailButtonGlyph section={section} isActive={active} subLabel={subLabel} />
      </Button>
    );
  };

  return (
    <nav
      aria-label={ariaLabel}
      data-model-picker-rail="true"
      className="absolute inset-y-0 start-0 flex w-11 flex-col items-center gap-1 overflow-y-auto border-e border-edge-muted px-1 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {pinned.map((section) => renderButton(section))}
      {pinned.length && providers.length ? <div className="my-0.5 h-px w-5 shrink-0 bg-edge-muted" aria-hidden /> : null}
      <div className="flex shrink-0 flex-col items-center gap-1">
        <SortablePickerItems
          items={providers}
          idOf={(item) => item.providerId}
          rail
          onMove={onReorderProvider && ((from, to) => onReorderProvider(from.providerId, to.providerId))}
        >
          {(provider, _, handle) => renderButton(provider, handle)}
        </SortablePickerItems>
      </div>
    </nav>
  );
}
