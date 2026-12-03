import React from 'react';
import {
  SettingsChipGroup,
  SettingsFieldRow,
  SETTINGS_HELPER_CLASS,
  SETTINGS_ICON_BUTTON_CLASS,
  SETTINGS_WIDTH_NUMBER_CLASS,
  SETTINGS_NUMBER_STEPPER_ROW_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { NumberInput } from '@/components/ui/number-input';
import { SettingsInlineLink } from '@/components/sections/shared/SettingsInlineLink';
import { useI18n } from '@/lib/i18n';
import { DEFAULT_SESSION_GOAL_MAX_AUTO_TURNS, SESSION_GOAL_MAX_AUTO_TURNS_LIMIT, type SessionGoalChecker } from '@/lib/sessionGoalTurnLimit';
import { openModelRoleEditor } from '@/components/sections/shared/openModelRoleEditor';
import { useUIStore } from '@/stores/useUIStore';

const openSmallModelSettings = (): void => {
  openModelRoleEditor('smol');
};

export const SessionGoalCheckerField: React.FC<{ disabled?: boolean }> = ({ disabled = false }) => {
  const { t } = useI18n();
  const checker = useUIStore((state) => state.sessionGoalChecker);
  const setChecker = useUIStore((state) => state.setSessionGoalChecker);

  return (
    <div className="space-y-1">
      <SettingsFieldRow
        settingsItem="chat.session-goal-checker"
        label={t('settings.ohpichamber.visual.goal.checkerLabel')}
        info={t('settings.ohpichamber.visual.goal.checkerInfo')}
      >
        <SettingsChipGroup<SessionGoalChecker>
          aria-label={t('settings.ohpichamber.visual.goal.checkerLabel')}
          value={checker}
          onChange={setChecker}
          options={[
            { value: 'classifier', label: t('settings.ohpichamber.visual.goal.checker.classifier'), disabled },
            { value: 'small-model', label: t('settings.ohpichamber.visual.goal.checker.smallModel'), disabled },
          ]}
        />
      </SettingsFieldRow>
      {checker === 'small-model' ? (
        <p className={SETTINGS_HELPER_CLASS}>
          {t('settings.ohpichamber.visual.goal.checker.viaSmallModel')}
          {' '}
          <SettingsInlineLink onClick={openSmallModelSettings}>{t('settings.ohpichamber.visual.goal.checker.smallModelLink')}</SettingsInlineLink>
        </p>
      ) : null}
    </div>
  );
};

export const SessionGoalMaxTurnsField: React.FC<{ disabled?: boolean }> = ({ disabled = false }) => {
  const { t } = useI18n();
  const maxTurns = useUIStore((state) => state.sessionGoalMaxAutoTurns);
  const setMaxTurns = useUIStore((state) => state.setSessionGoalMaxAutoTurns);

  return (
    <SettingsFieldRow
      settingsItem="chat.session-goal-max-turns"
      label={t('settings.ohpichamber.visual.goal.maxTurnsLabel')}
      info={t('settings.ohpichamber.visual.goal.maxTurnsInfo')}
    >
      <div className={SETTINGS_NUMBER_STEPPER_ROW_CLASS}>
        <NumberInput
          value={maxTurns}
          onValueChange={(value) => setMaxTurns(Math.floor(value))}
          min={1}
          max={SESSION_GOAL_MAX_AUTO_TURNS_LIMIT}
          step={1}
          disabled={disabled}
          className={SETTINGS_WIDTH_NUMBER_CLASS}
          aria-label={t('settings.ohpichamber.visual.goal.maxTurnsLabel')}
        />
        <Button size="sm"
          type="button"
          variant="ghost"
          onClick={() => setMaxTurns(DEFAULT_SESSION_GOAL_MAX_AUTO_TURNS)}
          disabled={disabled || maxTurns === DEFAULT_SESSION_GOAL_MAX_AUTO_TURNS}
          className={SETTINGS_ICON_BUTTON_CLASS}
          aria-label={t('settings.ohpichamber.visual.goal.maxTurnsResetAria')}
          title={t('settings.common.actions.reset')}
        >
          <Icon name="restart" className="h-3.5 w-3.5" />
        </Button>
      </div>
    </SettingsFieldRow>
  );
};

