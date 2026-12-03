
import { canKeepScreenAwake } from '@/lib/platform';
import type { I18nKey } from '@/lib/i18n/store';
import type { SettingsPageSlug, SettingsRuntimeContext } from './metadata';
import { getSettingsPageMeta } from './metadata';
import { getCustomizableShortcutActions } from '@/lib/shortcuts';
import { ompLayoutSettingIds } from '@/components/sections/ohpichamber/ompSettingsLayout';
import { CHAT_SENDING_SEARCH_ITEMS } from './search-chat-sending';
import { MODEL_ROLES_CUSTOM_SECTION_SEARCH_ITEM, usageResetsSearchItems } from './search-usage-resets';
import { SIDEBAR_SESSION_SEARCH_ITEMS } from './search-sidebar-sessions';
import { SESSION_COST_SEARCH_ITEMS } from './search-session-limits';
import { ompPageSearchItems } from './search-omp-pages';

/** The search anchor of one shortcut's row: the id the Shortcuts page names it by. */
export const shortcutSearchItemId = (actionId: string): string => `shortcuts.action.${actionId}`;

export interface SettingsSearchItem {
  id: string;
  page: SettingsPageSlug;
  titleKey: I18nKey;
  descriptionKey?: I18nKey;
  keywords?: string[];
  isAvailable?: (ctx: SettingsSearchAvailabilityContext) => boolean;
}

export interface SettingsSearchResult extends SettingsSearchItem {
  title: string;
  description: string | null;
  pageTitle: string;
}

export interface SettingsSearchAvailabilityContext extends SettingsRuntimeContext {
  isMobile: boolean;
  isDesktopLocalOrigin: boolean;
  isMac: boolean;
  isWindows: boolean;
  isLinux: boolean;
}

/**
 * One search entry per OMP row the page draws, built from the same layout table
 * the page renders. A hand-kept index drifted to 47 anchors of 132 and left most
 * engine rows unreachable; deriving it here means a row cannot join the page
 * without becoming searchable.
 */
const ompLayoutSearchItems = (): SettingsSearchItem[] => ompLayoutSettingIds().map((settingId) => ({
  id: `omp.${settingId}`,
  page: 'omp' as const,
  titleKey: `settings.omp.items.${settingId}.label` as I18nKey,
  descriptionKey: `settings.omp.items.${settingId}.description` as I18nKey,
}));

/**
 * The settings search index. Every `titleKey`/`descriptionKey` must exist in the
 * English dictionary: a key with no copy resolves to the key itself and shows a
 * raw `settings.…` string, so an entry without copy is dead weight, not a row.
 * `search.test.ts` holds that invariant.
 */
export const SETTINGS_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'about.omp-command',
    page: 'about',
    titleKey: 'settings.ohpichamber.about.ompCommand.field.label',
    descriptionKey: 'settings.ohpichamber.about.ompCommand.field.info',
    keywords: ['terminal', 'omp', 'command', 'path', 'cli', 'shell'],
  },
  {
    id: 'omp.configFile',
    page: 'omp',
    titleKey: 'settings.omp.configFile.title',
    keywords: ['advanced', 'config.yml', 'config', 'terminal', 'egress', 'settings', 'dynamic', 'omp configuration'],
  },
  {
    id: 'model-roles.section.chat',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.title',
    descriptionKey: 'settings.omp.modelRoles.description',
    keywords: ['model roles', 'roles', 'models', 'thinking effort', 'assignments'],
  },
  ...ompLayoutSearchItems(),
  ...ompPageSearchItems(),
  ...usageResetsSearchItems(),
  {
    id: 'omp.modelRoles.default',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.default.label',
    descriptionKey: 'settings.omp.modelRoles.role.default.desc',
    keywords: ['model role', 'default', 'role', 'primary', 'new sessions'],
  },
  {
    id: 'omp.modelRoles.smol',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.smol.label',
    descriptionKey: 'settings.omp.modelRoles.role.smol.desc',
    keywords: ['model role', 'small model', 'smol', 'summary', 'recap', 'cheap', 'role'],
  },
  {
    id: 'omp.modelRoles.slow',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.slow.label',
    descriptionKey: 'settings.omp.modelRoles.role.slow.desc',
    keywords: ['model role', 'walkthrough', 'slow', 'diff', 'review', 'role'],
  },
  {
    id: 'omp.modelRoles.plan',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.plan.label',
    descriptionKey: 'settings.omp.modelRoles.role.plan.desc',
    keywords: ['model role', 'plan', 'plan mode', 'role'],
  },
  {
    id: 'omp.modelRoles.memory',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.memory.label',
    descriptionKey: 'settings.omp.modelRoles.role.memory.desc',
    keywords: ['model role', 'memory', 'role'],
  },
  {
    id: 'omp.modelRoles.task',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.task.label',
    descriptionKey: 'settings.omp.modelRoles.role.task.desc',
    keywords: ['model role', 'task', 'role'],
  },
  {
    id: 'omp.modelRoles.advisor',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.advisor.label',
    descriptionKey: 'settings.omp.modelRoles.role.advisor.desc',
    keywords: ['model role', 'advisor', 'role'],
  },
  {
    id: 'omp.modelRoles.vision',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.vision.label',
    descriptionKey: 'settings.omp.modelRoles.role.vision.desc',
    keywords: ['model role', 'role', 'vision', 'image input', 'screenshots'],
  },
  {
    id: 'omp.modelRoles.commit',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.commit.label',
    descriptionKey: 'settings.omp.modelRoles.role.commit.desc',
    keywords: ['model role', 'role', 'commit', 'message', 'commit message model', 'generation', 'pr description'],
  },
  {
    id: 'omp.modelRoles.tiny',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.tiny.label',
    descriptionKey: 'settings.omp.modelRoles.role.tiny.desc',
    keywords: ['model role', 'role', 'tiny', 'classification', 'extraction', 'cheap'],
  },
  {
    id: 'omp.modelRoles.widget',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.widget.label',
    descriptionKey: 'settings.omp.modelRoles.role.widget.desc',
    keywords: ['model role', 'role', 'widget', 'job widgets', 'jobs'],
  },
  {
    id: 'omp.modelRoles.judge',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.judge.label',
    descriptionKey: 'settings.omp.modelRoles.role.judge.desc',
    keywords: ['model role', 'role', 'judge', 'grading', 'evaluation', 'goal check'],
  },
  {
    id: 'omp.modelRoles.image',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.role.image.label',
    descriptionKey: 'settings.omp.modelRoles.role.image.desc',
    keywords: ['model role', 'image', 'role'],
  },
  {
    id: 'chat.activity-default',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.section.activityDefault',
    keywords: ['activity', 'collapsed', 'text', 'expanded', 'live', 'tools', 'history'],
  },
  {
    id: 'appearance.language',
    page: 'appearance',
    titleKey: 'settings.appearance.language.label',
    descriptionKey: 'settings.appearance.language.description',
    keywords: ['locale', 'translation', 'ui language'],
  },
  {
    id: 'appearance.time-format',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.timeFormat',
    keywords: ['clock', '12h', '24h'],
  },
  {
    id: 'appearance.week-start',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.weekStartsOn',
    keywords: ['calendar', 'monday', 'sunday'],
  },
  {
    id: 'appearance.light-theme',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.lightTheme',
    keywords: ['theme', 'color', 'light mode'],
  },
  {
    id: 'appearance.dark-theme',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.darkTheme',
    keywords: ['theme', 'color', 'dark mode'],
  },
  {
    id: 'appearance.import-theme',
    page: 'appearance',
    titleKey: 'settings.themeImport.action',
    descriptionKey: 'settings.themeImport.catalogHint',
    keywords: ['theme', 'import', 'vscode', 'open vsx', 'openvsx', 'json', 'jsonc', 'syntax', 'palette'],
  },
  {
    id: 'appearance.dock-badge',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.dockBadge',
    descriptionKey: 'settings.ohpichamber.visual.field.dockBadgeHint',
    keywords: ['dock', 'badge', 'unread', 'unseen', 'counter', 'count', 'notification', 'macos'],
    isAvailable: (ctx) => ctx.isMac,
  },
  {
    id: 'general.keep-screen-awake',
    page: 'general',
    titleKey: 'settings.mobileApp.keepScreenAwake.label',
    descriptionKey: 'settings.mobileApp.keepScreenAwake.info',
    keywords: ['screen', 'display', 'sleep', 'lock', 'awake', 'wake lock', 'timeout', 'battery', 'phone'],
    isAvailable: () => canKeepScreenAwake(),
  },
  {
    id: 'appearance.scrollbars',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.alwaysShowScrollbars',
    descriptionKey: 'settings.ohpichamber.visual.field.alwaysShowScrollbarsHint',
    keywords: ['scrollbar', 'scrollbars', 'scroll', 'mouse', 'wheel', 'accessibility', 'always visible'],
  },
  {
    id: 'appearance.scrollbars-vscode',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.alwaysShowScrollbars',
    descriptionKey: 'settings.ohpichamber.visual.field.alwaysShowScrollbarsHint',
    keywords: ['scrollbar', 'scrollbars', 'scroll', 'always visible'],
  },
  {
    id: 'appearance.pwa-install-name',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.installAppName',
    descriptionKey: 'settings.ohpichamber.visual.field.installAppNameHint',
    keywords: ['pwa', 'installed app'],
    isAvailable: (ctx) => ctx.isWeb && !ctx.isDesktop,
  },
  {
    id: 'appearance.pwa-orientation',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.installOrientation',
    descriptionKey: 'settings.ohpichamber.visual.field.installOrientationHint',
    keywords: ['pwa', 'portrait', 'landscape'],
    isAvailable: (ctx) => ctx.isWeb && !ctx.isDesktop,
  },
  {
    id: 'appearance.mobile-keyboard-mode',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.mobileKeyboardMode',
    descriptionKey: 'settings.ohpichamber.visual.field.mobileKeyboardModeHint',
    keywords: ['mobile', 'keyboard', 'resize'],
    isAvailable: (ctx) => ctx.isMobile && ctx.isWeb && !ctx.isDesktop,
  },
  {
    id: 'appearance.animated-activity-indicators',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.animatedActivityIndicators',
    descriptionKey: 'settings.ohpichamber.visual.field.animatedActivityIndicatorsInfo',
    keywords: ['spinner', 'animation', 'session', 'activity', 'motion', 'running', 'indicator'],
  },
  {
    id: 'appearance.interface-font-size',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.interfaceFontSize',
    keywords: ['font', 'text size', 'ui scale'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'appearance.chat-font-size',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.chatFontSize',
    keywords: ['chat', 'font', 'text size', 'messages'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'appearance.interface-font-weight',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.interfaceFontWeight',
    descriptionKey: 'settings.ohpichamber.visual.field.interfaceFontWeightInfo',
    keywords: ['font weight', 'bold', 'regular', 'balanced', 'strong', 'typography'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'appearance.terminal-font-size',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.terminalFontSize',
    keywords: ['terminal', 'font', 'text size'],
  },
  {
    id: 'appearance.terminal-shell',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.terminalShell',
    descriptionKey: 'settings.ohpichamber.visual.field.terminalShellHint',
    keywords: ['terminal', 'shell', 'bash', 'zsh', 'fish', 'pwsh', 'powershell'],
  },
  {
    id: 'appearance.terminal-close-on-exit',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.terminalCloseOnExit',
    descriptionKey: 'settings.ohpichamber.visual.field.terminalCloseOnExitInfo',
    keywords: ['terminal', 'exit', 'close', 'tab', 'shell'],
  },
  {
    id: 'appearance.terminal-open-on-project-action',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.terminalOpenOnProjectAction',
    descriptionKey: 'settings.ohpichamber.visual.field.terminalOpenOnProjectActionInfo',
    keywords: ['terminal', 'project action', 'run', 'open', 'panel', 'dev server'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'appearance.editor-font-size',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.editorFontSize',
    keywords: ['editor', 'font', 'text size', 'code'],
  },
  {
    id: 'appearance.spacing-density',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.spacingDensity',
    keywords: ['density', 'compact', 'comfortable', 'spacing'],
  },
  {
    id: 'appearance.input-bar-offset',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.field.inputBarOffset',
    descriptionKey: 'settings.ohpichamber.visual.field.inputBarOffsetTooltip',
    keywords: ['input', 'home bar', 'offset'],
    isAvailable: (ctx) => ctx.isMobile,
  },
  {
    id: 'appearance.auto-save-enabled',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.autoSaveEnabled',
    descriptionKey: 'settings.ohpichamber.visual.field.autoSaveEnabledInfo',
    keywords: ['editor', 'autosave', 'auto-save', 'files', 'save'],
  },
  {
    id: 'appearance.confirm-file-tree-move',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.confirmFileTreeMove',
    keywords: ['files', 'tree', 'move', 'drag', 'drop', 'confirm'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'appearance.file-editor-keymap',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.fileEditorKeymap',
    keywords: ['editor', 'vim', 'keymap'],
  },
  {
    id: 'appearance.session-tabs',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.sessionTabsGroup',
    descriptionKey: 'settings.ohpichamber.visual.field.sessionTabsInfo',
    keywords: ['session', 'tabs', 'header', 'working set'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'appearance.live-browser-tabs',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.liveBrowserTabs',
    descriptionKey: 'settings.ohpichamber.visual.field.liveBrowserTabsInfo',
    keywords: ['browser', 'tabs', 'memory', 'reload', 'background', 'loaded'],
    isAvailable: (ctx) => ctx.isDesktop && !ctx.isMobile,
  },
  {
    id: 'layout.mobile-workspace-tabs',
    page: 'general',
    titleKey: 'settings.layout.general.mobileTabs.title',
    descriptionKey: 'settings.layout.general.mobileTabs.info',
    keywords: ['tabs', 'workspace', 'panel', 'order', 'hide', 'status', 'git', 'files', 'terminal', 'mobile'],
    isAvailable: (ctx) => ctx.isMobile,
  },
  {
    id: 'appearance.terminal-quick-keys',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.terminalQuickKeys',
    descriptionKey: 'settings.ohpichamber.visual.field.terminalQuickKeysTooltip',
    keywords: ['terminal', 'keyboard', 'esc', 'ctrl', 'arrows'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'general.app-links',
    page: 'general',
    titleKey: 'settings.ohpichamber.appLinks.title',
    descriptionKey: 'settings.ohpichamber.appLinks.info',
    keywords: ['security', 'app link', 'deep link', 'scheme', 'protocol', 'obsidian', 'notion'],
  },
  {
    id: 'chat.session-recap',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.sessionRecap',
    keywords: ['recap', 'assist', 'small model', 'summary'],
  },
  {
    id: 'chat.session-assistance',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.section.sessionAssistance',
    keywords: ['recap', 'suggestion', 'subagent'],
  },
  {
    id: 'chat.suggestion-generator',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.suggestionGenerator',
    keywords: ['suggestion', 'generator', 'next prompt', 'prediction', 'small model'],
  },
  {
    id: 'chat.session-review-offer',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.sessionReviewOffer',
    descriptionKey: 'settings.ohpichamber.visual.field.sessionReviewOfferInfo',
    keywords: ['review', 'walkthrough', 'changes', 'diff'],
  },
  {
    id: 'chat.session-goal-budget',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.visual.goal.budgetLabel',
    keywords: ['goal', 'budget', 'tokens', 'limit'],
  },
  {
    id: 'chat.reasoning-traces',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.showReasoningTraces',
    keywords: ['thinking', 'reasoning'],
  },
  {
    id: 'chat.reasoning',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.section.reasoning',
    keywords: ['thinking', 'traces', 'collapse', 'expand', 'streaming'],
  },
  {
    id: 'chat.streaming-auto-follow',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.streamingAutoFollow',
    descriptionKey: 'settings.ohpichamber.visual.field.streamingAutoFollowInfo',
    keywords: ['autoscroll', 'auto-scroll', 'follow', 'stick to bottom', 'streaming'],
  },
  {
    id: 'chat.sticky-user-header',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.stickyUserHeader',
    keywords: ['messages', 'header'],
  },
  {
    id: 'chat.prompt-navigator',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.promptNavigatorEnabled',
    keywords: ['prompt', 'navigator', 'navigation', 'timeline', 'scroll'],
  },
  {
    id: 'chat.collapsible-user-messages',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.collapsibleUserMessages',
    keywords: ['collapse', 'expand', 'clamp', 'long messages', 'user messages'],
  },
  {
    id: 'chat.width',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.chatWidth',
    descriptionKey: 'settings.ohpichamber.visual.field.chatWidthInfo',
    keywords: ['layout', 'wide', 'wider', 'full', 'width', 'column', 'messages'],
  },
  {
    id: 'chat.message-appearance',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.section.messageAppearance',
    keywords: ['layout', 'messages', 'appearance'],
  },
  {
    id: 'chat.code-block-line-wrap',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.codeBlockLineWrap',
    keywords: ['code', 'wrap', 'line wrap', 'markdown'],
  },
  {
    id: 'chat.table-cell-wrap',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.tableCellWrap',
    descriptionKey: 'settings.ohpichamber.visual.field.tableCellWrapInfo',
    keywords: ['table', 'wrap', 'cell', 'columns', 'markdown'],
  },
  {
    id: 'chat.copy-plain-text',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.copyMessagesAsPlainText',
    descriptionKey: 'settings.ohpichamber.visual.field.copyMessagesAsPlainTextInfo',
    keywords: ['copy', 'clipboard', 'plain text', 'markdown', 'selection'],
  },
  {
    id: 'chat.inline-assistant-actions',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.showSplitAssistantMessageActions',
    descriptionKey: 'settings.ohpichamber.visual.field.showSplitAssistantMessageActionsTooltip',
    keywords: ['copy', 'save image', 'read aloud'],
  },
  {
    id: 'chat.draft-starters-visible',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.draftStartersVisible',
    keywords: ['starter', 'starters', 'new session', 'welcome', 'suggestions'],
  },
  {
    id: 'chat.subagent-read-only-banner',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.allowPromptingSubagentSessions',
    keywords: ['subagent', 'read only', 'prompt', 'banner'],
  },
  {
    id: 'chat.tool-file-icons',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.showToolFileIcons',
    keywords: ['tools', 'files', 'icons'],
  },
  {
    id: 'chat.changed-files',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.showTurnChangedFiles',
    keywords: ['changed files', 'turns'],
  },
  {
    id: 'chat.dotfiles',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.showDotfiles',
    keywords: ['hidden files', 'dotfiles', 'file tree', 'files'],
  },
  {
    id: 'chat.follow-up-behavior',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.section.followUpBehavior',
    descriptionKey: 'settings.ohpichamber.visual.field.followUpBehaviorDescription',
    keywords: ['follow up', 'queue', 'steer', 'send immediately'],
  },
  {
    id: 'chat.questions-placement',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.questionsPlacement',
    descriptionKey: 'settings.ohpichamber.visual.field.questionsPlacementInfo',
    keywords: ['question', 'form', 'ask', 'pop-up', 'popup', 'dock', 'inline', 'in the chat'],
  },
  {
    id: 'chat.input-history-scope',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.inputHistoryScope',
    descriptionKey: 'settings.ohpichamber.visual.field.inputHistoryScopeDescription',
    keywords: ['input history', 'composer history', 'global', 'session', 'reuse'],
  },
  {
    id: 'chat.input-history-limit',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.inputHistoryLimit',
    descriptionKey: 'settings.ohpichamber.visual.field.inputHistoryLimitDescription',
    keywords: ['history limit', 'prompt recall', 'remember prompts', 'composer history', 'submitted prompts', 'trim history'],
  },
  {
    id: 'chat.message-search',
    page: 'chat',
    titleKey: 'settings.ohpichamber.messageSearch.title',
    keywords: ['search', 'find', 'index', 'messages', 'history', 'full text'],
  },
  {
    id: 'chat.message-search-enabled',
    page: 'chat',
    titleKey: 'settings.ohpichamber.messageSearch.field.enabled',
    keywords: ['search', 'find', 'index', 'messages'],
  },
  {
    id: 'chat.message-search-reasoning',
    page: 'chat',
    titleKey: 'settings.ohpichamber.messageSearch.field.reasoning',
    keywords: ['search', 'reasoning', 'thinking', 'index'],
  },
  ...CHAT_SENDING_SEARCH_ITEMS,
  {
    id: 'chat.persist-drafts',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.persistDraftMessages',
    keywords: ['draft', 'message'],
  },
  {
    id: 'chat.selection-approval-text',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.selectionApprovalText',
    descriptionKey: 'settings.ohpichamber.visual.field.selectionApprovalTextInfo',
    keywords: ['lgtm', 'sounds good', 'approval', 'feedback', 'selection', 'citation', 'comment', 'thumbs up', '👍'],
  },
  {
    id: 'chat.user-message-rendering',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.section.userMessageRendering',
    keywords: ['markdown', 'plain text', 'user message', 'format'],
  },
  {
    id: 'chat.mermaid-rendering',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.section.mermaidRendering',
    keywords: ['mermaid', 'diagram', 'svg', 'ascii'],
  },
  {
    id: 'chat.diff-layout',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.section.diffLayout',
    keywords: ['diff', 'inline', 'side by side', 'split', 'changes'],
  },
  {
    id: 'chat.session-goal-checker',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.visual.goal.checkerLabel',
    keywords: ['goal', 'progress', 'check', 'judge', 'small model'],
  },
  {
    id: 'chat.session-goal-max-turns',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.visual.goal.maxTurnsLabel',
    keywords: ['goal', 'turns', 'limit', 'continuations'],
  },
  {
    id: 'sessions.default-model',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.defaults.field.defaultModel',
    keywords: ['model', 'provider', 'new sessions'],
  },
  {
    id: 'sessions.default-thinking',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.defaults.field.defaultThinking',
    keywords: ['thinking', 'reasoning', 'variant'],
  },
  {
    id: 'sessions.model-compaction',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.defaults.compaction.modelRules',
    descriptionKey: 'settings.ohpichamber.defaults.compaction.modelRulesInfo',
    keywords: ['compaction', 'model', 'context limit', 'threshold', 'tokens'],
  },
  {
    id: 'sessions.fallback-model',
    page: 'sessions',
    titleKey: 'settings.omp.items.retry.fallbackChains.label',
    descriptionKey: 'settings.omp.items.retry.fallbackChains.description',
    keywords: ['fallback', 'retry', 'chain', 'model'],
  },
  {
    id: 'sessions.default-mode',
    page: 'sessions',
    titleKey: 'chat.chatInput.mode.label',
    keywords: ['mode', 'session mode', 'main', 'plan', 'vibe', 'goal', 'default'],
  },
  {
    id: 'sessions.deletion-dialog',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.defaults.field.showDeletionDialog',
    keywords: ['delete', 'confirmation'],
  },
  {
    id: 'sessions.warming',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.defaults.field.sessionWarming',
    descriptionKey: 'settings.ohpichamber.defaults.field.sessionWarmingInfo',
    keywords: ['warming', 'warm', 'cache', 'prompt cache', 'keep-alive', 'idle'],
  },
  {
    id: 'sessions.session-warming',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.defaults.sessionWarming.label',
    descriptionKey: 'settings.ohpichamber.defaults.sessionWarming.info',
    keywords: ['warming', 'warm', 'cache', 'prompt cache', 'keep warm', 'session', 'override', 'idle'],
  },
  ...SIDEBAR_SESSION_SEARCH_ITEMS,
  {
    id: 'sessions.work',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.sessionWork.title',
    descriptionKey: 'settings.ohpichamber.sessionWork.info',
    keywords: ['in work', 'in progress', 'track', 'done', 'inbox', 'sidebar'],
  },
  {
    id: 'sessions.work-enabled',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.sessionWork.field.enabled',
    keywords: ['in work', 'in progress', 'track', 'done', 'sidebar'],
  },
  {
    id: 'sessions.work-auto-open',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.sessionWork.field.autoOpen',
    descriptionKey: 'settings.ohpichamber.sessionWork.field.autoOpenInfo',
    keywords: ['in work', 'automatic', 'judge', 'track'],
  },
  {
    id: 'sessions.work-keep-in-group',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.sessionWork.field.keepInGroup',
    descriptionKey: 'settings.ohpichamber.sessionWork.field.keepInGroupInfo',
    keywords: ['in work', 'track', 'project group', 'folder', 'sidebar', 'keep'],
  },
  ...SESSION_COST_SEARCH_ITEMS,
  {
    id: 'sessions.auto-cleanup',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.sessionRetention.field.enableAutoCleanup',
    descriptionKey: 'settings.ohpichamber.sessionRetention.tooltip',
    keywords: ['retention', 'archive', 'delete'],
  },
  {
    id: 'sessions.merged-worktree-cleanup',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.mergedWorktreeCleanup.field.enable',
    descriptionKey: 'settings.ohpichamber.mergedWorktreeCleanup.field.enableDescription',
    keywords: ['pr', 'pull request', 'merged', 'worktree', 'branch', 'archive', 'cleanup', 'remove'],
  },
  {
    id: 'sessions.worktree-archive-on-done',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.finishedWorktrees.field.archiveOnDone',
    descriptionKey: 'settings.ohpichamber.finishedWorktrees.info',
    keywords: ['worktree', 'archive', 'done', 'cleanup'],
  },
  {
    id: 'sessions.retention-only-archived',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.sessionRetention.field.onlyArchived',
    descriptionKey: 'settings.ohpichamber.sessionRetention.field.onlyArchivedDescription',
    keywords: ['archive', 'archived', 'only', 'delete', 'cleanup', 'retention'],
  },
  {
    id: 'sessions.retention-period',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.sessionRetention.field.retentionPeriod',
    keywords: ['days', 'cleanup', 'retention'],
  },
  {
    id: 'sessions.retention-action',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.sessionRetention.field.whenSessionsExpire',
    keywords: ['archive', 'delete', 'expire'],
  },
  {
    id: 'sessions.desktop-launch-at-login',
    page: 'general',
    titleKey: 'settings.ohpichamber.desktopNetwork.field.launchAtLogin',
    descriptionKey: 'settings.ohpichamber.desktopNetwork.field.launchAtLoginDescription',
    keywords: ['desktop', 'startup', 'login', 'launch', 'background', 'autostart'],
    isAvailable: (ctx) => ctx.isDesktopLocalOrigin,
  },
  {
    id: 'sessions.desktop-window-controls-position',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.desktopNetwork.field.windowControlsPosition',
    descriptionKey: 'settings.ohpichamber.desktopNetwork.field.windowControlsPositionDescription',
    keywords: ['desktop', 'window', 'controls', 'minimize', 'maximize', 'close', 'titlebar', 'linux', 'windows'],
    isAvailable: (ctx) => ctx.isDesktop && (ctx.isWindows || !ctx.isMac),
  },
  {
    id: 'sessions.desktop-window-controls-style',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.desktopNetwork.field.windowControlsStyle',
    keywords: ['desktop', 'window', 'controls', 'style', 'traffic', 'lights', 'classic', 'macos', 'titlebar'],
    isAvailable: (ctx) => ctx.isDesktop && (ctx.isWindows || !ctx.isMac),
  },
  {
    id: 'sessions.desktop-mac-menu-bar',
    page: 'general',
    titleKey: 'settings.ohpichamber.desktopNetwork.field.macMenuBar',
    descriptionKey: 'settings.ohpichamber.desktopNetwork.field.macMenuBarDescription',
    keywords: ['desktop', 'menu bar', 'tray', 'status item', 'macos', 'background'],
    isAvailable: (ctx) => ctx.isDesktopLocalOrigin && ctx.isMac,
  },
  {
    id: 'sessions.desktop-linux-native-frame',
    page: 'general',
    titleKey: 'settings.ohpichamber.desktopNetwork.field.linuxNativeFrame',
    descriptionKey: 'settings.ohpichamber.desktopNetwork.field.linuxNativeFrameDescription',
    keywords: ['desktop', 'linux', 'title bar', 'titlebar', 'window', 'frame', 'decorations', 'gnome', 'kde'],
    isAvailable: (ctx) => ctx.isDesktopLocalOrigin && ctx.isLinux,
  },
  {
    id: 'sessions.desktop-minimize-to-tray',
    page: 'general',
    titleKey: 'settings.ohpichamber.desktopNetwork.field.minimizeToTray',
    descriptionKey: 'settings.ohpichamber.desktopNetwork.field.minimizeToTrayDescription',
    keywords: ['desktop', 'tray', 'system tray', 'minimize', 'close', 'background', 'windows', 'linux'],
    isAvailable: (ctx) => ctx.isDesktopLocalOrigin && (ctx.isWindows || ctx.isLinux),
  },
  {
    id: 'sessions.desktop-keep-awake',
    page: 'general',
    titleKey: 'settings.ohpichamber.desktopNetwork.field.keepAwake',
    descriptionKey: 'settings.ohpichamber.desktopNetwork.field.keepAwakeDescription',
    keywords: ['desktop', 'sleep', 'awake', 'server', 'mobile', 'phone'],
    isAvailable: (ctx) => ctx.isDesktopLocalOrigin,
  },
  {
    id: 'sessions.desktop-mini-chat-global-shortcut',
    page: 'general',
    titleKey: 'settings.ohpichamber.desktopNetwork.field.miniChatGlobalShortcut',
    descriptionKey: 'settings.ohpichamber.desktopNetwork.field.miniChatGlobalShortcutDescription',
    keywords: ['desktop', 'mini chat', 'shortcut', 'hotkey', 'global', 'keyboard'],
    isAvailable: (ctx) => ctx.isDesktopLocalOrigin,
  },
  {
    id: 'sessions.desktop-quake-mode',
    page: 'general',
    titleKey: 'settings.ohpichamber.desktopNetwork.field.quakeMode',
    descriptionKey: 'settings.ohpichamber.desktopNetwork.field.quakeModeDescription',
    keywords: ['desktop', 'quake', 'dropdown', 'hotkey', 'shortcut', 'height', 'global', 'background', 'tray', 'terminal'],
    isAvailable: (ctx) => ctx.isDesktopLocalOrigin,
  },
  {
    id: 'sessions.desktop-ui-password',
    page: 'general',
    titleKey: 'settings.ohpichamber.desktopPassword.field.password',
    descriptionKey: 'settings.ohpichamber.desktopPassword.field.passwordDescription',
    keywords: ['desktop', 'password', 'auth', 'login'],
    isAvailable: (ctx) => ctx.isDesktopLocalOrigin,
  },
  {
    id: 'sessions.desktop-lan-access',
    page: 'general',
    titleKey: 'settings.ohpichamber.desktopNetwork.field.allowLanAccess',
    descriptionKey: 'settings.ohpichamber.desktopNetwork.field.allowLanAccessDescription',
    keywords: ['desktop', 'lan', 'network', 'phone', 'tablet'],
    isAvailable: (ctx) => ctx.isDesktopLocalOrigin,
  },
  {
    id: 'general.environment-variables',
    page: 'general',
    titleKey: 'settings.environment.user.title',
    descriptionKey: 'settings.environment.user.info',
    keywords: ['environment', 'env', 'variables', 'api key', 'token', 'secret', 'opencode', 'terminal', 'git'],
  },
  {
    id: 'sessions.agent-control-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentControlTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentControlToolInfo',
    keywords: ['agent', 'tool', 'orchestration', 'ohpichamber', 'sessions', 'schedule', 'control'],
  },
  {
    id: 'sessions.agent-workflow-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentWorkflowTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentWorkflowToolSummary',
    keywords: ['workflow', 'tool', 'agent', 'orchestration', 'background'],
  },
  {
    id: 'sessions.agent-schedule-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentScheduleTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentScheduleToolSummary',
    keywords: ['agent', 'tool', 'schedule', 'scheduled', 'tasks', 'cron'],
  },
  {
    id: 'sessions.agent-terminal-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentTerminalTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentTerminalToolSummary',
    keywords: ['agent', 'terminal', 'panel', 'read', 'output'],
  },
  {
    id: 'sessions.agent-actions-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentActionsTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentActionsToolSummary',
    keywords: ['agent', 'tool', 'project', 'actions', 'run', 'dev server', 'app'],
  },
  {
    id: 'sessions.agent-script-waits',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentScriptWaits',
    descriptionKey: 'settings.ohpichamber.tools.field.agentScriptWaitsSummary',
    keywords: ['agent', 'script', 'wait', 'waits', 'code', 'javascript'],
  },
  {
    id: 'sessions.agent-browser-logins',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.agentBrowserLogins.label',
    descriptionKey: 'settings.ohpichamber.tools.agentBrowserLogins.info',
    keywords: ['agent', 'browser', 'logins', 'cookies', 'profile'],
    isAvailable: (ctx) => ctx.isDesktop,
  },
  {
    id: 'sessions.agent-web-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentWebTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentWebToolInfo',
    keywords: ['agent', 'tool', 'web', 'browser', 'page', 'preview', 'ohpichamber'],
  },
  {
    id: 'sessions.browser-provider',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.browserProvider.label',
    descriptionKey: 'settings.ohpichamber.tools.browserProvider.info',
    keywords: ['agent', 'browser', 'provider', 'extension', 'chrome', 'server', 'headless'],
  },
  {
    id: 'sessions.agent-render-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentRenderTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentRenderToolInfo',
    keywords: ['render', 'tool', 'agent', 'charts', 'mockups', 'page'],
  },
  {
    id: 'sessions.agent-image-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentImageTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentImageToolInfo',
    keywords: ['agent', 'tool', 'image', 'images', 'generate', 'generation', 'draw'],
  },
  {
    id: 'sessions.agent-secret-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentSecretTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentSecretToolSummary',
    keywords: ['agent', 'tool', 'secret', 'secrets', 'api key', 'token', 'password'],
  },
  {
    id: 'sessions.agent-notify-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentNotifyTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentNotifyToolInfo',
    keywords: ['agent', 'tool', 'notify', 'notification', 'alert', 'ping', 'ohpichamber'],
  },
  {
    id: 'sessions.agent-memory-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentMemoryTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentMemoryToolSummary',
    keywords: ['agent', 'tool', 'memory', 'remember', 'mnemopi', 'hindsight', 'sharpshooter'],
  },
  {
    id: 'sessions.agent-usage-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentUsageTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentUsageToolSummary',
    keywords: ['agent', 'tool', 'usage', 'limits', 'quota', 'provider'],
  },
  {
    id: 'sessions.agent-knowledge-tool',
    page: 'general',
    titleKey: 'settings.ohpichamber.tools.field.agentKnowledgeTool',
    descriptionKey: 'settings.ohpichamber.tools.field.agentKnowledgeToolInfo',
    keywords: ['knowledge', 'tool', 'agent', 'notes', 'todos', 'plans'],
  },
  {
    id: 'integrations.source-control.gitlab.connect',
    page: 'integrations',
    titleKey: 'settings.gitlab.actions.connect',
    keywords: ['gitlab', 'connect', 'add account', 'oauth', 'pat', 'token', 'instance'],
  },
  {
    id: 'git.identities',
    page: 'git',
    titleKey: 'settings.gitIdentities.page.section.title',
    descriptionKey: 'settings.gitIdentities.page.empty.description',
    keywords: ['identity', 'profile', 'author', 'email', 'credentials', 'account', 'transport', 'ssh', 'ssh key', 'signing', 'commit signing', 'ssh signing', 'gpg'],
  },
  {
    id: 'git.commit-generation',
    page: 'git',
    titleKey: 'settings.ohpichamber.git.commitGeneration.generateMessages.label',
    descriptionKey: 'settings.ohpichamber.git.commitGeneration.generateMessages.desc',
    keywords: ['commit', 'commit message', 'generate', 'generation', 'ai'],
  },
  {
    id: 'git.commit-generation.generate',
    page: 'git',
    titleKey: 'settings.ohpichamber.git.commitGeneration.generateMessages.label',
    descriptionKey: 'settings.ohpichamber.git.commitGeneration.generateMessages.desc',
    keywords: ['commit', 'commit message', 'generate', 'generation', 'ai'],
  },
  {
    id: 'git.commit-generation.reasoning',
    page: 'git',
    titleKey: 'settings.ohpichamber.git.commitGeneration.reasoning.label',
    descriptionKey: 'settings.ohpichamber.git.commitGeneration.reasoning.desc',
    keywords: ['commit', 'reasoning', 'effort', 'thinking', 'model'],
  },
  {
    id: 'git.commit-generation.notes',
    page: 'git',
    titleKey: 'settings.ohpichamber.git.commitGeneration.notes.label',
    descriptionKey: 'settings.ohpichamber.git.commitGeneration.notes.desc',
    keywords: ['commit', 'notes', 'git notes', 'note'],
  },
  {
    id: 'git.commit-generation.change-id',
    page: 'git',
    titleKey: 'settings.ohpichamber.git.commitGeneration.changeId.label',
    descriptionKey: 'settings.ohpichamber.git.commitGeneration.changeId.desc',
    keywords: ['commit', 'change-id', 'gerrit', 'review', 'trailer'],
  },
  {
    id: 'git.changes-view',
    page: 'git',
    titleKey: 'settings.ohpichamber.git.changesViewTitle',
    keywords: ['changes', 'flat list', 'tree view'],
  },
  {
    id: 'git.gitmoji',
    page: 'git',
    titleKey: 'settings.ohpichamber.git.enableGitmoji',
    keywords: ['commit', 'emoji'],
  },
  {
    id: 'git.gitignored-files',
    page: 'git',
    titleKey: 'settings.ohpichamber.git.showGitignored',
    keywords: ['ignored', 'files', 'gitignore'],
  },
  {
    id: 'usage.statistics',
    page: 'usage',
    titleKey: 'usageStats.title',
    descriptionKey: 'settings.usage.page.options.showInWorkStatusTooltip',
    keywords: ['quota', 'tokens', 'sessions', 'cost', 'models', 'activity'],
  },
  {
    id: 'usage.quotas',
    page: 'usage',
    titleKey: 'settings.usage.page.section.quotas',
    keywords: ['quota', 'limits', 'plan', 'provider'],
  },
  {
    id: 'projects.name',
    page: 'projects',
    titleKey: 'settings.projects.page.field.projectName',
    keywords: ['label', 'display name', 'project metadata'],
  },
  {
    id: 'projects.default-model',
    page: 'projects',
    titleKey: 'settings.projects.page.field.projectModel',
    keywords: ['model', 'default', 'new chat', 'project metadata'],
  },
  {
    id: 'projects.default-thinking',
    page: 'projects',
    titleKey: 'settings.projects.page.field.projectThinking',
    keywords: ['thinking', 'variant', 'reasoning', 'effort', 'model', 'project metadata'],
  },
  {
    id: 'projects.icon',
    page: 'projects',
    titleKey: 'settings.projects.page.field.projectIcon',
    keywords: ['icon', 'favicon', 'upload', 'project metadata'],
  },
  {
    id: 'projects.worktree',
    page: 'projects',
    titleKey: 'settings.projects.page.section.worktree',
    keywords: ['worktree', 'branch', 'repository'],
  },
  {
    id: 'projects.worktree.create',
    page: 'projects',
    titleKey: 'settings.ohpichamber.worktrees.create.title',
    descriptionKey: 'settings.ohpichamber.worktrees.create.info',
    keywords: ['worktree', 'create', 'commands', 'bootstrap'],
  },
  {
    id: 'projects.worktree.setup.wait',
    page: 'projects',
    titleKey: 'settings.ohpichamber.worktrees.setup.waitForCommands',
    keywords: ['worktree', 'setup commands', 'bootstrap', 'wait'],
  },
  {
    id: 'projects.worktree.setup.replace',
    page: 'projects',
    titleKey: 'settings.projects.shared.replaceMode',
    keywords: ['worktree', 'setup commands', 'shared', 'team', 'only mine'],
  },
  {
    id: 'projects.environment',
    page: 'projects',
    titleKey: 'settings.projects.environment.title',
    descriptionKey: 'settings.projects.environment.info',
    keywords: ['environment', 'env', 'variables', 'direnv', 'devenv', 'nix', 'envrc', 'path', 'terminal', 'git hooks'],
  },
  {
    id: 'projects.notes-todos.repository',
    page: 'projects',
    titleKey: 'settings.projects.notesTodos.inRepository',
    descriptionKey: 'settings.projects.notesTodos.inRepositoryDescription',
    keywords: ['notes', 'todos', 'repository', 'git', 'sync', '.ohpichamber', 'notes-todos.json'],
  },
  {
    id: 'projects.shared',
    page: 'projects',
    titleKey: 'settings.projects.shared.title',
    descriptionKey: 'settings.projects.shared.description',
    keywords: ['shared', 'team', 'repository', '.ohpichamber', 'project.json', 'trust'],
  },
  {
    id: 'projects.shared.plansDir',
    page: 'projects',
    titleKey: 'settings.projects.shared.plansDir',
    descriptionKey: 'settings.projects.shared.plansDirInfo',
    keywords: ['plans', 'folder', 'shared', 'team', 'docs'],
  },
  {
    id: 'remote-instances.client-auth',
    page: 'remote-instances',
    titleKey: 'settings.remoteInstances.clientAuth.title',
    descriptionKey: 'settings.remoteInstances.clientAuth.description',
    keywords: ['pairing link', 'client token', 'connect desktop', 'remote access', 'relay', 'devices', 'connect from anywhere'],
  },
  {
    id: 'remote-instances.direct-hosts',
    page: 'remote-instances',
    titleKey: 'settings.remoteInstances.direct.title',
    descriptionKey: 'settings.remoteInstances.direct.description',
    keywords: ['server url', 'connection token', 'import link', 'host switcher', 'additional headers', 'request headers', 'cloudflare access', 'service token'],
    isAvailable: (ctx) => ctx.isDesktop,
  },
  {
    id: 'behavior.prompt-personality',
    page: 'behavior',
    titleKey: 'settings.behavior.section.prompt.title',
    descriptionKey: 'settings.behavior.section.prompt.description',
    keywords: ['prompt', 'personality', 'tone', 'persona', 'model role', 'workspace tree', 'tool descriptors'],
  },
  {
    id: 'behavior.response-style',
    page: 'behavior',
    titleKey: 'settings.behavior.page.section.responseStyle',
    descriptionKey: 'settings.behavior.page.responseStyle.tooltip',
    keywords: ['response style', 'preset', 'tone', 'concise', 'detailed', 'mentor', 'custom instructions', 'first message'],
  },
  {
    id: 'behavior.system-prompt',
    page: 'behavior',
    titleKey: 'settings.behavior.files.agentsMd',
    descriptionKey: 'settings.behavior.page.warning.description',
    keywords: ['agents.md', 'system prompt', 'global rules', 'project rules', 'custom instructions', 'agent instructions'],
  },
  {
    id: 'behavior.files.rules-md',
    page: 'behavior',
    titleKey: 'settings.behavior.files.rulesMd',
    keywords: ['rules.md', 'sticky rules', 'global rules', 'project rules'],
  },
  {
    id: 'behavior.files.system-md',
    page: 'behavior',
    titleKey: 'settings.behavior.files.systemMd',
    keywords: ['system.md', 'system prompt', 'global'],
  },
  {
    id: 'behavior.rules',
    page: 'behavior',
    titleKey: 'settings.behavior.files.rules',
    keywords: ['.omp/rules', 'rules', 'scoped rules', 'globs', 'always apply', 'frontmatter'],
  },
  {
    id: 'behavior.instructions',
    page: 'behavior',
    titleKey: 'settings.behavior.files.instructions',
    keywords: ['.omp/instructions', 'instructions', 'scoped instructions', 'on-demand'],
  },
  {
    id: 'behavior.files.create',
    page: 'behavior',
    titleKey: 'settings.behavior.files.create',
    keywords: ['create', 'add', 'new rule', 'new instruction', '.omp'],
  },
  {
    id: 'agents.create',
    page: 'agents',
    titleKey: 'settings.agents.page.title.new',
    keywords: ['create', 'add', 'new agent'],
  },
  {
    id: 'agents.name',
    page: 'agents',
    titleKey: 'settings.agents.page.field.agentName',
    keywords: ['agent', 'name'],
  },
  {
    id: 'agents.model',
    page: 'agents',
    titleKey: 'settings.agents.page.field.overrideModel',
    keywords: ['model', 'provider'],
  },
  {
    id: 'agents.system-prompt',
    page: 'agents',
    titleKey: 'settings.agents.page.section.systemPrompt',
    keywords: ['prompt', 'instructions'],
  },
  {
    id: 'agents.permissions',
    page: 'agents',
    titleKey: 'settings.agents.page.section.toolPermissions',
    keywords: ['tools', 'permissions', 'rules', 'allow', 'ask', 'deny'],
  },
  {
    id: 'commands.create',
    page: 'commands',
    titleKey: 'settings.commands.page.title.new',
    keywords: ['create', 'add', 'new command'],
  },
  {
    id: 'commands.name',
    page: 'commands',
    titleKey: 'settings.commands.page.field.commandName',
    keywords: ['slash command', 'name'],
  },
  {
    id: 'commands.model',
    page: 'commands',
    titleKey: 'settings.agents.page.field.overrideModel',
    keywords: ['model', 'provider'],
  },
  {
    id: 'commands.argument-hint',
    page: 'commands',
    titleKey: 'settings.commands.page.field.argumentHint',
    keywords: ['arguments', 'argument hint', '$arguments', 'user input'],
  },
  {
    id: 'commands.group',
    page: 'commands',
    titleKey: 'settings.commands.page.field.group',
    keywords: ['group', 'folder', 'category', 'command group'],
  },
  {
    id: 'commands.template',
    page: 'commands',
    titleKey: 'settings.commands.page.section.template',
    keywords: ['prompt', 'template', 'arguments', 'shell', 'file'],
  },
  {
    id: 'mcp.create',
    page: 'mcp',
    titleKey: 'settings.mcp.sidebar.actions.addServerTitle',
    keywords: ['create', 'add', 'server'],
  },
  {
    id: 'mcp.server',
    page: 'mcp',
    titleKey: 'settings.mcp.page.server.title',
    keywords: ['server', 'name', 'transport'],
  },
  {
    id: 'mcp.command',
    page: 'mcp',
    titleKey: 'settings.mcp.page.connection.command',
    keywords: ['stdio', 'local', 'command'],
  },
  {
    id: 'mcp.environment',
    page: 'mcp',
    titleKey: 'settings.mcp.page.env.title',
    keywords: ['env', 'variables', 'api key'],
  },
  {
    id: 'mcp.advanced',
    page: 'mcp',
    titleKey: 'settings.mcp.page.advanced.title',
    keywords: ['oauth', 'headers', 'timeout', 'code mode', 'codemode'],
  },
  {
    id: 'plugins.create',
    page: 'plugins',
    titleKey: 'settings.plugins.sidebar.actions.addTitle',
    keywords: ['add', 'plugin', 'npm', 'path', 'file'],
  },
  {
    id: 'plugins.spec',
    page: 'plugins',
    titleKey: 'settings.plugins.page.field.spec',
    keywords: ['npm', 'package', 'path'],
  },
  {
    id: 'plugins.options',
    page: 'plugins',
    titleKey: 'settings.plugins.page.field.options',
    keywords: ['json', 'configuration'],
  },
  {
    id: 'plugins.content',
    page: 'plugins',
    titleKey: 'settings.plugins.page.field.content',
    keywords: ['file', 'code'],
  },
  {
    id: 'snippets.create',
    page: 'snippets',
    titleKey: 'settings.snippets.sidebar.actions.create',
    keywords: ['add', 'new snippet'],
  },
  {
    id: 'snippets.content',
    page: 'snippets',
    titleKey: 'settings.snippets.page.field.content',
    keywords: ['markdown', 'prompt', 'template'],
  },
  {
    id: 'providers.connect',
    page: 'providers',
    titleKey: 'settings.providers.page.connect.title',
    keywords: ['add provider', 'connect provider', 'credentials'],
  },
  {
    id: 'providers.custom',
    page: 'providers',
    titleKey: 'settings.providers.page.custom.title',
    descriptionKey: 'settings.providers.page.custom.description',
    keywords: ['other', 'custom', 'openai-compatible', 'base url', 'api key', 'client certificate', 'mtls', 'mutual tls', 'gateway'],
  },
  {
    id: 'providers.auth',
    page: 'providers',
    titleKey: 'settings.providers.accounts.title',
    keywords: ['api key', 'oauth', 'credentials', 'accounts', 'switch account', 'disconnect'],
  },
  {
    id: 'providers.logo',
    page: 'providers',
    titleKey: 'settings.providers.page.logo.title',
    keywords: ['logo', 'image', 'upload', 'icon', 'picture', 'svg', 'png'],
  },
  {
    id: 'providers.models',
    page: 'providers',
    titleKey: 'settings.providers.page.models.title',
    keywords: ['models', 'hide', 'show'],
  },
  {
    id: 'web-search.provider',
    page: 'web-search',
    titleKey: 'settings.webSearch.section.provider',
    descriptionKey: 'settings.webSearch.native.info',
    keywords: ['web search', 'web_search', 'internet', 'provider', 'disable', 'off', 'fallback', 'timeout'],
  },
  {
    id: 'web-search.fallbacks',
    page: 'web-search',
    titleKey: 'settings.webSearch.native.fallbacks',
    descriptionKey: 'settings.webSearch.native.fallbackInfo',
    keywords: ['fallback', 'fallbacks', 'chain', 'order', 'backup provider'],
  },
  {
    id: 'web-search.timeout',
    page: 'web-search',
    titleKey: 'settings.webSearch.native.timeout',
    keywords: ['timeout', 'latency', 'seconds', 'deadline'],
  },
  {
    id: 'web-search.keys',
    page: 'web-search',
    titleKey: 'settings.webSearch.section.keys',
    keywords: ['api key', 'exa', 'tavily', 'firecrawl', 'parallel', 'tinyfish', 'credentials'],
  },
  {
    id: 'skills.create',
    page: 'skills.installed',
    titleKey: 'settings.skills.page.title.newSkill',
    keywords: ['create', 'add', 'new skill'],
  },
  {
    id: 'skills.basic-information',
    page: 'skills.installed',
    titleKey: 'settings.skills.page.section.basicInformation',
    keywords: ['name', 'location', 'description', 'manual', 'invocation', 'autoinvoke'],
  },
  {
    id: 'skills.instructions',
    page: 'skills.installed',
    titleKey: 'settings.skills.page.section.instructions',
    keywords: ['markdown', 'skill.md', 'content'],
  },
  {
    id: 'skills.supporting-files',
    page: 'skills.installed',
    titleKey: 'settings.skills.page.section.supportingFiles',
    keywords: ['files', 'resources'],
  },
  {
    id: 'skills.catalog.source',
    page: 'skills.catalog',
    titleKey: 'settings.skills.catalog.page.section.sourceRepository',
    keywords: ['catalog', 'repository', 'source', 'refresh'],
  },
  {
    id: 'skills.catalog.search',
    page: 'skills.catalog',
    titleKey: 'settings.skills.catalog.shared.field.searchSkillsPlaceholder',
    keywords: ['find skills', 'install skills', 'catalog search'],
  },
  {
    id: 'skills.catalog.add-catalog',
    page: 'skills.catalog',
    titleKey: 'settings.skills.catalog.page.actions.addCatalog',
    keywords: ['external repository', 'add source', 'catalog'],
  },
  {
    id: 'magic-prompts.visible-prompt',
    page: 'magic-prompts',
    titleKey: 'settings.magicPrompts.page.block.visiblePrompt',
    keywords: ['prompt text', 'user message', 'template'],
  },
  {
    id: 'magic-prompts.instructions',
    page: 'magic-prompts',
    titleKey: 'settings.magicPrompts.page.block.instructions',
    keywords: ['hidden prompt', 'instructions', 'template'],
  },
  {
    id: 'magic-prompts.reset-overrides',
    page: 'magic-prompts',
    titleKey: 'settings.magicPrompts.page.actions.resetAllOverrides',
    keywords: ['reset', 'default prompts', 'overrides'],
  },
  {
    id: 'shortcuts.keyboard-shortcuts',
    page: 'shortcuts',
    titleKey: 'settings.ohpichamber.keyboardShortcuts.title',
    descriptionKey: 'settings.ohpichamber.keyboardShortcuts.tooltip',
    keywords: ['keyboard', 'hotkeys', 'bindings'],
  },
  ...getCustomizableShortcutActions()
    .filter((action) => action.category !== 'desktop')
    .map((action): SettingsSearchItem => ({
      id: shortcutSearchItemId(action.id),
      page: 'shortcuts',
      titleKey: action.settingsLabelKey,
      keywords: ['shortcut', 'hotkey', 'keyboard', 'keybinding'],
    })),
  {
    id: 'voice.playback',
    page: 'voice',
    titleKey: 'settings.voice.page.section.playbackAndSummary',
    keywords: ['tts', 'read aloud', 'voice', 'provider', 'speech rate', 'speech pitch', 'speech volume', 'tts input mode', 'markdown'],
  },
  {
    id: 'voice.speech-recognition',
    page: 'voice',
    titleKey: 'settings.voice.page.section.speechRecognition',
    keywords: ['stt', 'dictation', 'voice input', 'transcribe', 'whisper', 'parakeet', 'microphone'],
  },
  {
    id: 'tunnel.provider',
    page: 'tunnel',
    titleKey: 'settings.ohpichamber.tunnel.field.provider',
    descriptionKey: 'settings.ohpichamber.tunnel.description',
    keywords: ['remote access', 'cloudflare', 'ngrok'],
  },
  {
    id: 'tunnel.type',
    page: 'tunnel',
    titleKey: 'settings.ohpichamber.tunnel.field.tunnelType',
    keywords: ['quick', 'managed remote', 'managed local'],
  },
  {
    id: 'tunnel.ttl',
    page: 'tunnel',
    titleKey: 'settings.ohpichamber.tunnel.field.connectLinkTtl',
    descriptionKey: 'settings.ohpichamber.tunnel.field.tunnelSessionTtl',
    keywords: ['expiry', 'expiration', 'session ttl', 'connect link ttl'],
  },
  {
    id: 'tunnel.managed-remote',
    page: 'tunnel',
    titleKey: 'settings.ohpichamber.tunnel.section.savedManagedRemoteTunnels',
    keywords: ['cloudflare', 'hostname', 'token', 'managed remote'],
  },
  {
    id: 'tunnel.managed-local-config',
    page: 'tunnel',
    titleKey: 'settings.ohpichamber.tunnel.field.configurationFile',
    descriptionKey: 'settings.ohpichamber.tunnel.note.managedLocalUsesConfig',
    keywords: ['cloudflared', 'config', 'yaml', 'json', 'managed local'],
  },
  {
    id: 'tunnel.start',
    page: 'tunnel',
    titleKey: 'settings.ohpichamber.tunnel.actions.startTunnel',
    descriptionKey: 'settings.ohpichamber.tunnel.note.connectLinksOneTime',
    keywords: ['connect link', 'qr code', 'public url', 'remote access'],
  },
  {
    id: 'notifications.delivery',
    page: 'notifications',
    titleKey: 'settings.notifications.page.delivery.title',
    keywords: ['desktop notifications', 'system notifications'],
  },
  {
    id: 'notifications.events',
    page: 'notifications',
    titleKey: 'settings.notifications.page.events.title',
    keywords: ['completion', 'subtasks', 'errors', 'questions'],
  },
  {
    id: 'notifications.push',
    page: 'notifications',
    titleKey: 'settings.notifications.page.push.title',
    keywords: ['background', 'push'],
    isAvailable: (ctx) => ctx.isWeb && !ctx.isDesktop,
  },
  {
    id: 'integrations.first-party',
    page: 'integrations',
    titleKey: 'settings.integrations.firstParty.title',
    descriptionKey: 'settings.integrations.firstParty.info',
    keywords: ['built-in', 'first-party', 'native', 'github', 'linear'],
  },
  {
    id: 'integrations.source-control.github.connect',
    page: 'integrations',
    titleKey: 'settings.github.page.actions.connect',
    keywords: ['github', 'connect', 'add account', 'oauth', 'device flow'],
  },
  {
    id: 'integrations.linear',
    page: 'integrations',
    titleKey: 'settings.integrations.linear.title',
    descriptionKey: 'settings.integrations.linear.description',
    keywords: ['linear', 'issues', 'oauth', 'connect', 'workspace'],
  },
  {
    id: 'integrations.linear.add-workspace',
    page: 'integrations',
    titleKey: 'settings.integrations.linear.actions.addWorkspace',
    descriptionKey: 'settings.integrations.linear.description',
    keywords: ['linear', 'workspace', 'add', 'connect', 'oauth'],
  },
  {
    id: 'integrations.linear.mapping',
    page: 'integrations',
    titleKey: 'settings.integrations.linear.mapping.defaultProject',
    descriptionKey: 'settings.integrations.linear.mapping.defaultProject.info',
    keywords: ['linear', 'project', 'team', 'map', 'workspace', 'directory'],
  },
  {
    id: 'integrations.extensions',
    page: 'integrations',
    titleKey: 'settings.integrations.extensionCatalog.title',
    descriptionKey: 'settings.integrations.extensionCatalog.info',
    keywords: ['extension', 'install', 'update', 'remove', 'ohpichamber'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'integrations.third-party.opencode-claude',
    page: 'integrations',
    titleKey: 'settings.integrations.thirdParty.opencodeClaude.name',
    descriptionKey: 'settings.integrations.thirdParty.opencodeClaude.description',
    keywords: ['claude', 'anthropic', 'claude code', 'pro', 'max', 'agent sdk', '@ohpichamber/opencode-claude'],
  },
  {
    id: 'integrations.extensions.excalidraw',
    page: 'integrations',
    titleKey: 'settings.integrations.extensionCatalog.excalidraw.name',
    descriptionKey: 'settings.integrations.extensionCatalog.excalidraw.description',
    keywords: ['excalidraw', 'drawing', 'diagram', 'canvas', 'whiteboard', 'obsidian', 'sketch'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'integrations.guests',
    page: 'integrations',
    titleKey: 'settings.integrations.guests.title',
    descriptionKey: 'settings.integrations.guests.info',
    keywords: ['guest', 'extension', 'oauth', 'clickup', 'gitlab', 'panel', 'connect'],
  },
  {
    id: 'extensions.add',
    page: 'extensions',
    titleKey: 'settings.extensions.add.label',
    descriptionKey: 'settings.extensions.add.info',
    keywords: ['folder', 'path', 'zip', 'git', 'url', 'install', 'guest', 'panel'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'extensions.gitIdentity',
    page: 'extensions',
    titleKey: 'settings.extensions.identity.title',
    descriptionKey: 'settings.extensions.add.info',
    keywords: ['ssh', 'key', 'identity', 'git', 'private', 'clone', 'extension'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'extensions.updates.check',
    page: 'extensions',
    titleKey: 'settings.extensions.updates.check',
    keywords: ['update', 'upgrade', 'version', 'git', 'extension', 'guest', 'refresh'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'agents.global-settings',
    page: 'agents',
    titleKey: 'settings.agents.sidebar.globalSettings',
    keywords: ['global', 'defaults', 'configuration'],
  },
  {
    id: 'agents.section.subagents',
    page: 'agents',
    titleKey: 'settings.omp.section.subagents.title',
    descriptionKey: 'settings.omp.section.subagents.description',
    keywords: ['subagents', 'task', 'spawn', 'parallel'],
  },
  {
    id: 'agents.section.prewalk',
    page: 'agents',
    titleKey: 'settings.agents.section.prewalk.title',
    descriptionKey: 'settings.agents.section.prewalk.description',
    keywords: ['prewalk', 'context', 'walk'],
  },
  {
    id: 'agents.section.advisor',
    page: 'agents',
    titleKey: 'settings.agents.section.advisor.title',
    descriptionKey: 'settings.agents.section.advisor.description',
    keywords: ['advisor', 'review'],
  },
  {
    id: 'agents.allowed-tools',
    page: 'agents',
    titleKey: 'settings.agents.page.toolPermissions.mode.label',
    keywords: ['tools', 'permissions', 'allowed', 'allow'],
  },
  {
    id: 'agents.thinking-level',
    page: 'agents',
    titleKey: 'sessions.scheduledTasks.editor.thinkingLevel.label',
    keywords: ['thinking', 'reasoning', 'effort'],
  },
  {
    id: 'agents.spawns',
    page: 'agents',
    titleKey: 'settings.agents.page.spawns.label',
    descriptionKey: 'settings.agents.page.spawns.info',
    keywords: ['subagents', 'spawn', 'task'],
  },
  {
    id: 'memory.section.backend',
    page: 'memory',
    titleKey: 'settings.memory.section.backend.title',
    descriptionKey: 'settings.memory.section.backend.description',
    keywords: ['memory', 'backend', 'sharpshooter'],
  },
  {
    id: 'memory.section.autolearn',
    page: 'memory',
    titleKey: 'settings.memory.section.autolearn.title',
    descriptionKey: 'settings.memory.section.autolearn.description',
    keywords: ['autolearn', 'learn', 'learnings'],
  },
  {
    id: 'memory.section.mnemopi',
    page: 'memory',
    titleKey: 'settings.memory.section.mnemopi.title',
    descriptionKey: 'settings.memory.section.mnemopi.description',
    keywords: ['mnemopi', 'memory', 'embeddings'],
  },
  {
    id: 'memory.section.hindsight',
    page: 'memory',
    titleKey: 'settings.memory.section.hindsight.title',
    descriptionKey: 'settings.memory.section.hindsight.description',
    keywords: ['hindsight', 'memory', 'recall'],
  },
  {
    id: 'model-roles.section.kind',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.section.kind.title',
    descriptionKey: 'settings.omp.modelRoles.section.kind.description',
    keywords: ['roles', 'specialized', 'vision', 'image'],
  },
  MODEL_ROLES_CUSTOM_SECTION_SEARCH_ITEM,
  {
    id: 'model-roles.section.presets',
    page: 'model-roles',
    titleKey: 'settings.omp.modelRoles.section.presets.title',
    descriptionKey: 'settings.omp.modelRoles.section.presets.description',
    keywords: ['model presets', 'presets', 'modelpreset', 'role assignments', 'thinking level', 'snapshot'],
  },
  {
    id: 'chat.section.thinking',
    page: 'chat',
    titleKey: 'settings.chat.section.thinking.title',
    descriptionKey: 'settings.chat.section.thinking.description',
    keywords: ['thinking', 'reasoning', 'blocks'],
  },
  {
    id: 'chat.section.images',
    page: 'chat',
    titleKey: 'settings.chat.section.images.title',
    descriptionKey: 'settings.chat.section.images.description',
    keywords: ['images', 'attachments', 'pictures'],
  },
  {
    id: 'chat.composer-keywords',
    page: 'chat',
    titleKey: 'settings.chat.section.composerKeywords.title',
    descriptionKey: 'settings.chat.section.composerKeywords.description',
    keywords: ['keywords', 'magic', 'ultrathink', 'composer'],
  },
  {
    id: 'chat.session-recap.idle-seconds',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.sessionRecapIdleSeconds',
    descriptionKey: 'settings.ohpichamber.visual.field.sessionRecapIdleSecondsInfo',
    keywords: ['recap', 'idle', 'summary'],
  },
  {
    id: 'sessions.chats-default-model',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.defaults.field.chatsDefaultModel',
    keywords: ['model', 'default', 'chats'],
  },
  {
    id: 'sessions.plan-goal',
    page: 'sessions',
    titleKey: 'settings.omp.group.modes.label',
    keywords: ['plan', 'goal', 'modes'],
  },
  {
    id: 'sessions.plan-mode-allow-agents',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.defaults.field.planModeAllowAgents',
    keywords: ['plan mode', 'subagents', 'plan'],
  },
  {
    id: 'sessions.context',
    page: 'sessions',
    titleKey: 'settings.sessions.section.context.title',
    keywords: ['context', 'promotion', 'extended'],
  },
  {
    id: 'sessions.startup',
    page: 'sessions',
    titleKey: 'settings.sessions.section.startup.title',
    keywords: ['startup', 'resume', 'launch'],
  },
  {
    id: 'sessions.compaction',
    page: 'sessions',
    titleKey: 'settings.omp.group.compaction.label',
    keywords: ['compaction', 'compact', 'context'],
  },
  {
    id: 'sessions.retry',
    page: 'sessions',
    titleKey: 'settings.omp.group.retry_fallback.label',
    keywords: ['retry', 'fallback', 'chain'],
  },
  {
    id: 'sessions.title',
    page: 'sessions',
    titleKey: 'settings.sessions.section.title.title',
    keywords: ['title', 'naming', 'rename'],
  },
  {
    id: 'sessions.finished-worktrees-section',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.finishedWorktrees.title',
    descriptionKey: 'settings.ohpichamber.finishedWorktrees.info',
    keywords: ['worktrees', 'merged', 'cleanup'],
  },
  {
    id: 'sessions.permission-default',
    page: 'sessions',
    titleKey: 'settings.sessions.permissions.defaultMode',
    keywords: ['permissions', 'default', 'mode'],
  },
  {
    id: 'sessions.retention-include-in-work',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.sessionRetention.field.includeInWork',
    keywords: ['retention', 'work', 'cleanup'],
  },
  {
    id: 'tools.section.media',
    page: 'tools',
    titleKey: 'settings.tools.section.media.title',
    keywords: ['browser', 'media', 'tools'],
  },
  {
    id: 'tools.section.code',
    page: 'tools',
    titleKey: 'settings.tools.section.code.title',
    keywords: ['code', 'inspection', 'tools'],
  },
  {
    id: 'tools.section.specialized',
    page: 'tools',
    titleKey: 'settings.tools.section.specialized.title',
    keywords: ['specialized', 'capabilities', 'tools'],
  },
  {
    id: 'appearance.file-editor-vim-mappings',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.fileEditorVimMappings',
    keywords: ['vim', 'mappings', 'editor'],
  },
  {
    id: 'appearance.file-tree-side',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.fileTreeSide',
    keywords: ['file tree', 'sidebar', 'side'],
  },
  {
    id: 'general.file-viewer-preview',
    page: 'general',
    titleKey: 'settings.ohpichamber.defaults.field.openFilesPreview',
    keywords: ['preview', 'files', 'viewer'],
  },
  {
    id: 'appearance.terminal-login-shell',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.terminalLoginShell',
    keywords: ['terminal', 'login shell', 'shell'],
  },
  {
    id: 'appearance.layout-animations',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.layoutAnimations',
    keywords: ['animations', 'panels', 'motion'],
  },
  {
    id: 'appearance.open-links-in-browser-panel',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.openLinksInBrowserPanel',
    keywords: ['links', 'browser', 'panel'],
  },
  {
    id: 'appearance.open-tracker-links-on-board',
    page: 'general',
    titleKey: 'settings.ohpichamber.visual.field.openTrackerLinksOnBoard',
    keywords: ['tracker', 'issues', 'board', 'links'],
  },
  {
    id: 'appearance.session-activity',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.section.sessionActivity',
    keywords: ['activity', 'session', 'status'],
  },
  {
    id: 'appearance.color-mode',
    page: 'appearance',
    titleKey: 'settings.ohpichamber.visual.section.colorMode',
    keywords: ['color mode', 'theme', 'dark', 'light'],
  },
  {
    id: 'notifications.pullRequests',
    page: 'notifications',
    titleKey: 'settings.notifications.pullRequests.label',
    descriptionKey: 'settings.notifications.pullRequests.info',
    keywords: ['pull requests', 'notifications', 'prs'],
  },
  {
    id: 'voice.stt-prompt',
    page: 'voice',
    titleKey: 'settings.voice.page.field.sttPrompt',
    keywords: ['transcription', 'prompt', 'stt', 'dictation'],
  },
  {
    id: 'voice.dictation-auto-send',
    page: 'voice',
    titleKey: 'settings.voice.page.field.dictationAutoSend',
    descriptionKey: 'settings.voice.page.field.dictationAutoSendInfo',
    keywords: ['dictation', 'auto send', 'stt'],
  },
  {
    id: 'voice.stt-endpoint-path',
    page: 'voice',
    titleKey: 'settings.voice.page.field.endpointPath',
    keywords: ['endpoint', 'stt', 'transcription', 'url'],
  },
  {
    id: 'voice.auto-read-aloud',
    page: 'voice',
    titleKey: 'settings.voice.page.field.autoReadAloud',
    descriptionKey: 'settings.voice.page.tooltip.autoReadAloud',
    keywords: ['read aloud', 'tts', 'voice'],
  },
  {
    id: 'voice.tts-endpoint-path',
    page: 'voice',
    titleKey: 'settings.voice.page.field.endpointPath',
    keywords: ['endpoint', 'tts', 'url'],
  },
  {
    id: 'mcp.name',
    page: 'mcp',
    titleKey: 'settings.mcp.page.server.name',
    keywords: ['server', 'name', 'mcp'],
  },
  {
    id: 'mcp.headers',
    page: 'mcp',
    titleKey: 'settings.mcp.page.advanced.requestHeaders',
    keywords: ['headers', 'http', 'request'],
  },
  {
    id: 'magic-prompts.scope',
    page: 'magic-prompts',
    titleKey: 'settings.magicPrompts.page.scope.label',
    keywords: ['scope', 'global', 'project'],
  },
  {
    id: 'projects.actions',
    page: 'projects',
    titleKey: 'settings.projects.actions.title',
    keywords: ['actions', 'scripts', 'commands'],
  },
  {
    id: 'projects.worktree.teardown',
    page: 'projects',
    titleKey: 'settings.ohpichamber.worktrees.teardown.title',
    keywords: ['worktree', 'teardown', 'cleanup'],
  },
  {
    id: 'web-search.providers',
    page: 'web-search',
    titleKey: 'settings.webSearch.section.providers',
    keywords: ['providers', 'search', 'keys'],
  },
  {
    id: 'plugins.settings',
    page: 'plugins',
    titleKey: 'settings.plugins.section.configuration',
    keywords: ['configuration', 'settings', 'json'],
  },
  {
    id: 'plugins.secret',
    page: 'plugins',
    titleKey: 'settings.plugins.field.secret',
    keywords: ['secret', 'api key', 'credential', 'token'],
  },
  {
    id: 'plugins.effectiveSettings',
    page: 'plugins',
    titleKey: 'settings.plugins.field.effectiveSettings',
    descriptionKey: 'settings.plugins.field.projectOverride',
    keywords: ['effective', 'settings', 'override', 'json'],
  },
  {
    id: 'plugins.installed',
    page: 'plugins',
    titleKey: 'settings.plugins.section.installed',
    keywords: ['installed', 'plugins', 'list'],
  },
  {
    id: 'plugins.add',
    page: 'plugins',
    titleKey: 'settings.plugins.sidebar.actions.addTitle',
    keywords: ['add', 'install', 'plugin'],
  },
  {
    id: 'plugins.marketplace',
    page: 'plugins',
    titleKey: 'settings.plugins.marketplace.title',
    keywords: ['marketplace', 'browse', 'plugins'],
  },
  {
    id: 'integrations.browse',
    page: 'integrations',
    titleKey: 'settings.integrations.browse.label',
    keywords: ['browse', 'catalog', 'integrations'],
  },
  {
    id: 'integrations.source-control.github',
    page: 'integrations',
    titleKey: 'settings.integrations.github.title',
    descriptionKey: 'settings.integrations.github.description',
    keywords: ['github', 'source control', 'git'],
  },
  {
    id: 'integrations.source-control.gitlab',
    page: 'integrations',
    titleKey: 'settings.gitlab.title',
    descriptionKey: 'settings.gitlab.info',
    keywords: ['gitlab', 'source control', 'git'],
  },
  {
    id: 'integrations.linear.session-comments',
    page: 'integrations',
    titleKey: 'settings.integrations.linear.sessionComments.label',
    descriptionKey: 'settings.integrations.linear.sessionComments.info',
    keywords: ['linear', 'comments', 'session'],
  },
];

const SETTINGS_SEARCH_ITEMS_BY_ID = new Map(SETTINGS_SEARCH_ITEMS.map((item) => [item.id, item] as const));

export const isSettingsAnchorAvailable = (anchorId: string, ctx: SettingsSearchAvailabilityContext): boolean => {
  const item = SETTINGS_SEARCH_ITEMS_BY_ID.get(anchorId);
  if (!item) return false;
  const page = getSettingsPageMeta(item.page);
  return Boolean(page) && (!page?.isAvailable || page.isAvailable(ctx)) && (!item.isAvailable || item.isAvailable(ctx));
};

interface BuildSettingsSearchResultsOptions {
  query: string;
  runtimeCtx: SettingsSearchAvailabilityContext;
  visiblePageSlugs?: SettingsPageSlug[];
  t: (key: I18nKey) => string;
  getPageTitle: (slug: SettingsPageSlug) => string;
}

function normalizeSearchText(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export function buildSettingsSearchResults({
  query,
  runtimeCtx,
  visiblePageSlugs,
  t,
  getPageTitle,
}: BuildSettingsSearchResultsOptions): SettingsSearchResult[] {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) {
    return [];
  }

  const allowedPages = visiblePageSlugs ? new Set<SettingsPageSlug>(visiblePageSlugs) : null;
  const terms = normalizedQuery.split(/\s+/).filter(Boolean);

  return SETTINGS_SEARCH_ITEMS.flatMap((item) => {
    if (allowedPages && !allowedPages.has(item.page)) {
      return [];
    }

    const pageMeta = getSettingsPageMeta(item.page);
    if (!pageMeta || (pageMeta.isAvailable && !pageMeta.isAvailable(runtimeCtx)) || (item.isAvailable && !item.isAvailable(runtimeCtx))) {
      return [];
    }

    const title = t(item.titleKey);
    const description = item.descriptionKey ? t(item.descriptionKey) : null;
    const haystack = normalizeSearchText([
      title,
      description,
      getPageTitle(item.page),
      ...(item.keywords ?? []),
    ].filter(Boolean).join(' '));

    if (!terms.every((term) => haystack.includes(term))) {
      return [];
    }

    return [{
      ...item,
      title,
      description,
      pageTitle: getPageTitle(item.page),
    }];
  });
}

/** Static anchors used to seed the first-install baseline. */
export const SETTINGS_ANCHOR_PAGES: ReadonlyMap<string, SettingsPageSlug> = new Map(
  SETTINGS_SEARCH_ITEMS.map((item) => [item.id, item.page] as const),
);

export const getAvailableSettingsAnchorPages = (ctx: SettingsSearchAvailabilityContext): ReadonlyMap<string, SettingsPageSlug> => new Map(
  SETTINGS_SEARCH_ITEMS.filter((item) => {
    const page = getSettingsPageMeta(item.page);
    return page && (!page.isAvailable || page.isAvailable(ctx)) && (!item.isAvailable || item.isAvailable(ctx));
  }).map((item) => [item.id, item.page] as const),
);
