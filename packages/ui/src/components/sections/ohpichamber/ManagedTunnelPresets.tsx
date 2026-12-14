import { problemMessage } from '@/lib/problemMessage';
import React from 'react';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import { updateDesktopSettings } from '@/lib/persistence';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { SettingsGroupTitle } from '@/components/sections/shared/SettingsSection';
import { SettingsInfoHint } from '@/components/sections/shared/SettingsInfoHint';
import { normalizePresetHostname, type TunnelMode, type ManagedRemoteTunnelPreset } from './tunnelRuntime';

const createPresetId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

type PresetProps = {
  managedRemoteTunnelPresets: ManagedRemoteTunnelPreset[];
  selectedPresetId: string;
  setSelectedPresetId: (id: string) => void;
  savedTokenPresetIds: Set<string>;
  setSavedTokenPresetIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  sessionTokensByPresetId: Record<string, string>;
  setSessionTokensByPresetId: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  setManagedRemoteValidationError: (error: string | null) => void;
  handleSelectPreset: (id: string) => void;
  saveTunnelSettings: (patch: {
    tunnelMode?: TunnelMode;
    managedRemoteTunnelPresets: ManagedRemoteTunnelPreset[];
    managedRemoteTunnelPresetTokens: Record<string, string>;
  }) => Promise<boolean>;
  suggestedConnectorPort: number | null;
  busy: boolean;
};

export const ManagedTunnelPresets: React.FC<PresetProps> = ({
  managedRemoteTunnelPresets, selectedPresetId, setSelectedPresetId, savedTokenPresetIds, setSavedTokenPresetIds,
  sessionTokensByPresetId, setSessionTokensByPresetId, setManagedRemoteValidationError, handleSelectPreset,
  saveTunnelSettings, suggestedConnectorPort, busy,
}) => {
  const { t } = useI18n();
  const [expandedManagedRemoteTunnels, setExpandedManagedRemoteTunnels] = React.useState<Record<string, boolean>>({});
  const [isAddingPreset, setIsAddingPreset] = React.useState(false);
  const [newPresetName, setNewPresetName] = React.useState('');
  const [newPresetHostname, setNewPresetHostname] = React.useState('');
  const [newPresetToken, setNewPresetToken] = React.useState('');
  const persistManagedRemoteTunnelToken = React.useCallback(async (payload: {
    presetId: string;
    presetName: string;
    hostname: string;
    token: string;
  }) => {
    const token = payload.token.trim();
    if (!token) {
      return;
    }

    try {
      const tokenMap = {
        ...sessionTokensByPresetId,
        [payload.presetId]: token,
      };
      const result = await updateDesktopSettings({
        managedRemoteTunnelPresetTokens: tokenMap,
      });
      if (!result.ok) {
        toast.error(t('settings.ohpichamber.tunnel.toast.saveTokenFailed'));
        return;
      }
      setSavedTokenPresetIds((prev) => {
        const next = new Set(prev);
        next.add(payload.presetId);
        return next;
      });
    } catch (error) {
      toast.error(problemMessage(error, t('settings.ohpichamber.tunnel.toast.saveTokenFailed')));
    }
  }, [sessionTokensByPresetId, setSavedTokenPresetIds, t]);

  const handleSaveNewPreset = React.useCallback(async () => {
    const name = newPresetName.trim();
    const hostname = normalizePresetHostname(newPresetHostname);
    const token = newPresetToken.trim();

    if (!name) {
      toast.error(t('settings.ohpichamber.tunnel.toast.tunnelNameRequired'));
      return;
    }
    if (!hostname) {
      toast.error(t('settings.ohpichamber.tunnel.toast.managedRemoteHostnameRequired'));
      return;
    }
    if (!token) {
      toast.error(t('settings.ohpichamber.tunnel.toast.managedRemoteTokenRequired'));
      return;
    }

    if (managedRemoteTunnelPresets.some((preset) => preset.hostname === hostname)) {
      toast.error(t('settings.ohpichamber.tunnel.toast.hostnameAlreadyExists'));
      return;
    }

    const nextPreset: ManagedRemoteTunnelPreset = {
      id: createPresetId(),
      name,
      hostname,
    };
    const nextPresets = [...managedRemoteTunnelPresets, nextPreset];

    if (!await saveTunnelSettings({
      tunnelMode: 'managed-remote',
      managedRemoteTunnelPresets: nextPresets,
      managedRemoteTunnelPresetTokens: { ...sessionTokensByPresetId, [nextPreset.id]: token },
    })) return;
    setSavedTokenPresetIds((prev) => new Set(prev).add(nextPreset.id));
    setSelectedPresetId(nextPreset.id);
    setExpandedManagedRemoteTunnels((prev) => ({ ...prev, [nextPreset.id]: true }));
    setSessionTokensByPresetId((prev) => ({ ...prev, [nextPreset.id]: token }));
    setManagedRemoteValidationError(null);
    setIsAddingPreset(false);
    setNewPresetName('');
    setNewPresetHostname('');
    setNewPresetToken('');

    toast.success(t('settings.ohpichamber.tunnel.toast.managedRemoteSaved'));
  }, [managedRemoteTunnelPresets, newPresetHostname, newPresetName, newPresetToken, saveTunnelSettings, sessionTokensByPresetId, setManagedRemoteValidationError, setSavedTokenPresetIds, setSelectedPresetId, setSessionTokensByPresetId, t]);

  const handleRemovePreset = React.useCallback(async (presetId: string) => {
    const preset = managedRemoteTunnelPresets.find((entry) => entry.id === presetId);
    if (!preset) {
      return;
    }

    const nextPresets = managedRemoteTunnelPresets.filter((entry) => entry.id !== preset.id);
    const fallbackSelectedId = nextPresets[0]?.id || '';
    const nextSelectedId = selectedPresetId === preset.id ? fallbackSelectedId : selectedPresetId;
    const nextTokenMap = Object.fromEntries(
      Object.entries(sessionTokensByPresetId)
        .filter(([id, tokenValue]) => id !== preset.id && tokenValue.trim().length > 0)
    );

    if (!await saveTunnelSettings({
      managedRemoteTunnelPresets: nextPresets,
      managedRemoteTunnelPresetTokens: nextTokenMap,
    })) return;
    setSelectedPresetId(nextSelectedId);
    setExpandedManagedRemoteTunnels((prev) => {
      const next = { ...prev };
      delete next[preset.id];
      return next;
    });
    setSessionTokensByPresetId((prev) => {
      const next = { ...prev };
      delete next[preset.id];
      return next;
    });
    setSavedTokenPresetIds((prev) => {
      const next = new Set(prev);
      next.delete(preset.id);
      return next;
    });
    setManagedRemoteValidationError(null);

    toast.success(t('settings.ohpichamber.tunnel.toast.managedRemoteRemoved'));
  }, [managedRemoteTunnelPresets, saveTunnelSettings, selectedPresetId, sessionTokensByPresetId, setManagedRemoteValidationError, setSavedTokenPresetIds, setSelectedPresetId, setSessionTokensByPresetId, t]);

  return (
    <>
      {typeof suggestedConnectorPort === 'number' && (
        <div className="rounded-md bg-[var(--status-info-background)]/60 px-2 py-1.5">
          <p className="typography-meta text-[var(--status-info)]">
            {t('settings.ohpichamber.tunnel.note.cloudflareConnectorTarget')} <code>http://localhost:{suggestedConnectorPort}</code>
          </p>
        </div>
      )}

      <div className="mb-1 flex items-center justify-between gap-3">
        <SettingsGroupTitle>{t('settings.ohpichamber.tunnel.section.savedManagedRemoteTunnels')}</SettingsGroupTitle>
        <Button
          variant="ghost"
          size="xs"
          className="!font-normal"
          onClick={() => setIsAddingPreset((prev) => !prev)}
          disabled={busy}
        >
          <Icon name="add" className="h-3.5 w-3.5" />
          {t('settings.common.actions.create')}
        </Button>
      </div>

      {managedRemoteTunnelPresets.length > 0 ? (
        <div className="oc-tile-inset overflow-hidden rounded-md">
          {managedRemoteTunnelPresets.map((preset, index) => {
            const rowToken = sessionTokensByPresetId[preset.id] || '';
            const hasSavedToken = savedTokenPresetIds.has(preset.id);
            const isOpen = expandedManagedRemoteTunnels[preset.id] ?? false;

            return (
              <div
                key={preset.id}
                className={cn(index < managedRemoteTunnelPresets.length - 1 && 'border-b border-[var(--interactive-border)]')}
              >
                <Collapsible
                  open={isOpen}
                  onOpenChange={(open) => {
                    setExpandedManagedRemoteTunnels((prev) => ({ ...prev, [preset.id]: open }));
                    if (open) {
                      void handleSelectPreset(preset.id);
                    }
                  }}
                  className="py-1.5"
                >
                  <div className="flex items-start gap-2 px-3">
                    <CollapsibleTrigger
                      type="button"
                      className="group flex-1 justify-start gap-2 rounded-md px-0 py-1 pe-1 text-start hover:bg-[var(--interactive-hover)]"
                      disabled={busy}
                    >
                      <Icon
                        name="arrow-right-s"
                        className={cn('h-4 w-4 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none', isOpen && 'rotate-90 rtl:-rotate-90')}
                      />
                      <span className="typography-ui-label min-w-0 flex-1 truncate text-foreground">{preset.name}</span>
                    </CollapsibleTrigger>

                    <Button
                      variant="ghost"
                      size="xs"
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-[var(--status-error)]"
                      aria-label={t('settings.ohpichamber.tunnel.actions.removePresetAria', { name: preset.name })}
                      onClick={() => {
                        void handleRemovePreset(preset.id);
                      }}
                      disabled={busy}
                    >
                      <Icon name="delete-bin" className="h-3.5 w-3.5" />
                    </Button>
                  </div>

                  <CollapsibleContent className="pt-1.5">
                    <div className="space-y-1 px-3 pb-2">
                      <p className="typography-meta text-muted-foreground">{t('settings.ohpichamber.tunnel.field.hostnameLabel')} <code>{preset.hostname}</code></p>
                      <Input
                        type="password"
                        value={rowToken}
                        onChange={(event) => {
                          const nextValue = event.target.value;
                          setManagedRemoteValidationError(null);
                          setSessionTokensByPresetId((prev) => ({ ...prev, [preset.id]: nextValue }));
                        }}
                        onBlur={(event) => {
                          const tokenToSave = event.currentTarget.value.trim();
                          if (!tokenToSave) {
                            return;
                          }
                          void persistManagedRemoteTunnelToken({
                            presetId: preset.id,
                            presetName: preset.name,
                            hostname: preset.hostname,
                            token: tokenToSave,
                          });
                        }}
                        placeholder={hasSavedToken ? t('settings.ohpichamber.tunnel.field.savedTokenAvailablePlaceholder') : t('settings.ohpichamber.tunnel.field.pasteTokenPlaceholder')}
                        className="h-7"
                        disabled={busy}
                      />
                      <div className="flex items-center justify-end">
                        <Button
                          variant="ghost"
                          size="xs"
                          className="!font-normal"
                          disabled={busy || rowToken.trim().length === 0}
                          onClick={() => {
                            void persistManagedRemoteTunnelToken({
                              presetId: preset.id,
                              presetName: preset.name,
                              hostname: preset.hostname,
                              token: rowToken,
                            });
                          }}
                        >
                          {t('settings.ohpichamber.tunnel.actions.saveToken')}
                        </Button>
                      </div>
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="typography-meta text-muted-foreground">{t('settings.ohpichamber.tunnel.empty.noManagedRemoteTunnels')}</p>
      )}

      {isAddingPreset && (
        <div className="oc-tile-inset flex flex-col gap-2 rounded-md p-2">
          <Input
            value={newPresetName}
            onChange={(event) => setNewPresetName(event.target.value)}
            placeholder={t('settings.ohpichamber.tunnel.field.newPresetNamePlaceholder')}
            className="h-7"
            disabled={busy}
          />
          <Input
            value={newPresetHostname}
            onChange={(event) => setNewPresetHostname(event.target.value)}
            placeholder={t('settings.ohpichamber.tunnel.field.newPresetHostnamePlaceholder')}
            className="h-7"
            disabled={busy}
          />
          <Input
            type="password"
            value={newPresetToken}
            onChange={(event) => setNewPresetToken(event.target.value)}
            placeholder={t('settings.ohpichamber.tunnel.field.newPresetTokenPlaceholder')}
            className="h-7"
            disabled={busy}
          />
          {typeof suggestedConnectorPort === 'number' && (
            <p className="typography-meta text-muted-foreground">
              {t('settings.ohpichamber.tunnel.note.cloudflareConnectorTargetUse')} <code>http://localhost:{suggestedConnectorPort}</code>.
            </p>
          )}
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="xs"
              className="!font-normal"
              onClick={() => {
                void handleSaveNewPreset();
              }}
              disabled={busy}
            >
              {t('settings.common.actions.saveChanges')}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              className="!font-normal"
              onClick={() => {
                setIsAddingPreset(false);
                setNewPresetName('');
                setNewPresetHostname('');
                setNewPresetToken('');
              }}
              disabled={busy}
            >
              {t('settings.common.actions.cancel')}
            </Button>
          </div>
        </div>
      )}

      <div className="flex items-center gap-1.5">
        <p className="typography-meta text-muted-foreground">{t('settings.ohpichamber.tunnel.note.tokensSavedPerTunnel')}</p>
        <SettingsInfoHint>
          {t('settings.ohpichamber.tunnel.tooltip.tokensSavedPath')}
        </SettingsInfoHint>
      </div>
    </>
  );
};
