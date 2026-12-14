import React from 'react';
import type { z } from 'zod';
import type { BlockPath, BlockValue } from './catalog';

export type NodeProps = { props: BlockValue };

type Slot = { parent: BlockPath; index: number; element: React.ReactNode; trailing?: React.ReactNode };
export const SlotContext = React.createContext<Slot | null>(null);
export const CardTitleContext = React.createContext('');
export const InCardContext = React.createContext(false);
export const WaitingFormContext = React.createContext<{ endPath: BlockPath | null; end: React.ReactNode } | null>(null);

export function useBlockProps<S extends z.ZodType>(schema: S, props: BlockValue): z.infer<S> | null {
 const parsed = schema.safeParse(props);
 const last = React.useRef<z.infer<S> | null>(null);
 if (parsed.success) last.current = parsed.data;
 return last.current;
}

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 });
export const formatNumber = (value: number) => numberFormat.format(value).replace(/,/g, ' ');
export const unitSuffix = (unit?: string) => (!unit ? '' : /^[%°]/.test(unit) ? unit : ` ${unit}`);
export const unitLeads = (unit?: string) => unit === '$' || unit === '£';
export const formatWithUnit = (value: number, unit?: string) => (unitLeads(unit) ? `${unit}${formatNumber(value)}` : `${formatNumber(value)}${unitSuffix(unit)}`);
