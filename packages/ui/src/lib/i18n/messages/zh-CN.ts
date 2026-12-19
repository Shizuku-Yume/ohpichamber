import type { I18nKey } from './en';
import { settingsDict } from './zh-CN.settings';
import { referencePickerI18n } from './reference-picker.i18n';
import { repositoryDiscussionsI18n } from './repository-discussions.i18n';
import { sessionMenuHintsI18n } from './session-menu-hints.i18n';
import { projectKnowledgeI18n } from './project-knowledge.i18n';
import { fileArtifactsI18n } from './file-artifacts.i18n';
import { fileContentSearchI18n } from './file-content-search.i18n';
import { fileEditorAidsI18n } from './file-editor-aids.i18n';
import { htmlRenderI18n } from './html-render.i18n';
import { documentToolbarI18n } from './document-toolbar.i18n';
import { uiBlocksI18n } from './ui-blocks.i18n';
import { aboutReleaseNotesI18n } from './about-release-notes.i18n';
import { ompCommandSettingsI18n } from './omp-command-settings.i18n';
import { updateCheckErrorsI18n } from './update-check-errors.i18n';
import { hostRequestErrorI18n } from './host-request-error.i18n';
import { updateIdleI18n } from './update-idle.i18n';
import { secretRequestI18n } from './secret-request.i18n';
import { questionsInChatI18n } from './questions-in-chat.i18n';
import { sessionNoticesI18n } from './session-notices.i18n';
import { settingsHintsI18n } from './settings-hints.i18n';
import { usageStatsI18n } from './usage-stats.i18n';
import { webSearchI18n } from './websearch.i18n';
import { sessionWarmingI18n } from './session-warming.i18n';
import { sessionCostI18n } from './session-cost.i18n';
import { connectionHeartbeatI18n } from './connection-heartbeat.i18n';
import { compactionSettingsI18n } from './compaction-settings.i18n';
import { heapSnapshotI18n } from './heap-snapshot.i18n';
import { imageToolI18n } from './image-tool.i18n';
import { sharePagesI18n } from './share-pages.i18n';
import { receivedPagesI18n } from './received-pages.i18n';
import { usageToolI18n } from './usage-tool.i18n';
import { ohpichamberToolsLayoutI18n } from './ohpichamber-tools-layout.i18n';
import { ohpichamberToolOutputI18n } from './ohpichamber-tool-output.i18n';
import { agentStatusI18n } from './agent-status.i18n';
import { androidWidgetsI18n } from './android-widgets.i18n';
import { selectionApprovalI18n } from './selection-approval.i18n';
import { snippetsI18n } from './snippets.i18n';
import { sidebarWorkI18n } from './sidebar-work.i18n';
import { sidebarSectionsI18n } from './sidebar-sections.i18n';
import { worktreeArchiveI18n } from './worktree-archive.i18n';
import { operatorChildrenI18n } from './operator-children.i18n';
import { omniSearchI18n } from './omni-search.i18n';
import { overviewI18n } from './overview.i18n';
import { sourceBoardI18n } from './source-board.i18n';
import { stacksI18n } from './stacks.i18n';
import { prReviewI18n } from './pr-review.i18n';
import { changeReviewI18n } from './change-review.i18n';
import { projectActionsI18n } from './project-actions.i18n';
import { gitIdentityEditorI18n } from './git-identity-editor.i18n';
import { environmentI18n } from './environment.i18n';
import { providersI18n } from './providers.i18n';
import { mcpGridI18n } from './mcp-grid.i18n';
import { pluginsGridI18n } from './plugins-grid.i18n';
import { integrationsCatalogI18n } from './integrations-catalog.i18n';
import { diffFindI18n } from './diff-find.i18n';
import { contextWindowI18n } from './context-window.i18n';
import { markdownOutlineI18n } from './markdown-outline.i18n';
import { markdownGithubI18n } from './markdown-github.i18n';
import { autocompleteScopeI18n } from './autocomplete-scope.i18n';
import { workflowsI18n } from './workflows.i18n';
import { subagentsI18n } from './subagents.i18n';
import { sessionReferencesI18n } from './session-references.i18n';
import { integrateConflictI18n } from './integrate-conflict.i18n';
import { tooltipsDiffI18n } from './tooltips-diff.i18n';
import { tooltipsFilesI18n } from './tooltips-files.i18n';
import { tooltipsGitI18n } from './tooltips-git.i18n';
import { tooltipsWalkthroughI18n } from './tooltips-walkthrough.i18n';
import { tooltipsTerminalBrowserI18n } from './tooltips-terminal-browser.i18n';
import { tooltipsWorkspaceI18n } from './tooltips-workspace.i18n';
import { tooltipsPanelI18n } from './tooltips-panel.i18n';
import { tooltipsTrackerI18n } from './tooltips-tracker.i18n';
import { tooltipsChatI18n } from './tooltips-chat.i18n';
import { agentToolPermissionsI18n } from "./agent-tool-permissions.i18n";
import { todoTrayI18n } from './todo-tray.i18n';
import { chatWorkbenchI18n } from './chat-workbench.i18n';
import { pluginsMarketplaceI18n } from './plugins-marketplace.i18n';
import { ompSettingsI18n } from './omp-settings.i18n';
import { behaviorFilesI18n } from './behavior-files.i18n';
import { workerRunsI18n } from './worker-runs.i18n';
import { btwI18n } from './btw.i18n';
import { effortI18n } from './effort.i18n';
import { chatActivityCopyI18n } from './chat-activity-copy.i18n';
import { chatComposerCopyI18n } from './chat-composer-copy.i18n';
import { chatMessagesCopyI18n } from './chat-messages-copy.i18n';
import { chatSessionCopyI18n } from './chat-session-copy.i18n';
import { chatTimelineNoticesCopyI18n } from './chat-timeline-notices-copy.i18n';
import { contextWorkspaceCopyI18n } from './context-workspace-copy.i18n';
import { filesWorkspaceCopyI18n } from './files-workspace-copy.i18n';
import { gitOperationsCopyI18n } from './git-operations-copy.i18n';
import { gitReviewCopyI18n } from './git-review-copy.i18n';
import { integrationEntriesCopyI18n } from './integration-entries-copy.i18n';
import { integrationsCopyI18n } from './integrations-copy.i18n';
import { mobileWorkspaceCopyI18n } from './mobile-workspace-copy.i18n';
import { planningCopyI18n } from './planning-copy.i18n';
import { projectWorkspaceCopyI18n } from './project-workspace-copy.i18n';
import { sessionManagementCopyI18n } from './session-management-copy.i18n';
import { sessionsSidebarCopyI18n } from './sessions-sidebar-copy.i18n';
import { settingsAgentsCopyI18n } from './settings-agents-copy.i18n';
import { settingsAppearanceCopyI18n } from './settings-appearance-copy.i18n';
import { settingsConnectionsCopyI18n } from './settings-connections-copy.i18n';
import { settingsGeneralCopyI18n } from './settings-general-copy.i18n';
import { settingsNetworkCopyI18n } from './settings-network-copy.i18n';
import { settingsPluginsCopyI18n } from './settings-plugins-copy.i18n';
import { settingsProjectsCopyI18n } from './settings-projects-copy.i18n';
import { settingsProvidersCopyI18n } from './settings-providers-copy.i18n';
import { settingsServicesCopyI18n } from './settings-services-copy.i18n';
import { settingsSkillsCopyI18n } from './settings-skills-copy.i18n';
import { settingsWorkbenchCopyI18n } from './settings-workbench-copy.i18n';
import { shellControlsCopyI18n } from './shell-controls-copy.i18n';
import { sourceReviewCopyI18n } from './source-review-copy.i18n';
import { startupConnectionCopyI18n } from './startup-connection-copy.i18n';
import { workspaceToolsCopyI18n } from './workspace-tools-copy.i18n';

export const dict: Record<I18nKey, string> = {
  ...settingsDict,
  ...selectionApprovalI18n['zh-CN'],
  ...referencePickerI18n['zh-CN'],
  ...repositoryDiscussionsI18n['zh-CN'],
  ...sessionMenuHintsI18n['zh-CN'],
  ...projectKnowledgeI18n['zh-CN'],
  ...fileArtifactsI18n['zh-CN'],
  ...fileContentSearchI18n['zh-CN'],
  ...fileEditorAidsI18n['zh-CN'],
  ...htmlRenderI18n['zh-CN'],
  ...documentToolbarI18n['zh-CN'],
  ...uiBlocksI18n['zh-CN'],
  ...aboutReleaseNotesI18n['zh-CN'],
  ...ompCommandSettingsI18n['zh-CN'],
  ...updateCheckErrorsI18n['zh-CN'],
  ...hostRequestErrorI18n['zh-CN'],
  ...updateIdleI18n['zh-CN'],
  ...secretRequestI18n['zh-CN'],
  ...questionsInChatI18n['zh-CN'],
  ...sessionNoticesI18n['zh-CN'],
  ...settingsHintsI18n['zh-CN'],
  ...usageStatsI18n['zh-CN'],
  ...webSearchI18n['zh-CN'],
  ...sessionWarmingI18n['zh-CN'],
  ...sessionCostI18n['zh-CN'],
  ...connectionHeartbeatI18n['zh-CN'],
  ...compactionSettingsI18n['zh-CN'],
  ...heapSnapshotI18n['zh-CN'],
  ...imageToolI18n['zh-CN'],
  ...sharePagesI18n['zh-CN'],
  ...receivedPagesI18n['zh-CN'],
  ...usageToolI18n['zh-CN'],
  ...ohpichamberToolsLayoutI18n['zh-CN'],
  ...ohpichamberToolOutputI18n['zh-CN'],
  ...agentStatusI18n['zh-CN'],
  ...androidWidgetsI18n['zh-CN'],
  ...snippetsI18n['zh-CN'],
  ...sidebarWorkI18n['zh-CN'],
  ...sidebarSectionsI18n['zh-CN'],
  ...worktreeArchiveI18n['zh-CN'],
  ...operatorChildrenI18n['zh-CN'],
  ...omniSearchI18n['zh-CN'],
  ...overviewI18n['zh-CN'],
  ...sourceBoardI18n['zh-CN'],
  ...stacksI18n['zh-CN'],
  ...prReviewI18n['zh-CN'],
  ...changeReviewI18n['zh-CN'],
  ...projectActionsI18n['zh-CN'],
  ...gitIdentityEditorI18n['zh-CN'],
  ...environmentI18n['zh-CN'],
  ...providersI18n['zh-CN'],
  ...mcpGridI18n['zh-CN'],
  ...pluginsGridI18n['zh-CN'],
  ...integrationsCatalogI18n['zh-CN'],
  ...diffFindI18n['zh-CN'],
  ...contextWindowI18n['zh-CN'],
  ...markdownOutlineI18n['zh-CN'],
  ...markdownGithubI18n['zh-CN'],
  ...autocompleteScopeI18n['zh-CN'],
  ...workflowsI18n['zh-CN'],
  ...subagentsI18n['zh-CN'],
  ...sessionReferencesI18n['zh-CN'],
  ...integrateConflictI18n['zh-CN'],
  ...tooltipsDiffI18n['zh-CN'],
  ...tooltipsFilesI18n['zh-CN'],
  ...tooltipsGitI18n['zh-CN'],
  ...tooltipsWalkthroughI18n['zh-CN'],
  ...tooltipsTerminalBrowserI18n['zh-CN'],
  ...tooltipsWorkspaceI18n['zh-CN'],
  ...tooltipsPanelI18n['zh-CN'],
  ...tooltipsTrackerI18n['zh-CN'],
  ...tooltipsChatI18n['zh-CN'],
  ...todoTrayI18n['zh-CN'],
  ...chatWorkbenchI18n['zh-CN'],
  ...btwI18n['zh-CN'],
  ...ompSettingsI18n['zh-CN'],
  ...behaviorFilesI18n['zh-CN'],
  ...pluginsMarketplaceI18n['zh-CN'],
  ...workerRunsI18n['zh-CN'],
  ...agentToolPermissionsI18n["zh-CN"],
  ...effortI18n['zh-CN'],
  ...chatActivityCopyI18n['zh-CN'],
  ...chatComposerCopyI18n['zh-CN'],
  ...chatMessagesCopyI18n['zh-CN'],
  ...chatSessionCopyI18n['zh-CN'],
  ...chatTimelineNoticesCopyI18n['zh-CN'],
  ...contextWorkspaceCopyI18n['zh-CN'],
  ...filesWorkspaceCopyI18n['zh-CN'],
  ...gitOperationsCopyI18n['zh-CN'],
  ...gitReviewCopyI18n['zh-CN'],
  ...integrationEntriesCopyI18n['zh-CN'],
  ...integrationsCopyI18n['zh-CN'],
  ...mobileWorkspaceCopyI18n['zh-CN'],
  ...planningCopyI18n['zh-CN'],
  ...projectWorkspaceCopyI18n['zh-CN'],
  ...sessionManagementCopyI18n['zh-CN'],
  ...sessionsSidebarCopyI18n['zh-CN'],
  ...settingsAgentsCopyI18n['zh-CN'],
  ...settingsAppearanceCopyI18n['zh-CN'],
  ...settingsConnectionsCopyI18n['zh-CN'],
  ...settingsGeneralCopyI18n['zh-CN'],
  ...settingsNetworkCopyI18n['zh-CN'],
  ...settingsPluginsCopyI18n['zh-CN'],
  ...settingsProjectsCopyI18n['zh-CN'],
  ...settingsProvidersCopyI18n['zh-CN'],
  ...settingsServicesCopyI18n['zh-CN'],
  ...settingsSkillsCopyI18n['zh-CN'],
  ...settingsWorkbenchCopyI18n['zh-CN'],
  ...shellControlsCopyI18n['zh-CN'],
  ...sourceReviewCopyI18n['zh-CN'],
  ...startupConnectionCopyI18n['zh-CN'],
  ...workspaceToolsCopyI18n['zh-CN'],
};
