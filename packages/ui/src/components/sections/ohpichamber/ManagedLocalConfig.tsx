import React from 'react';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import { requestFileAccess } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { SETTINGS_FIELD_LABEL_CLASS, SETTINGS_ICON_BUTTON_CLASS } from '@/components/sections/shared/SettingsSection';
import { hasAllowedManagedLocalConfigExtension } from './useTunnelPreferences';

type ManagedLocalConfigProps = {
  managedLocalConfigPath: string | null;
  setManagedLocalConfigPath: (path: string | null) => void;
  managedLocalConfigExtensionError: string;
  isManagedLocalConfigPathInvalid: boolean;
  saveTunnelSettings: (patch: { managedLocalTunnelConfigPath: string | null }) => Promise<boolean>;
  disabled: boolean;
};

export const ManagedLocalConfig: React.FC<ManagedLocalConfigProps> = ({
  managedLocalConfigPath, setManagedLocalConfigPath, managedLocalConfigExtensionError,
  isManagedLocalConfigPathInvalid, saveTunnelSettings, disabled,
}) => {
  const { t } = useI18n();
  const managedLocalConfigFileInputRef = React.useRef<HTMLInputElement>(null);

  const handleBrowseManagedLocalConfig = React.useCallback(async () => {
    const result = await requestFileAccess({
      filters: [{ name: 'Config', extensions: ['yml', 'yaml', 'json'] }],
    });

    if (result.success && typeof result.path === 'string' && result.path.trim().length > 0) {
      const nextPath = result.path.trim();
      if (!hasAllowedManagedLocalConfigExtension(nextPath)) {
        toast.error(managedLocalConfigExtensionError);
        return;
      }
      setManagedLocalConfigPath(nextPath);
      await saveTunnelSettings({ managedLocalTunnelConfigPath: nextPath });
      return;
    }

    managedLocalConfigFileInputRef.current?.click();
  }, [managedLocalConfigExtensionError, saveTunnelSettings, setManagedLocalConfigPath]);

  const handleManagedLocalConfigInputChange = React.useCallback((value: string) => {
    const trimmed = value.trim();
    setManagedLocalConfigPath(trimmed.length > 0 ? trimmed : null);
  }, [setManagedLocalConfigPath]);

  const handleManagedLocalConfigInputBlur = React.useCallback(async () => {
    if (managedLocalConfigPath && !hasAllowedManagedLocalConfigExtension(managedLocalConfigPath)) {
      toast.error(managedLocalConfigExtensionError);
      return;
    }
    await saveTunnelSettings({ managedLocalTunnelConfigPath: managedLocalConfigPath });
  }, [managedLocalConfigExtensionError, managedLocalConfigPath, saveTunnelSettings]);

  const handleManagedLocalConfigClear = React.useCallback(async () => {
    setManagedLocalConfigPath(null);
    await saveTunnelSettings({ managedLocalTunnelConfigPath: null });
  }, [saveTunnelSettings, setManagedLocalConfigPath]);

  const handleManagedLocalConfigFileSelected = React.useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0];
    if (!selected) {
      return;
    }

    const fallbackPath = selected.name.trim();
    if (fallbackPath.length === 0) {
      return;
    }
    if (!hasAllowedManagedLocalConfigExtension(fallbackPath)) {
      toast.error(managedLocalConfigExtensionError);
      return;
    }

    setManagedLocalConfigPath(fallbackPath);
    await saveTunnelSettings({ managedLocalTunnelConfigPath: fallbackPath });
    event.target.value = '';
  }, [managedLocalConfigExtensionError, saveTunnelSettings, setManagedLocalConfigPath]);

  return (
    <div data-settings-item="tunnel.managed-local-config" className="oc-tile flex flex-col gap-2 rounded-lg p-3">
      <div className="space-y-1.5">
        <p className={SETTINGS_FIELD_LABEL_CLASS}>{t('settings.ohpichamber.tunnel.field.configurationFile')}</p>
        <Input
          ref={managedLocalConfigFileInputRef}
          type="file"
          accept=".yml,.yaml,.json"
          className="hidden"
          onChange={(event) => {
            void handleManagedLocalConfigFileSelected(event);
          }}
        />
        <div className="flex items-center gap-2">
          <Input
            value={managedLocalConfigPath || ''}
            onChange={(event) => {
              handleManagedLocalConfigInputChange(event.target.value);
            }}
            onBlur={() => {
              void handleManagedLocalConfigInputBlur();
            }}
            placeholder={t('settings.ohpichamber.tunnel.field.configurationFilePlaceholder')}
            inputSize="compact"
            disabled={disabled}
          />
          <Button
            variant="outline"
            size="icon"
            className={SETTINGS_ICON_BUTTON_CLASS}
            aria-label={t('settings.ohpichamber.tunnel.actions.browseConfigFileAria')}
            onClick={() => {
              void handleBrowseManagedLocalConfig();
            }}
            disabled={disabled}
          >
            <Icon name="folder" className="size-3.5" />
          </Button>
          {managedLocalConfigPath && (
            <Button
              variant="ghost"
              size="icon"
              className={SETTINGS_ICON_BUTTON_CLASS}
              aria-label={t('settings.ohpichamber.tunnel.actions.clearConfigFileAria')}
              onClick={() => {
                void handleManagedLocalConfigClear();
              }}
              disabled={disabled}
            >
              <Icon name="close" className="size-3.5" />
            </Button>
          )}
        </div>
        <p className="typography-meta text-muted-foreground">
          {managedLocalConfigPath
            ? t('settings.ohpichamber.tunnel.note.customConfigUsed')
            : t('settings.ohpichamber.tunnel.note.defaultConfigUsed')}
        </p>
        {isManagedLocalConfigPathInvalid && (
          <p className="typography-meta text-[var(--status-error)]">{managedLocalConfigExtensionError}</p>
        )}
      </div>
    </div>
  );
};
