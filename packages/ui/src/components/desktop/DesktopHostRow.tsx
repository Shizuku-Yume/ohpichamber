import { Icon } from '@/components/icon/Icon';
import { ButtonTooltip } from '@/components/ui/action-toolbar';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { LOCAL_HOST_ID } from '@/lib/desktopCurrentHost';
import { normalizeHostUrl, redactSensitiveUrl, type DesktopHost, type HostProbeResult } from '@/lib/desktopHosts';
import type { DesktopHostStatus } from '@/lib/desktopHostStatus';
import type { DesktopSshInstanceStatus } from '@/lib/desktopSsh';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { useDesktopHostList } from './useDesktopHostList';

type HostDisplayStatus = HostProbeResult['status'] | 'checking' | null;

const statusDotClass = (status: HostDisplayStatus): string => {
  if (status === 'ok') return 'bg-status-success';
  if (status === 'auth') return 'bg-status-warning';
  if (status === 'update-recommended') return 'bg-status-warning';
  if (status === 'incompatible') return 'bg-status-error';
  if (status === 'wrong-service') return 'bg-status-error';
  if (status === 'unreachable') return 'bg-status-error';
  if (status === 'relay-limit') return 'bg-status-error';
  if (status === 'checking') return 'bg-status-info';
  return 'bg-muted-foreground/40';
};

const statusTextClass = (status: HostDisplayStatus): string => {
  if (status === 'ok') return 'text-[var(--status-success)]';
  if (status === 'auth' || status === 'update-recommended') return 'text-[var(--status-warning)]';
  if (status === 'incompatible' || status === 'wrong-service' || status === 'unreachable' || status === 'relay-limit') return 'text-[var(--status-error)]';
  return 'text-muted-foreground';
};

const isBlockedDisplayStatus = (status: HostDisplayStatus): boolean => {
  return status === 'unreachable' || status === 'wrong-service' || status === 'incompatible' || status === 'relay-limit';
};

const statusLabelKey = (status: HostDisplayStatus): I18nKey => {
  if (status === 'ok') return 'desktopHostSwitcher.status.connected';
  if (status === 'auth') return 'desktopHostSwitcher.status.authRequired';
  if (status === 'checking') return 'desktopHostSwitcher.status.checking';
  if (status === 'update-recommended') return 'desktopHostSwitcher.status.updateRecommended';
  if (status === 'incompatible') return 'desktopHostSwitcher.status.incompatible';
  if (status === 'wrong-service') return 'desktopHostSwitcher.status.wrongService';
  if (status === 'unreachable') return 'desktopHostSwitcher.status.unreachable';
  if (status === 'relay-limit') return 'desktopHostSwitcher.status.relayLimit';
  return 'desktopHostSwitcher.status.unknown';
};

const sshPhaseLabelKey = (phase: DesktopSshInstanceStatus['phase'] | undefined): I18nKey => {
  switch (phase) {
    case 'ready':
      return 'desktopHostSwitcher.sshPhase.ready';
    case 'error':
      return 'desktopHostSwitcher.sshPhase.error';
    case 'degraded':
      return 'desktopHostSwitcher.sshPhase.reconnecting';
    case 'config_resolved':
      return 'desktopHostSwitcher.sshPhase.resolvingConfig';
    case 'auth_check':
      return 'desktopHostSwitcher.sshPhase.checkingAuth';
    case 'master_connecting':
      return 'desktopHostSwitcher.sshPhase.connectingSsh';
    case 'remote_probe':
      return 'desktopHostSwitcher.sshPhase.probingRemote';
    case 'installing':
      return 'desktopHostSwitcher.sshPhase.installing';
    case 'updating':
      return 'desktopHostSwitcher.sshPhase.updating';
    case 'server_detecting':
      return 'desktopHostSwitcher.sshPhase.detectingServer';
    case 'server_starting':
      return 'desktopHostSwitcher.sshPhase.startingServer';
    case 'forwarding':
      return 'desktopHostSwitcher.sshPhase.forwardingPorts';
    default:
      return 'desktopHostSwitcher.sshPhase.idle';
  }
};

export function DesktopSshPhase({ phase }: { phase?: DesktopSshInstanceStatus['phase'] }) {
  const { t } = useI18n();
  return t(sshPhaseLabelKey(phase));
}

const sshPhaseToHostStatus = (
  phase: DesktopSshInstanceStatus['phase'] | undefined,
): HostProbeResult['status'] | null => {
  if (!phase || phase === 'idle') return null;
  if (phase === 'ready') return 'ok';
  if (phase === 'error') return 'unreachable';
  return 'auth';
};

type HostRowProps = {
  host: DesktopHost;
  list: ReturnType<typeof useDesktopHostList>;
  status?: DesktopHostStatus;
  pending: boolean;
  isActive: boolean;
  connected: boolean;
  switching: boolean;
  embedded: boolean;
  onSwitch: (host: DesktopHost) => void;
};

export function DesktopHostRow({
  host, list, status, pending, isActive, connected, switching, embedded, onSwitch,
}: HostRowProps) {
  const { t } = useI18n();
  const isLocal = host.id === LOCAL_HOST_ID;
  const isSsh = list.sshIds.has(host.id);
  const isDefault = list.defaultId === host.id;
  const sshStatus = list.sshStatuses.get(host.id);
  const statusKind: HostDisplayStatus = isSsh
    ? sshPhaseToHostStatus(sshStatus?.phase)
    : status?.status ?? (isActive && connected ? 'ok' : pending ? 'checking' : null);
  const displayLabel = isLocal ? t('desktopHostSwitcher.instance.local') : redactSensitiveUrl(host.label);
  const displayUrl = host.relay && !host.apiUrl
    ? t('mobile.connect.relay.badge')
    : redactSensitiveUrl(normalizeHostUrl(host.url) || host.url);
  const blocked = isBlockedDisplayStatus(statusKind);
  const busy = switching || list.connectingId === host.id;

  return (
    <li
      className={cn(
        'flex items-center gap-2 px-2.5 py-2 rounded-md overflow-hidden',
        embedded && 'rounded-xl px-3 py-2.5',
        embedded && isActive
          ? 'bg-interactive-selection text-interactive-selection-foreground'
          : 'hover:bg-interactive-hover',
      )}
    >
      <Button
        variant="ghost"
        className="h-auto min-w-0 flex-1 justify-start p-0 text-start text-inherit hover:bg-transparent hover:text-inherit"
        onClick={() => onSwitch(host)}
        disabled={busy}
        aria-label={t('desktopHostSwitcher.actions.switchToAria', { instance: displayLabel })}
      >
        <span className={cn('h-2 w-2 rounded-full flex-shrink-0', statusDotClass(statusKind))} />
        <span className="flex-1 min-w-0 space-y-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="typography-ui-label font-medium truncate text-inherit">
              {displayLabel}
            </span>
            {isActive && (
              <span className="typography-micro flex-shrink-0 text-muted-foreground bg-muted px-1 rounded leading-none pb-px border border-edge">
                {t('desktopHostSwitcher.header.current')}
              </span>
            )}
            {isSsh && (
              <span className="typography-micro flex-shrink-0 px-1 rounded leading-none pb-px text-[var(--status-info-text)] bg-[var(--status-info-background)]">
                SSH
              </span>
            )}
          </span>
          <span className={cn('block typography-micro truncate', statusTextClass(statusKind))}>
            {isSsh ? <DesktopSshPhase phase={sshStatus?.phase} /> : t(statusLabelKey(statusKind))}
            {!isSsh && statusKind === 'ok' && status
              ? t('desktopHostSwitcher.status.ping', { ms: Math.max(0, Math.round(status.latencyMs)) })
              : ''}
            {!isSsh && status?.via === 'relay' ? ` · ${t('settings.remoteInstances.clientAuth.state.viaRelay')}` : ''}
          </span>
          <span className="block typography-micro text-muted-foreground truncate font-mono">
            {displayUrl}
          </span>
        </span>
      </Button>

      <div className="flex items-center gap-2 flex-shrink-0">
        {isSsh && !isLocal && (
          (sshStatus?.phase === 'idle' || sshStatus?.phase === 'error' || !sshStatus?.phase) ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                void list.connectInPlace(host);
              }}
            >
              {busy ? <Icon name="loader-4" className="h-3.5 w-3.5 animate-spin" /> : <Icon name="plug-2" className="h-3.5 w-3.5" />}
              {t('desktopHostSwitcher.actions.connect')}
            </Button>
          ) : (
            <div
              className="h-8 w-8 opacity-0 pointer-events-none"
              aria-hidden="true"
            />
          )
        )}

        <ButtonTooltip label={isDefault ? t('desktopHostSwitcher.header.default') : t('desktopHostSwitcher.actions.setAsDefault')}>
          <Button
            variant="ghost"
            size="icon"
            className={isDefault ? 'oc-selected text-foreground' : 'text-muted-foreground'}
            onClick={() => void list.setDefault(host.id)}
            aria-label={isDefault ? t('desktopHostSwitcher.actions.defaultInstanceAria') : t('desktopHostSwitcher.actions.setAsDefaultAria')}
            disabled={list.saving || (!isDefault && blocked)}
          >
            <Icon name={isDefault ? 'star-fill' : 'star'} className="size-4" />
          </Button>
        </ButtonTooltip>

        <ButtonTooltip label={blocked
          ? t('desktopHostSwitcher.state.instanceUnreachable')
          : t('desktopHostSwitcher.actions.openInNewWindow')}
        >
          <Button
            variant="ghost"
            size="icon"
            className="text-muted-foreground"
            onClick={(e) => {
              e.stopPropagation();
              void list.openInNewWindow(host);
            }}
            disabled={blocked || busy || list.opening.has(host.id)}
            aria-label={t('desktopHostSwitcher.actions.openInNewWindowAria')}
          >
            {list.opening.has(host.id) ? <Spinner className="size-4" /> : <Icon name="window" className="size-4" />}
          </Button>
        </ButtonTooltip>
      </div>
    </li>
  );
}
