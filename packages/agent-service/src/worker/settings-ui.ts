import {
  parsePlacement,
  type OmpSettingPlacement,
} from '@ohpichamber/agent-contract';
import { orderedSettings } from '@oh-my-pi/pi-coding-agent/config/all-settings';
import { cfgAdvisorEnabled } from '@oh-my-pi/pi-coding-agent/advisor/settings';
import { cfgComposerPredictions } from '@oh-my-pi/pi-coding-agent/modes/settings';
import { cfgPlanEnabled } from '@oh-my-pi/pi-coding-agent/plan-mode/settings';
import { cfgRetryUsageAwareFallback, cfgDefaultThinkingLevel } from '@oh-my-pi/pi-coding-agent/session/settings';
import type { Settings } from '@oh-my-pi/pi-coding-agent/config/settings';

/**
 * Where each OMP setting belongs across GUI surfaces:
 * - `page:section`: concept-owned placement on an existing OhPiChamber page and section.
 * - `engine`: long-tail settings rendered on the OMP Settings page.
 * - `tui-only`: terminal presentation or terminal interaction.
 * - `owned-by <settingsItem>`: an existing OhPiChamber control already owns and writes the concept.
 * - `config-only`: no usable GUI control or session consumer.
 * - `boundary`: data disclosure, host access, credentials or policy. Never rendered or written by a GUI route.
 *
 * Every TUI-visible setting from OMP's `orderedSettings()` is placed here.
 * Untabbed settings default to `hidden` unless explicitly placed below.
 */
const RAW_PLACEMENTS: Readonly<Record<string, string>> = {
  'auth.unpausedProviders': 'boundary',
  'tui.renderEmbeds': 'tui-only',
  // Internal: cache-economics tuning.
  'providers.cacheWarmingStrategy': 'config-only',
  'providers.cacheWarmingCompactPercent': 'config-only',
  'providers.cacheWarmingCompactTokens': 'config-only',
  'live.endpoint': 'boundary',
  'live.apiKey': 'boundary',
  'providers.webKeyless': 'boundary',
  'codexResets.autoRedeem5h': 'omp:resets',
  'codexResets.autoRedeemWeekly': 'omp:resets',
  'claudeResets.autoRedeem5h': 'omp:resets',
  'claudeResets.autoRedeemWeekly': 'omp:resets',
  'claudeResets.autoRedeemFable': 'omp:resets',
  'mnemopi.recallRelevance': 'config-only',
  'mnemopi.embeddingQueryPrefix': 'config-only',
  'mnemopi.embeddingInputType': 'config-only',
  'todo.midRunNudges': 'config-only',
  'find.verifyModel': 'config-only',
  'commit.enabled': 'boundary',
  'bash.allowedEnvVars': 'boundary',
  'task.autoParallel': 'config-only',
  'task.steps': 'config-only',
  'task.crossInstance': 'boundary',
  'browser.webkit': 'config-only',
  'browser.webkitPath': 'boundary',
  'disassembler.backend': 'config-only',
  'disassembler.maxOpen': 'config-only',
  'disassembler.idleCloseSec': 'config-only',
  'ghidra.installDir': 'boundary',
  'ghidra.python': 'boundary',
  'binja.installDir': 'boundary',
  'binja.python': 'boundary',
  'mcp.evalNamespaces': 'config-only',
  'mcp.builtinTransforms': 'config-only',
  // --- appearance (61) ---
  'theme.dark': 'tui-only',
  'theme.light': 'tui-only',
  'symbolPreset': 'tui-only',
  'colorBlindMode': 'tui-only',
  'composer.providerIcon': 'tui-only',
  'composer.shape': 'tui-only',
  'composer.tokenRate': 'tui-only',
  'statusLine.preset': 'tui-only',
  'statusLine.separator': 'tui-only',
  'statusLine.contextLine': 'tui-only',
  'statusLine.sessionAccent': 'tui-only',
  'statusLine.transparent': 'tui-only',
  'statusLine.compactThinkingLevel': 'tui-only',
  'statusLine.showHookStatus': 'tui-only',
  'terminal.showImages': 'tui-only',
  'images.noAutoResize': 'chat:images',
  'images.blockImages': 'chat:images',
  'tui.screen': 'tui-only',
  'tui.copyOnSelect': 'tui-only',
  'tui.wheelLines': 'tui-only',
  'tui.fullscreenMouse': 'tui-only',
  'tui.exitTranscript': 'tui-only',
  'tui.scrollbar': 'tui-only',
  'tui.codeFrame': 'tui-only',
  'tui.titlePrefix': 'tui-only',
  'tui.showLinkUrl': 'tui-only',
  'tui.resizeScrollback': 'tui-only',
  'pty.notify': 'tui-only',
  'terminal.showProgress': 'tui-only',
  'terminal.programStatus': 'tui-only',
  'tui.textSizing': 'tui-only',
  'tui.colorfulMarkdown': 'tui-only',
  'tui.renderMermaid': 'tui-only',
  'tui.renderSvg': 'tui-only',
  'tui.autoGraph': 'tui-only',
  'tui.reactions': 'tui-only',
  'tui.codexResetFireworks': 'tui-only',
  'tui.titleState': 'tui-only',
  'tui.titleSpinner': 'tui-only',
  'tui.spinnerInterval': 'tui-only',
  'tui.maxFps': 'tui-only',
  'tui.hyperlinks': 'tui-only',
  'tui.mouse': 'tui-only',
  'tui.tight': 'tui-only',
  'display.shimmer': 'tui-only',
  'tui.motion': 'tui-only',
  'display.pinnedAgents': 'tui-only',
  // These transcript controls belong to OMP's terminal renderer, not the app's chat view.
  'display.subagentLivePreview': 'tui-only',
  'display.smoothStreaming': 'tui-only',
  'display.toolActivity': 'tui-only',
  'display.usage.enabled': 'tui-only',
  'display.usage.items': 'tui-only',
  'display.stepSummaries': 'tui-only',
  'display.cacheMissMarker': 'tui-only',
  'display.shellVisualization': 'tui-only',
  'display.advisorCollapsedLines': 'tui-only',
  'display.collapseCompacted': 'tui-only',
  'showHardwareCursor': 'tui-only',
  'tui.imeSafeCursor': 'tui-only',
  'task.showResolvedModelBadge': 'tui-only',
  'title.icons': 'tui-only',

  // --- interaction (83) ---
  'autoResume': 'sessions:general',
  'git.enabled': 'tui-only',
  // The SDK also uses a sole child checkout for prompt context, independent of the TUI status line.
  'git.childRepoDiscovery': 'engine',
  'steeringMode': 'engine',
  'followUpMode': 'engine',
  'interruptMode': 'engine',
  'btw.inject': 'chat:btw',
  'tui.vimMode': 'tui-only',
  'tui.vimModeDisplay': 'tui-only',
  'tui.vimShowCommand': 'tui-only',
  'tui.vimYankToClipboard': 'tui-only',
  'tui.vimStartMode': 'tui-only',
  'loop.mode': 'engine',
  'loop.conditionTimeoutMs': 'tui-only',
  'composer.recallClearedDrafts': 'tui-only',
  'doubleEscapeAction': 'tui-only',
  'input.confirmExit': 'tui-only',
  'input.confirmClear': 'tui-only',
  'input.confirmInterrupt': 'tui-only',
  'input.continueShortcuts': 'tui-only',
  'input.bareExitOnEmptySession': 'tui-only',
  'input.bareSlashCommands': 'tui-only',
  'treeFilterMode': 'tui-only',
  'autocompleteMaxVisible': 'tui-only',
  'spelling.typoDetection': 'tui-only',
  'spelling.autocomplete': 'tui-only',
  'composer.predictions': 'tui-only',
  'composer.predictionTimeoutMs': 'tui-only',
  'composer.predictionAlternatives': 'tui-only',
  'spelling.autocorrect': 'tui-only',
  'emojiAutocomplete': 'tui-only',
  'paste.largeMenuThreshold': 'tui-only',
  'startup.quiet': 'tui-only',
  'startup.modelScopeNotice': 'tui-only',
  'startup.showSplash': 'tui-only',
  'startup.setupWizard': 'tui-only',
  'startup.checkUpdate': 'tui-only',
  'update.channel': 'tui-only',
  'update.auto': 'tui-only',
  'marketplace.autoUpdate': 'tui-only',
  'startup.changelogMode': 'tui-only',
  'session.worktreeScope': 'sessions:worktree',
  'magicKeywords.enabled': 'chat:composer',
  'magicKeywords.ultrathink': 'chat:composer',
  'magicKeywords.chillax': 'chat:composer',
  'magicKeywords.orchestrate': 'chat:composer',
  'magicKeywords.workflow': 'chat:composer',
  'magicKeywords.jevify': 'chat:composer',
  // These are terminal notifications, independent of Host notification preferences.
  'completion.notify': 'tui-only',
  'error.notify': 'tui-only',
  'ask.timeout': 'engine',
  'ask.notify': 'tui-only',
  'recap.enabled': 'owned-by chat.session-recap',
  'recap.idleSeconds': 'owned-by chat.session-recap',
  'power.sleepPrevention': 'general:power',
  'features.unexpectedStopDetection': 'engine',
  'tools.approval': 'config-only',
  'tools.approvalKeys': 'tui-only',
  'toolInterceptor.enabled': 'boundary',
  'tools.approvalMode': 'sessions:permissions',
  'tools.restrictedFolders': 'config-only',
  'skills.registryUrl': 'boundary',
  'skills.enabled': 'skills:discovery',
  'skills.enableClaudeProject': 'skills:discovery',
  'skills.enablePiUser': 'skills:discovery',
  'skills.enablePiProject': 'skills:discovery',
  'skills.enableAgentsUser': 'skills:discovery',
  'skills.enableAgentsProject': 'skills:discovery',
  'skills.customDirectories': 'config-only',
  'skills.ignoredSkills': 'config-only',
  'skills.manualSkills': 'config-only',
  'skills.includeSkills': 'config-only',
  // Duplicate of Voice page dictation controls; OMP's terminal STT never runs here.
  'stt.enabled': 'config-only',
  // Duplicate of Voice page dictation controls; OMP's terminal STT never runs here.
  'stt.submitTrigger': 'config-only',
  'collab.relayUrl': 'boundary',
  'collab.webUrl': 'boundary',
  'collab.displayName': 'boundary',
  'collab.autoStart': 'boundary',
  'share.serverUrl': 'boundary',
  'share.store': 'boundary',
  'share.redactSecrets': 'boundary',
  'stream.serverUrl': 'boundary',
  'stream.redactPatterns': 'boundary',

  // --- context (36) ---
  'workspace.additionalDirectories': 'boundary',
  'contextFiles.extra': 'boundary',
  'contextPromotion.enabled': 'sessions:context',
  'extendedContext': 'sessions:context',
  'branchSummary.enabled': 'sessions:context',
  'compaction.enabled': 'sessions:compaction',
  'compaction.experimentalContextManagement': 'sessions:compaction',
  'compaction.midTurnEnabled': 'sessions:compaction',
  // A chip group writes one string, not an ordered sequence of methods.
  'compaction.methodOrder': 'config-only',
  'compaction.idleMethodOrder': 'config-only',
  'compaction.thresholdPercent': 'sessions:compaction',
  'compaction.thresholdTokens': 'sessions:compaction',
  'compaction.modelThresholds': 'owned-by sessions.model-compaction',
  'compaction.modelThresholdsEnabled': 'owned-by sessions.model-compaction',
  'compaction.handoffSaveToDisk': 'sessions:compaction',
  'compaction.handoffTimeoutSeconds': 'engine',
  'compaction.spotlightTargetTokens': 'engine',
  'compaction.remoteStreamingV2Enabled': 'sessions:compaction',
  'compaction.asyncEnabled': 'sessions:compaction',
  'compaction.idleEnabled': 'sessions:compaction',
  'compaction.idleThresholdTokens': 'sessions:compaction',
  'compaction.idleTimeoutSeconds': 'sessions:compaction',
  'compaction.supersedeReads': 'sessions:compaction',
  'compaction.dropUseless': 'sessions:compaction',
  'snapcompact.systemPrompt': 'engine',
  'snapcompact.toolResults': 'engine',
  'tools.format': 'engine',
  // `snapcompact.shape` only picks the frame shape snapcompact prints text
  // with, which is how OMP's terminal transcript renders an archive. This app
  // renders no such frame, so it is terminal presentation like `display.*`.
  'snapcompact.shape': 'tui-only',
  // TTSR interrupts the agent mid-stream when output matches a rule pattern.
  // `session/ttsr-coordinator.ts` runs that in the SDK, not in OMP's renderer,
  // so these stay on the engine page: they change what the agent does, not how
  // a transcript looks.
  'ttsr.enabled': 'engine',
  'ttsr.judge': 'engine',
  'ttsr.contextMode': 'engine',
  'ttsr.interruptMode': 'engine',
  'ttsr.repeatMode': 'engine',
  'ttsr.repeatGap': 'engine',
  'ttsr.builtinRules': 'engine',
  'ttsr.disabledRules': 'config-only',

  // --- files (32) ---
  'edit.mode': 'engine',
  'edit.magic.model': 'boundary',
  'edit.fuzzyMatch': 'engine',
  'edit.fuzzyThreshold': 'engine',
  'edit.streamingAbort': 'engine',
  'edit.recoverInlineEdits': 'engine',
  'edit.blockAutoGenerated': 'engine',
  'edit.enforceSeenLines': 'engine',
  'edit.blackbox.enabled': 'engine',
  'edit.autoRepair.enabled': 'engine',
  'readLineNumbers': 'engine',
  'read.defaultLimit': 'engine',
  // `read.renderMarkdown` only sets `details.contentType`, and
  // `read.toolResultPreview` is read by OMP's transcript helpers; both are
  // consumed by pi-tui renderers only, and this app's transcript reads neither.
  'read.renderMarkdown': 'tui-only',
  'read.toolResultPreview': 'tui-only',
  'read.summarize.enabled': 'engine',
  'read.summarize.prose': 'engine',
  'read.summarize.minBodyLines': 'engine',
  'read.summarize.minCommentLines': 'engine',
  'read.summarize.minTotalLines': 'engine',
  'read.summarize.unfoldUntil': 'engine',
  'read.summarize.unfoldLimit': 'engine',
  'lsp.enabled': 'engine',
  'lsp.lazy': 'engine',
  'lsp.shared': 'engine',
  // Project-controlled server definitions, executables and build commands require host trust.
  'lsp.projectConfig': 'boundary',
  'lsp.localBinaries': 'boundary',
  'lsp.workspaceDiagnostics': 'boundary',
  'lsp.formatOnWrite': 'engine',
  'lsp.diagnosticsOnWrite': 'engine',
  'lsp.diagnosticsOnEdit': 'engine',
  'lsp.diagnosticsDeduplicate': 'engine',
  'lsp.requestTimeout': 'engine',

  // --- shell (16) ---
  'bash.enabled': 'engine',
  'bash.allowCompoundCommands': 'engine',
  'bash.gitGuard': 'engine',
  'bash.patterns': 'config-only',
  'bashInterceptor.enabled': 'engine',
  'bash.direnv': 'engine',
  'bash.direnvLoadTimeoutMs': 'engine',
  'shellMinimizer.enabled': 'engine',
  'shellMinimizer.sourceOutlineLevel': 'engine',
  'eval.py': 'engine',
  'eval.js': 'engine',
  'eval.autoProvision': 'engine',
  'eval.tools.enabled': 'engine',
  'eval.workpool.freshAgents': 'engine',
  'python.kernelMode': 'engine',
  'python.interpreter': 'boundary',

  // --- memory (31) ---
  'memory.backend': 'memory:backend',
  'sharpshooter.model': 'memory:backend',
  'autolearn.enabled': 'memory:backend',
  'autolearn.autoContinue': 'memory:backend',
  'mnemopi.dbPath': 'boundary',
  'mnemopi.bank': 'memory:backend',
  'mnemopi.scoping': 'memory:backend',
  'mnemopi.embeddingVariant': 'memory:backend',
  'mnemopi.autoRecall': 'memory:backend',
  'mnemopi.autoRetain': 'memory:backend',
  'mnemopi.polyphonicRecall': 'memory:backend',
  'mnemopi.enhancedRecall': 'memory:backend',
  'mnemopi.proactiveLinking': 'memory:backend',
  'mnemopi.noEmbeddings': 'memory:backend',
  'mnemopi.embeddingModel': 'memory:backend',
  'mnemopi.embeddingApiUrl': 'boundary',
  'mnemopi.embeddingApiKey': 'boundary',
  'mnemopi.llmMode': 'memory:backend',
  'mnemopi.llmBaseUrl': 'boundary',
  'mnemopi.llmApiKey': 'boundary',
  'mnemopi.llmModel': 'memory:backend',
  'hindsight.apiUrl': 'boundary',
  'hindsight.apiToken': 'boundary',
  'hindsight.bankId': 'memory:backend',
  'hindsight.scoping': 'memory:backend',
  'hindsight.globalScope': 'memory:backend',
  'hindsight.autoRecall': 'memory:backend',
  'hindsight.autoRetain': 'memory:backend',
  'hindsight.retainMode': 'memory:backend',
  'hindsight.mentalModelsEnabled': 'memory:backend',
  'hindsight.mentalModelAutoSeed': 'memory:backend',

  // --- model (69) ---
  // The Defaults section's thinking control writes it; no generic row does,
  // because the value is a model-specific effort the picker renders.
  'defaultThinkingLevel': 'owned-by sessions.default-thinking',
  'modelRoleStorage': 'behavior:prompt',
  'personality': 'behavior:prompt',
  'inlineToolDescriptors': 'behavior:prompt',
  'includeModelInPrompt': 'behavior:prompt',
  'includeWorkspaceTree': 'behavior:prompt',
  'skillful': 'behavior:prompt',
  'prewalk.enabled': 'agents:prewalk',
  'prewalk.from': 'agents:prewalk',
  'prewalk.into': 'agents:prewalk',
  'prewalk.auto': 'agents:prewalk',
  'prewalk.autoTarget': 'agents:prewalk',
  'prewalk.escalateTimeoutMs': 'engine',
  'images.describeForTextModels': 'chat:images',
  'images.urls.enabled': 'boundary',
  'images.urls.backends': 'boundary',
  'images.urls.command': 'boundary',
  'images.urls.publicBaseUrl': 'boundary',
  'images.urls.ttlHours': 'boundary',
  'images.urls.bindHost': 'boundary',
  'images.urls.sshTarget': 'boundary',
  'images.urls.sshRemotePort': 'boundary',
  'thinkingProgressUpdates': 'engine',
  'hideThinkingBlock': 'chat:thinking',
  'expandThinkingBlocks': 'chat:thinking',
  'proseOnlyThinking': 'chat:thinking',
  'omitThinking': 'chat:thinking',
  'externalThinking': 'chat:thinking',
  'model.loopGuard.enabled': 'engine',
  'model.loopGuard.checkAssistantContent': 'engine',
  'model.loopGuard.toolCallReminder': 'engine',
  'model.toolCallLoopGuard.enabled': 'engine',
  'model.toolCallLoopGuard.threshold': 'engine',
  'model.toolCallLoopGuard.exemptTools': 'config-only',
  'providers.autoThinkingMaxEffort': 'engine',
  'temperature': 'engine',
  'topP': 'engine',
  'topK': 'engine',
  'minP': 'engine',
  'presencePenalty': 'engine',
  'repetitionPenalty': 'engine',
  'textVerbosity': 'engine',
  'tier.openai': 'providers:service-tier',
  'tier.anthropic': 'providers:service-tier',
  'tier.google': 'providers:service-tier',
  'tier.devin': 'engine',
  'tier.subagent': 'agents:subagents',
  'tier.advisor': 'agents:advisor',
  'retry.maxRetries': 'sessions:retry',
  'retry.maxDelayMs': 'sessions:retry',
  'retry.waitForUsageReset': 'sessions:retry',
  'retry.modelFallback': 'sessions:retry',
  'retry.fallbackOn': 'sessions:retry',
  'retry.rateLimitWalksChain': 'sessions:retry',
  'retry.usageAwareFallback': 'sessions:retry',
  'retry.usageReservePct': 'sessions:retry',
  'retry.usageReservePolicy': 'sessions:retry',
  'retry.fallbackChains': 'owned-by sessions.fallback-model',
  'retry.fallbackRevertPolicy': 'sessions:retry',
  'providers.anthropic.cacheKeepalive': 'engine',
  'providers.anthropic.serverSideFallback': 'sessions:retry',
  'advisor.enabled': 'agents:advisor',
  'advisor.syncBacklog': 'agents:advisor',
  'advisor.immuneTurns': 'agents:advisor',
  'advisor.continueSeverity': 'agents:advisor',
  'advisor.reviewMode': 'agents:advisor',
  'advisor.reviewInterval': 'agents:advisor',
  'advisor.maxNotesPerUpdate': 'agents:advisor',
  'advisor.evictStaleResults': 'agents:advisor',

  // --- tasks (45) ---
  'task.isolation.enabled': 'engine',
  'task.isolation.apply': 'engine',
  'task.isolation.merge': 'engine',
  'task.isolation.commits': 'engine',
  'isolation.backend': 'engine',
  'worktree.clone': 'sessions:worktree',
  'worktree.cleanSource': 'sessions:worktree',
  'worktree.onStart': 'sessions:worktree',
  'worktree.onExit': 'sessions:worktree',
  'worktree.base': 'boundary',
  'ovnfs.path': 'boundary',
  'task.eager': 'agents:subagents',
  'task.batch': 'agents:subagents',
  'task.structured': 'agents:subagents',
  'task.speculativeLaunch': 'agents:subagents',
  'task.enableEffort': 'agents:subagents',
  'task.perCallModel': 'agents:subagents',
  'task.perCallModelAllow': 'config-only',
  'task.maxConcurrency': 'engine',
  'task.workerThreads': 'tui-only',
  'task.enableLsp': 'agents:subagents',
  'task.maxRecursionDepth': 'engine',
  // The peer roster can include other instances when task.crossInstance is on.
  'task.peerMessaging': 'boundary',
  'task.pendingJobs': 'engine',
  'task.maxRuntimeMs': 'agents:subagents',
  'task.completionProbe': 'agents:subagents',
  'task.agentIdleTtlMs': 'agents:subagents',
  'task.maxIdleAgents': 'engine',
  'task.softRequestBudget': 'agents:subagents',
  'task.softRequestBudgetNotice': 'agents:subagents',
  'task.maxEffort': 'agents:subagents',
  'task.prewalk': 'agents:subagents',
  'plan.enabled': 'sessions:plan',
  'plan.defaultOnStartup': 'sessions:plan',
  'plan.autosave': 'sessions:plan',
  'plan.autosaveDir': 'boundary',
  'goal.enabled': 'sessions:plan',
  'goal.statusInFooter': 'tui-only',
  'goal.continuationModes': 'config-only',
  'title.generator': 'sessions:title',
  'title.refreshOnReplan': 'sessions:title',
  'title.refreshAfterPrompts': 'sessions:title',
  'skills.enableSkillCommands': 'engine',
  // The Commands editor reads native prompt templates, not TUI command discovery.
  'commands.enableClaudeProject': 'commands:catalog',
  'commands.enableOpencodeProject': 'config-only',

  // --- providers (46) ---
  // Internal: per-provider record no generic row can draw.
  'providers.maxInFlightRequests': 'config-only',
  // Internal: local concurrency tuning.
  'providers.ollama-cloud.maxConcurrency': 'config-only',
  // Duplicate of Web Search page web-search.timeout; owned by the dedicated Web Search catalog.
  'providers.webSearchTimeoutSeconds': 'config-only',
  'usage.refreshInterval': 'engine',
  'providers.anthropic.dumpRefusals': 'boundary',
  'providers.openaiExternalWebAccess': 'boundary',
  'providers.webSearchProviderChoice': 'boundary',
  'providers.fireworksTier': 'providers:service-tier',
  // Internal: local inference platform tuning.
  'providers.tinyModelDevice': 'config-only',
  // Internal: local inference platform tuning.
  'providers.tinyModelDtype': 'config-only',
  'providers.kimiApiFormat': 'providers:protocol',
  'providers.openaiWebsockets': 'providers:protocol',
  'providers.openaiResponsesWebsockets': 'providers:protocol',
  'providers.openaiLiveSteering': 'providers:protocol',
  // Off-host data retention consent: stores prompts and outputs on Meta servers.
  'providers.muse-code.storeResponses': 'boundary',
  // Off-host data-use consent: OpenAI may use Daybreak Blue session content for training.
  'providers.openai-codex.daybreak': 'boundary',
  // Internal: cache-economics tuning.
  'providers.cacheRetention': 'config-only',
  'providers.cacheWarming': 'config-only',
  // Internal: watchdog tuning.
  'providers.streamFirstEventTimeoutSeconds': 'config-only',
  'providers.streamIdleTimeoutSeconds': 'config-only',
  'providers.openrouterVariant': 'providers:protocol',
  // Internal: cache implementation detail.
  'provider.appendOnlyContext': 'config-only',
  'telemetry.otlpExportEnabled': 'boundary',
  'secrets.enabled': 'boundary',
  // Duplicate: owned by the Web Search catalog.
  'exa.enabled': 'config-only',
  // Internal: rate-limit pacing.
  'exa.searchDelayMs': 'config-only',
  'exa.searchMode': 'engine',
  'searxng.endpoint': 'boundary',
  // This spends a credit even when the account is not blocked. The reset editor does not handle it.
  'codexResets.expirySalvage': 'boundary',
  'codexResets.minBlockedMinutes': 'omp:resets',
  'codexResets.keepCredits': 'omp:resets',
  'codexResets.salvageHorizonHours': 'omp:resets',
  'claudeResets.minBlockedMinutes': 'omp:resets',
  'claudeResets.keepCredits': 'omp:resets',
  'claudeResets.salvageHorizonHours': 'omp:resets',
  // No live-voice surface in the GUI.
  'live.voice': 'config-only',
  'live.sleepPrevention': 'config-only',
  'speech.cloud': 'boundary',
  'tts.localVoice': 'voice:agent-speech',
  'tts.localSpeed': 'voice:agent-speech',
  // Terminal/host-speaker vocalization; Voice page owns browser playback.
  'speech.enabled': 'config-only',
  'speech.mode': 'config-only',
  'speech.enhanced': 'config-only',
  'speech.voice': 'config-only',
  'speech.speed': 'config-only',
  // Selecting an external URL reader can send fetched URLs to a third party.
  'providers.fetch': 'boundary',

  // --- tools (85) ---
  'tools.artifactSpillThreshold': 'engine',
  'tools.artifactTailBytes': 'engine',
  'tools.artifactHeadBytes': 'engine',
  'tools.outputMaxColumns': 'engine',
  'tools.artifactTailLines': 'engine',
  'tools.artifactMaxBytes': 'engine',
  'todo.enabled': 'tools:available',
  'todo.reminders': 'tools:todo',
  'todo.remindersMax': 'tools:todo',
  'todo.eager': 'tools:todo',
  'todo.backend': 'config-only',
  'tasks.todoClearDelay': 'tools:todo',
  'glob.enabled': 'tools:available',
  'grep.enabled': 'tools:available',
  'grep.contextBefore': 'tools:grep',
  'grep.contextAfter': 'tools:grep',
  'astGrep.enabled': 'tools:available',
  'astEdit.enabled': 'tools:available',
  'find.enabled': 'tools:available',
  'find.timeoutMs': 'engine',
  'act.enabled': 'boundary',
  'gitlab.enabled': 'boundary',
  'debug.enabled': 'tools:available',
  'launch.enabled': 'tools:available',
  'speechgen.enabled': 'tools:available',
  // The image generation switch is the OhPiChamber Tools image row on General,
  // not an OMP tools row: the fork gives image generation one owner, beside the
  // image model role it uses.
  'generate_image.enabled': 'general:tools',
  'computer.enabled': 'tools:available',
  'ratchet.enabled': 'tools:available',
  'archive.enabled': 'tools:available',
  'computer.display': 'tools:computer',
  'computer.maxWidth': 'tools:computer',
  'computer.maxHeight': 'tools:computer',
  'computer.takeover': 'tools:computer',
  'images.questionRouting': 'boundary',
  'images.questionTimeoutMs': 'engine',
  'checkpoint.enabled': 'tools:available',
  'fetch.enabled': 'tools:available',
  'vault.enabled': 'tools:available',
  'github.enabled': 'tools:available',
  'github.cache.enabled': 'tools:github',
  'github.cache.softTtlSec': 'tools:github',
  'github.cache.hardTtlSec': 'tools:github',
  'web_search.enabled': 'tools:available',
  'ida.python': 'boundary',
  'ida.installDir': 'boundary',
  'security.enabled': 'tools:available',
  'ask.enabled': 'tools:available',
  'tools.intentTracing': 'engine',
  'tools.abortOnFabricatedResult': 'engine',
  // The string input requests a save on each keystroke, but partial durations are invalid.
  'wait.idleTimeout': 'config-only',
  'ssh.multiplexing': 'boundary',
  'tools.maxTimeout': 'engine',
  // `--wait-async` keeps print mode alive across job results; this app never
  // runs print mode, so nothing in the GUI reads the flag.
  'async.printWake': 'tui-only',
  'async.widgets': 'engine',
  'tools.commands': 'engine',
  'tools.commandDocs': 'engine',
  'tools.commandInline': 'config-only',
  'tools.commandNotices': 'engine',
  // `dev.autoqa` posts tool grievances to https://qa.omp.sh and the fork never
  // registers a consent handler, so this toggle silently re-arms recording
  // with no GUI consent surface. It is endpoint and telemetry configuration
  // and stays in config.yml like `dev.autoqaPush.endpoint`.
  'dev.autoqa': 'boundary',
  'dev.perfSampling': 'boundary',
  'dev.autoqaPush.endpoint': 'boundary',
  'extensionHandlers.toolCallTimeoutMs': 'engine',
  'extensionHandlers.modeControl': 'engine',
  // `getAssistantTextRenderers`/`getLinkSchemes` have no consumer in this app;
  // the switch only changes OMP's terminal renderer.
  'extensionRenderers.assistantText': 'tui-only',
  'extensionRenderers.transcriptPresenters': 'tui-only',
  'browser.enabled': 'tools:available',
  'browser.cdpUrl': 'boundary',
  'browser.relay': 'boundary',
  // Selects the target of the browser-relay CLI installer, not the GUI browser.
  'browser.relayBrowser': 'config-only',
  'browser.relayUrl': 'boundary',
  'browser.headless': 'tools:browser',
  'browser.cmux': 'tools:browser',
  'browser.tern': 'tools:browser',
  'browser.freezeOnTurnEnd': 'tools:browser',
  'browser.idleCloseSec': 'tools:browser',
  'browser.screenshotDir': 'boundary',
  'mcp.enableProjectConfig': 'engine',
  'mcp.startupTimeoutMs': 'engine',
  'mcp.shared': 'boundary',
  'mcp.idleStopMinutes': 'config-only',
  // `setMcpRenderMarkdownResults` is a pi-tui renderer switch.
  'mcp.renderMarkdownResults': 'tui-only',
  'mcp.notifications': 'engine',
  'mcp.notificationDebounceMs': 'engine',
  // `spotlight.experiment.enabled` ships tool output to
  // https://cloud.stencil.so with a Stencil credential: egress, not a GUI
  // behaviour.
  'spotlight.experiment.enabled': 'boundary',

  // --- Untabbed settings explicitly placed ---
  // The role record is drawn by the Model roles page, one `ModelRoleEditor` per
  // role, not by a generic row. Defaults keeps default, smol, slow and plan
  // beside the session controls they feed, and Web search owns web; other
  // pages show their role and link to the hub.
  'modelRoles': 'owned-by model-roles.section.chat',
  'modelTags': 'owned-by model-roles.section.custom',
  'cycleOrder': 'tui-only',
  'modelPreset': 'owned-by model-roles.section.presets',
  'modelPresets': 'owned-by model-roles.section.presets',
  'suggestion.generator': 'owned-by chat.suggestion-generator',
};

function buildTable(): Readonly<Record<string, OmpSettingPlacement>> {
  const table: Record<string, OmpSettingPlacement> = {};
  for (const [id, raw] of Object.entries(RAW_PLACEMENTS)) {
    table[id] = parsePlacement(raw);
  }
  return table;
}

/**
 * The placement table mapping OMP setting IDs to their placement.
 * Untabbed IDs default to `{ type: 'hidden' }` unless listed above.
 */
export const OMP_SETTING_PLACEMENTS: Readonly<Record<string, OmpSettingPlacement>> = buildTable();

/** Pages that have GUI controls rendering their OMP settings. */
const GUI_WRITTEN_PAGES: Readonly<Record<string, true>> = {
  sessions: true,
  chat: true,
  behavior: true,
  general: true,
  agents: true,
  tools: true,
  memory: true,
  omp: true,
  commands: true,
  skills: true,
  providers: true,
  voice: true,
};

/**
 * Whether an engine setting has a working GUI control:
 * booleans become toggles, numbers become steppers, strings/enums/options become chips/selects.
 * Complex non-primitive settings (Record, Array) with no declared options or enum values
 * cannot be edited via generic controls and would render as empty chip groups; they stay in config.yml.
 */
function isRenderableEngineSetting(setting: {
  readonly id: string;
  readonly type: string;
  readonly options?: readonly unknown[];
  readonly enumValues?: readonly unknown[];
}): boolean {
  if (setting.type === 'boolean' || setting.type === 'number' || setting.type === 'string') return true;
  const choices = setting.options ?? setting.enumValues ?? [];
  return choices.length > 0;
}
function extractChoices(s: object): { options?: readonly unknown[]; enumValues?: readonly unknown[] } {
  const options = 'options' in s && Array.isArray(s.options) ? s.options : undefined;
  const enumValues = 'enumValues' in s && Array.isArray(s.enumValues) ? s.enumValues : undefined;
  return { options, enumValues };
}

const ORDERED_SETTINGS_MAP: ReadonlyMap<string, { type: string; options?: readonly unknown[]; enumValues?: readonly unknown[] }> = new Map(
  orderedSettings().map((s) => {
    const { options, enumValues } = extractChoices(s);
    return [s.id, { type: s.type, options, enumValues }];
  }),
);
/** The ids the OMP route returns and accepts: rows a GUI owner draws or writes. Every other id is omitted and refused. */
export const OMP_SETTING_EXPOSED_IDS: ReadonlySet<string> = new Set(
  Object.entries(OMP_SETTING_PLACEMENTS)
    .filter(([id, placement]) => {
      if (placement.type === 'owned-by') return true;
      if (placement.type === 'page') {
        if (GUI_WRITTEN_PAGES[placement.page] !== true) return false;
        // A page placement is a claim that a control draws the row; a value no
        // control can draw is placed `config-only` instead, so this is only a
        // guard against a future mis-placement rendering an empty chip group.
        const desc = ORDERED_SETTINGS_MAP.get(id);
        return desc ? isRenderableEngineSetting({ id, ...desc }) : false;
      }
      if (placement.type === 'engine') {
        const desc = ORDERED_SETTINGS_MAP.get(id);
        return desc ? isRenderableEngineSetting({ id, ...desc }) : false;
      }
      return false;
    })
    .map(([id]) => id),
);

/** Every owner named by an owned-by placement, so a test can check they are real controls. */
export const OMP_SETTING_OWNER_IDS: readonly string[] = [
  ...new Set(
    Object.values(OMP_SETTING_PLACEMENTS)
      .flatMap((p) => (p.type === 'owned-by' ? [p.owner] : []))
  ),
];

/**
 * OMP gates several of its panel rows on conditions over live settings.
 * Unknown condition names leave the row visible.
 */
const CONDITIONS: Readonly<Record<string, (settings: Settings) => boolean>> = {
  advisorEnabled: (settings) => cfgAdvisorEnabled.get(settings) === true,
  composerPredictionsEnabled: (settings) => cfgComposerPredictions.get(settings) === true,
  usageAwareFallbackEnabled: (settings) => cfgRetryUsageAwareFallback.get(settings) === true,
  planModeEnabled: (settings) => cfgPlanEnabled.get(settings) === true,
  planAutosaveEnabled: (settings) => cfgPlanEnabled.get(settings) === true,
  // OMP's `settings-ui.ts` gates this on `cfgDefaultThinkingLevel === "auto"`;
  // the auto thinking ceiling only applies to the auto preset.
  autoThinkingActive: (settings) => cfgDefaultThinkingLevel.get(settings) === 'auto',
};

export interface OmpSettingPresentation {
  readonly placement: OmpSettingPlacement;
  readonly condition?: string;
  readonly conditionActive?: boolean;
}

/**
 * Placement plus OMP's own condition state for one descriptor.
 */
export function presentOmpSetting(
  id: string,
  condition: string | undefined,
  settings: Settings,
): OmpSettingPresentation {
  const placement = OMP_SETTING_PLACEMENTS[id] ?? { type: 'hidden' };
  const presentation: OmpSettingPresentation = { placement };
  if (condition === undefined) return presentation;
  const evaluate = Object.hasOwn(CONDITIONS, condition) ? CONDITIONS[condition] : undefined;
  return {
    ...presentation,
    condition,
    conditionActive: evaluate === undefined ? true : evaluate(settings),
  };
}
