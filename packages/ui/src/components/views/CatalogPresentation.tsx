import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { cn } from '@/lib/utils';
import { brandIconFor } from '@/lib/integrations-catalog/brand-icons';
import { vendorLogoFor } from '@/lib/integrations-catalog/vendor-logos';
import type { CatalogEntry } from '@/lib/integrations-catalog/registry';

const TILE_SIZE = {
  sm: { tile: 'size-5 rounded-sm', glyph: 'size-3' },
  md: { tile: 'size-10 rounded-lg', glyph: 'size-5.5' },
  lg: { tile: 'size-16 rounded-2xl', glyph: 'size-9' },
} as const;

export function BrandTile({ entry, size }: { entry: CatalogEntry; size: keyof typeof TILE_SIZE }): React.ReactNode {
  const brand = brandIconFor(entry.id);
  const logo = brand ? undefined : vendorLogoFor(entry.id);
  const { tile, glyph } = TILE_SIZE[size];
  if (logo) {
    return <img src={logo} alt="" draggable={false} className={cn(tile, 'shrink-0 object-cover ring-1 ring-border')} />;
  }
  return (
    <span
      className={cn(tile, 'flex shrink-0 items-center justify-center ring-1 ring-inset ring-border', brand ? null : 'bg-muted text-muted-foreground')}
      style={brand ? { backgroundColor: brand.color, color: brand.glyph } : undefined}
    >
      {brand ? (
        <svg viewBox="0 0 24 24" className={glyph} aria-hidden="true">
          <path d={brand.path} fill="currentColor" />
        </svg>
      ) : (
        <Icon name={entry.icon} className={glyph} />
      )}
    </span>
  );
}

export function SectionHeading({ title, count }: { title: string; count?: number }): React.ReactNode {
  return (
    <h2 className="flex items-baseline gap-2 border-b border-border pb-2.5 text-base font-semibold text-foreground">
      {title}
      {count !== undefined ? <span className="text-sm font-normal text-muted-foreground">{count}</span> : null}
    </h2>
  );
}
