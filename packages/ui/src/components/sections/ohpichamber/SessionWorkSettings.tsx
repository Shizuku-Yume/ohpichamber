import React from 'react';
import { SettingsCheckboxRow, SettingsInset, SettingsSection } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { useSessionDisplayStore } from '@/stores/useSessionDisplayStore';
import { useUIStore } from '@/stores/useUIStore';
import { updateDesktopSettings } from '@/lib/persistence';
/**
 * "In work": the sidebar block and the Track / Done actions, and whether the
 * judge model moves sessions in on its own.
 */
export const SessionWorkSettings: React.FC = () => {
  const { t } = useI18n();
  const enabled = useUIStore((state) => state.sessionWorkEnabled);
  const autoOpen = useUIStore((state) => state.sessionWorkAutoOpen);
  const keepInGroup = useSessionDisplayStore((state) => state.keepWorkInPlace);
  const setEnabled = useUIStore((state) => state.setSessionWorkEnabled);
  const setAutoOpen = useUIStore((state) => state.setSessionWorkAutoOpen);
  const setKeepInGroup = React.useCallback((value: boolean) => {
    useSessionDisplayStore.getState().setKeepWorkInPlace(value);
    void updateDesktopSettings({ sidebarKeepWorkInPlace: value });
  }, []);
  const showSubagentSessions = useSessionDisplayStore((state) => state.showSubagentSessions);
  const setShowSubagentSessionsRow = React.useCallback((value: boolean) => {
    useSessionDisplayStore.getState().setShowSubagentSessions(value);
    void updateDesktopSettings({ sidebarShowSubagentSessions: value });
  }, []);
  return (
    <SettingsSection
      title={t('settings.ohpichamber.sessionWork.title')}
      info={t('settings.ohpichamber.sessionWork.info')}
      settingsItem="sessions.work"
    >
      <SettingsCheckboxRow
        settingsItem="sessions.show-subagents"
        checked={showSubagentSessions}
        onChange={setShowSubagentSessionsRow}
        label={t('settings.ohpichamber.defaults.field.showSubagents')}
        ariaLabel={t('settings.ohpichamber.defaults.field.showSubagents')}
        info={t('settings.ohpichamber.defaults.field.showSubagentsInfo')}
      />
      <SettingsCheckboxRow
        settingsItem="sessions.work-enabled"
        checked={enabled}
        onChange={setEnabled}
        label={t('settings.ohpichamber.sessionWork.field.enabled')}
        ariaLabel={t('settings.ohpichamber.sessionWork.field.enabled')}
      />
      <SettingsCheckboxRow
        settingsItem="sessions.work-keep-in-group"
        checked={enabled && keepInGroup}
        onChange={setKeepInGroup}
        disabled={!enabled}
        label={t('settings.ohpichamber.sessionWork.field.keepInGroup')}
        ariaLabel={t('settings.ohpichamber.sessionWork.field.keepInGroup')}
        info={t('settings.ohpichamber.sessionWork.field.keepInGroupInfo')}
      />
      <SettingsInset className="space-y-0">
        <SettingsCheckboxRow
          settingsItem="sessions.work-auto-open"
          checked={enabled && autoOpen}
          onChange={setAutoOpen}
          disabled={!enabled}
          label={t('settings.ohpichamber.sessionWork.field.autoOpen')}
          ariaLabel={t('settings.ohpichamber.sessionWork.field.autoOpen')}
          info={t('settings.ohpichamber.sessionWork.field.autoOpenInfo')}
        />
      </SettingsInset>
    </SettingsSection>
  );
};
