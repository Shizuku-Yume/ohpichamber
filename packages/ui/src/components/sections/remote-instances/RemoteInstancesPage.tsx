import { rankByQuery } from '@/lib/search/fuzzySearch';
import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import {
  SettingsSection,
  SettingsFieldRow,
  SettingsChipGroup,
  SETTINGS_PAGE_TITLE_CLASS,
  SETTINGS_WIDTH_SELECT_CLASS,
  SETTINGS_WIDTH_SHORT_TEXT_CLASS,
  SETTINGS_WIDTH_LONG_TEXT_CLASS,
  SETTINGS_SPACE_ROW_CLASS,
} from '@/components/sections/shared/SettingsSection';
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
import { Spinner } from '@/components/ui/spinner';
import { useSshConfirmation } from './useSshConfirmation';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { StatusDot } from './StatusDot';
import { SshAdvancedSettings } from './SshAdvancedSettings';
import { DevicePairingSettings } from './DevicePairingSettings';
import { DirectHostSettings } from './DirectHostSettings';
import {
  randomPort,
  isPortInUseError,
  phaseLabelKey,
  isConnectingPhase,
  instanceState,
  instanceStateLabelKey,
  type ErrorRemedy,
  errorRemedy,
  remedyHintKey,
  phaseDotClass,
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
  const currentState = instanceState(statusPhase);
  const currentRemedy = currentState === 'error' ? errorRemedy(status?.detail) : null;
  const currentRemedyHintKey = remedyHintKey(currentRemedy);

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
      normalized.remoteOhpichamber.mode === 'managed' &&
      normalized.remoteOhpichamber.bindHost === '0.0.0.0' &&
      !normalized.auth.ohpichamberPassword?.value?.trim()
    ) {
      toast.error(t('settings.remoteInstances.page.validation.remoteLanNeedsPassword'));
      setAdvancedOpen(true);
      window.setTimeout(() => uiPasswordRef.current?.focus(), 0);
      return;
    }

    if (normalized.localForward.bindHost === '0.0.0.0') {
      const allow = await confirmSsh('settings.remoteInstances.page.confirm.bindAllInterfaces');
      if (!allow) {
        return;
      }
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

    if (
      !canDisconnect &&
      draft.remoteOhpichamber.mode === 'managed' &&
      draft.remoteOhpichamber.bindHost === '0.0.0.0' &&
      !draft.auth.ohpichamberPassword?.value?.trim()
    ) {
      toast.error(t('settings.remoteInstances.page.validation.remoteLanNeedsPassword'));
      setAdvancedOpen(true);
      window.setTimeout(() => uiPasswordRef.current?.focus(), 0);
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
        {showInstanceManagement ? <SettingsSection
          title={t('settings.remoteInstances.sidebar.title')}
          description={t('settings.remoteInstances.sidebar.total', { count: instances.length })}
          headerAction={(
            <Button type="button" size="xs" className="!font-normal" onClick={openSshAddDialog}>
              <Icon name="add" className="h-3.5 w-3.5" />
              {t('settings.remoteInstances.sidebar.actions.addSshInstance')}
            </Button>
          )}
        >
          {isLoading ? (
            <p className="typography-meta text-muted-foreground">{t('settings.remoteInstances.page.state.loadingInstances')}</p>
          ) : instances.length === 0 ? (
            <p className="typography-meta text-muted-foreground">
              {importCandidates.length === 1
                ? t('settings.remoteInstances.page.empty.noInstancesWithOneImport')
                : importCandidates.length > 1
                  ? t('settings.remoteInstances.page.empty.noInstancesWithImports', { count: importCandidates.length })
                  : t('settings.remoteInstances.page.empty.noInstances')}
            </p>
          ) : instances.map((instance) => {
            const instanceStatus = statusesById[instance.id];
            const title = instance.nickname?.trim() || instance.sshParsed?.destination || instance.id;
            const phase = instanceStatus?.phase;
            const ready = phase === 'ready';
            const state = instanceState(phase);
            const failureDetail = state === 'error' ? instanceStatus?.detail : undefined;
            return (
              <div key={instance.id} className="space-y-1.5 py-1.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <StatusDot className={phaseDotClass(phase)} waiting={isConnectingPhase(phase)} />
                      <p className="typography-ui-label text-foreground truncate">{title}</p>
                    </div>
                    <p className="typography-micro text-muted-foreground truncate">
                      {t(instanceStateLabelKey(state))}
                      {state === 'connecting' ? ` · ${t(phaseLabelKey(phase))}` : ''}
                      {ready && instanceStatus?.localUrl ? ` · ${instanceStatus.localUrl}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {ready ? (
                      <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => void openInstance(instance.id)}>
                        <Icon name="external-link" className="h-3.5 w-3.5" />
                        {t('settings.remoteInstances.page.actions.open')}
                      </Button>
                    ) : null}
                    <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => {
                      const op = ready ? disconnect(instance.id) : connect(instance.id);
                      void op.catch((err) => toast.error(ready ? t('settings.remoteInstances.sidebar.toast.disconnectFailed') : t('settings.remoteInstances.sidebar.toast.connectFailed'), {
                        description: err instanceof Error ? err.message : String(err),
                      }));
                    }}>
                      {ready ? <Icon name="stop" className="h-3.5 w-3.5" /> : <Icon name="plug-2" className="h-3.5 w-3.5" />}
                      {ready ? t('settings.remoteInstances.sidebar.actions.disconnect') : t('settings.remoteInstances.sidebar.actions.connect')}
                    </Button>
                    <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => setSelectedId(instance.id)}>
                      <Icon name="pencil" className="h-3.5 w-3.5" />
                      {t('desktopHostSwitcher.actions.edit')}
                    </Button>
                    <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => {
                      const ok = window.confirm(t('settings.remoteInstances.page.confirm.removeInstance'));
                      if (!ok) return;
                      void removeInstance(instance.id).catch((err) => toast.error(t('settings.remoteInstances.page.toast.removeInstanceFailed'), {
                        description: err instanceof Error ? err.message : String(err),
                      }));
                    }}>
                      <Icon name="delete-bin" className="h-3.5 w-3.5" />
                      {t('settings.common.actions.delete')}
                    </Button>
                  </div>
                </div>
                {failureDetail ? (
                  <p dir="auto" className="typography-micro text-[var(--status-error)] break-words">{failureDetail}</p>
                ) : null}
              </div>
            );
          })}
        </SettingsSection> : null}

        {showInstanceManagement ? <Dialog open={sshAddDialogOpen} onOpenChange={setSshAddDialogOpen}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{t('settings.remoteInstances.sidebar.actions.addSshInstance')}</DialogTitle>
              <DialogDescription>{t('settings.remoteInstances.page.addDialog.description')}</DialogDescription>
            </DialogHeader>
            <SettingsChipGroup
              value={sshAddMode}
              onChange={setSshAddMode}
              aria-label={t('settings.remoteInstances.page.addDialog.sourceLabel')}
              options={[
                { value: 'saved', label: t('settings.remoteInstances.page.addDialog.tab.saved') },
                { value: 'manual', label: t('settings.remoteInstances.page.addDialog.tab.manual') },
              ]}
            />
            {sshAddMode === 'saved' ? (
              <div className="space-y-2">
                <Input
                  className="h-8"
                  value={sshHostSearch}
                  onChange={(event) => setSshHostSearch(event.target.value)}
                  placeholder={t('settings.remoteInstances.page.addDialog.searchPlaceholder')}
                  autoFocus
                />
                {isImportsLoading ? (
                  <p className="typography-meta text-muted-foreground">{t('settings.remoteInstances.page.import.loading')}</p>
                ) : importCandidates.length === 0 ? (
                  <p className="typography-meta text-muted-foreground">{t('settings.remoteInstances.page.addDialog.emptySaved')}</p>
                ) : filteredImportCandidates.length === 0 ? (
                  <p className="typography-meta text-muted-foreground">{t('settings.remoteInstances.page.addDialog.searchEmpty')}</p>
                ) : (
                  <ScrollableOverlay outerClassName="max-h-[45vh]">
                    {filteredImportCandidates.map((candidate) => (
                      <div key={`${candidate.source}:${candidate.host}`} className="flex items-center justify-between gap-3 border-b border-[var(--surface-subtle)] py-2.5 last:border-b-0">
                        <div className="min-w-0">
                          <div className="typography-ui-label font-medium text-foreground truncate">
                            {candidate.host}
                            {candidate.pattern ? ` ${t('settings.remoteInstances.page.import.patternSuffix')}` : ''}
                          </div>
                          <div className="typography-meta text-muted-foreground truncate">{candidate.sshCommand}</div>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="!font-normal"
                          onClick={() => void handleImportCandidate(candidate.host, candidate.pattern)}
                        >
                          {t('settings.remoteInstances.page.addDialog.use')}
                        </Button>
                      </div>
                    ))}
                  </ScrollableOverlay>
                )}
              </div>
            ) : (
              <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void createSshInstanceFromDialog(); }}>
                <Input className="h-8" value={sshNameDraft} onChange={(event) => setSshNameDraft(event.target.value)} placeholder={t('settings.remoteInstances.page.field.nicknamePlaceholder')} disabled={isSaving} />
                <Input className="h-8" value={sshCommandDraft} onChange={(event) => setSshCommandDraft(event.target.value)} placeholder={t('settings.remoteInstances.page.field.sshCommandPlaceholder')} disabled={isSaving} autoFocus />
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="outline" size="xs" className="!font-normal" onClick={() => setSshAddDialogOpen(false)} disabled={isSaving}>{t('settings.common.actions.cancel')}</Button>
                  <Button type="submit" size="xs" className="!font-normal" disabled={isSaving || !sshCommandDraft.trim()}>{t('settings.common.actions.create')}</Button>
                </div>
              </form>
            )}
          </DialogContent>
        </Dialog> : null}

        <Dialog
          open={Boolean(patternHost)}
          onOpenChange={(open) => {
            if (!open) {
              closePatternDialog();
            }
          }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{t('settings.remoteInstances.page.patternDialog.title')}</DialogTitle>
              <DialogDescription>
                {patternHost ? t('settings.remoteInstances.page.patternDialog.descriptionWithHost', { host: patternHost }) : t('settings.remoteInstances.page.patternDialog.description')}
              </DialogDescription>
            </DialogHeader>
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
          </DialogContent>
        </Dialog>
      </SettingsPageLayout>
    );
  }

  const instanceTitle = draft.nickname?.trim() || draft.sshParsed?.destination || draft.id;

  return (
    <Dialog open={Boolean(draft)} onOpenChange={(open) => { if (!open) setSelectedId(null); }}>
      <DialogContent className="@container sm:max-w-4xl max-h-[90vh] overflow-auto">
        <div>
          <h1 dir="auto" className={`${SETTINGS_PAGE_TITLE_CLASS} truncate`}>{instanceTitle}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 typography-meta text-muted-foreground">
            <StatusDot className={phaseDotClass(statusPhase)} waiting={isConnectingPhase(statusPhase)} />
            <span className="text-foreground">{t(instanceStateLabelKey(currentState))}</span>
            {currentState === 'connecting' ? <span>{t(phaseLabelKey(statusPhase))}</span> : null}
            {status?.localUrl ? <span className="font-mono text-foreground/80">{status.localUrl}</span> : null}
            {reconnectAppearsStuck ? <span>{t('settings.remoteInstances.page.status.reconnectStale')}</span> : null}
          </div>
        </div>

        <SettingsSection
          title={t('settings.remoteInstances.page.section.actions')}
          info={t('settings.remoteInstances.page.section.actionsDescription')}
          divider={false}
          contentClassName={SETTINGS_SPACE_ROW_CLASS}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant={canDisconnect ? 'outline' : 'default'}
              size="xs"
              className="!font-normal"
              onClick={handlePrimaryConnectionAction}
              disabled={isPrimaryActionPending || isRetryPending}
            >
              {canDisconnect ? <Icon name="stop" className="h-3.5 w-3.5" /> : <Icon name="plug-2" className="h-3.5 w-3.5" />}
              {primaryButtonLabel}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="!font-normal text-foreground/80 hover:bg-transparent hover:text-foreground"
              onClick={handleRetryAction}
              disabled={!canRetry}
            >
              {retrySpinning ? <Spinner className="h-3.5 w-3.5" /> : <Icon name="refresh" className="h-3.5 w-3.5" />}
              {retryButtonLabel}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="!font-normal text-foreground/80 hover:bg-transparent hover:text-foreground"
              onClick={() => {
                void handleOpenLogs();
              }}
            >
              <Icon name="terminal-window" className="h-3.5 w-3.5" />
              {t('settings.remoteInstances.page.actions.logs')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="!font-normal text-status-error/80 hover:bg-transparent hover:text-status-error"
              onClick={() => {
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
              }}
            >
              <Icon name="delete-bin" className="h-3.5 w-3.5" />
              {t('settings.remoteInstances.sidebar.actions.remove')}
            </Button>
          </div>
          {currentState === 'error' && status?.detail ? (
            <div className="space-y-2 rounded-md bg-[var(--status-error-background)] p-3">
              <p dir="auto" className="typography-meta text-[var(--status-error)] break-words">{status.detail}</p>
              {currentRemedyHintKey ? (
                <p className="typography-micro text-muted-foreground">{t(currentRemedyHintKey)}</p>
              ) : null}
              {currentRemedy && !currentRemedyHintKey ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="!font-normal"
                  onClick={() => void applyErrorRemedy(currentRemedy)}
                >
                  {currentRemedy === 'uiPassword'
                    ? t('settings.remoteInstances.page.error.action.setUiPassword')
                    : currentRemedy === 'localPort'
                      ? t('settings.remoteInstances.page.error.action.pickRandomPort')
                      : t('settings.remoteInstances.page.error.action.setRemotePort')}
                </Button>
              ) : null}
            </div>
          ) : null}
          {status?.localUrl ? (
            <div className="flex flex-wrap items-center gap-2 typography-meta text-muted-foreground">
              <span>{t('settings.remoteInstances.page.status.currentLocalUrl')}</span>
              <span dir="ltr" className="font-mono text-foreground/90">{status.localUrl}</span>
            </div>
          ) : null}
        </SettingsSection>

        <SettingsSection
          title={t('settings.remoteInstances.page.section.instance')}
          info={t('settings.remoteInstances.page.section.instanceDescription')}
        >
          <SettingsFieldRow label={t('settings.remoteInstances.page.field.sshCommand')}>
            <Input
              inputSize="compact"
              className={SETTINGS_WIDTH_LONG_TEXT_CLASS}
              value={draft.sshCommand}
              onChange={(event) =>
                updateDraft((current) => ({
                  ...current,
                  sshCommand: event.target.value,
                }))
              }
              placeholder={t('settings.remoteInstances.page.field.sshCommandPlaceholder')}
            />
          </SettingsFieldRow>
          <SettingsFieldRow label={t('settings.remoteInstances.page.field.nickname')}>
            <Input
              inputSize="compact"
              className={SETTINGS_WIDTH_SHORT_TEXT_CLASS}
              value={draft.nickname || ''}
              onChange={(event) =>
                updateDraft((current) => ({
                  ...current,
                  nickname: event.target.value,
                }))
              }
              placeholder={t('settings.remoteInstances.page.field.nicknamePlaceholder')}
            />
          </SettingsFieldRow>
          <SettingsFieldRow
            label={t('settings.remoteInstances.page.field.mode')}
            info={t('settings.remoteInstances.page.field.modeHint')}
          >
            <Select
              value={draft.remoteOhpichamber.mode}
              onValueChange={(value) =>
                updateDraft((current) => ({
                  ...current,
                  remoteOhpichamber: {
                    ...current.remoteOhpichamber,
                    mode: value === 'external' ? 'external' : 'managed',
                  },
                }))
              }
            >
              <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS}>
                <SelectValue>
                  {draft.remoteOhpichamber.mode === 'external'
                    ? t('settings.remoteInstances.page.field.modeExternal')
                    : t('settings.remoteInstances.page.field.modeManaged')}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="managed">{t('settings.remoteInstances.page.field.modeManaged')}</SelectItem>
                <SelectItem value="external">{t('settings.remoteInstances.page.field.modeExternal')}</SelectItem>
              </SelectContent>
            </Select>
          </SettingsFieldRow>

        </SettingsSection>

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

        <Dialog open={logDialogOpen} onOpenChange={setLogDialogOpen}>
          <DialogContent className="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>{t('settings.remoteInstances.page.logsDialog.title')}</DialogTitle>
              <DialogDescription>
                {draft?.nickname?.trim() || draft?.sshParsed?.destination || draft?.id || t('settings.remoteInstances.page.logsDialog.selectedInstanceFallback')}
              </DialogDescription>
            </DialogHeader>
            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="outline" size="xs" className="!font-normal" onClick={handleCopyAllLogs} disabled={logDialogLoading || !logLinesText.trim()}>
                <Icon name="file-copy" className="h-3.5 w-3.5" />
                {t('settings.common.actions.copyAll')}
              </Button>
              <Button type="button" variant="outline" size="xs" className="!font-normal" onClick={() => void handleClearLogs()} disabled={logDialogLoading}>
                <Icon name="delete-bin" className="h-3.5 w-3.5" />
                {t('settings.common.actions.clear')}
              </Button>
            </div>
            {logDialogLoading ? (
              <div className="typography-meta text-muted-foreground">{t('settings.remoteInstances.page.logsDialog.loading')}</div>
            ) : logDialogError ? (
              <div className="typography-meta text-[var(--status-error)]">{logDialogError}</div>
            ) : (
              <ScrollableOverlay as="pre" outerClassName="max-h-[55vh] oc-tile-inset rounded-md" className="p-3 typography-micro text-foreground whitespace-pre-wrap break-words" disableHorizontal>
                {logDialogLines.length > 0 ? logDialogLines.join('\n') : t('settings.remoteInstances.page.logsDialog.empty')}
              </ScrollableOverlay>
            )}
          </DialogContent>
        </Dialog>

      </DialogContent>
    </Dialog>
  );
};
