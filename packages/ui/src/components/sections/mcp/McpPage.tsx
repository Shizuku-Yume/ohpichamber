import React from 'react';
import type { MCPServerConfig } from '@ohpichamber/agent-contract';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SettingsBackButton, SettingsCardPill, type SettingsCardTone } from '@/components/sections/shared/SettingsCards';
import {
  SettingsSection,
  SETTINGS_FIELD_LABEL_CLASS,
  SETTINGS_HELPER_CLASS,
  SETTINGS_ICON_BUTTON_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { readClipboardText } from '@/lib/clipboard';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { getMcpServerStatus, useMcpStore } from '@/stores/useMcpStore';
import { McpConnectionSection } from './McpConnectionSection';
import { McpCredentialEditor } from './McpCredentialEditor';
import { REMOTE_TRANSPORT_LABELS, useMcpEditor } from './useMcpEditor';
import { McpGrid } from './McpGrid';
import { McpOAuthSignIn } from './McpOAuthSignIn';
import { McpImportError } from './mcpImport';
import { McpServerSection } from './McpServerSection';
import { problemMessage } from '@/lib/problemMessage';

type McpRuntimeStatus = 'ready' | 'unavailable' | 'disabled' | 'unapplied';

interface McpStatusPill { tone: SettingsCardTone; label: string }
const statusPillProps = (status: McpRuntimeStatus, enabled: boolean, t: (key: I18nKey) => string): McpStatusPill => {
  if (!enabled) return { tone: 'neutral', label: t('settings.mcp.grid.status.disabled') };
  if (status === 'ready') return { tone: 'success', label: t('settings.mcp.page.status.label.connected') };
  if (status === 'unavailable') return { tone: 'error', label: t('settings.mcp.page.status.label.failed') };
  return { tone: 'neutral', label: t('settings.mcp.grid.status.pending') };
};
const statusDescription = (status: McpRuntimeStatus, error: string | undefined, t: (key: I18nKey) => string): string => {
  if (status === 'ready') return t('settings.mcp.page.status.description.connected');
  if (status === 'disabled') return t('settings.mcp.page.status.description.disabled');
  if (status === 'unavailable') return error || t('settings.mcp.page.status.description.failedDefault');
  return t('settings.mcp.page.status.description.default');
};

const McpEditor: React.FC<{ initial: MCPServerConfig; directory: string | null; isNew: boolean }> = ({ initial, directory, isNew }) => {
  const { t } = useI18n();
  const {
    draft, setDraft, isReadOnly, created, busy, error,
    autosave, requestSave, updateTransport, handleCreate, handleCancel,
    deleteOpen, setDeleteOpen, deleting, handleDelete,
    probe, statusEntry, connected, handleConnectionAction, handleTestConnection, applyResult, retryApply,
    importSnippet, credentialEditor,
  } = useMcpEditor(initial, directory, isNew);
  const [snippet, setSnippet] = React.useState('');
  const [importOpen, setImportOpen] = React.useState(false);
  const [importError, setImportError] = React.useState<string | null>(null);

  const handleImport = () => {
    try {
      const imported = importSnippet(snippet);
      setImportOpen(false);
      setSnippet('');
      setImportError(null);
      toast.success(t('settings.mcp.page.toast.configImported'));
      if (imported.droppedFields.length) toast.info(t('settings.mcp.page.import.dropped', { fields: imported.droppedFields.join(', ') }));
      if (imported.credentials.length) toast.info(t('settings.mcp.page.import.credentials'));
    } catch (failure) {
      setImportError(failure instanceof McpImportError
        ? t(`settings.mcp.page.import.${failure.code}`, { key: failure.key ?? '' })
        : t('settings.mcp.page.import.invalid'));
    }
  };

  const handlePasteImportClipboard = async () => {
    try {
      const text = await readClipboardText();
      setSnippet(text);
      setImportError(null);
    } catch (error) {
      setImportError(problemMessage(error, t('settings.mcp.page.toast.clipboardReadFailed')));
    }
  };

  const status: McpRuntimeStatus = created ? getMcpServerStatus(statusEntry) : 'unapplied';
  const credentials = draft.transport.type === 'stdio'
    ? draft.transport.envCredentialRefs ?? {}
    : draft.transport.headerCredentialRefs ?? {};
  const transportLabel = draft.transport.type === 'stdio'
    ? t('settings.mcp.page.transport.local')
    : draft.transport.type === 'sse'
      ? t('settings.mcp.page.transport.remote')
      : REMOTE_TRANSPORT_LABELS.http;
  const probeFailure = statusEntry?.probe?.status === 'failed' ? statusEntry.probe.error.detail : undefined;
  const statusMessage = statusDescription(status, probeFailure, t);
  const statusPill = statusPillProps(status, draft.enabled, t);
  const failedWorkers = applyResult ? applyResult.workers.filter((worker) => worker.outcome === 'failed') : [];
  const applyStatusLabel = applyResult
    ? applyResult.status === 'applied'
      ? t('settings.plugins.apply.applied')
      : applyResult.status === 'partial'
        ? t('settings.plugins.apply.partial', { failedCount: failedWorkers.length })
        : applyResult.status === 'failed'
          ? t('settings.plugins.apply.failed')
          : t('settings.plugins.apply.noActiveWorkers')
    : null;

  return (
    <>
      <SettingsPageLayout
        title={isNew ? t('settings.mcp.page.header.newServer') : draft.label || initial.serverId}
        titleLeading={(
          <SettingsBackButton
            label={t('settings.mcp.page.back')}
            onClick={handleCancel}
          />
        )}
        titleAccessory={created ? <SettingsCardPill tone={statusPill.tone}>{statusPill.label}</SettingsCardPill> : undefined}
        description={isNew ? t('settings.mcp.page.header.configureNewServer') : t('settings.mcp.page.header.transport', { type: transportLabel })}
        headerEnd={!isNew && initial.managed !== false ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={connected ? 'outline' : 'default'}
              size="xs"
              onClick={() => void handleConnectionAction()}
              disabled={busy}
            >
              {busy ? t('settings.mcp.page.actions.working') : connected ? t('settings.mcp.page.actions.disconnect') : t('settings.mcp.page.actions.connect')}
            </Button>
            {connected ? (
              <Button variant="ghost" size="xs" className=" gap-1 text-muted-foreground" onClick={() => void handleTestConnection()} disabled={busy || !draft.enabled}>
                {busy ? t('settings.mcp.page.actions.testing') : t('settings.mcp.page.actions.test')}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="icon"
              className={cn(SETTINGS_ICON_BUTTON_CLASS, 'hover:text-[var(--status-error)]')}
              onClick={() => setDeleteOpen(true)}
              disabled={busy}
              aria-label={t('settings.common.actions.delete')}
              title={t('settings.common.actions.delete')}
            >
              <Icon name="delete-bin" className="size-4" />
            </Button>
          </div>
        ) : undefined}
        onBlurCapture={autosave.onBlurCapture}
      >
        {error ? (
          <p role="alert" className="mb-4 typography-meta text-[var(--status-error)]">{error}</p>
        ) : null}

        {created && applyResult ? (
          <SettingsSection divider={false}>
            <div role="status" className="space-y-1">
              <p className={SETTINGS_FIELD_LABEL_CLASS}>{t('settings.mcp.page.status.runtimeStatus')}</p>
              <p className={SETTINGS_HELPER_CLASS}>{applyStatusLabel}</p>
              {failedWorkers.map((worker) => (
                <p key={worker.worker.rootSessionId} className="typography-micro text-[var(--status-error)]">
                  {worker.error.detail}
                </p>
              ))}
              {applyResult.status === 'partial' || applyResult.status === 'failed' ? (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  onClick={() => void retryApply()}
                >
                  {t('settings.mcp.sidebar.actions.refreshStatusTitle')}
                </Button>
              ) : null}
            </div>
          </SettingsSection>
        ) : null}

        {created && (status === 'unavailable' || status === 'ready') ? (
          <SettingsSection divider={false}>
            <div className={cn(
              'rounded-lg border p-3',
              status === 'unavailable'
                ? 'border-[var(--status-error)]/30 bg-[var(--status-error)]/5'
                : 'border-[var(--status-success)]/30 bg-[var(--status-success)]/5',
            )}>
              <div className="space-y-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className={SETTINGS_FIELD_LABEL_CLASS}>{t('settings.mcp.page.status.runtimeStatus')}</span>
                    <SettingsCardPill tone={statusPill.tone}>{statusPill.label}</SettingsCardPill>
                  </div>
                  <p className="typography-meta text-muted-foreground">{statusMessage}</p>
                </div>
                {status === 'unavailable' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="outline" size="xs" onClick={() => void handleTestConnection()} disabled={busy || !draft.enabled}>
                      {busy ? t('settings.mcp.page.actions.testing') : t('settings.mcp.page.actions.testConnection')}
                    </Button>
                  </div>
                ) : null}
                {probe ? <p role="status" className="typography-meta text-muted-foreground">{probe}</p> : null}
              </div>
            </div>
          </SettingsSection>
        ) : null}
        {isReadOnly ? (
          <div className="mb-4 rounded-md border border-border/40 bg-muted/30 px-3 py-2 typography-meta text-muted-foreground">
            {t('settings.mcp.page.unmanagedNotice')}
          </div>
        ) : null}
        <McpServerSection
          draft={draft}
          setDraft={setDraft}
          isNew={isNew}
          isReadOnly={isReadOnly}
          busy={busy}
          requestSave={requestSave}
          onImport={() => { setImportOpen(true); setImportError(null); }}
        />

        <McpConnectionSection
          draft={draft}
          setDraft={setDraft}
          updateTransport={updateTransport}
          isReadOnly={isReadOnly}
          busy={busy}
        />

        {initial.managed === false ? null : (
          <SettingsSection
            title={draft.transport.type === 'stdio' ? t('settings.mcp.page.env.title') : t('settings.mcp.page.advanced.requestHeaders')}
            description={draft.transport.type === 'stdio' ? t('settings.mcp.page.env.description') : undefined}
            settingsItem={draft.transport.type === 'stdio' ? 'mcp.environment' : 'mcp.headers'}
            titleAccessory={Object.keys(credentials).length > 0 ? (
              <span className="typography-micro font-normal text-muted-foreground">({Object.keys(credentials).length})</span>
            ) : null}
          >
            <McpCredentialEditor
              kind={draft.transport.type === 'stdio' ? 'environment' : 'headers'}
              references={credentials}
              bearerReference={draft.transport.type === 'stdio' ? undefined : draft.transport.credentialRef}
              {...credentialEditor}
            />
          </SettingsSection>
        )}

        {created && draft.transport.type !== 'stdio' ? (
          <SettingsSection title={t('settings.mcp.page.advanced.oauth')} settingsItem="mcp.advanced">
            <McpOAuthSignIn
              serverId={initial.serverId}
              directory={directory}
              onConnected={() => useMcpStore.getState().reconnect(initial.serverId, directory)}
            />
          </SettingsSection>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pb-8">
          {!created ? (
            <>
              <Button onClick={() => void handleCreate()} disabled={busy} size="xs">
                {busy ? t('settings.common.actions.saving') : t('settings.common.actions.create')}
              </Button>
              <Button variant="ghost" onClick={handleCancel} disabled={busy} size="xs">
                {t('settings.common.actions.cancel')}
              </Button>
            </>
          ) : null}
          {isNew || initial.managed === false ? null : (
            <Button variant="ghost" size="xs" className=" text-[var(--status-error)] hover:text-[var(--status-error)]" onClick={() => setDeleteOpen(true)} disabled={busy}>
              <Icon name="delete-bin" className="size-3.5" />
              {t('settings.common.actions.delete')}
            </Button>
          )}
        </div>
      </SettingsPageLayout>

      <Dialog
        open={importOpen}
        onOpenChange={(open) => {
          setImportOpen(open);
          if (!open) {
            setSnippet('');
            setImportError(null);
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.mcp.page.importDialog.title')}</DialogTitle>
            <DialogDescription>{t('settings.mcp.page.importDialog.description')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Textarea
              value={snippet}
              onChange={(event) => { setSnippet(event.target.value); setImportError(null); }}
              rows={8}
              className="font-mono typography-meta"
              spellCheck={false}
              data-bwignore="true"
              data-1p-ignore="true"
            />
            {importError ? <p className="typography-micro text-[var(--status-error)]">{importError}</p> : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="xs" className=" gap-1" onClick={() => void handlePasteImportClipboard()} type="button">
                <Icon name="clipboard" className="size-3.5" />
                {t('settings.mcp.page.importDialog.pasteFromClipboard')}
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setImportOpen(false)} className="text-foreground">
              {t('settings.common.actions.cancel')}
            </Button>
            <Button onClick={handleImport} disabled={!snippet.trim()} size="sm">
              {t('settings.common.actions.import')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteOpen} onOpenChange={(open) => { if (!open && !deleting) setDeleteOpen(false); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.mcp.page.deleteDialog.title', { name: draft.label })}</DialogTitle>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setDeleteOpen(false)} disabled={deleting}>
              {t('settings.common.actions.cancel')}
            </Button>
            <Button variant="destructive" size="sm" onClick={() => void handleDelete()} disabled={deleting}>
              {deleting ? t('settings.mcp.page.actions.deleting') : t('settings.common.actions.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

export const McpPage: React.FC = () => {
  const directory = useSettingsDirectory();
  const selected = useMcpConfigStore(state => state.selectedMcpName);
  const draft = useMcpConfigStore(state => state.mcpDraft);
  const stored = useMcpConfigStore(state => selected ? state.getMcpByName(selected, directory) : undefined);
  const runtimeKey = React.useSyncExternalStore(subscribeRuntimeEndpointChanged, getRuntimeKey, getRuntimeKey);
  if (!selected || (!stored && !draft)) return <McpGrid />;
  const initial = stored ?? draft;
  return initial ? <McpEditor key={`${runtimeKey}:${directory}:${selected}`} initial={initial} directory={directory} isNew={!stored} /> : <McpGrid />;
};
