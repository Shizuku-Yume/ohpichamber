import { SettingsSection, SettingsFieldRow, SETTINGS_WIDTH_LONG_TEXT_CLASS, SETTINGS_WIDTH_SHORT_TEXT_CLASS, SETTINGS_WIDTH_SELECT_CLASS } from '@/components/sections/shared/SettingsSection';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { DesktopSshInstance } from '@/lib/desktopSsh';
import { useI18n } from '@/lib/i18n';

type Props = {
  draft: DesktopSshInstance;
  updateDraft: (updater: (current: DesktopSshInstance) => DesktopSshInstance) => void;
};

export function SshInstanceFields({ draft, updateDraft }: Props) {
  const { t } = useI18n();
  return (
    <SettingsSection
      title={t('settings.remoteInstances.page.section.instance')}
      info={t('settings.remoteInstances.page.section.instanceDescription')}
    >
      <SettingsFieldRow label={t('settings.remoteInstances.page.field.sshCommand')}>
        <Input
          inputSize="compact"
          className={SETTINGS_WIDTH_LONG_TEXT_CLASS}
          value={draft.sshCommand}
          onChange={(event) =>
            updateDraft((current) => ({
              ...current,
              sshCommand: event.target.value,
            }))
          }
          placeholder={t('settings.remoteInstances.page.field.sshCommandPlaceholder')}
        />
      </SettingsFieldRow>
      <SettingsFieldRow label={t('settings.remoteInstances.page.field.nickname')}>
        <Input
          inputSize="compact"
          className={SETTINGS_WIDTH_SHORT_TEXT_CLASS}
          value={draft.nickname || ''}
          onChange={(event) =>
            updateDraft((current) => ({
              ...current,
              nickname: event.target.value,
            }))
          }
          placeholder={t('settings.remoteInstances.page.field.nicknamePlaceholder')}
        />
      </SettingsFieldRow>
      <SettingsFieldRow
        label={t('settings.remoteInstances.page.field.mode')}
        info={t('settings.remoteInstances.page.field.modeHint')}
      >
        <Select
          value={draft.remoteOhpichamber.mode}
          onValueChange={(value) =>
            updateDraft((current) => ({
              ...current,
              remoteOhpichamber: {
                ...current.remoteOhpichamber,
                mode: value === 'external' ? 'external' : 'managed',
              },
            }))
          }
        >
          <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS}>
            <SelectValue>
              {draft.remoteOhpichamber.mode === 'external'
                ? t('settings.remoteInstances.page.field.modeExternal')
                : t('settings.remoteInstances.page.field.modeManaged')}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="managed">{t('settings.remoteInstances.page.field.modeManaged')}</SelectItem>
            <SelectItem value="external">{t('settings.remoteInstances.page.field.modeExternal')}</SelectItem>
          </SelectContent>
        </Select>
      </SettingsFieldRow>
    </SettingsSection>
  );
}
