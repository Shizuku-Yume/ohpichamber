import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { ContextMenuItem } from '@/components/ui/context-menu';
import { useI18n } from '@/lib/i18n';
import { openExternalUrl } from '@/lib/url';
import { cn } from '@/lib/utils';
import { cellParts } from './tableCells';

const MAX_FILTER_VALUES = 500;

export const ColumnValueItems: React.FC<{
  rows: string[][];
  pinnedRows: number;
  column: number;
  hidden: ReadonlySet<string> | undefined;
  onToggle: (value: string) => void;
}> = ({ rows, pinnedRows, column, hidden, onToggle }) => {
  const { t } = useI18n();
  const values = React.useMemo(() => {
    const unique = new Set<string>();
    for (let index = pinnedRows; index < rows.length; index += 1) unique.add(rows[index]?.[column] ?? '');
    const collator = new Intl.Collator(undefined, { numeric: true });
    return Array.from(unique).sort(collator.compare).slice(0, MAX_FILTER_VALUES);
  }, [rows, pinnedRows, column]);
  return values.map((value) => (
    <ContextMenuItem key={value} closeOnClick={false} onClick={() => onToggle(value)}>
      <Icon name="check" className={cn('me-2 size-4', hidden?.has(value) && 'invisible')} />
      <span className="truncate">{value || t('filesView.artifact.table.emptyValue')}</span>
    </ContextMenuItem>
  ));
};

export const CellText: React.FC<{ text: string; href?: string }> = ({ text, href }) => {
  const parts = cellParts(text, href);
  if (parts.every((part) => !part.href)) return text;
  return parts.map((part, index) => (part.href ? (
    <a
      key={index}
      href={part.href}
      className="text-[var(--primary-base)] underline underline-offset-2"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (part.href) void openExternalUrl(part.href);
      }}
    >
      {part.text}
    </a>
  ) : part.text));
};

export const CellEditor: React.FC<{
  value: string;
  onChange: (value: string) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onBlur: () => void;
  label: string;
}> = ({ value, onChange, onKeyDown, onBlur, label }) => {
  const ref = React.useRef<HTMLTextAreaElement>(null);
  React.useLayoutEffect(() => {
    const field = ref.current;
    if (!field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);
  return (
    <textarea
      ref={ref}
      rows={1}
      aria-label={label}
      dir="auto"
      value={value}
      className="block w-full resize-none overflow-hidden bg-transparent font-mono text-foreground outline-none"
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    />
  );
};
