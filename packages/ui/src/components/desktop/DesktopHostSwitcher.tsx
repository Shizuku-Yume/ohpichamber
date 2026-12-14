import * as React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { Spinner } from '@/components/ui/spinner';
import { isDesktopShell } from '@/lib/desktop';
import { resolveCurrentDesktopHost } from '@/lib/desktopCurrentHost';
import { redactSensitiveUrl } from '@/lib/desktopHosts';
import { getDesktopHostStatusSnapshot, probeDesktopHosts, subscribeDesktopHostStatuses } from '@/lib/desktopHostStatus';
import { useI18n } from '@/lib/i18n';
import { getRuntimeSwitchRevision, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { cn } from '@/lib/utils';
import { useConfigStore } from '@/stores/useConfigStore';
import { useUIStore } from '@/stores/useUIStore';
import { DesktopHostRow, DesktopSshPhase } from './DesktopHostRow';
import { useDesktopHostList } from './useDesktopHostList';
import { useDesktopHostSwitch } from './useDesktopHostSwitch';

type DesktopHostSwitcherDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  embedded?: boolean;
  onHostSwitched?: () => void;
};

export function DesktopHostSwitcherDialog(props: DesktopHostSwitcherDialogProps) {
  const revision = React.useSyncExternalStore(subscribeRuntimeEndpointChanged, getRuntimeSwitchRevision, getRuntimeSwitchRevision);
  if (!isDesktopShell() || !props.open) return null;
  return <DesktopHostSwitcher key={revision} {...props} />;
}

function DesktopHostSwitcher({ onOpenChange, embedded = false, onHostSwitched }: DesktopHostSwitcherDialogProps) {
  const { t } = useI18n();
  const setSettingsDialogOpen = useUIStore((state) => state.setSettingsDialogOpen);
  const setSettingsPage = useUIStore((state) => state.setSettingsPage);
  const connected = useConfigStore((state) => state.isConnected);
  const list = useDesktopHostList();
  const { allHosts, defaultId, loading } = list;
  const current = React.useMemo(() => resolveCurrentDesktopHost(allHosts), [allHosts]);
  const defaultLabel = allHosts.find((host) => host.id === defaultId)?.label;
  const statuses = React.useSyncExternalStore(subscribeDesktopHostStatuses, getDesktopHostStatusSnapshot, getDesktopHostStatusSnapshot);
  const { dialog, switchingId, error, select, retry, cancel, switchToLocal } = useDesktopHostSwitch(
    list, connected ? current.id : null, onHostSwitched,
  );

  const openRemoteInstancesSettings = () => {
    setSettingsPage('remote-instances');
    setSettingsDialogOpen(true);
    onOpenChange(false);
  };

  const content = (
    <>
      {!embedded && (
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <Icon name="server" className="size-5" />
            {t('desktopHostSwitcher.title')}
          </DialogTitle>
          <DialogDescription>{t('desktopHostSwitcher.description')}</DialogDescription>
        </DialogHeader>
      )}
      <div className={cn(
        'flex shrink-0 items-center justify-between gap-2',
        embedded && 'border-b border-[var(--interactive-border)] px-3 py-2',
      )}>
        <div className="flex min-w-0 items-baseline gap-1.5 typography-ui-label">
          <span className="font-medium text-foreground">
            {t(embedded ? 'desktopHostSwitcher.header.current' : 'desktopHostSwitcher.header.currentColon')}
          </span>
          <span className="truncate text-muted-foreground">{redactSensitiveUrl(current.label)}</span>
          {defaultLabel && (
            <>
              {embedded && <span className="text-muted-foreground/50">•</span>}
              <span className="font-medium text-foreground">
                {t(embedded ? 'desktopHostSwitcher.header.default' : 'desktopHostSwitcher.header.currentDefaultColon')}
              </span>
              <span className="truncate text-muted-foreground">{redactSensitiveUrl(defaultLabel)}</span>
            </>
          )}
        </div>
        <Button
          variant="ghost"
          size={embedded ? 'icon' : 'sm'}
          className="text-muted-foreground"
          onClick={() => void probeDesktopHosts(allHosts)}
          disabled={loading || statuses.isProbing}
          aria-label={t('desktopHostSwitcher.actions.refreshInstancesAria')}
        >
          <Icon name="refresh" className={cn('size-4', statuses.isProbing && 'animate-spin')} />
          {!embedded && t('desktopHostSwitcher.actions.refresh')}
        </Button>
      </div>

      <ScrollableOverlay outerClassName="flex-1 min-h-0" disableHorizontal>
        {loading ? (
          <div className="px-2 py-2 text-muted-foreground typography-ui-label">{t('desktopHostSwitcher.state.loading')}</div>
        ) : (
          <ul className={cn('space-y-1', embedded && 'space-y-1.5 px-3 py-1')}>
            {allHosts.map((host) => (
              <DesktopHostRow
                key={host.id}
                host={host}
                list={list}
                status={statuses.byHostId[host.id]}
                pending={statuses.pendingHostIds.has(host.id)}
                isActive={host.id === current.id}
                connected={connected}
                switching={switchingId === host.id}
                embedded={embedded}
                onSwitch={select}
              />
            ))}
          </ul>
        )}
      </ScrollableOverlay>

      <div className="shrink-0 border-t border-[var(--interactive-border)]">
        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start text-muted-foreground"
          onClick={openRemoteInstancesSettings}
        >
          <Icon name="add" className="size-4" />
          {t('desktopHostSwitcher.actions.addInstance')}
        </Button>
      </div>
      {list.error && <div role="alert" className="shrink-0 typography-meta text-status-error">{list.error}</div>}
    </>
  );

  return (
    <>
      {embedded ? (
        <div className="w-full max-h-[70vh] flex flex-col overflow-hidden gap-2">{content}</div>
      ) : (
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent className="w-[min(42rem,calc(100vw-2rem))] max-w-none max-h-[70vh] flex flex-col overflow-hidden gap-3">
            {content}
          </DialogContent>
        </Dialog>
      )}

      <Dialog open={dialog.phase !== 'closed'} onOpenChange={(nextOpen) => { if (!nextOpen) cancel(); }}>
        <DialogContent className="w-[min(28rem,calc(100vw-2rem))] max-w-none">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {error ? <Icon name="server" className="size-4" /> : <Spinner className="size-4" />}
              {t('desktopHostSwitcher.ssh.connectingTo', { host: dialog.label || t('desktopHostSwitcher.ssh.instanceFallback') })}
            </DialogTitle>
            <DialogDescription>
              {error ?? (dialog.phase === 'ssh'
                ? <DesktopSshPhase phase={list.sshStatuses.get(dialog.hostId)?.phase ?? 'master_connecting'} />
                : t('desktopHostSwitcher.status.checking'))}
            </DialogDescription>
          </DialogHeader>
          {error && (
            <div className="flex justify-end gap-2">
              {list.localOrigin && (
                <Button size="sm" variant="outline" onClick={switchToLocal} disabled={Boolean(switchingId)}>
                  {t('desktopHostSwitcher.actions.switchToLocal')}
                </Button>
              )}
              <Button size="sm" onClick={retry} disabled={Boolean(switchingId)}>
                {t('desktopHostSwitcher.actions.retry')}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

export function DesktopHostSwitcherInline() {
  const [open, setOpen] = React.useState(false);
  const { t } = useI18n();

  if (!isDesktopShell()) {
    return null;
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-oc-host-switcher
        className="w-full"
        onClick={() => setOpen(true)}
      >
        <Icon name="server" className="h-4 w-4" />
        {t('desktopHostSwitcher.actions.switchInstance')}
      </Button>
      <DesktopHostSwitcherDialog open={open} onOpenChange={setOpen} onHostSwitched={() => setOpen(false)} />
    </>
  );
}
