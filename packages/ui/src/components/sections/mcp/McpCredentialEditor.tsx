import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import {
  SETTINGS_ICON_BUTTON_CLASS,
  SETTINGS_WIDTH_SHORT_TEXT_CLASS,
  SETTINGS_SPACE_ROW_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { readClipboardText } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import { normalizeEnvKey, normalizeHeaderKey } from './mcpImport';
import { cn } from '@/lib/utils';
import { problemMessage } from '@/lib/problemMessage';

type CredentialKind = 'environment' | 'headers';

export interface CredentialDraftRow {
  key: string;
  value: string;
}

// ─────────────────────────────────────────────────────────────
// Credential editor: references are shown, new values are write-only.
// ─────────────────────────────────────────────────────────────
interface CredentialEditorProps {
  kind: CredentialKind;
  references: Record<string, string>;
  bearerReference?: string;
  rows: CredentialDraftRow[];
  bearerDraft: string;
  onRowsChange: (rows: CredentialDraftRow[]) => void;
  onBearerDraftChange: (value: string) => void;
  onRemoveReference: (key: string) => void;
  onRemoveBearer: () => void;
  onSave: () => void;
  saving: boolean;
  disabled: boolean;
}

export const McpCredentialEditor: React.FC<CredentialEditorProps> = ({
  kind,
  references,
  bearerReference,
  rows,
  bearerDraft,
  onRowsChange,
  onBearerDraftChange,
  onRemoveReference,
  onRemoveBearer,
  onSave,
  saving,
  disabled,
}) => {
  const { t } = useI18n();
  const isEnv = kind === 'environment';
  const keyLabel = isEnv ? t('settings.mcp.page.env.key') : t('settings.mcp.page.advanced.headerNamePlaceholder');
  const keyTransform = isEnv ? normalizeEnvKey : normalizeHeaderKey;
  const pasteLabel = isEnv ? t('settings.mcp.page.env.pasteEnv') : t('settings.mcp.page.advanced.pasteHeaders');
  const pasteTitle = isEnv ? t('settings.mcp.page.env.pasteEnvTitle') : t('settings.mcp.page.advanced.pasteHeadersTitle');
  const configuredKeys = Object.keys(references);

  const updateRow = (index: number, field: 'key' | 'value', value: string) => {
    onRowsChange(rows.map((row, position) => position === index ? { ...row, [field]: value } : row));
  };

  const removeRow = (index: number) => {
    onRowsChange(rows.filter((_, position) => position !== index));
  };

  const addRow = () => {
    onRowsChange([...rows, { key: '', value: '' }]);
  };

  const pastePairs = async () => {
    try {
      const raw = await readClipboardText();
      const parsed: CredentialDraftRow[] = [];
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const separator = trimmed.indexOf('=');
        if (separator === -1) continue;
        const key = keyTransform(trimmed.slice(0, separator).trim());
        let value = trimmed.slice(separator + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        if (!key) continue;
        parsed.push({ key, value });
      }
      if (parsed.length === 0) {
        toast.error(t('settings.mcp.page.toast.noKeyValuePairsFound'));
        return;
      }
      // Merge into the pending rows: same key replaces, new keys append.
      const merged = [...rows];
      for (const pair of parsed) {
        const existing = merged.findIndex((row) => row.key === pair.key);
        if (existing === -1) merged.push(pair);
        else merged[existing] = pair;
      }
      onRowsChange(merged);
    } catch (error) {
      toast.error(problemMessage(error, t('settings.mcp.page.toast.clipboardReadFailed')));
    }
  };

  const hasPending = rows.some((row) => row.key.trim() !== '' && row.value !== '') || bearerDraft !== '';

  return (
    <div className={SETTINGS_SPACE_ROW_CLASS}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <span className={cn('truncate typography-micro text-muted-foreground @xl:flex-none', SETTINGS_WIDTH_SHORT_TEXT_CLASS)}>{keyLabel}</span>
          <span className="typography-micro text-muted-foreground">{t('settings.mcp.page.env.value')}</span>
        </div>
        <Button
          variant="ghost"
          size="xs"
          className="gap-1 text-muted-foreground"
          onClick={() => void pastePairs()}
          type="button"
          title={pasteTitle}
          disabled={disabled}
        >
          <Icon name="clipboard" className="size-3" />
          {pasteLabel}
        </Button>
      </div>

      <div className={SETTINGS_SPACE_ROW_CLASS}>
        {configuredKeys.map((key) => (
          <div key={key} className="flex min-w-0 flex-col gap-2 @xl:flex-row @xl:items-center">
            <div className={cn('min-w-0 @xl:flex-none', SETTINGS_WIDTH_SHORT_TEXT_CLASS)}>
              <Input
                value={key}
                readOnly
                aria-label={isEnv ? t('settings.mcp.page.env.key') : key}
                className="font-mono typography-meta"
              />
            </div>
            <div className="relative flex min-w-0 flex-1 items-center">
              <Input
                value="••••••••"
                readOnly
                type="password"
                aria-label={`${key} ${t('settings.common.status.saved')}`}
                className="w-full pr-8 font-mono typography-meta"
              />
              <span className="absolute right-2 typography-micro text-muted-foreground">
                {t('settings.common.status.saved')}
              </span>
            </div>
            <Button
              size="icon"
              variant="ghost"
              className={cn(SETTINGS_ICON_BUTTON_CLASS, 'shrink-0 hover:text-[var(--status-error)]')}
              onClick={() => onRemoveReference(key)}
              aria-label={t('settings.mcp.page.env.removeVariableAria')}
              disabled={disabled}
            >
              <Icon name="delete-bin" className="size-3.5" />
            </Button>
          </div>
        ))}

        {!isEnv && bearerReference !== undefined ? (
          <div className="flex min-w-0 flex-col gap-2 @xl:flex-row @xl:items-center">
            <div className={cn('min-w-0 @xl:flex-none', SETTINGS_WIDTH_SHORT_TEXT_CLASS)}>
              <Input value="Authorization" readOnly aria-label={t('settings.mcp.page.advanced.headers')} className="font-mono typography-meta" />
            </div>
            <div className="relative flex min-w-0 flex-1 items-center">
              <Input value="Bearer ••••••••" readOnly type="password" aria-label={`Authorization ${t('settings.common.status.saved')}`} className="w-full pr-8 font-mono typography-meta" />
              <span className="absolute right-2 typography-micro text-muted-foreground">{t('settings.common.status.saved')}</span>
            </div>
            <Button
              size="icon"
              variant="ghost"
              className={cn(SETTINGS_ICON_BUTTON_CLASS, 'shrink-0 hover:text-[var(--status-error)]')}
              onClick={onRemoveBearer}
              aria-label={t('settings.mcp.page.env.removeVariableAria')}
              disabled={disabled}
            >
              <Icon name="delete-bin" className="size-3.5" />
            </Button>
          </div>
        ) : null}

        {rows.map((row, index) => (
          <div key={index} className="flex min-w-0 flex-col gap-2 @xl:flex-row @xl:items-center">
            <div className={cn('min-w-0 @xl:flex-none', SETTINGS_WIDTH_SHORT_TEXT_CLASS)}>
              <Input
                value={row.key}
                onChange={(event) => updateRow(index, 'key', keyTransform(event.target.value))}
                placeholder={isEnv ? t('settings.mcp.page.env.keyPlaceholder') : t('settings.mcp.page.advanced.headerNamePlaceholder')}
                aria-label={t('settings.mcp.page.env.key')}
                className="font-mono typography-meta"
                data-bwignore="true"
                data-1p-ignore="true"
                data-lpignore="true"
                spellCheck={false}
                disabled={disabled}
              />
            </div>
            <Input
              type="password"
              value={row.value}
              onChange={(event) => updateRow(index, 'value', event.target.value)}
              placeholder={t('settings.mcp.page.env.valuePlaceholder')}
              aria-label={t('settings.mcp.page.env.value')}
              className="w-full flex-1 font-mono typography-meta"
              autoComplete="new-password"
              data-bwignore="true"
              data-1p-ignore="true"
              data-lpignore="true"
              spellCheck={false}
              disabled={disabled}
            />
            <Button
              size="icon"
              variant="ghost"
              className={cn(SETTINGS_ICON_BUTTON_CLASS, 'shrink-0 hover:text-[var(--status-error)]')}
              onClick={() => removeRow(index)}
              aria-label={t('settings.mcp.page.env.removeVariableAria')}
              disabled={disabled}
            >
              <Icon name="delete-bin" className="size-3.5" />
            </Button>
          </div>
        ))}

        {!isEnv ? (
          <div className="flex min-w-0 flex-col gap-2 @xl:flex-row @xl:items-center">
            <span className={cn('truncate typography-meta text-muted-foreground @xl:flex-none', SETTINGS_WIDTH_SHORT_TEXT_CLASS)}>Authorization: Bearer</span>
            <Input
              type="password"
              value={bearerDraft}
              onChange={(event) => onBearerDraftChange(event.target.value)}
              placeholder={t('settings.mcp.page.env.valuePlaceholder')}
              aria-label={t('settings.mcp.page.advanced.headers')}
              className="min-w-0 flex-1 font-mono typography-meta"
              autoComplete="new-password"
              data-bwignore="true"
              data-1p-ignore="true"
              data-lpignore="true"
              spellCheck={false}
              disabled={disabled}
            />
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="xs" className=" gap-1.5" onClick={addRow} type="button" disabled={disabled}>
          <Icon name="add" className="size-3.5" />
          {isEnv ? t('settings.mcp.page.env.addVariable') : t('settings.providers.page.custom.headers.add')}
        </Button>
        {hasPending ? (
          <Button size="xs" onClick={onSave} disabled={disabled || saving}>
            {saving ? t('settings.common.actions.saving') : t('settings.common.actions.saveChanges')}
          </Button>
        ) : null}
      </div>
    </div>
  );
};
