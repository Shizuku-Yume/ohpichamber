import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { isDesktopShell, restartDesktopApp } from '@/lib/desktop';
import { getInjectedBootOutcome } from '@/lib/desktopBoot';
import { resolveCurrentDesktopHost, withLocalDesktopHost } from '@/lib/desktopCurrentHost';
import { desktopHostsGet, desktopHostsSet, redactSensitiveUrl, type DesktopHost } from '@/lib/desktopHosts';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { captureRuntimeInstance, getRuntimeSwitchRevision, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { DesktopConnectionRecovery, type RecoveryVariant } from './DesktopConnectionRecovery';
import { RemoteConnectionForm } from './RemoteConnectionForm';

type RecoveryScreenProps = {
  variant: RecoveryVariant;
  hostUrl?: string;
  hostLabel?: string;
  onChooseRemote?: () => void;
  showRemoteForm?: boolean;
  onCloseRemoteForm?: () => void;
  isRetrying?: boolean;
  localAvailable?: boolean;
};

type SavedInstance = Pick<DesktopHost, 'id' | 'label'>;

function SavedInstancePicker({ disabled }: { disabled: boolean }) {
  const { t } = useI18n();
  const [hosts, setHosts] = React.useState<SavedInstance[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<I18nKey | null>(null);
  const mounted = React.useRef(false);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const capturePicker = () => {
    const sameInstance = captureRuntimeInstance();
    return () => mounted.current && sameInstance();
  };

  const load = async () => {
    const current = capturePicker();
    setBusy(true);
    setError(null);
    try {
      const config = await desktopHostsGet();
      if (!current()) return;
      const boot = getInjectedBootOutcome();
      const failedId = boot?.target === 'remote' && boot.status !== 'ok'
        ? boot.hostId
        : resolveCurrentDesktopHost(withLocalDesktopHost(config.hosts, config.localOrigin)).id;
      setHosts(config.hosts
        .filter((host) => host.id !== failedId)
        .map(({ id, label }) => ({ id, label: redactSensitiveUrl(label) })));
    } catch {
      if (current()) setError('desktopHostSwitcher.error.failedToLoad');
    } finally {
      if (current()) setBusy(false);
    }
  };

  const select = async (hostId: string) => {
    const current = capturePicker();
    setBusy(true);
    setError(null);
    try {
      const config = await desktopHostsGet();
      if (!current()) return;
      if (!config.hosts.some((host) => host.id === hostId)) {
        setHosts(null);
        setError('desktopHostSwitcher.error.failedToLoad');
        return;
      }
      await desktopHostsSet({ hosts: config.hosts, defaultHostId: hostId, initialHostChoiceCompleted: true });
      if (!current()) return;
      const restarted = await restartDesktopApp();
      if (current() && !restarted) setError('settings.ohpichamber.desktopNetwork.error.savedRestartFailed');
    } catch {
      if (current()) setError('desktopHostSwitcher.error.failedToSave');
    } finally {
      if (current()) setBusy(false);
    }
  };

  return (
    <>
      <Button variant="ghost" disabled={busy || disabled} onClick={() => void load()}>
        <Icon name="server" className="size-4" />
        {t('desktopHostSwitcher.actions.switchInstance')}
      </Button>
      {error && !hosts && <div role="alert" className="typography-meta text-status-error">{t(error)}</div>}
      <Dialog open={hosts !== null} onOpenChange={(open) => {
        if (!open && !busy) {
          setHosts(null);
          setError(null);
        }
      }}>
        <DialogContent showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>{t('desktopHostSwitcher.actions.switchInstance')}</DialogTitle>
            <DialogDescription>{t('onboarding.remoteConnection.actions.connectAndRestart')}</DialogDescription>
          </DialogHeader>
          {hosts?.length === 0 && (
            <div className="typography-meta text-muted-foreground">{t('settings.remoteInstances.direct.state.empty')}</div>
          )}
          {hosts?.map((host) => (
            <Button key={host.id} variant="outline" className="justify-start" disabled={busy} onClick={() => void select(host.id)}>
              <span className="truncate">{host.label}</span>
            </Button>
          ))}
          {error && <div role="alert" className="typography-meta text-status-error">{t(error)}</div>}
        </DialogContent>
      </Dialog>
    </>
  );
}

export function RecoveryScreen({
  variant,
  hostUrl,
  hostLabel,
  onChooseRemote,
  showRemoteForm = false,
  onCloseRemoteForm,
  isRetrying = false,
  localAvailable = true,
}: RecoveryScreenProps) {
  const revision = React.useSyncExternalStore(subscribeRuntimeEndpointChanged, getRuntimeSwitchRevision, getRuntimeSwitchRevision);
  const handleRecoveryRetry = async () => {
    if (isDesktopShell()) {
      await restartDesktopApp();
      return;
    }
    window.location.reload();
  };

  const handleRecoveryUseLocal = async () => {
    const current = captureRuntimeInstance();
    if (isDesktopShell()) {
      const config = await desktopHostsGet();
      if (!current()) return;
      await desktopHostsSet({ ...config, defaultHostId: 'local', initialHostChoiceCompleted: true });
    }
    if (current()) await handleRecoveryRetry();
  };

  if (showRemoteForm) {
    const prefillUrl = variant === 'remote-wrong-service' ? '' : (hostUrl || '');
    const prefillLabel = variant === 'remote-wrong-service' ? '' : (hostLabel || '');
    return (
      <RemoteConnectionForm
        onBack={onCloseRemoteForm || (() => onChooseRemote?.())}
        initialUrl={prefillUrl}
        initialLabel={prefillLabel}
        isRecoveryMode
        showInstancePicker={!localAvailable}
        onSwitchToLocal={localAvailable ? () => void handleRecoveryUseLocal() : undefined}
      />
    );
  }

  const screen = (
    <DesktopConnectionRecovery
      variant={variant}
      hostLabel={hostLabel}
      hostUrl={hostUrl}
      onRetry={handleRecoveryRetry}
      onUseLocal={localAvailable ? handleRecoveryUseLocal : undefined}
      onUseRemote={onChooseRemote}
      isRetrying={isRetrying}
    />
  );
  if (!isDesktopShell() || variant === 'local-unavailable') return screen;
  return (
    <div className="h-full overflow-y-auto">
      <div className="flex min-h-full flex-col items-center justify-center pb-8">
        <div className="w-full">{screen}</div>
        <SavedInstancePicker key={JSON.stringify([revision, variant, hostUrl, hostLabel])} disabled={isRetrying} />
      </div>
    </div>
  );
}
