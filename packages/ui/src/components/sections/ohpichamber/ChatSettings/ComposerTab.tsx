import { SETTINGS_WIDTH_NUMBER_CLASS } from '@/components/sections/shared/SettingsSection';
import React from 'react';
import { useSnippetPickerPreference } from '@/components/comments/snippetInlinePicker';
import { NumberInput } from '@/components/ui/number-input';
import { useOmpPageSettings } from '@/components/sections/shared/useOmpPageSettings';
import { OmpRowControl } from '@/components/sections/shared/OmpRowControl';
import { SettingsSection, SettingsFieldRow, SettingsCheckboxRow, SettingsChipGroup, SettingsControlGroup, SettingsRadioGroup, SettingsRadioOption, SETTINGS_NUMBER_STEPPER_ROW_CLASS, SETTINGS_NUMBER_UNIT_CLASS, SETTINGS_SPACE_CHECKBOX_CLASS, SETTINGS_SPACE_ROW_CLASS } from '@/components/sections/shared/SettingsSection';
import { useDeviceInfo } from '@/lib/device';
import { useI18n } from '@/lib/i18n';
import { MAX_INPUT_HISTORY_LIMIT, MIN_INPUT_HISTORY_LIMIT, isInputHistoryLimit, type InputHistoryScope } from '@/lib/inputHistoryScope';
import { updateDesktopSettings } from '@/lib/persistence';
import { useInputHistoryStore } from '@/stores/useInputHistoryStore';
import { useMessageQueueStore, type FollowUpBehavior } from '@/stores/messageQueueStore';
import { useUIStore } from '@/stores/useUIStore';
import { DOCUMENT_ATTACH_BEHAVIOR_OPTIONS, LARGE_TEXT_PASTE_BEHAVIOR_OPTIONS } from '../chatAttachmentOptions';
import { useChipOptions, type ChipOption } from './useChipOptions';

const FOLLOW_UP_BEHAVIOR_OPTIONS: ChipOption<FollowUpBehavior>[] = [
  { id: 'steer', labelKey: 'settings.ohpichamber.visual.option.followUpBehavior.steer.label' },
  { id: 'queue', labelKey: 'settings.ohpichamber.visual.option.followUpBehavior.queue.label' },
];

const QUESTIONS_PLACEMENT_OPTIONS: ChipOption<'popup' | 'chat'>[] = [
  { id: 'popup', labelKey: 'settings.ohpichamber.visual.option.questionsPlacement.popup.label' },
  { id: 'chat', labelKey: 'settings.ohpichamber.visual.option.questionsPlacement.chat.label' },
];

const INPUT_HISTORY_SCOPE_OPTIONS: ChipOption<InputHistoryScope>[] = [
  { id: 'global', labelKey: 'settings.ohpichamber.visual.option.inputHistoryScope.global.label' },
  { id: 'session', labelKey: 'settings.ohpichamber.visual.option.inputHistoryScope.session.label' },
];

export const ComposerTab: React.FC = () => {
  const { form: ompForm, updateSetting: updateOmpSetting, getSectionSettings, loading: ompLoading } = useOmpPageSettings('chat');
  const { enabled: snippetPickerEnabled, setEnabled: setSnippetPickerEnabled } = useSnippetPickerPreference();
  const composerSettings = getSectionSettings('composer');
  const btwSettings = getSectionSettings('btw');
  const { t } = useI18n();
  const { isMobile } = useDeviceInfo();
  const enterToSend = useUIStore((state) => state.enterToSend);
  const setEnterToSend = useUIStore((state) => state.setEnterToSend);
  const enterToSendConfigured = useUIStore((state) => state.enterToSendConfigured);
  const setEnterToSendConfigured = useUIStore((state) => state.setEnterToSendConfigured);
  const mobileReturnKeySends = useUIStore((state) => state.mobileReturnKeySends);
  const setMobileReturnKeySends = useUIStore((state) => state.setMobileReturnKeySends);
  const followUpBehavior = useMessageQueueStore((state) => state.followUpBehavior);
  const setFollowUpBehavior = useMessageQueueStore((state) => state.setFollowUpBehavior);
  const largeTextPasteBehavior = useUIStore((state) => state.largeTextPasteBehavior);
  const setLargeTextPasteBehavior = useUIStore((state) => state.setLargeTextPasteBehavior);
  const documentAttachBehavior = useUIStore((state) => state.documentAttachBehavior);
  const setDocumentAttachBehavior = useUIStore((state) => state.setDocumentAttachBehavior);
  const savePastedImagesAsFiles = useUIStore((state) => state.savePastedImagesAsFiles);
  const setSavePastedImagesAsFiles = useUIStore((state) => state.setSavePastedImagesAsFiles);
  const allowPromptingSubagentSessions = useUIStore((state) => state.allowPromptingSubagentSessions);
  const setAllowPromptingSubagentSessions = useUIStore((state) => state.setAllowPromptingSubagentSessions);
  const inputSpellcheckEnabled = useUIStore((state) => state.inputSpellcheckEnabled);
  const setInputSpellcheckEnabled = useUIStore((state) => state.setInputSpellcheckEnabled);
  const persistChatDraft = useUIStore((state) => state.persistChatDraft);
  const setPersistChatDraft = useUIStore((state) => state.setPersistChatDraft);
  const inputHistoryScope = useInputHistoryStore((state) => state.scope);
  const inputHistoryLimit = useInputHistoryStore((state) => state.entryLimit);
  const applyInputHistoryScope = useInputHistoryStore((state) => state.applyScope);
  const applyInputHistoryLimit = useInputHistoryStore((state) => state.applyEntryLimit);
  const questionsInChat = useUIStore((state) => state.questionsInChat);
  const setQuestionsInChat = useUIStore((state) => state.setQuestionsInChat);
  const followUpOptions = useChipOptions(FOLLOW_UP_BEHAVIOR_OPTIONS);
  const questionsPlacementOptions = useChipOptions(QUESTIONS_PLACEMENT_OPTIONS);
  const historyScopeOptions = useChipOptions(INPUT_HISTORY_SCOPE_OPTIONS);
  const enterSendSelected = enterToSendConfigured ? enterToSend : !isMobile;
  const snippetPickerName = `${t('settings.page.promptTemplates.title')} · ${t('references.picker.preview.comments')} (/)`;

  const handleEnterToSendChange = (enabled: boolean) => {
    setEnterToSend(enabled);
    setEnterToSendConfigured(true);
    void updateDesktopSettings({ enterToSend: enabled, enterToSendConfigured: true });
  };

  const handleInputHistoryLimitChange = (value: number) => {
    const nextLimit = Math.round(value);
    if (!isInputHistoryLimit(nextLimit)) return;
    applyInputHistoryLimit(nextLimit);
    void updateDesktopSettings({ inputHistoryLimit: nextLimit });
  };

  return (
    <>
      <SettingsSection title={t('settings.layout.chat.section.sending')} settingsItem="chat.composer" contentClassName={SETTINGS_SPACE_ROW_CLASS}>
        <div>
          {isMobile ? (
            <SettingsCheckboxRow
              checked={mobileReturnKeySends}
              onChange={(enabled) => {
                setMobileReturnKeySends(enabled);
                void updateDesktopSettings({ mobileReturnKeySends: enabled });
              }}
              label={t('settings.ohpichamber.visual.field.mobileReturnKeySends')}
              info={t('settings.ohpichamber.visual.field.mobileReturnKeySendsHint')}
              settingsItem="chat.mobile-return-key-sends"
            />
          ) : (
            <SettingsFieldRow
              label={t('settings.ohpichamber.visual.field.enterToSend')}
              info={t('settings.ohpichamber.visual.field.enterToSendHint')}
              settingsItem="chat.enter-to-send"
            >
              <SettingsChipGroup
                value={enterSendSelected ? 'enter' : 'modifier'}
                options={[
                  { value: 'enter', label: t('settings.ohpichamber.visual.option.enterToSend.enter.label') },
                  { value: 'modifier', label: t('settings.ohpichamber.visual.option.enterToSend.modifier.label') },
                ]}
                onChange={(value) => handleEnterToSendChange(value === 'enter')}
                aria-label={t('settings.ohpichamber.visual.field.enterToSend')}
              />
            </SettingsFieldRow>
          )}
          <SettingsFieldRow
            label={t('settings.ohpichamber.visual.section.followUpBehavior')}
            settingsItem="chat.follow-up-behavior"
          >
            <SettingsChipGroup
              value={followUpBehavior}
              options={followUpOptions}
              onChange={setFollowUpBehavior}
              aria-label={t('settings.ohpichamber.visual.section.followUpBehaviorAria')}
            />
          </SettingsFieldRow>
          <SettingsFieldRow
            label={t('settings.ohpichamber.visual.field.questionsPlacement')}
            info={t('settings.ohpichamber.visual.field.questionsPlacementInfo')}
            settingsItem="chat.questions-placement"
          >
            <SettingsChipGroup
              value={questionsInChat ? 'chat' : 'popup'}
              options={questionsPlacementOptions}
              onChange={(value) => setQuestionsInChat(value === 'chat')}
              aria-label={t('settings.ohpichamber.visual.field.questionsPlacement')}
            />
          </SettingsFieldRow>
        </div>
        <SettingsControlGroup
          title={t('settings.ohpichamber.visual.field.largeTextPaste')}
          info={t('settings.ohpichamber.visual.field.largeTextPasteHint')}
          settingsItem="chat.large-text-paste"
        >
          <SettingsRadioGroup aria-label={t('settings.ohpichamber.visual.field.largeTextPasteAria')}>
            {LARGE_TEXT_PASTE_BEHAVIOR_OPTIONS.map((option) => (
              <SettingsRadioOption
                key={option.id}
                selected={largeTextPasteBehavior === option.id}
                onSelect={() => setLargeTextPasteBehavior(option.id)}
                label={t(option.labelKey)}
                ariaLabel={t('settings.ohpichamber.visual.field.largeTextPasteOptionAria', { option: t(option.labelKey) })}
              />
            ))}
          </SettingsRadioGroup>
        </SettingsControlGroup>
        <SettingsControlGroup
          title={t('settings.ohpichamber.visual.field.documentAttach')}
          info={t('settings.ohpichamber.visual.field.documentAttachHint')}
          settingsItem="chat.document-attach"
        >
          <SettingsRadioGroup aria-label={t('settings.ohpichamber.visual.field.documentAttachAria')}>
            {DOCUMENT_ATTACH_BEHAVIOR_OPTIONS.map((option) => (
              <SettingsRadioOption
                key={option.id}
                selected={documentAttachBehavior === option.id}
                onSelect={() => setDocumentAttachBehavior(option.id)}
                label={t(option.labelKey)}
                ariaLabel={t('settings.ohpichamber.visual.field.documentAttachOptionAria', { option: t(option.labelKey) })}
              />
            ))}
          </SettingsRadioGroup>
        </SettingsControlGroup>
        <div className={SETTINGS_SPACE_CHECKBOX_CLASS}>
          <SettingsCheckboxRow
            checked={snippetPickerEnabled} onChange={setSnippetPickerEnabled}
            label={t('sessions.sidebar.sections.show', { name: snippetPickerName })}
            ariaLabel={t('sessions.sidebar.sections.show', { name: snippetPickerName })}
            settingsItem="chat.snippet-picker"
          />
          <SettingsCheckboxRow
            checked={allowPromptingSubagentSessions}
            onChange={setAllowPromptingSubagentSessions}
            label={t('settings.ohpichamber.visual.field.allowPromptingSubagentSessions')}
            ariaLabel={t('settings.ohpichamber.visual.field.allowPromptingSubagentSessionsAria')}
            settingsItem="chat.subagent-read-only-banner"
          />
          <SettingsCheckboxRow
            checked={savePastedImagesAsFiles}
            onChange={setSavePastedImagesAsFiles}
            label={t('settings.ohpichamber.visual.field.savePastedImagesAsFiles')}
            ariaLabel={t('settings.ohpichamber.visual.field.savePastedImagesAsFiles')}
            info={t('settings.ohpichamber.visual.field.savePastedImagesAsFilesInfo')}
            settingsItem="chat.save-pasted-images"
          />
        </div>
      </SettingsSection>

      {composerSettings.length > 0 || btwSettings.length > 0 ? (
        <SettingsSection
          title={t('settings.chat.section.composerKeywords.title')}
          description={t('settings.chat.section.composerKeywords.description')}
          settingsItem="chat.composer-keywords"
        >
          <div className={SETTINGS_SPACE_ROW_CLASS}>
            {[...composerSettings, ...btwSettings].map((s) => (
              <OmpRowControl
                key={s.id}
                setting={s}
                value={ompForm[s.id] !== undefined ? ompForm[s.id] : s.value}
                disabled={ompLoading}
                onChange={(val) => void updateOmpSetting(s.id, val)}
              />
            ))}
          </div>
        </SettingsSection>
      ) : null}

      <SettingsSection title={t('settings.layout.chat.section.draftsAndHistory')} contentClassName={SETTINGS_SPACE_ROW_CLASS}>
        <div className={SETTINGS_SPACE_CHECKBOX_CLASS}>
          <SettingsCheckboxRow
            checked={persistChatDraft}
            onChange={(enabled) => {
              setPersistChatDraft(enabled);
              void updateDesktopSettings({ persistChatDraft: enabled });
            }}
            label={t('settings.ohpichamber.visual.field.persistDraftMessages')}
            ariaLabel={t('settings.ohpichamber.visual.field.persistDraftMessagesAria')}
            settingsItem="chat.persist-drafts"
          />
          {isMobile ? null : (
            <SettingsCheckboxRow
              checked={inputSpellcheckEnabled}
              onChange={(enabled) => {
                setInputSpellcheckEnabled(enabled);
                void updateDesktopSettings({ inputSpellcheckEnabled: enabled });
              }}
              label={t('settings.ohpichamber.visual.field.enableSpellcheckInTextInputs')}
              ariaLabel={t('settings.ohpichamber.visual.field.enableSpellcheckInTextInputsAria')}
              settingsItem="chat.spellcheck"
            />
          )}
        </div>
        <div>
          <SettingsFieldRow
            label={t('settings.ohpichamber.visual.field.inputHistoryScope')}
            info={t('settings.ohpichamber.visual.field.inputHistoryScopeDescription')}
            settingsItem="chat.input-history-scope"
          >
            <SettingsChipGroup
              value={inputHistoryScope}
              options={historyScopeOptions}
              onChange={(scope) => {
                applyInputHistoryScope(scope);
                void updateDesktopSettings({ inputHistoryScope: scope });
              }}
              aria-label={t('settings.ohpichamber.visual.section.inputHistoryScopeAria')}
            />
          </SettingsFieldRow>
          <SettingsFieldRow
            label={t('settings.ohpichamber.visual.field.inputHistoryLimit')}
            description={t('settings.ohpichamber.visual.field.inputHistoryLimitDescription')}
            settingsItem="chat.input-history-limit"
          >
            <div className={SETTINGS_NUMBER_STEPPER_ROW_CLASS}>
              <NumberInput
                value={inputHistoryLimit}
                onValueChange={handleInputHistoryLimitChange}
                min={MIN_INPUT_HISTORY_LIMIT}
                max={MAX_INPUT_HISTORY_LIMIT}
                step={1}
                className={SETTINGS_WIDTH_NUMBER_CLASS}
                deferExternalValueWhileFocused
                aria-label={t('settings.ohpichamber.visual.field.inputHistoryLimitAria')}
              />
              <span className={SETTINGS_NUMBER_UNIT_CLASS}>
                {t('settings.ohpichamber.visual.field.inputHistoryLimitUnit')}
              </span>
            </div>
          </SettingsFieldRow>
        </div>
      </SettingsSection>
    </>
  );
};
