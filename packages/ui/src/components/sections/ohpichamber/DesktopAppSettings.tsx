import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  getDesktopKeepAwake,
  getDesktopLaunchAtLogin,
  getDesktopMiniChatGlobalShortcut,
  getDesktopMinimizeToTray,
  isDesktopLocalOriginActive,
  isDesktopShell,
  restartDesktopApp,
  setDesktopKeepAwake,
  setDesktopLaunchAtLogin,
  setDesktopMiniChatGlobalShortcut,
  setDesktopMinimizeToTray,
} from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { loadDesktopSettings, updateDesktopSettings } from '@/lib/persistence';
import { formatShortcutForDisplay, getCustomizableShortcutActions, UNASSIGNED_SHORTCUT } from '@/lib/shortcuts';
import {
  SettingsSection,
  SettingsCheckboxRow,
  SettingsFieldRow,
  SETTINGS_SPACE_CHECKBOX_CLASS,
  SETTINGS_SPACE_ROW_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { useUIStore } from '@/stores/useUIStore';

import { DesktopQuakeModeSettings } from './DesktopQuakeModeSettings';
import { saveDesktopRestartDrafts, useDesktopRestartDrafts } from './desktopRestartDrafts';
import { ShortcutRecordingDialog } from './ShortcutRecordingDialog';
import { useDesktopQuakeMode } from './useDesktopQuakeMode';

const SettingsErrorLine: React.FC<{ message: string | null }> = ({ message }) => (
  message ? <p className="typography-micro text-[var(--status-error)]">{message}</p> : null
);

export const DesktopAppSettings: React.FC = () => {
  const { t } = useI18n();
  const isLocalDesktop = isDesktopShell() && isDesktopLocalOriginActive();
  const isMacDesktop = isLocalDesktop
    && typeof window !== 'undefined'
    && window.__OHPICHAMBER_PLATFORM__ === 'darwin';
  const isLinuxDesktop = isLocalDesktop
    && typeof window !== 'undefined'
    && window.__OHPICHAMBER_PLATFORM__ === 'linux';
  const dockBadgeSupported = isDesktopShell()
    && typeof window !== 'undefined'
    && window.__OHPICHAMBER_PLATFORM__ === 'darwin';
  const dockBadgeEnabled = useUIStore((state) => state.dockBadgeEnabled);
  const setDockBadgeEnabled = useUIStore((state) => state.setDockBadgeEnabled);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isSaving, setIsSaving] = React.useState(false);
  const [launchAtLoginSupported, setLaunchAtLoginSupported] = React.useState(false);
  const [launchAtLoginEnabled, setLaunchAtLoginEnabled] = React.useState(false);
  const [isSavingLaunchAtLogin, setIsSavingLaunchAtLogin] = React.useState(false);
  const [minimizeToTraySupported, setMinimizeToTraySupported] = React.useState(false);
  const [minimizeToTrayEnabled, setMinimizeToTrayEnabled] = React.useState(false);
  const [isSavingMinimizeToTray, setIsSavingMinimizeToTray] = React.useState(false);
  const [savedMacMenuBarEnabled, setSavedMacMenuBarEnabled] = React.useState(true);
  const [draftMacMenuBarEnabled, setDraftMacMenuBarEnabled] = React.useState(true);
  const [savedLinuxNativeFrame, setSavedLinuxNativeFrame] = React.useState(false);
  const [draftLinuxNativeFrame, setDraftLinuxNativeFrame] = React.useState(false);
  const [keepAwakeSupported, setKeepAwakeSupported] = React.useState(false);
  const [keepAwakeEnabled, setKeepAwakeEnabled] = React.useState(false);
  const [isSavingKeepAwake, setIsSavingKeepAwake] = React.useState(false);
  const [appError, setAppError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!isLocalDesktop || (!isMacDesktop && !isLinuxDesktop)) {
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const data = await loadDesktopSettings();
        if (!data) {
          throw new Error(t('settings.ohpichamber.desktopNetwork.error.loadFailed'));
        }
        if (cancelled) {
          return;
        }
        const macMenuBarEnabled = data.desktopMacMenuBarEnabled !== false;
        setSavedMacMenuBarEnabled(macMenuBarEnabled);
        setDraftMacMenuBarEnabled(macMenuBarEnabled);
        const linuxNativeFrame = data.desktopLinuxNativeFrame === true;
        setSavedLinuxNativeFrame(linuxNativeFrame);
        setDraftLinuxNativeFrame(linuxNativeFrame);
        setAppError(null);
      } catch (cause) {
        if (!cancelled) {
          setAppError(cause instanceof Error ? cause.message : t('settings.ohpichamber.desktopNetwork.error.loadFailed'));
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isLinuxDesktop, isLocalDesktop, isMacDesktop, t]);

  React.useEffect(() => {
    if (!isLocalDesktop) {
      setLaunchAtLoginSupported(false);
      return;
    }

    let cancelled = false;
    void (async () => {
      const status = await getDesktopLaunchAtLogin();
      if (cancelled) {
        return;
      }
      setLaunchAtLoginSupported(status?.supported === true);
      setLaunchAtLoginEnabled(status?.enabled === true);
    })();

    return () => {
      cancelled = true;
    };
  }, [isLocalDesktop]);

  React.useEffect(() => {
    if (!isLocalDesktop) {
      setMinimizeToTraySupported(false);
      return;
    }

    let cancelled = false;
    void (async () => {
      const status = await getDesktopMinimizeToTray();
      if (cancelled) {
        return;
      }
      setMinimizeToTraySupported(status?.supported === true);
      setMinimizeToTrayEnabled(status?.enabled === true);
    })();

    return () => {
      cancelled = true;
    };
  }, [isLocalDesktop]);

  React.useEffect(() => {
    if (!isLocalDesktop) {
      setKeepAwakeSupported(false);
      return;
    }

    let cancelled = false;
    void (async () => {
      const status = await getDesktopKeepAwake();
      if (cancelled) {
        return;
      }
      setKeepAwakeSupported(status?.supported === true);
      setKeepAwakeEnabled(status?.enabled === true);
    })();

    return () => {
      cancelled = true;
    };
  }, [isLocalDesktop]);

  const restartDraftsDirty = draftMacMenuBarEnabled !== savedMacMenuBarEnabled
    || draftLinuxNativeFrame !== savedLinuxNativeFrame;
  const setRestartDraft = useDesktopRestartDrafts((state) => state.setDraft);
  const hasPendingRestart = useDesktopRestartDrafts((state) => Boolean(state.patches.app || state.patches.network));
  const restartBlocked = useDesktopRestartDrafts((state) => Boolean(state.blocked.network));

  React.useEffect(() => {
    setRestartDraft('app', restartDraftsDirty ? {
      ...(draftMacMenuBarEnabled !== savedMacMenuBarEnabled ? { desktopMacMenuBarEnabled: draftMacMenuBarEnabled } : {}),
      ...(draftLinuxNativeFrame !== savedLinuxNativeFrame ? { desktopLinuxNativeFrame: draftLinuxNativeFrame } : {}),
    } : null, false);
  }, [draftLinuxNativeFrame, draftMacMenuBarEnabled, restartDraftsDirty, savedLinuxNativeFrame, savedMacMenuBarEnabled, setRestartDraft]);
  React.useEffect(() => () => setRestartDraft('app', null, false), [setRestartDraft]);

  const handleLaunchAtLoginToggle = React.useCallback(async () => {
    if (!launchAtLoginSupported || isSavingLaunchAtLogin) {
      return;
    }

    const nextValue = !launchAtLoginEnabled;
    setLaunchAtLoginEnabled(nextValue);
    setIsSavingLaunchAtLogin(true);
    setAppError(null);

    try {
      const status = await setDesktopLaunchAtLogin(nextValue);
      if (!status?.supported) {
        throw new Error(t('settings.ohpichamber.desktopNetwork.error.launchAtLoginUnsupported'));
      }
      setLaunchAtLoginEnabled(status.enabled);
    } catch (cause) {
      setLaunchAtLoginEnabled(!nextValue);
      setAppError(cause instanceof Error ? cause.message : t('settings.ohpichamber.desktopNetwork.error.launchAtLoginSaveFailed'));
    } finally {
      setIsSavingLaunchAtLogin(false);
    }
  }, [isSavingLaunchAtLogin, launchAtLoginEnabled, launchAtLoginSupported, t]);

  const handleMinimizeToTrayToggle = React.useCallback(async () => {
    if (!minimizeToTraySupported || isSavingMinimizeToTray) {
      return;
    }

    const nextValue = !minimizeToTrayEnabled;
    setMinimizeToTrayEnabled(nextValue);
    setIsSavingMinimizeToTray(true);
    setAppError(null);

    try {
      const status = await setDesktopMinimizeToTray(nextValue);
      if (!status) {
        throw new Error(t('settings.ohpichamber.desktopNetwork.error.minimizeToTraySaveFailed'));
      }
      if (!status.supported) {
        throw new Error(t('settings.ohpichamber.desktopNetwork.error.minimizeToTrayUnsupported'));
      }
      setMinimizeToTrayEnabled(status.enabled);
    } catch (cause) {
      setMinimizeToTrayEnabled(!nextValue);
      setAppError(cause instanceof Error ? cause.message : t('settings.ohpichamber.desktopNetwork.error.minimizeToTraySaveFailed'));
    } finally {
      setIsSavingMinimizeToTray(false);
    }
  }, [isSavingMinimizeToTray, minimizeToTrayEnabled, minimizeToTraySupported, t]);

  const handleKeepAwakeToggle = React.useCallback(async () => {
    if (!keepAwakeSupported || isSavingKeepAwake) {
      return;
    }

    const nextValue = !keepAwakeEnabled;
    setKeepAwakeEnabled(nextValue);
    setIsSavingKeepAwake(true);
    setAppError(null);

    try {
      const status = await setDesktopKeepAwake(nextValue);
      if (!status?.supported) {
        throw new Error(t('settings.ohpichamber.desktopNetwork.error.keepAwakeUnsupported'));
      }
      setKeepAwakeEnabled(status.enabled);
    } catch (cause) {
      setKeepAwakeEnabled(!nextValue);
      setAppError(cause instanceof Error ? cause.message : t('settings.ohpichamber.desktopNetwork.error.keepAwakeSaveFailed'));
    } finally {
      setIsSavingKeepAwake(false);
    }
  }, [isSavingKeepAwake, keepAwakeEnabled, keepAwakeSupported, t]);

  const handleSaveAndRestart = React.useCallback(async () => {
    setIsSaving(true);
    setAppError(null);

    try {
      if (!await saveDesktopRestartDrafts()) {
        throw new Error(t('settings.ohpichamber.desktopNetwork.error.saveFailed'));
      }
      setSavedMacMenuBarEnabled(draftMacMenuBarEnabled);
      setSavedLinuxNativeFrame(draftLinuxNativeFrame);

      const restarted = await restartDesktopApp();
      if (!restarted) {
        throw new Error(t('settings.ohpichamber.desktopNetwork.error.savedRestartFailed'));
      }
    } catch (cause) {
      setAppError(cause instanceof Error ? cause.message : t('settings.ohpichamber.desktopNetwork.error.saveFailed'));
      setIsSaving(false);
    }
  }, [draftLinuxNativeFrame, draftMacMenuBarEnabled, t]);

  const hasAppSettings = launchAtLoginSupported || isMacDesktop || isLinuxDesktop || minimizeToTraySupported || keepAwakeSupported || dockBadgeSupported;

  if (!hasAppSettings) {
    return null;
  }

  return (
    <SettingsSection title={t('settings.layout.general.desktopApp.title')} contentClassName={SETTINGS_SPACE_ROW_CLASS}>
      <div className={SETTINGS_SPACE_CHECKBOX_CLASS}>
        {launchAtLoginSupported ? (
          <SettingsCheckboxRow
            settingsItem="sessions.desktop-launch-at-login"
            checked={launchAtLoginEnabled}
            onChange={(checked) => {
              if (checked === launchAtLoginEnabled) return;
              void handleLaunchAtLoginToggle();
            }}
            disabled={isSavingLaunchAtLogin}
            label={t('settings.ohpichamber.desktopNetwork.field.launchAtLogin')}
            info={t('settings.ohpichamber.desktopNetwork.field.launchAtLoginDescription')}
            ariaLabel={t('settings.ohpichamber.desktopNetwork.field.launchAtLoginAria')}
          />
        ) : null}

        {minimizeToTraySupported ? (
          <SettingsCheckboxRow
            settingsItem="sessions.desktop-minimize-to-tray"
            checked={minimizeToTrayEnabled}
            onChange={(checked) => {
              if (checked === minimizeToTrayEnabled) return;
              void handleMinimizeToTrayToggle();
            }}
            disabled={isSavingMinimizeToTray}
            label={t('settings.ohpichamber.desktopNetwork.field.minimizeToTray')}
            info={t('settings.ohpichamber.desktopNetwork.field.minimizeToTrayDescription')}
            ariaLabel={t('settings.ohpichamber.desktopNetwork.field.minimizeToTrayAria')}
          />
        ) : null}

        {keepAwakeSupported ? (
          <SettingsCheckboxRow
            settingsItem="sessions.desktop-keep-awake"
            checked={keepAwakeEnabled}
            onChange={(checked) => {
              if (checked === keepAwakeEnabled) return;
              void handleKeepAwakeToggle();
            }}
            disabled={isSavingKeepAwake}
            label={t('settings.ohpichamber.desktopNetwork.field.keepAwake')}
            info={t('settings.ohpichamber.desktopNetwork.field.keepAwakeDescription')}
            ariaLabel={t('settings.ohpichamber.desktopNetwork.field.keepAwakeAria')}
          />
        ) : null}

        {dockBadgeSupported ? (
          <SettingsCheckboxRow
            settingsItem="appearance.dock-badge"
            checked={dockBadgeEnabled}
            onChange={setDockBadgeEnabled}
            label={t('settings.ohpichamber.visual.field.dockBadge')}
            info={t('settings.ohpichamber.visual.field.dockBadgeHint')}
            ariaLabel={t('settings.ohpichamber.visual.field.dockBadge')}
          />
        ) : null}

        {isMacDesktop ? (
          <SettingsCheckboxRow
            settingsItem="sessions.desktop-mac-menu-bar"
            checked={draftMacMenuBarEnabled}
            onChange={setDraftMacMenuBarEnabled}
            disabled={isLoading || isSaving}
            label={t('settings.ohpichamber.desktopNetwork.field.macMenuBar')}
            info={t('settings.ohpichamber.desktopNetwork.field.macMenuBarDescription')}
            ariaLabel={t('settings.ohpichamber.desktopNetwork.field.macMenuBarAria')}
          />
        ) : null}

        {isLinuxDesktop ? (
          <SettingsCheckboxRow
            settingsItem="sessions.desktop-linux-native-frame"
            checked={draftLinuxNativeFrame}
            onChange={setDraftLinuxNativeFrame}
            disabled={isLoading || isSaving}
            label={t('settings.ohpichamber.desktopNetwork.field.linuxNativeFrame')}
            info={t('settings.ohpichamber.desktopNetwork.field.linuxNativeFrameDescription')}
            ariaLabel={t('settings.ohpichamber.desktopNetwork.field.linuxNativeFrame')}
          />
        ) : null}
      </div>

      <SettingsErrorLine message={appError} />

      {isMacDesktop || isLinuxDesktop ? (
        <Button
          type="button"
          size="xs"
          onClick={handleSaveAndRestart}
          disabled={isLoading || isSaving || !hasPendingRestart || restartBlocked}
          className="!font-normal"
        >
          {isSaving ? t('settings.common.actions.saving') : t('settings.ohpichamber.desktopNetwork.actions.saveAndRestart')}
        </Button>
      ) : null}
    </SettingsSection>
  );
};

export const DesktopQuickAccessSettings: React.FC = () => {
  const { t } = useI18n();
  const isLocalDesktop = isDesktopShell() && isDesktopLocalOriginActive();
  const [miniChatGlobalShortcutSupported, setMiniChatGlobalShortcutSupported] = React.useState(false);
  const [miniChatGlobalShortcutCombo, setMiniChatGlobalShortcutCombo] = React.useState<string | null>(null);
  const [miniChatGlobalShortcutActive, setMiniChatGlobalShortcutActive] = React.useState(false);
  const [isSavingMiniChatGlobalShortcut, setIsSavingMiniChatGlobalShortcut] = React.useState(false);
  const [editingMiniChatGlobalShortcut, setEditingMiniChatGlobalShortcut] = React.useState(false);
  const shortcutOverrides = useUIStore((state) => state.shortcutOverrides);
  const setShortcutOverride = useUIStore((state) => state.setShortcutOverride);
  const miniChatGlobalShortcutAction = React.useMemo(
    () => getCustomizableShortcutActions().find((action) => action.id === 'mini_chat_global') ?? null,
    [],
  );
  const [quickAccessError, setQuickAccessError] = React.useState<string | null>(null);
  const quake = useDesktopQuakeMode(isLocalDesktop, setQuickAccessError);
  const { release: releaseQuakeShortcut } = quake;
  const miniChatRecorderOverrides = React.useMemo(
    () => (quake.combo ? { ...shortcutOverrides, quake_mode_global: quake.combo } : shortcutOverrides),
    [quake.combo, shortcutOverrides],
  );

  React.useEffect(() => {
    if (!isLocalDesktop) {
      setMiniChatGlobalShortcutSupported(false);
      return;
    }

    let cancelled = false;
    void (async () => {
      const status = await getDesktopMiniChatGlobalShortcut();
      if (cancelled) {
        return;
      }
      setMiniChatGlobalShortcutSupported(status?.supported === true);
      setMiniChatGlobalShortcutCombo(status?.combo ?? null);
      setMiniChatGlobalShortcutActive(status?.active === true);
    })();

    return () => {
      cancelled = true;
    };
  }, [isLocalDesktop]);

  const handleMiniChatGlobalShortcutSave = React.useCallback(async (combo: string | null): Promise<boolean> => {
    if (!miniChatGlobalShortcutSupported || isSavingMiniChatGlobalShortcut) {
      return false;
    }

    setIsSavingMiniChatGlobalShortcut(true);
    setQuickAccessError(null);

    try {
      const status = await setDesktopMiniChatGlobalShortcut(combo);
      if (!status?.supported) {
        throw new Error(t('settings.ohpichamber.desktopNetwork.error.miniChatGlobalShortcutSaveFailed'));
      }
      setMiniChatGlobalShortcutCombo(status.combo ?? null);
      setMiniChatGlobalShortcutActive(status.active === true);
      if (status.error === 'unsupported-combo') {
        setQuickAccessError(t('settings.ohpichamber.desktopNetwork.error.miniChatGlobalShortcutUnsupported'));
        return false;
      }
      return true;
    } catch (cause) {
      setQuickAccessError(cause instanceof Error ? cause.message : t('settings.ohpichamber.desktopNetwork.error.miniChatGlobalShortcutSaveFailed'));
      return false;
    } finally {
      setIsSavingMiniChatGlobalShortcut(false);
    }
  }, [isSavingMiniChatGlobalShortcut, miniChatGlobalShortcutSupported, t]);

  const handleMiniChatGlobalRecorderSave = React.useCallback((
    _actionId: string,
    combo: string,
    replaceActionId?: string,
  ) => {
    void handleMiniChatGlobalShortcutSave(combo).then((saved) => {
      if (!saved || !replaceActionId) return;
      if (replaceActionId === 'quake_mode_global') {
        releaseQuakeShortcut();
        return;
      }
      setShortcutOverride(replaceActionId, UNASSIGNED_SHORTCUT);
      void updateDesktopSettings({ shortcutOverrides: { ...shortcutOverrides, [replaceActionId]: UNASSIGNED_SHORTCUT } });
    });
  }, [handleMiniChatGlobalShortcutSave, releaseQuakeShortcut, setShortcutOverride, shortcutOverrides]);

  const releaseMiniChatGlobalShortcut = React.useCallback(() => {
    void setDesktopMiniChatGlobalShortcut(null).then((status) => {
      if (!status) return;
      setMiniChatGlobalShortcutCombo(status.combo ?? null);
      setMiniChatGlobalShortcutActive(status.active === true);
    });
  }, []);

  if (!isLocalDesktop || !(miniChatGlobalShortcutSupported || quake.supported)) {
    return null;
  }

  return (
    <SettingsSection
      title={t('settings.layout.general.quickAccess.title')}
      info={t('settings.layout.general.quickAccess.info')}
      contentClassName={SETTINGS_SPACE_ROW_CLASS}
    >
      {miniChatGlobalShortcutSupported ? (
        <SettingsFieldRow
          settingsItem="sessions.desktop-mini-chat-global-shortcut"
          label={t('settings.ohpichamber.desktopNetwork.field.miniChatGlobalShortcut')}
          info={t('settings.ohpichamber.desktopNetwork.field.miniChatGlobalShortcutDescription')}
          description={miniChatGlobalShortcutCombo && !miniChatGlobalShortcutActive ? (
            <span className="block text-[var(--status-warning)]">
              {t('settings.ohpichamber.desktopNetwork.field.miniChatGlobalShortcutInactive')}
            </span>
          ) : undefined}
        >
          <kbd className="min-w-32 oc-tile-inset rounded-md px-2 py-1 text-center typography-meta text-foreground">
            {miniChatGlobalShortcutCombo
              ? formatShortcutForDisplay(miniChatGlobalShortcutCombo)
              : t('settings.ohpichamber.keyboardShortcuts.unassigned')}
          </kbd>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="!font-normal"
            disabled={isSavingMiniChatGlobalShortcut}
            onClick={() => setEditingMiniChatGlobalShortcut(true)}
          >
            {t('settings.ohpichamber.keyboardShortcuts.actions.edit')}
          </Button>
          {miniChatGlobalShortcutCombo ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="!font-normal"
              disabled={isSavingMiniChatGlobalShortcut}
              onClick={() => void handleMiniChatGlobalShortcutSave(null)}
            >
              {t('settings.common.actions.reset')}
            </Button>
          ) : null}
        </SettingsFieldRow>
      ) : null}

      <DesktopQuakeModeSettings
        quake={quake}
        miniChatCombo={miniChatGlobalShortcutCombo}
        onReleaseMiniChatShortcut={releaseMiniChatGlobalShortcut}
      />

      <SettingsErrorLine message={quickAccessError} />

      <ShortcutRecordingDialog
        action={editingMiniChatGlobalShortcut ? miniChatGlobalShortcutAction : null}
        overrides={miniChatRecorderOverrides}
        onSave={handleMiniChatGlobalRecorderSave}
        onOpenChange={(open) => {
          if (!open) {
            setEditingMiniChatGlobalShortcut(false);
          }
        }}
        maxChords={1}
        maxKeys={5}
      />
    </SettingsSection>
  );
};
