import React from 'react';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { useI18n, type I18nKey } from '@/lib/i18n';
import type { OmpCommandState } from '@/lib/api/omp-command';
import { useOmpCommandState } from '@/hooks/useOmpCommandState';
import {
  SettingsFieldRow,
} from '@/components/sections/shared/SettingsSection';

const valueRow = { alignEnd: false, controlClassName: 'min-h-8 flex-wrap @xl:flex-initial' } as const;

const stateTextKey = (state: OmpCommandState): I18nKey => {
  switch (state.state) {
    case 'installed':
      return state.installedVersion
        ? 'settings.openchamber.about.ompCommand.state.installedVersioned'
        : 'settings.openchamber.about.ompCommand.state.installed';
    case 'outdated':
      return 'settings.openchamber.about.ompCommand.state.outdated';
    case 'other-omp':
      return 'settings.openchamber.about.ompCommand.state.otherOmp';
    case 'foreign-file':
      return 'settings.openchamber.about.ompCommand.state.foreignFile';
    case 'path-missing':
      return 'settings.openchamber.about.ompCommand.state.pathMissing';
    case 'absent':
    default:
      return 'settings.openchamber.about.ompCommand.state.absent';
  }
};

export const OmpCommandRow: React.FC = () => {
  const { t } = useI18n();
  const { row, pending, install, remove } = useOmpCommandState();

  const runAction = (action: 'install' | 'remove') => {
    void (action === 'install' ? install() : remove())
      .then(() => {
        toast.success(
          action === 'install'
            ? t('settings.openchamber.about.ompCommand.toast.installed')
            : t('settings.openchamber.about.ompCommand.toast.removed'),
        );
      })
      .catch((cause: unknown) => {
        const message = cause instanceof Error && cause.message.length > 0 ? cause.message : null;
        toast.error(message ?? t(action === 'install'
          ? 'settings.openchamber.about.ompCommand.toast.installFailed'
          : 'settings.openchamber.about.ompCommand.toast.removeFailed'));
      });
  };

  if (row.status === 'unavailable') return null;
  if (row.status === 'loading') {
    return (
      <SettingsFieldRow label={t('settings.openchamber.about.ompCommand.field.label')} {...valueRow}>
        <span className="typography-meta text-muted-foreground">{t('settings.openchamber.about.ompCommand.state.loading')}</span>
      </SettingsFieldRow>
    );
  }

  const { state } = row;
  const canInstall = state.state === 'absent' || state.state === 'outdated' || state.state === 'path-missing';
  const canRemove = state.state === 'installed' || state.state === 'outdated' || state.state === 'path-missing'
    || (state.state === 'other-omp' && state.installedVersion !== undefined);
  const versionForText = state.state === 'outdated'
    ? state.runtimeVersion
    : state.installedVersion ?? state.runtimeVersion;
  const statusText = t(stateTextKey(state), {
    path: state.otherOmpPath ?? state.launcherPath,
    version: versionForText,
    binDir: state.binDir,
  });
  const isWindowsLauncher = state.launcherPath.endsWith('.cmd');
  const pathExportLine = state.state === 'path-missing' && !isWindowsLauncher
    ? `export PATH="${state.binDir}:$PATH"`
    : null;

  return (
    <SettingsFieldRow
      label={t('settings.openchamber.about.ompCommand.field.label')}
      info={t('settings.openchamber.about.ompCommand.field.info')}
      settingsItem="about.omp-command"
      {...valueRow}
    >
      <span className="flex min-w-0 max-w-full flex-col gap-1">
        <span className="typography-meta min-w-0 max-w-full break-all text-muted-foreground">{statusText}</span>
        {pathExportLine !== null ? (
          <code className="typography-code block w-fit max-w-full break-all rounded bg-muted/50 px-2 py-1 text-xs text-foreground">{pathExportLine}</code>
        ) : null}
      </span>
      {canInstall ? (
        <Button
          size="sm"
          variant="outline"
          disabled={pending !== null}
          onClick={() => runAction('install')}
        >
          {state.state === 'outdated' || state.state === 'path-missing'
            ? t('settings.openchamber.about.ompCommand.actions.reinstall')
            : t('settings.openchamber.about.ompCommand.actions.install')}
        </Button>
      ) : null}
      {canRemove ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={pending !== null}
          onClick={() => runAction('remove')}
        >
          {t('settings.openchamber.about.ompCommand.actions.remove')}
        </Button>
      ) : null}
    </SettingsFieldRow>
  );
};
