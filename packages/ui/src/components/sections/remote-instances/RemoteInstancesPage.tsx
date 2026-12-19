import { rankByQuery } from '@/lib/search/fuzzySearch';
import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SettingsSection, SettingsFieldRow } from '@/components/sections/shared/SettingsSection';
import { useDesktopSshStore } from '@/stores/useDesktopSshStore';
import { useUIStore } from '@/stores/useUIStore';
import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import { desktopSshLogsClear, desktopSshLogs, type DesktopSshInstance } from '@/lib/desktopSsh';
import { desktopHostsGet, getDesktopHostApiUrl, normalizeHostUrl } from '@/lib/desktopHosts';
import { isDesktopLocalOriginActive, isDesktopShell } from '@/lib/desktop';
import { switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { runtimeKeyForDesktopHost } from '@/lib/desktopCurrentHost';
import { useDurationTickerNow } from '@/hooks/useDurationTicker';
import { useSshConfirmation } from './useSshConfirmation';
import { SshAdvancedSettings } from './SshAdvancedSettings';
import { DevicePairingSettings } from './DevicePairingSettings';
import { DirectHostSettings } from './DirectHostSettings';
import { SshAddDialog, SshPatternDialog } from './SshAddDialogs';
import { SshConnectionSection } from './SshConnectionSection';
import { SshInstanceFields } from './SshInstanceFields';
import { SshInstanceList } from './SshInstanceList';
import { SshLogsDialog } from './SshLogsDialog';
import {
  randomPort,
  isPortInUseError,
  isConnectingPhase,
  type ErrorRemedy,
  suggestConcreteHost,
  formatLogLine,
  normalizeForSave,
} from './sshInstance';

export const RemoteInstancesPage: React.FC = () => {
  const { t } = useI18n();
  const showInstanceManagement = isDesktopShell();
  const instances = useDesktopSshStore((state) => state.instances);
  const statusesById = useDesktopSshStore((state) => state.statusesById);
  const importCandidates = useDesktopSshStore((state) => state.importCandidates);
  const isLoading = useDesktopSshStore((state) => state.isLoading);
  const isImportsLoading = useDesktopSshStore((state) => state.isImportsLoading);
  const isSaving = useDesktopSshStore((state) => state.isSaving);
  const error = useDesktopSshStore((state) => state.error);
  const load = useDesktopSshStore((state) => state.load);
  const loadImports = useDesktopSshStore((state) => state.loadImports);
  const refreshStatuses = useDesktopSshStore((state) => state.refreshStatuses);
  const upsertInstance = useDesktopSshStore((state) => state.upsertInstance);
  const createFromCommand = useDesktopSshStore((state) => state.createFromCommand);
  const removeInstance = useDesktopSshStore((state) => state.removeInstance);
  const connect = useDesktopSshStore((state) => state.connect);
  const disconnect = useDesktopSshStore((state) => state.disconnect);
  const retry = useDesktopSshStore((state) => state.retry);

  const selectedId = useUIStore((state) => state.settingsRemoteInstancesSelectedId);
  const setSelectedId = useUIStore((state) => state.setSettingsRemoteInstancesSelectedId);
  const setSettingsDialogOpen = useUIStore((state) => state.setSettingsDialogOpen);
  const { confirm: confirmSsh, dialog: sshConfirmationDialog } = useSshConfirmation(selectedId);

  const selectedInstance = React.useMemo(() => {
    if (!selectedId) return null;
    return instances.find((instance) => instance.id === selectedId) || null;
  }, [instances, selectedId]);

  const [draft, setDraft] = React.useState<DesktopSshInstance | null>(null);
  const [logDialogOpen, setLogDialogOpen] = React.useState(false);
  const [logDialogLoading, setLogDialogLoading] = React.useState(false);
  const [logDialogError, setLogDialogError] = React.useState<string | null>(null);
  const [logDialogLines, setLogDialogLines] = React.useState<string[]>([]);
  const [patternHost, setPatternHost] = React.useState<string | null>(null);
  const [patternDestination, setPatternDestination] = React.useState('');
  const [patternCreating, setPatternCreating] = React.useState(false);
  const [isPrimaryActionPending, setIsPrimaryActionPending] = React.useState(false);
  const [isRetryPending, setIsRetryPending] = React.useState(false);
  const [sshAddDialogOpen, setSshAddDialogOpen] = React.useState(false);
  const [sshAddMode, setSshAddMode] = React.useState<'saved' | 'manual'>('saved');
  const [sshHostSearch, setSshHostSearch] = React.useState('');
  const [sshCommandDraft, setSshCommandDraft] = React.useState('');
  const [sshNameDraft, setSshNameDraft] = React.useState('');
  const [advancedOpen, setAdvancedOpen] = React.useState(false);

  React.useEffect(() => {
    void load();
    void loadImports();
  }, [load, loadImports]);

  const createSshInstanceFromDialog = React.useCallback(async () => {
    const command = sshCommandDraft.trim();
    if (!command) {
      toast.error(t('settings.remoteInstances.page.toast.sshCommandRequired'));
      return;
    }
    const id = `ssh-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    try {
      await createFromCommand(id, command, sshNameDraft.trim() || t('settings.remoteInstances.sidebar.newSshInstanceName'));
      setSelectedId(id);
      setSshAddDialogOpen(false);
      setSshCommandDraft('');
      setSshNameDraft('');
      toast.success(t('settings.remoteInstances.page.toast.instanceCreated'));
    } catch (error) {
      toast.error(t('settings.remoteInstances.sidebar.toast.createFailed'), {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }, [createFromCommand, setSelectedId, sshCommandDraft, sshNameDraft, t]);

  const openSshAddDialog = React.useCallback(() => {
    setSshHostSearch('');
    setSshAddMode(importCandidates.length > 0 ? 'saved' : 'manual');
    setSshAddDialogOpen(true);
  }, [importCandidates.length]);

  React.useEffect(() => {
    setDraft(selectedInstance);
  }, [selectedInstance]);

  React.useEffect(() => {
    setAdvancedOpen(false);
  }, [selectedId]);

  React.useEffect(() => {
    if (!selectedId) {
      return;
    }
    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      void refreshStatuses();
    }, 2_000);
    return () => {
      window.clearInterval(interval);
    };
  }, [refreshStatuses, selectedId]);

  const status = selectedId ? statusesById[selectedId] : null;
  const statusPhase = status?.phase;
  const isReady = statusPhase === 'ready';
  const isReconnecting = statusPhase === 'degraded';
  const clockMs = useDurationTickerNow(isReconnecting);
  const isConnecting = isConnectingPhase(statusPhase);
  const isBusy = isConnecting || isReconnecting;
  const canDisconnect = isReady || isBusy;
  const statusAgeMs = status ? Math.max(0, clockMs - status.updatedAtMs) : 0;
  const reconnectAppearsStuck = isReconnecting && statusAgeMs > 12_000;
  const retrySpinning = isConnecting || (isReconnecting && !reconnectAppearsStuck);

  const hasChanges = React.useMemo(() => {
    if (!draft || !selectedInstance) return false;
    return JSON.stringify(draft) !== JSON.stringify(selectedInstance);
  }, [draft, selectedInstance]);

  const updateDraft = React.useCallback((updater: (current: DesktopSshInstance) => DesktopSshInstance) => {
    setDraft((current) => (current ? updater(current) : current));
  }, []);

  const handleSave = React.useCallback(async () => {
    if (!draft) return;
    const normalized = normalizeForSave(draft);

    if (!normalized.sshCommand.trim()) {
      toast.error(t('settings.remoteInstances.page.toast.sshCommandRequired'));
      return;
    }

    if (normalized.remoteOhpichamber.mode === 'external' && !normalized.remoteOhpichamber.preferredPort) {
      toast.error(t('settings.remoteInstances.page.validation.externalPortRequired'));
      setAdvancedOpen(true);
      return;
    }

    if (
      normalized.auth.sshPassword?.enabled &&
      normalized.auth.sshPassword.value?.trim() &&
      normalized.auth.sshPassword.store !== 'settings'
    ) {
      const store = await confirmSsh('settings.remoteInstances.page.confirm.storeSshPasswordPlaintext');
      if (store === null) return;
      normalized.auth.sshPassword.store = store ? 'settings' : 'never';
      if (!store) {
        normalized.auth.sshPassword.value = undefined;
      }
    }

    if (
      normalized.auth.ohpichamberPassword?.enabled &&
      normalized.auth.ohpichamberPassword.value?.trim() &&
      normalized.auth.ohpichamberPassword.store !== 'settings'
    ) {
      const store = await confirmSsh('settings.remoteInstances.page.confirm.storeUiPasswordPlaintext');
      if (store === null) return;
      normalized.auth.ohpichamberPassword.store = store ? 'settings' : 'never';
      if (!store) {
        normalized.auth.ohpichamberPassword.value = undefined;
      }
    }

    try {
      await upsertInstance(normalized);
      toast.success(t('settings.remoteInstances.page.toast.instanceSaved'));
    } catch (error) {
      toast.error(t('settings.remoteInstances.page.toast.saveFailed'), {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }, [confirmSsh, draft, t, upsertInstance]);

  const createImportedInstance = React.useCallback(
    async (host: string, destination: string): Promise<boolean> => {
      const id = `ssh-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      try {
        await createFromCommand(id, `ssh ${destination}`, host);
        setSelectedId(id);
        toast.success(t('settings.remoteInstances.page.toast.instanceCreated'));
        return true;
      } catch (error) {
        toast.error(t('settings.remoteInstances.sidebar.toast.createFailed'), {
          description: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
    [createFromCommand, setSelectedId, t],
  );

  const closePatternDialog = React.useCallback(() => {
    if (patternCreating) {
      return;
    }
    setPatternHost(null);
    setPatternDestination('');
  }, [patternCreating]);

  const handleImportCandidate = React.useCallback(
    (host: string, pattern: boolean) => {
      setSshAddDialogOpen(false);
      if (pattern) {
        setPatternHost(host);
        setPatternDestination(suggestConcreteHost(host));
        return;
      }
      void createImportedInstance(host, host);
    },
    [createImportedInstance],
  );

  const filteredImportCandidates = React.useMemo(
    () => rankByQuery(importCandidates, sshHostSearch, (candidate) => [candidate.host, candidate.sshCommand]),
    [importCandidates, sshHostSearch],
  );

  const openInstance = React.useCallback(async (instanceId: string) => {
    const config = await desktopHostsGet().catch(() => null);
    const host = config?.hosts.find((entry) => entry.id === instanceId);
    const apiBaseUrl = host ? normalizeHostUrl(getDesktopHostApiUrl(host)) : null;
    if (!host || !apiBaseUrl) {
      toast.error(t('settings.remoteInstances.page.toast.instanceUrlUnavailable'));
      return;
    }
    switchRuntimeEndpoint({
      apiBaseUrl,
      clientToken: host.clientToken || null,
      requestHeaders: host.requestHeaders || null,
      runtimeKey: runtimeKeyForDesktopHost(host),
      sshForwarded: host.sshForwarded === true,
    });
    setSettingsDialogOpen(false);
  }, [setSettingsDialogOpen, t]);

  const handlePatternCreate = React.useCallback(async () => {
    const host = patternHost;
    const destination = patternDestination.trim();
    if (!host) {
      return;
    }
    if (!destination) {
      toast.error(t('settings.remoteInstances.page.toast.destinationRequired'));
      return;
    }

    setPatternCreating(true);
    try {
      const created = await createImportedInstance(host, destination);
      if (created) {
        setPatternHost(null);
        setPatternDestination('');
      }
    } finally {
      setPatternCreating(false);
    }
  }, [createImportedInstance, patternDestination, patternHost, t]);

  const connectWithPortRecovery = React.useCallback(async () => {
    if (!selectedInstance) return;
    try {
      await connect(selectedInstance.id);
      return;
    } catch (error) {
      if (!isPortInUseError(error)) {
        throw error;
      }

      const allow = await confirmSsh(
        'settings.remoteInstances.sidebar.confirm.localPortInUseRetry',
        'settings.remoteInstances.sidebar.actions.retry',
      );
      if (!allow) {
        throw error;
      }

      const nextInstance: DesktopSshInstance = {
        ...selectedInstance,
        localForward: {
          ...selectedInstance.localForward,
          preferredLocalPort: randomPort(),
        },
      };

      await upsertInstance(nextInstance);
      await connect(nextInstance.id);
      toast.success(t('settings.remoteInstances.sidebar.toast.retriedWithRandomPort'));
    }
  }, [confirmSsh, connect, selectedInstance, t, upsertInstance]);

  const uiPasswordRef = React.useRef<HTMLInputElement | null>(null);
  const remotePortRef = React.useRef<HTMLDivElement | null>(null);

  const applyErrorRemedy = React.useCallback(async (remedy: ErrorRemedy) => {
    if (!selectedInstance) return;

    if (remedy === 'localPort') {
      const nextInstance: DesktopSshInstance = {
        ...selectedInstance,
        localForward: {
          ...selectedInstance.localForward,
          preferredLocalPort: randomPort(),
        },
      };
      try {
        await upsertInstance(nextInstance);
        await connect(nextInstance.id);
        toast.success(t('settings.remoteInstances.sidebar.toast.retriedWithRandomPort'));
      } catch (error) {
        toast.error(t('settings.remoteInstances.page.toast.connectFailed'), {
          description: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    setAdvancedOpen(true);
    window.setTimeout(() => {
      if (remedy === 'uiPassword') {
        uiPasswordRef.current?.focus();
        return;
      }
      remotePortRef.current?.scrollIntoView({ block: 'center' });
    }, 0);
  }, [connect, selectedInstance, t, upsertInstance]);

  const readLogsForInstance = React.useCallback(async (id: string) => {
    const lines = await desktopSshLogs(id, 600);
    return lines.map((line) => formatLogLine(line));
  }, []);

  const handleOpenLogs = React.useCallback(async () => {
    if (!draft) return;
    setLogDialogOpen(true);
    setLogDialogLoading(true);
    setLogDialogError(null);
    try {
      const lines = await readLogsForInstance(draft.id);
      setLogDialogLines(lines);
    } catch (error) {
      setLogDialogLines([]);
      setLogDialogError(error instanceof Error ? error.message : String(error));
    } finally {
      setLogDialogLoading(false);
    }
  }, [draft, readLogsForInstance]);

  React.useEffect(() => {
    if (!logDialogOpen || !draft) {
      return;
    }

    let disposed = false;
    const run = async () => {
      try {
        const lines = await readLogsForInstance(draft.id);
        if (!disposed) {
          setLogDialogLines(lines);
          setLogDialogError(null);
        }
      } catch (error) {
        if (!disposed) {
          setLogDialogError(error instanceof Error ? error.message : String(error));
        }
      }
    };

    void run();
    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      void run();
    }, 1_000);

    return () => {
      disposed = true;
      window.clearInterval(interval);
    };
  }, [draft, logDialogOpen, readLogsForInstance]);

  const logLinesText = React.useMemo(() => logDialogLines.join('\n'), [logDialogLines]);

  const handleCopyAllLogs = React.useCallback(() => {
    if (!logLinesText.trim()) {
      toast.error(t('settings.remoteInstances.page.toast.noLogsToCopy'));
      return;
    }
    void copyTextToClipboard(logLinesText).then((result) => {
      if (result.ok) {
        toast.success(t('settings.remoteInstances.page.toast.logsCopied'));
      }
    });
  }, [logLinesText, t]);

  const handleClearLogs = React.useCallback(async () => {
    if (!draft) {
      return;
    }
    try {
      await desktopSshLogsClear(draft.id);
      setLogDialogLines([]);
      toast.success(t('settings.remoteInstances.page.toast.logsCleared'));
    } catch (error) {
      toast.error(t('settings.remoteInstances.page.toast.clearLogsFailed'), {
        description: error instanceof Error ? error.message : String(error),
      });
    }
  }, [draft, t]);

  const handlePrimaryConnectionAction = React.useCallback(() => {
    if (!draft) {
      return;
    }

    if (!canDisconnect && draft.remoteOhpichamber.mode === 'external' && !draft.remoteOhpichamber.preferredPort) {
      toast.error(t('settings.remoteInstances.page.validation.externalPortRequired'));
      setAdvancedOpen(true);
      return;
    }

    setIsPrimaryActionPending(true);
    const operation = canDisconnect ? disconnect(draft.id) : connectWithPortRecovery();
    void operation
      .catch((error) => {
        const key = canDisconnect
          ? (isReady
            ? 'settings.remoteInstances.page.toast.disconnectFailed'
            : 'settings.remoteInstances.page.toast.cancelConnectionFailed')
          : 'settings.remoteInstances.page.toast.connectFailed';
        toast.error(t(key), {
          description: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        setIsPrimaryActionPending(false);
      });
  }, [canDisconnect, connectWithPortRecovery, disconnect, draft, isReady, t]);

  const handleRetryAction = React.useCallback(() => {
    if (!draft) {
      return;
    }

    if (isConnecting) {
      return;
    }

    setIsRetryPending(true);
    const operation = isReconnecting
      ? disconnect(draft.id).then(() => connectWithPortRecovery())
      : retry(draft.id);

    void operation
      .catch((error) => {
        toast.error(t('settings.remoteInstances.page.toast.retryFailed'), {
          description: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        setIsRetryPending(false);
      });
  }, [connectWithPortRecovery, disconnect, draft, isConnecting, isReconnecting, retry, t]);

  const retryButtonLabel = isConnecting
    ? t('settings.remoteInstances.page.actions.connecting')
    : isReconnecting
      ? reconnectAppearsStuck
        ? t('settings.remoteInstances.page.actions.reconnectNow')
        : t('settings.remoteInstances.page.actions.reconnecting')
      : t('settings.remoteInstances.sidebar.actions.retry');

  const canRetry =
    !isPrimaryActionPending &&
    !isRetryPending &&
    (statusPhase === 'error' || statusPhase === 'idle' || !statusPhase || (isReconnecting && reconnectAppearsStuck)) &&
    !isConnecting;

  const primaryButtonLabel = isReady
    ? t('settings.remoteInstances.sidebar.actions.disconnect')
    : canDisconnect
      ? t('settings.remoteInstances.page.actions.cancel')
      : t('settings.remoteInstances.sidebar.actions.connect');

  const toggleListConnection = (id: string, ready: boolean) => {
    const op = ready ? disconnect(id) : connect(id);
    void op.catch((err) => toast.error(ready ? t('settings.remoteInstances.sidebar.toast.disconnectFailed') : t('settings.remoteInstances.sidebar.toast.connectFailed'), {
      description: err instanceof Error ? err.message : String(err),
    }));
  };

  const removeListInstance = (id: string) => {
    const ok = window.confirm(t('settings.remoteInstances.page.confirm.removeInstance'));
    if (!ok) return;
    void removeInstance(id).catch((err) => toast.error(t('settings.remoteInstances.page.toast.removeInstanceFailed'), {
      description: err instanceof Error ? err.message : String(err),
    }));
  };

  if (!draft) {
    return (
      <SettingsPageLayout title={t('settings.page.remoteInstances.title')}>
        <SettingsSection title={t('settings.layout.general.network.title')}>
          <SettingsFieldRow label={t(isDesktopShell() && isDesktopLocalOriginActive()
            ? 'settings.hostNetwork.localEntry'
            : 'settings.hostNetwork.remoteEntry')}>
            <Button type="button" variant="outline" size="xs"
              onClick={() => useUIStore.getState().openSettingsAt('general', 'sessions.desktop-ui-password')}>
              {t('settings.hostNetwork.entry')}
            </Button>
          </SettingsFieldRow>
        </SettingsSection>
        <DevicePairingSettings />
        {showInstanceManagement && <DirectHostSettings />}
        {showInstanceManagement ? (
          <SshInstanceList
            instances={instances}
            statusesById={statusesById}
            isLoading={isLoading}
            importCount={importCandidates.length}
            onAdd={openSshAddDialog}
            onOpen={openInstance}
            onToggleConnection={toggleListConnection}
            onEdit={setSelectedId}
            onRemove={removeListInstance}
          />
        ) : null}

        {showInstanceManagement ? (
          <SshAddDialog
            open={sshAddDialogOpen}
            onOpenChange={setSshAddDialogOpen}
            mode={sshAddMode}
            onModeChange={setSshAddMode}
            search={sshHostSearch}
            onSearchChange={setSshHostSearch}
            isImportsLoading={isImportsLoading}
            importCount={importCandidates.length}
            candidates={filteredImportCandidates}
            onImport={handleImportCandidate}
          >
            <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void createSshInstanceFromDialog(); }}>
              <Input className="h-8" value={sshNameDraft} onChange={(event) => setSshNameDraft(event.target.value)} placeholder={t('settings.remoteInstances.page.field.nicknamePlaceholder')} disabled={isSaving} />
              <Input className="h-8" value={sshCommandDraft} onChange={(event) => setSshCommandDraft(event.target.value)} placeholder={t('settings.remoteInstances.page.field.sshCommandPlaceholder')} disabled={isSaving} autoFocus />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" size="xs" className="!font-normal" onClick={() => setSshAddDialogOpen(false)} disabled={isSaving}>{t('settings.common.actions.cancel')}</Button>
                <Button type="submit" size="xs" className="!font-normal" disabled={isSaving || !sshCommandDraft.trim()}>{t('settings.common.actions.create')}</Button>
              </div>
            </form>
          </SshAddDialog>
        ) : null}

        <SshPatternDialog host={patternHost} onClose={closePatternDialog}>
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              handlePatternCreate();
            }}
          >
            <Input
              value={patternDestination}
              onChange={(event) => setPatternDestination(event.target.value)}
              placeholder={t('settings.remoteInstances.page.patternDialog.destinationPlaceholder')}
              autoFocus
            />
            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="outline" size="xs" className="!font-normal" onClick={closePatternDialog} disabled={patternCreating}>
                {t('settings.common.actions.cancel')}
              </Button>
              <Button type="submit" size="xs" className="!font-normal" disabled={patternCreating}>
                {t('settings.remoteInstances.page.actions.create')}
              </Button>
            </div>
          </form>
        </SshPatternDialog>
      </SettingsPageLayout>
    );
  }

  const instanceTitle = draft.nickname?.trim() || draft.sshParsed?.destination || draft.id;

  const removeSelectedInstance = () => {
    const ok = window.confirm(t('settings.remoteInstances.page.confirm.removeInstance'));
    if (!ok) return;
    void removeInstance(draft.id)
      .then(() => {
        setSelectedId(null);
        toast.success(t('settings.remoteInstances.page.toast.instanceRemoved'));
      })
      .catch((err) => {
        toast.error(t('settings.remoteInstances.page.toast.removeInstanceFailed'), {
          description: err instanceof Error ? err.message : String(err),
        });
      });
  };

  return (
    <Dialog open={Boolean(draft)} onOpenChange={(open) => { if (!open) setSelectedId(null); }}>
      <DialogContent className="@container sm:max-w-4xl max-h-[90vh] overflow-auto">
        <SshConnectionSection
          instanceTitle={instanceTitle}
          status={status}
          reconnectAppearsStuck={reconnectAppearsStuck}
          canDisconnect={canDisconnect}
          actionPending={isPrimaryActionPending || isRetryPending}
          primaryButtonLabel={primaryButtonLabel}
          canRetry={canRetry}
          retrySpinning={retrySpinning}
          retryButtonLabel={retryButtonLabel}
          onPrimaryAction={handlePrimaryConnectionAction}
          onRetry={handleRetryAction}
          onOpenLogs={handleOpenLogs}
          onRemove={removeSelectedInstance}
          onApplyRemedy={applyErrorRemedy}
        />

        <SshInstanceFields draft={draft} updateDraft={updateDraft} />

        <SshAdvancedSettings
          key={draft.id}
          draft={draft}
          updateDraft={updateDraft}
          advancedOpen={advancedOpen}
          setAdvancedOpen={setAdvancedOpen}
          uiPasswordRef={uiPasswordRef}
          remotePortRef={remotePortRef}
        />

        <div className="border-t border-edge py-8">
          <div className="flex items-center gap-2">
            <Button type="button" size="xs" className="!font-normal" onClick={() => void handleSave()} disabled={!hasChanges || isSaving}>
              {t('settings.common.actions.saveChanges')}
            </Button>
            {status?.localUrl ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="!font-normal"
                  onClick={() => {
                    void copyTextToClipboard(status.localUrl || '').then((result) => {
                      if (result.ok) {
                        toast.success(t('settings.remoteInstances.page.toast.localUrlCopied'));
                      }
                    });
                  }}
                >
                  <Icon name="file-copy" className="h-3.5 w-3.5" />
                  {t('settings.remoteInstances.page.actions.copyLocalUrl')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="!font-normal"
                  onClick={() => {
                    if (draft) void openInstance(draft.id);
                  }}
                >
                  <Icon name="external-link" className="h-3.5 w-3.5" />
                  {t('settings.remoteInstances.page.actions.open')}
                </Button>
              </>
            ) : null}
            {error ? <div className="ms-auto typography-meta text-[var(--status-error)]">{error}</div> : null}
          </div>
        </div>

        {sshConfirmationDialog}

        <SshLogsDialog
          open={logDialogOpen}
          onOpenChange={setLogDialogOpen}
          description={draft?.nickname?.trim() || draft?.sshParsed?.destination || draft?.id || t('settings.remoteInstances.page.logsDialog.selectedInstanceFallback')}
          lines={logDialogLines}
          loading={logDialogLoading}
          error={logDialogError}
          canCopy={Boolean(logLinesText.trim())}
          onCopy={handleCopyAllLogs}
          onClear={handleClearLogs}
        />
      </DialogContent>
    </Dialog>
  );
};
