import { Icon } from '@/components/icon/Icon';
import { SettingsSection } from '@/components/sections/shared/SettingsSection';
import { Button } from '@/components/ui/button';
import type { DesktopSshInstance, DesktopSshInstanceStatus } from '@/lib/desktopSsh';
import { useI18n } from '@/lib/i18n';
import { instanceState, instanceStateLabelKey, isConnectingPhase, phaseDotClass, phaseLabelKey } from './sshInstance';
import { StatusDot } from './StatusDot';

type Props = {
  instances: DesktopSshInstance[];
  statusesById: Record<string, DesktopSshInstanceStatus>;
  isLoading: boolean;
  importCount: number;
  onAdd: () => void;
  onOpen: (id: string) => Promise<void>;
  onToggleConnection: (id: string, ready: boolean) => void;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
};

export function SshInstanceList({
  instances, statusesById, isLoading, importCount, onAdd, onOpen, onToggleConnection, onEdit, onRemove,
}: Props) {
  const { t } = useI18n();
  return (
    <SettingsSection
      title={t('settings.remoteInstances.sidebar.title')}
      description={t('settings.remoteInstances.sidebar.total', { count: instances.length })}
      headerAction={(
        <Button type="button" size="xs" className="!font-normal" onClick={onAdd}>
          <Icon name="add" className="h-3.5 w-3.5" />
          {t('settings.remoteInstances.sidebar.actions.addSshInstance')}
        </Button>
      )}
    >
      {isLoading ? (
        <p className="typography-meta text-muted-foreground">{t('settings.remoteInstances.page.state.loadingInstances')}</p>
      ) : instances.length === 0 ? (
        <p className="typography-meta text-muted-foreground">
          {importCount === 1
            ? t('settings.remoteInstances.page.empty.noInstancesWithOneImport')
            : importCount > 1
              ? t('settings.remoteInstances.page.empty.noInstancesWithImports', { count: importCount })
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
                  <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => void onOpen(instance.id)}>
                    <Icon name="external-link" className="h-3.5 w-3.5" />
                    {t('settings.remoteInstances.page.actions.open')}
                  </Button>
                ) : null}
                <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => onToggleConnection(instance.id, ready)}>
                  {ready ? <Icon name="stop" className="h-3.5 w-3.5" /> : <Icon name="plug-2" className="h-3.5 w-3.5" />}
                  {ready ? t('settings.remoteInstances.sidebar.actions.disconnect') : t('settings.remoteInstances.sidebar.actions.connect')}
                </Button>
                <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => onEdit(instance.id)}>
                  <Icon name="pencil" className="h-3.5 w-3.5" />
                  {t('desktopHostSwitcher.actions.edit')}
                </Button>
                <Button type="button" variant="ghost" size="xs" className="!font-normal" onClick={() => onRemove(instance.id)}>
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
    </SettingsSection>
  );
}
