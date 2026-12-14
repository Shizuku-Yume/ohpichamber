import type { I18nKey } from '@/lib/i18n/store';
import type { SettingsPageSlug } from './metadata';
import type { SettingsSearchItem } from './search';

/**
 * Page-placed OMP settings rendered via `OmpRowControl` (or explicit row
 * anchors like `omp.sharpshooter.model`) across concept Settings pages.
 * `settingsSearchAnchors.test.ts` verifies 1:1 parity against
 * `packages/agent-service/src/worker/settings-ui.ts` (`page:section` rows).
 */
const OMP_PAGE_SETTINGS: ReadonlyArray<readonly [page: SettingsPageSlug, settingIds: readonly string[]]> = [
  ['general', ['power.sleepPrevention', 'generate_image.enabled']],
  ['chat', [
    'images.noAutoResize', 'images.blockImages', 'images.describeForTextModels',
    'btw.inject',
    'magicKeywords.enabled', 'magicKeywords.ultrathink', 'magicKeywords.chillax',
    'magicKeywords.orchestrate', 'magicKeywords.workflow', 'magicKeywords.jevify',
    'hideThinkingBlock', 'expandThinkingBlocks', 'proseOnlyThinking', 'omitThinking', 'externalThinking',
  ]],
  ['sessions', [
    'autoResume',
    'tools.approvalMode',
    'session.worktreeScope', 'worktree.clone', 'worktree.cleanSource', 'worktree.onStart', 'worktree.onExit',
    'contextPromotion.enabled', 'extendedContext', 'branchSummary.enabled',
    'compaction.enabled', 'compaction.experimentalContextManagement', 'compaction.midTurnEnabled',
    'compaction.thresholdPercent', 'compaction.thresholdTokens', 'compaction.handoffSaveToDisk',
    'compaction.remoteStreamingV2Enabled', 'compaction.asyncEnabled', 'compaction.idleEnabled',
    'compaction.idleThresholdTokens', 'compaction.idleTimeoutSeconds', 'compaction.supersedeReads',
    'compaction.dropUseless',
    'retry.maxRetries', 'retry.maxDelayMs', 'retry.waitForUsageReset', 'retry.modelFallback',
    'retry.fallbackOn', 'retry.rateLimitWalksChain', 'retry.usageAwareFallback',
    'retry.usageReservePct', 'retry.usageReservePolicy', 'retry.fallbackRevertPolicy',
    'providers.anthropic.serverSideFallback',
    'plan.enabled', 'plan.defaultOnStartup', 'plan.autosave', 'goal.enabled',
    'title.generator', 'title.refreshOnReplan', 'title.refreshAfterPrompts',
  ]],
  ['behavior', [
    'modelRoleStorage', 'personality', 'inlineToolDescriptors',
    'includeModelInPrompt', 'includeWorkspaceTree', 'skillful',
  ]],
  ['providers', [
    'tier.openai', 'tier.anthropic', 'tier.google', 'providers.fireworksTier',
    'providers.kimiApiFormat', 'providers.openaiWebsockets', 'providers.openaiResponsesWebsockets',
    'providers.openaiLiveSteering', 'providers.openrouterVariant',
  ]],
  ['agents', [
    'prewalk.enabled', 'prewalk.from', 'prewalk.into', 'prewalk.auto', 'prewalk.autoTarget',
    'advisor.enabled', 'advisor.syncBacklog', 'advisor.immuneTurns', 'advisor.continueSeverity',
    'advisor.reviewMode', 'advisor.reviewInterval', 'advisor.maxNotesPerUpdate', 'advisor.evictStaleResults',
    'task.eager', 'task.batch', 'task.structured', 'task.speculativeLaunch', 'task.enableEffort',
    'task.perCallModel', 'task.enableLsp', 'task.maxRuntimeMs',
    'task.completionProbe', 'task.agentIdleTtlMs', 'task.softRequestBudget',
    'task.softRequestBudgetNotice', 'task.maxEffort', 'task.prewalk',
    'tier.subagent', 'tier.advisor',
  ]],
  ['commands', ['commands.enableClaudeProject']],
  ['skills.installed', [
    'skills.enabled', 'skills.enableClaudeProject', 'skills.enablePiUser',
    'skills.enablePiProject', 'skills.enableAgentsUser', 'skills.enableAgentsProject',
  ]],
  ['memory', [
    'memory.backend', 'sharpshooter.model', 'autolearn.enabled', 'autolearn.autoContinue',
    'mnemopi.bank', 'mnemopi.scoping', 'mnemopi.embeddingVariant', 'mnemopi.autoRecall',
    'mnemopi.autoRetain', 'mnemopi.polyphonicRecall', 'mnemopi.enhancedRecall',
    'mnemopi.proactiveLinking', 'mnemopi.noEmbeddings', 'mnemopi.embeddingModel',
    'mnemopi.llmMode', 'mnemopi.llmModel',
    'hindsight.bankId', 'hindsight.scoping', 'hindsight.globalScope', 'hindsight.autoRecall',
    'hindsight.autoRetain', 'hindsight.retainMode', 'hindsight.mentalModelsEnabled', 'hindsight.mentalModelAutoSeed',
  ]],
  ['tools', [
    'todo.enabled', 'glob.enabled', 'grep.enabled', 'astGrep.enabled', 'astEdit.enabled',
    'find.enabled', 'debug.enabled', 'launch.enabled', 'speechgen.enabled',
    'computer.enabled', 'ratchet.enabled', 'archive.enabled', 'checkpoint.enabled', 'fetch.enabled',
    'vault.enabled', 'github.enabled', 'web_search.enabled', 'security.enabled', 'ask.enabled',
    'out.enabled', 'browser.enabled',
    'todo.reminders', 'todo.remindersMax', 'todo.eager', 'tasks.todoClearDelay',
    'grep.contextBefore', 'grep.contextAfter',
    'computer.display', 'computer.maxWidth', 'computer.maxHeight', 'computer.takeover',
    'github.cache.enabled', 'github.cache.softTtlSec', 'github.cache.hardTtlSec',
    'browser.headless', 'browser.cmux', 'browser.tern', 'browser.freezeOnTurnEnd', 'browser.idleCloseSec',
  ]],
  ['voice', ['tts.localVoice', 'tts.localSpeed']],
];

const OMP_PAGE_SETTING_KEYWORDS: Readonly<Record<string, string[]>> = {
  'sharpshooter.model': ['sharpshooter', 'model', 'memory'],
};

export const ompPageSearchItems = (): SettingsSearchItem[] => OMP_PAGE_SETTINGS.flatMap(([page, settingIds]) => (
  settingIds.map((settingId) => {
    const keywords = OMP_PAGE_SETTING_KEYWORDS[settingId];
    return {
      id: `omp.${settingId}`,
      page,
      titleKey: `settings.omp.items.${settingId}.label` as I18nKey,
      descriptionKey: `settings.omp.items.${settingId}.description` as I18nKey,
      ...(keywords ? { keywords } : {}),
    };
  })
));
