import React from 'react';
import { SettingsCheckboxRow, SettingsInset, SettingsSection } from '@/components/sections/shared/SettingsSection';
import { JevAccessNote } from '@/components/sections/classification/JevAccessNote';
import { useI18n } from '@/lib/i18n';
import { useSessionDisplayStore } from '@/stores/useSessionDisplayStore';
import { useUIStore } from '@/stores/useUIStore';
import { selectSafetyNetAvailable, useRoutingStore } from '@/stores/useRoutingStore';
import { updateDesktopSettings } from '@/lib/persistence';
/**
 * "In work": the sidebar block and the Track / Done actions, and whether Jev
 * moves sessions in on its own. Jev runs on the OhPiChamber server.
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
  const jevAvailable = useRoutingStore(selectSafetyNetAvailable);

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
          checked={enabled && jevAvailable && autoOpen}
          onChange={setAutoOpen}
          disabled={!enabled || !jevAvailable}
          label={t('settings.ohpichamber.sessionWork.field.autoOpen')}
          ariaLabel={t('settings.ohpichamber.sessionWork.field.autoOpen')}
          info={t('settings.ohpichamber.sessionWork.field.autoOpenInfo')}
        />
        <JevAccessNote />
      </SettingsInset>
    </SettingsSection>
  );
};
