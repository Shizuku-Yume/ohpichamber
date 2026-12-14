import React from 'react';
import type { MCPServerConfig } from '@ohpichamber/agent-contract';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Icon } from '@/components/icon/Icon';
import {
  SettingsSection,
  SettingsFieldRow,
  SETTINGS_WIDTH_SELECT_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SortableTabsStrip, type SortableTabsStripItem } from '@/components/ui/sortable-tabs-strip';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { REMOTE_TRANSPORT_LABELS } from './useMcpEditor';

type RemoteTransportType = keyof typeof REMOTE_TRANSPORT_LABELS;
type RemoteTransport = Extract<MCPServerConfig['transport'], { type: 'http' | 'sse' }>;

interface CommandTextareaProps {
  value: string[];
  onChange: (value: string[]) => void;
  preview: (count: number) => string;
  onDetectUrl?: (url: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
}

function parseShellCommand(raw: string): string[] {
  const args: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;

  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index];
    if (character === "'" && !inDouble) { inSingle = !inSingle; continue; }
    if (character === '"' && !inSingle) { inDouble = !inDouble; continue; }
    if ((character === ' ' || character === '\t') && !inSingle && !inDouble) {
      if (current) { args.push(current); current = ''; }
      continue;
    }
    current += character;
  }
  if (current) args.push(current);
  return args;
}

const CommandTextarea: React.FC<CommandTextareaProps> = ({ value, onChange, preview, onDetectUrl, disabled, readOnly }) => {
  const [text, setText] = React.useState(() => value.join('\n'));
  const previousValue = React.useRef(value);

  React.useEffect(() => {
    if (JSON.stringify(previousValue.current) !== JSON.stringify(value)) {
      previousValue.current = value;
      setText(value.join('\n'));
    }
  }, [value]);

  const commit = (raw: string) => {
    const lines = raw.split('\n').filter((line) => line.trim().length > 0);
    // A single line that is only a URL is a hosted server, not a command.
    if (onDetectUrl && lines.length === 1 && /^https?:\/\/\S+$/i.test(lines[0].trim())) {
      onDetectUrl(lines[0].trim());
      return;
    }
    onChange(lines);
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled || readOnly) return;
    const raw = event.clipboardData.getData('text');
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes('\n') || !/\s/.test(trimmed)) return;
    const target = event.currentTarget;
    if (target.selectionStart !== 0 || target.selectionEnd !== target.value.length) return;
    event.preventDefault();
    const lines = parseShellCommand(trimmed);
    setText(lines.join('\n'));
    onChange(lines);
  };

  return (
    <div className="space-y-2" data-bwignore="true" data-1p-ignore="true" data-lpignore="true">
      <Textarea
        onPaste={handlePaste}
        value={text}
        disabled={disabled}
        readOnly={readOnly}
        onChange={(event) => {
          if (disabled || readOnly) return;
          setText(event.target.value);
          commit(event.target.value);
        }}
        onBlur={() => {
          if (disabled || readOnly) return;
          const cleaned = text.split('\n').map((line) => line.trimEnd()).join('\n');
          setText(cleaned);
          commit(cleaned);
        }}
        placeholder={'npx\n-y\n@modelcontextprotocol/server-postgres\npostgresql://user:pass@host/db'}
        rows={Math.max(4, value.length + 1)}
        className="font-mono typography-meta min-h-[80px]"
        spellCheck={false}
      />

      {value.length > 0 ? (
        <details className="group">
          <summary className="typography-micro text-muted-foreground/60 cursor-pointer select-none hover:text-muted-foreground">
            {preview(value.length)}
          </summary>
          <div className="mt-1 overflow-x-auto rounded-md bg-[var(--surface-elevated)] px-3 py-2">
            <code className="typography-micro whitespace-pre text-foreground/80">
              {value.map((argument, index) => (
                <span key={index} className="block">
                  <span className="mr-2 select-none text-muted-foreground">[{index}]</span>
                  {argument}
                </span>
              ))}
            </code>
          </div>
        </details>
      ) : null}
    </div>
  );
};

interface McpConnectionSectionProps {
  draft: MCPServerConfig;
  setDraft: React.Dispatch<React.SetStateAction<MCPServerConfig>>;
  updateTransport: (transport: MCPServerConfig['transport']) => void;
  isReadOnly: boolean;
  busy: boolean;
}

export const McpConnectionSection: React.FC<McpConnectionSectionProps> = ({
  draft, setDraft, updateTransport, isReadOnly, busy,
}) => {
  const { t } = useI18n();
  const lastStdio = React.useRef(draft.transport.type === 'stdio' ? draft.transport : null);
  const lastRemote = React.useRef<RemoteTransport | null>(draft.transport.type === 'stdio' ? null : draft.transport);
  const connectionKind: 'local' | 'remote' = draft.transport.type === 'stdio' ? 'local' : 'remote';
  const connectionTabs = React.useMemo<SortableTabsStripItem[]>(() => [
    { id: 'local', label: t('settings.mcp.page.connection.kindCommand'), icon: <Icon name="terminal" className="size-3.5" /> },
    { id: 'remote', label: t('settings.mcp.page.connection.kindLink'), icon: <Icon name="global" className="size-3.5" /> },
  ], [t]);

  const switchKind = (kind: 'local' | 'remote') => {
    if (isReadOnly) return;
    if (kind === 'local') {
      updateTransport(lastStdio.current ?? { type: 'stdio', command: '', args: [] });
      return;
    }
    updateTransport(lastRemote.current ?? { type: 'http', url: '' });
  };

  const changeRemoteTransport = (type: RemoteTransportType) => {
    if (isReadOnly || draft.transport.type === 'stdio') return;
    lastRemote.current = type === 'sse'
      ? { type: 'sse', url: draft.transport.url }
      : { type: 'http', url: draft.transport.url };
    updateTransport(lastRemote.current);
  };

  const handleUrlChange = (url: string) => {
    if (isReadOnly || draft.transport.type === 'stdio') return;
    setDraft(value => value.transport.type === 'stdio' ? value : { ...value, transport: { ...value.transport, url } });
  };

  const handleDetectedUrl = (url: string) => {
    if (isReadOnly) return;
    lastRemote.current = { type: 'http', url };
    updateTransport({ type: 'http', url });
  };

  return (
    <SettingsSection
      title={t('settings.mcp.page.connection.title')}
      description={t('settings.mcp.page.connection.description')}
      settingsItem="mcp.command"
    >
      <SortableTabsStrip
        items={connectionTabs}
        activeId={connectionKind}
        onSelect={(id) => { if (!isReadOnly) switchKind(id === 'remote' ? 'remote' : 'local'); }}
        layoutMode="fit"
        variant="active-pill"
        activePillLowercase={false}
        className={cn('h-10', isReadOnly && 'pointer-events-none opacity-60')}
      />

      {draft.transport.type === 'stdio' ? (
        <CommandTextarea
          value={draft.transport.command ? [draft.transport.command, ...draft.transport.args] : draft.transport.args}
          disabled={isReadOnly}
          readOnly={isReadOnly}
          onChange={(commandLine) => {
            if (isReadOnly) return;
            const [command = '', ...args] = commandLine;
            lastStdio.current = { type: 'stdio', command, args };
            setDraft(value => value.transport.type === 'stdio' ? { ...value, transport: { ...value.transport, command, args } } : value);
          }}
          preview={(count) => t('settings.mcp.page.connection.previewArgs', { count })}
          onDetectUrl={handleDetectedUrl}
        />
      ) : (
        <>
          <Input
            value={draft.transport.url}
            onChange={(event) => handleUrlChange(event.target.value)}
            disabled={busy || isReadOnly}
            readOnly={isReadOnly}
            placeholder={t('settings.mcp.page.connection.serverUrlPlaceholder')}
            className="font-mono typography-meta"
            aria-label={t('settings.mcp.page.connection.serverUrl')}
          />
          <SettingsFieldRow label={t('settings.mcp.page.server.transportMode')}>
            <Select<RemoteTransportType>
              value={draft.transport.type}
              disabled={busy || isReadOnly}
              onValueChange={changeRemoteTransport}
            >
              <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS} disabled={busy || isReadOnly}>
                <SelectValue>{draft.transport.type === 'sse' ? REMOTE_TRANSPORT_LABELS.sse : REMOTE_TRANSPORT_LABELS.http}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="http">{REMOTE_TRANSPORT_LABELS.http}</SelectItem>
                <SelectItem value="sse">{REMOTE_TRANSPORT_LABELS.sse}</SelectItem>
              </SelectContent>
            </Select>
          </SettingsFieldRow>
        </>
      )}

      <p className="typography-micro text-muted-foreground">
        {connectionKind === 'local'
          ? t('settings.mcp.page.connection.hintCommand')
          : t('settings.mcp.page.connection.hintLink')}
      </p>
    </SettingsSection>
  );
};
