import { Icon } from '@/components/icon/Icon';
import { SettingsSection, SETTINGS_PAGE_TITLE_CLASS, SETTINGS_SPACE_ROW_CLASS } from '@/components/sections/shared/SettingsSection';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { DesktopSshInstanceStatus } from '@/lib/desktopSsh';
import { useI18n } from '@/lib/i18n';
import { errorRemedy, instanceState, instanceStateLabelKey, isConnectingPhase, phaseDotClass, phaseLabelKey, remedyHintKey, type ErrorRemedy } from './sshInstance';
import { StatusDot } from './StatusDot';

type Props = {
  instanceTitle: string;
  status: DesktopSshInstanceStatus | null | undefined;
  reconnectAppearsStuck: boolean;
  canDisconnect: boolean;
  actionPending: boolean;
  primaryButtonLabel: string;
  canRetry: boolean;
  retrySpinning: boolean;
  retryButtonLabel: string;
  onPrimaryAction: () => void;
  onRetry: () => void;
  onOpenLogs: () => Promise<void>;
  onRemove: () => void;
  onApplyRemedy: (remedy: ErrorRemedy) => Promise<void>;
};

export function SshConnectionSection({
  instanceTitle, status, reconnectAppearsStuck, canDisconnect, actionPending, primaryButtonLabel,
  canRetry, retrySpinning, retryButtonLabel, onPrimaryAction, onRetry, onOpenLogs, onRemove, onApplyRemedy,
}: Props) {
  const { t } = useI18n();
  const statusPhase = status?.phase;
  const currentState = instanceState(statusPhase);
  const currentRemedy = currentState === 'error' ? errorRemedy(status?.detail) : null;
  const currentRemedyHintKey = remedyHintKey(currentRemedy);
  return (
    <>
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
            onClick={onPrimaryAction}
            disabled={actionPending}
          >
            {canDisconnect ? <Icon name="stop" className="h-3.5 w-3.5" /> : <Icon name="plug-2" className="h-3.5 w-3.5" />}
            {primaryButtonLabel}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="!font-normal text-foreground/80 hover:bg-transparent hover:text-foreground"
            onClick={onRetry}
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
              void onOpenLogs();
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
            onClick={onRemove}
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
                onClick={() => void onApplyRemedy(currentRemedy)}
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
    </>
  );
}
