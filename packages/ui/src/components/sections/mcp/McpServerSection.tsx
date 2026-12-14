import React from 'react';
import type { MCPServerConfig } from '@ohpichamber/agent-contract';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import {
  SettingsSection,
  SettingsFieldRow,
  SettingsCheckboxRow,
  SETTINGS_WIDTH_SELECT_CLASS,
  SETTINGS_WIDTH_SHORT_TEXT_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { mcpServerIdFrom } from './mcpServerId';

interface McpServerSectionProps {
  draft: MCPServerConfig;
  setDraft: React.Dispatch<React.SetStateAction<MCPServerConfig>>;
  isNew: boolean;
  isReadOnly: boolean;
  busy: boolean;
  requestSave: () => void;
  onImport: () => void;
}

export const McpServerSection: React.FC<McpServerSectionProps> = ({
  draft, setDraft, isNew, isReadOnly, busy, requestSave, onImport,
}) => {
  const { t } = useI18n();
  return (
    <SettingsSection
      title={t('settings.mcp.page.server.title')}
      settingsItem="mcp.server"
      titleAccessory={isNew ? (
        <Button
          variant="ghost"
          size="xs"
          className="gap-1.5 text-muted-foreground"
          onClick={onImport}
          type="button"
          title={t('settings.mcp.page.server.importJsonTitle')}
        >
          <Icon name="file-code" className="size-3.5" />
          {t('settings.mcp.page.server.importJson')}
        </Button>
      ) : null}
    >
      <SettingsFieldRow
        settingsItem="mcp.name"
        label={t('settings.mcp.page.server.name')}
        controlClassName="flex-wrap @xl:flex-1"
      >
        {isNew ? (
          <>
            <span className="-mr-1 typography-ui-label text-muted-foreground">@</span>
            <Input
              value={draft.serverId}
              onChange={(event) => {
                const serverId = mcpServerIdFrom(event.target.value);
                setDraft(value => ({ ...value, serverId, label: value.label === value.serverId ? serverId : value.label }));
              }}
              placeholder={t('settings.mcp.page.server.namePlaceholder')}
              className={cn(SETTINGS_WIDTH_SHORT_TEXT_CLASS, 'shrink font-mono')}
              autoFocus
            />
          </>
        ) : (
          <>
            <Input
              value={draft.label}
              onChange={(event) => { if (!isReadOnly) setDraft(value => ({ ...value, label: event.target.value })); }}
              disabled={busy || isReadOnly}
              readOnly={isReadOnly}
              placeholder={t('settings.mcp.page.server.namePlaceholder')}
              className={SETTINGS_WIDTH_SHORT_TEXT_CLASS}
              aria-label={t('settings.mcp.page.server.name')}
            />
            <code className="typography-micro text-muted-foreground">{draft.serverId}</code>
          </>
        )}
      </SettingsFieldRow>
      <SettingsFieldRow
        label={t('settings.mcp.page.fields.scope')}
        controlClassName="flex-wrap @xl:flex-1"
      >
        <Select
          value={draft.scope ?? 'project'}
          onValueChange={(val) => {
            if (!isReadOnly) {
              setDraft((value) => ({ ...value, scope: val as 'project' | 'user' }));
              requestSave();
            }
          }}
          disabled={busy || isReadOnly}
        >
          <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS}>
            <SelectValue>
              {draft.scope === 'user'
                ? t('settings.mcp.grid.scope.user')
                : t('settings.mcp.grid.scope.project')}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="project">{t('settings.mcp.grid.scope.project')}</SelectItem>
            <SelectItem value="user">{t('settings.mcp.grid.scope.user')}</SelectItem>
          </SelectContent>
        </Select>
      </SettingsFieldRow>

      <SettingsCheckboxRow
        checked={draft.enabled}
        onChange={(enabled) => { if (!isReadOnly) { setDraft(value => ({ ...value, enabled })); requestSave(); } }}
        label={t('settings.mcp.page.server.enable')}
        ariaLabel={t('settings.mcp.page.server.enableAria')}
        disabled={busy || isReadOnly}
      />
    </SettingsSection>
  );
};
