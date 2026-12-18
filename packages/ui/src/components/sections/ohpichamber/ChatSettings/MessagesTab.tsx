import type { ChatWidth } from '@/stores/ui/types';
import React from 'react';
import { Input } from '@/components/ui/input';
import { useOmpPageSettings } from '@/components/sections/shared/useOmpPageSettings';
import { OmpRowControl } from '@/components/sections/shared/OmpRowControl';
import { SettingsSection, SettingsFieldRow, SettingsCheckboxRow, SettingsChipGroup, SETTINGS_SPACE_CHECKBOX_CLASS, SETTINGS_SPACE_ROW_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { updateDesktopSettings } from '@/lib/persistence';
import { DEFAULT_SELECTION_APPROVAL_TEXT, useUIStore } from '@/stores/useUIStore';
import { MessageSearchSettings } from '../MessageSearchSettings';
import { useChipOptions, type ChipOption } from './useChipOptions';

const ACTIVITY_RENDER_MODE_OPTIONS: ChipOption<'collapsed' | 'grouped' | 'summary'>[] = [
  { id: 'collapsed', labelKey: 'settings.ohpichamber.visual.option.activityRenderMode.collapsed.label' },
  { id: 'grouped', labelKey: 'settings.ohpichamber.visual.option.activityRenderMode.grouped.label' },
  { id: 'summary', labelKey: 'settings.ohpichamber.visual.option.activityRenderMode.summary.label' },
];

const USER_MESSAGE_RENDERING_OPTIONS: ChipOption<'markdown' | 'plain'>[] = [
  { id: 'markdown', labelKey: 'settings.ohpichamber.visual.option.userMessageRendering.markdown.label' },
  { id: 'plain', labelKey: 'settings.ohpichamber.visual.option.userMessageRendering.plain.label' },
];

const MERMAID_RENDERING_OPTIONS: ChipOption<'svg' | 'ascii'>[] = [
  { id: 'svg', labelKey: 'settings.ohpichamber.visual.option.mermaidRendering.svg.label' },
  { id: 'ascii', labelKey: 'settings.ohpichamber.visual.option.mermaidRendering.ascii.label' },
];

const DIFF_LAYOUT_OPTIONS: ChipOption<'dynamic' | 'inline' | 'side-by-side'>[] = [
  { id: 'dynamic', labelKey: 'settings.ohpichamber.visual.option.diffLayout.dynamic.label' },
  { id: 'inline', labelKey: 'settings.ohpichamber.visual.option.diffLayout.inline.label' },
  { id: 'side-by-side', labelKey: 'settings.ohpichamber.visual.option.diffLayout.sideBySide.label' },
];

const CHAT_WIDTH_OPTIONS: ChipOption<ChatWidth>[] = [
  { id: 'default', labelKey: 'settings.ohpichamber.visual.option.chatWidth.default.label' },
  { id: 'wider', labelKey: 'settings.ohpichamber.visual.option.chatWidth.wider.label' },
  { id: 'full', labelKey: 'settings.ohpichamber.visual.option.chatWidth.full.label' },
];

const NESTED_OPTION_CLASS = 'ps-6';

const SelectionApprovalField: React.FC = () => {
  const { t } = useI18n();
  const selectionApprovalText = useUIStore((state) => state.selectionApprovalText);
  const setSelectionApprovalText = useUIStore((state) => state.setSelectionApprovalText);

  return (
    <SettingsFieldRow
      label={t('settings.ohpichamber.visual.field.selectionApprovalText')}
      info={t('settings.ohpichamber.visual.field.selectionApprovalTextInfo')}
      settingsItem="chat.selection-approval-text"
    >
      <Input
        value={selectionApprovalText}
        placeholder={DEFAULT_SELECTION_APPROVAL_TEXT}
        maxLength={1000}
        onChange={(event) => setSelectionApprovalText(event.target.value)}
        aria-label={t('settings.ohpichamber.visual.field.selectionApprovalText')}
        className="w-full"
        dir="auto"
      />
    </SettingsFieldRow>
  );
};

export const MessagesTab: React.FC = () => {
  const { t } = useI18n();
  const activityRenderMode = useUIStore((state) => state.activityRenderMode);
  const setActivityRenderMode = useUIStore((state) => state.setActivityRenderMode);
  const showReasoningTraces = useUIStore((state) => state.showReasoningTraces);
  const setShowReasoningTraces = useUIStore((state) => state.setShowReasoningTraces);
  const collapsibleThinkingBlocks = useUIStore((state) => state.collapsibleThinkingBlocks);
  const setCollapsibleThinkingBlocks = useUIStore((state) => state.setCollapsibleThinkingBlocks);
  const expandReasoningWhileStreaming = useUIStore((state) => state.expandReasoningWhileStreaming);
  const setExpandReasoningWhileStreaming = useUIStore((state) => state.setExpandReasoningWhileStreaming);
  const showToolFileIcons = useUIStore((state) => state.showToolFileIcons);
  const setShowToolFileIcons = useUIStore((state) => state.setShowToolFileIcons);
  const showTurnChangedFiles = useUIStore((state) => state.showTurnChangedFiles);
  const setShowTurnChangedFiles = useUIStore((state) => state.setShowTurnChangedFiles);
  const streamingAutoFollowEnabled = useUIStore((state) => state.streamingAutoFollowEnabled);
  const setStreamingAutoFollowEnabled = useUIStore((state) => state.setStreamingAutoFollowEnabled);
  const chatWidth = useUIStore((state) => state.chatWidth);
  const setChatWidth = useUIStore((state) => state.setChatWidth);
  const promptNavigatorEnabled = useUIStore((state) => state.promptNavigatorEnabled);
  const setPromptNavigatorEnabled = useUIStore((state) => state.setPromptNavigatorEnabled);
  const collapsibleUserMessages = useUIStore((state) => state.collapsibleUserMessages);
  const setCollapsibleUserMessages = useUIStore((state) => state.setCollapsibleUserMessages);
  const stickyUserHeader = useUIStore((state) => state.stickyUserHeader);
  const setStickyUserHeader = useUIStore((state) => state.setStickyUserHeader);
  const showSplitAssistantMessageActions = useUIStore((state) => state.showSplitAssistantMessageActions);
  const setShowSplitAssistantMessageActions = useUIStore((state) => state.setShowSplitAssistantMessageActions);
  const userMessageRenderingMode = useUIStore((state) => state.userMessageRenderingMode);
  const setUserMessageRenderingMode = useUIStore((state) => state.setUserMessageRenderingMode);
  const mermaidRenderingMode = useUIStore((state) => state.mermaidRenderingMode);
  const setMermaidRenderingMode = useUIStore((state) => state.setMermaidRenderingMode);
  const diffLayoutPreference = useUIStore((state) => state.diffLayoutPreference);
  const setDiffLayoutPreference = useUIStore((state) => state.setDiffLayoutPreference);
  const codeBlockLineWrap = useUIStore((state) => state.codeBlockLineWrap);
  const setCodeBlockLineWrap = useUIStore((state) => state.setCodeBlockLineWrap);
  const tableCellWrap = useUIStore((state) => state.tableCellWrap);
  const setTableCellWrap = useUIStore((state) => state.setTableCellWrap);
  const copyMessagesAsPlainText = useUIStore((state) => state.copyMessagesAsPlainText);
  const setCopyMessagesAsPlainText = useUIStore((state) => state.setCopyMessagesAsPlainText);
  const activityOptions = useChipOptions(ACTIVITY_RENDER_MODE_OPTIONS);
  const userMessageOptions = useChipOptions(USER_MESSAGE_RENDERING_OPTIONS);
  const mermaidOptions = useChipOptions(MERMAID_RENDERING_OPTIONS);
  const diffLayoutOptions = useChipOptions(DIFF_LAYOUT_OPTIONS);
  const chatWidthOptions = useChipOptions(CHAT_WIDTH_OPTIONS);

  const handleActivityRenderModeChange = (mode: 'collapsed' | 'grouped' | 'summary') => {
    setActivityRenderMode(mode);
    void updateDesktopSettings({ activityRenderMode: mode, chatRenderMode: 'live' });
  };
  const { form: ompForm, updateSetting: updateOmpSetting, getSectionSettings, loading: ompLoading } = useOmpPageSettings('chat');
  const thinkingSettings = getSectionSettings('thinking');
  const imageSettings = getSectionSettings('images');

  return (
    <>
      <SettingsSection title={t('settings.layout.chat.section.activity')} contentClassName={SETTINGS_SPACE_ROW_CLASS}>
        <SettingsFieldRow label={t('settings.ohpichamber.visual.section.activityDefault')} settingsItem="chat.activity-default">
          <SettingsChipGroup
            value={activityRenderMode}
            options={activityOptions}
            onChange={handleActivityRenderModeChange}
            aria-label={t('settings.ohpichamber.visual.section.activityDefaultAria')}
          />
        </SettingsFieldRow>
        <div className={SETTINGS_SPACE_CHECKBOX_CLASS} data-settings-item="chat.reasoning">
          <SettingsCheckboxRow
            checked={showReasoningTraces}
            onChange={setShowReasoningTraces}
            label={t('settings.ohpichamber.visual.field.showReasoningTraces')}
            ariaLabel={t('settings.ohpichamber.visual.field.showReasoningTracesAria')}
            settingsItem="chat.reasoning-traces"
          />
          {showReasoningTraces ? (
            <SettingsCheckboxRow
              checked={collapsibleThinkingBlocks}
              onChange={setCollapsibleThinkingBlocks}
              label={t('settings.ohpichamber.visual.field.collapsibleThinkingBlocks')}
              ariaLabel={t('settings.ohpichamber.visual.field.collapsibleThinkingBlocksAria')}
              className={NESTED_OPTION_CLASS}
            />
          ) : null}
          {showReasoningTraces && collapsibleThinkingBlocks ? (
            <SettingsCheckboxRow
              checked={expandReasoningWhileStreaming}
              onChange={setExpandReasoningWhileStreaming}
              label={t('settings.ohpichamber.visual.field.expandReasoningWhileStreaming')}
              ariaLabel={t('settings.ohpichamber.visual.field.expandReasoningWhileStreamingAria')}
              info={t('settings.ohpichamber.visual.field.expandReasoningWhileStreamingInfo')}
              className={NESTED_OPTION_CLASS}
            />
          ) : null}
          <SettingsCheckboxRow
            checked={showToolFileIcons}
            onChange={(enabled) => {
              setShowToolFileIcons(enabled);
              void updateDesktopSettings({ showToolFileIcons: enabled });
            }}
            label={t('settings.ohpichamber.visual.field.showToolFileIcons')}
            ariaLabel={t('settings.ohpichamber.visual.field.showToolFileIconsAria')}
            settingsItem="chat.tool-file-icons"
          />
          <SettingsCheckboxRow
            checked={showTurnChangedFiles}
            onChange={(enabled) => {
              setShowTurnChangedFiles(enabled);
              void updateDesktopSettings({ showTurnChangedFiles: enabled });
            }}
            label={t('settings.ohpichamber.visual.field.showTurnChangedFiles')}
            ariaLabel={t('settings.ohpichamber.visual.field.showTurnChangedFilesAria')}
            settingsItem="chat.changed-files"
          />
        </div>
      </SettingsSection>

      <SettingsSection
        title={t('settings.layout.chat.section.reading')}
        settingsItem="chat.message-appearance"
      >
        <SettingsFieldRow
          label={t('settings.ohpichamber.visual.field.chatWidth')}
          info={t('settings.ohpichamber.visual.field.chatWidthInfo')}
          settingsItem="chat.width"
        >
          <SettingsChipGroup
            value={chatWidth}
            options={chatWidthOptions}
            onChange={setChatWidth}
            aria-label={t('settings.ohpichamber.visual.field.chatWidth')}
          />
        </SettingsFieldRow>
        <div className={'space-y-2'}>
          <SettingsCheckboxRow
            checked={streamingAutoFollowEnabled}
            onChange={setStreamingAutoFollowEnabled}
            label={t('settings.ohpichamber.visual.field.streamingAutoFollow')}
            ariaLabel={t('settings.ohpichamber.visual.field.streamingAutoFollowAria')}
            info={t('settings.ohpichamber.visual.field.streamingAutoFollowInfo')}
            settingsItem="chat.streaming-auto-follow"
          />
          <SettingsCheckboxRow
            checked={collapsibleUserMessages}
            onChange={(enabled) => {
              setCollapsibleUserMessages(enabled);
              void updateDesktopSettings({ collapsibleUserMessages: enabled });
            }}
            label={t('settings.ohpichamber.visual.field.collapsibleUserMessages')}
            ariaLabel={t('settings.ohpichamber.visual.field.collapsibleUserMessagesAria')}
            settingsItem="chat.collapsible-user-messages"
          />
          <SettingsCheckboxRow
            checked={stickyUserHeader}
            onChange={(enabled) => {
              setStickyUserHeader(enabled);
              void updateDesktopSettings({ stickyUserHeader: enabled });
            }}
            label={t('settings.ohpichamber.visual.field.stickyUserHeader')}
            ariaLabel={t('settings.ohpichamber.visual.field.stickyUserHeaderAria')}
            settingsItem="chat.sticky-user-header"
          />
          <SettingsCheckboxRow
            checked={promptNavigatorEnabled}
            onChange={(enabled) => {
              setPromptNavigatorEnabled(enabled);
              void updateDesktopSettings({ promptNavigatorEnabled: enabled });
            }}
            label={t('settings.ohpichamber.visual.field.promptNavigatorEnabled')}
            ariaLabel={t('settings.ohpichamber.visual.field.promptNavigatorEnabledAria')}
            settingsItem="chat.prompt-navigator"
          />
          <SettingsCheckboxRow
            checked={showSplitAssistantMessageActions}
            onChange={(enabled) => {
              setShowSplitAssistantMessageActions(enabled);
              void updateDesktopSettings({ showSplitAssistantMessageActions: enabled });
            }}
            label={t('settings.ohpichamber.visual.field.showSplitAssistantMessageActions')}
            ariaLabel={t('settings.ohpichamber.visual.field.showSplitAssistantMessageActionsAria')}
            info={t('settings.ohpichamber.visual.field.showSplitAssistantMessageActionsTooltip')}
            settingsItem="chat.inline-assistant-actions"
          />
          <SelectionApprovalField />
        </div>
      </SettingsSection>

      <SettingsSection title={t('settings.layout.chat.section.formatting')} contentClassName={SETTINGS_SPACE_ROW_CLASS}>
        <div>
          <SettingsFieldRow label={t('settings.ohpichamber.visual.section.userMessageRendering')} settingsItem="chat.user-message-rendering">
            <SettingsChipGroup
              value={userMessageRenderingMode === 'markdown' ? 'markdown' : 'plain'}
              options={userMessageOptions}
              onChange={(mode) => {
                setUserMessageRenderingMode(mode);
                void updateDesktopSettings({ userMessageRenderingMode: mode });
              }}
              aria-label={t('settings.ohpichamber.visual.section.userMessageRenderingAria')}
            />
          </SettingsFieldRow>
          <SettingsFieldRow label={t('settings.ohpichamber.visual.section.mermaidRendering')} settingsItem="chat.mermaid-rendering">
            <SettingsChipGroup
              value={mermaidRenderingMode}
              options={mermaidOptions}
              onChange={(mode) => {
                setMermaidRenderingMode(mode);
                void updateDesktopSettings({ mermaidRenderingMode: mode });
              }}
              aria-label={t('settings.ohpichamber.visual.section.mermaidRenderingAria')}
            />
          </SettingsFieldRow>
          <SettingsFieldRow label={t('settings.ohpichamber.visual.section.diffLayout')} settingsItem="chat.diff-layout">
            <SettingsChipGroup
              value={diffLayoutPreference}
              options={diffLayoutOptions}
              onChange={setDiffLayoutPreference}
              aria-label={t('settings.ohpichamber.visual.section.diffLayoutAria')}
            />
          </SettingsFieldRow>
        </div>
        <div className={SETTINGS_SPACE_CHECKBOX_CLASS}>
          <SettingsCheckboxRow
            checked={codeBlockLineWrap}
            onChange={setCodeBlockLineWrap}
            label={t('settings.ohpichamber.visual.field.codeBlockLineWrap')}
            ariaLabel={t('settings.ohpichamber.visual.field.codeBlockLineWrapAria')}
            settingsItem="chat.code-block-line-wrap"
          />
          <SettingsCheckboxRow
            checked={tableCellWrap}
            onChange={setTableCellWrap}
            label={t('settings.ohpichamber.visual.field.tableCellWrap')}
            ariaLabel={t('settings.ohpichamber.visual.field.tableCellWrapAria')}
            info={t('settings.ohpichamber.visual.field.tableCellWrapInfo')}
            settingsItem="chat.table-cell-wrap"
          />
          <SettingsCheckboxRow
            checked={copyMessagesAsPlainText}
            onChange={setCopyMessagesAsPlainText}
            label={t('settings.ohpichamber.visual.field.copyMessagesAsPlainText')}
            ariaLabel={t('settings.ohpichamber.visual.field.copyMessagesAsPlainTextAria')}
            info={t('settings.ohpichamber.visual.field.copyMessagesAsPlainTextInfo')}
            settingsItem="chat.copy-plain-text"
          />
        </div>
      </SettingsSection>

      {/* Reasoning & Thinking */}
      <SettingsSection
        title={t('settings.chat.section.thinking.title')}
        description={t('settings.chat.section.thinking.description')}
        settingsItem="chat.section.thinking"
      >
        <div className={SETTINGS_SPACE_ROW_CLASS}>
          {thinkingSettings.map((s) => (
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

      {/* Image Handling */}
      <SettingsSection
        title={t('settings.chat.section.images.title')}
        description={t('settings.chat.section.images.description')}
        settingsItem="chat.section.images"
      >
        <div className={SETTINGS_SPACE_ROW_CLASS}>
          {imageSettings.map((s) => (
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

      <MessageSearchSettings />
    </>
  );
};
