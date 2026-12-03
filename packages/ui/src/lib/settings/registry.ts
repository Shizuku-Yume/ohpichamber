import { LIVE_BROWSER_TABS_MAX, LIVE_BROWSER_TABS_MIN } from '@/lib/browser/liveTabs';
/**
 * The settings registry: one table that names every OhPiChamber setting, who
 * owns it (`scope`), how a value is parsed at the boundary, and where the UI
 * keeps its live copy.
 *
 * Everything else about settings derives from this table: the `DesktopSettings`
 * type, the boundary sanitizer, the per-runtime mirror, the store apply step,
 * the store-subscribing auto-save, and — through the generated JSON snapshot
 * (`settings-registry.json`, see `registry-snapshot.ts`) — the server's key list.
 * A key that is not here does not persist.
 *
 * Scopes (see `.opencode/plans/settings-scopes.md`):
 * - `instance`: a fact about the machine the server runs on. Never synced.
 * - `profile`: the person's preference. Synced to every client of the
 *   instance; a few are stored per surface kind (`perSurface`).
 * - `device`: state of this install/surface. Fields that still cross the wire
 *   today are listed here so Phase 2 can stop them deliberately; fields that
 *   only ever lived in the local store are in `LOCAL_DEVICE_KEYS`.
 */
import type { ProjectEntry, TerminalShell } from '@/lib/api/types';
import type { DesktopWindowControlsPosition, DesktopWindowControlsStyle } from '@/lib/desktop';
import { getDirectoryShowHidden, setDirectoryShowHidden } from '@/lib/directoryShowHidden';
import { sanitizeStarterRefs, type DraftStarterRef } from '@/lib/draftStarters';
import { getFilesViewShowGitignored, setFilesViewShowGitignored } from '@/lib/filesViewShowGitignored';
import { isMonoFontOption, isUiFontOption, UI_FONT_WEIGHT_OPTIONS, type MonoFontOption, type UiFontOption } from '@/lib/fontOptions';
import { LOCALES } from '@/lib/i18n/runtime';
import { useI18nStore } from '@/lib/i18n/store';
import { SESSION_GOAL_MAX_AUTO_TURNS_LIMIT } from '@/lib/sessionGoalTurnLimit';
import { isInputHistoryLimit, isInputHistoryScope, MAX_INPUT_HISTORY_LIMIT, MIN_INPUT_HISTORY_LIMIT, type InputHistoryScope } from '@/lib/inputHistoryScope';
import { normalizeMobileKeyboardMode } from '@/lib/mobileKeyboardMode';
import { hiddenSidebarSectionsSchema, sidebarPageIdsSchema, sidebarPinListsSchema, sidebarSectionsSchema, SIDEBAR_SESSION_BATCH_MIN, SIDEBAR_SESSION_BATCH_MAX } from '@/lib/sidebarSections';
import { isResponseStylePreset, RESPONSE_STYLE_PRESETS, type ResponseStylePreset } from '@/lib/responseStyle';
import { isTerminalShell } from '@/lib/terminalShell';
import { sanitizeWorkStatusHiddenSections, sanitizeWorkStatusSectionOrder } from '@/components/chat/work-status/sections';
import { useInputHistoryStore } from '@/stores/useInputHistoryStore';
import { useMessageQueueStore } from '@/stores/messageQueueStore';
import { useSessionDisplayStore } from '@/stores/useSessionDisplayStore';
import { STT_PROMPT_MAX_LENGTH, readTranscriptionPrompt, setTranscriptionPrompt } from '@/stores/useTranscriptionPromptStore';
import {
 DEFAULT_SESSION_COST_SETTINGS,
 isUsableSessionCostPair,
 readSessionCostSettings,
 writeSessionCostSettings,
 type SessionCostSettings,
} from '@/stores/useSessionCostSettingsStore';
import { useUIStore, type DocumentAttachBehavior, type FileEditorKeymap, type LargeTextPasteBehavior } from '@/stores/useUIStore';
import { z } from 'zod';
import {
 parseActivityRenderMode,
 fromSchema,
 mapParser,
 parseBoolean,
 parseChatWidth,
 parseCustomProviderIcons,
 parseCustomProviderLogos,
 parseDesktopWindowControlsPosition,
 parseFiniteNumber,
 parseFollowUpBehavior,
 parseGuarded,
 parseIntegerAtLeast,
 parseIntegerInRange,
 parseLastUsedEfforts,
 parseManagedRemoteTunnelPresetTokens,
 parseManagedRemoteTunnelPresets,
 parseModelRefs,
 parseNonEmptyString,
 parseNonEmptyTrimmedString,
 parseNotificationTemplates,
 parseNullableFiniteNumber,
 parseNullableTrimmedPath,
 parseNullableTrimmedString,
 parseOneOf,
 parsePositiveInteger,
 parsePositiveNumber,
 parseProjects,
 parsePwaAppName,
 parseShortcutOverrides,
 parseSkillCatalogs,
 parseStringList,
 parseStringRecordOfStringLists,
 parseStringSet,
 parseSttProvider,
 parseTerminalShells,
 parseTextUpTo,
 parseTrimmedString,
 parseTrimmedStringUpTo,
 type ManagedRemoteTunnelPreset,
 type ModelRef,
 type NotificationTemplates,
 type SettingsParser,
 type SettingsRawDocument,
 type SkillCatalogConfig,
} from './parsers';
import {
 validateBoolean,
 validateClampedInteger,
 validateCustom,
 validateEnum,
 validateTrimmedEnum,
 validateIntegerAtLeast,
 validateIntegerInRange,
 validateNonEmptyString,
 validateNonEmptyTrimmedString,
 validatePositiveInteger,
 validateStringCapped,
 validateStringMax,
 validateStringRecordOfStringLists,
 validateStringSet,
 validateTrimmedString,
 validateTrimmedStringMax,
 type SettingsValidation,
} from './validation';
import { REFERENCE_PREVIEW_DISPLAY_FIELDS } from './referencePreviewDisplayFields';

type SettingsScope = 'instance' | 'profile' | 'device';
export type SettingsSurface = 'web' | 'desktop' | 'mobile';

type SettingsSiblingView = {
 readonly draftStartersCraftGoalAdded?: boolean;
 readonly draftStartersScheduleTaskAdded?: boolean;
 readonly workStatusHiddenSectionsExplicit?: boolean;
};

type SettingsUiBinding<T> = {
 read(): T | undefined;
 write(value: T, snapshot: SettingsSiblingView): void;
 /**
  * The store field this binding reads and writes, when it is one named field.
  * The effect test searches for this name: the settings key and the store field
  * can differ (`sidebarProjectDisplayMode` -> `projectDisplayMode`).
  */
 field?: string;
 /** Send changes of the backing store to the server (store-subscribing auto-save). */
 autoSave: boolean;
};

/**
 * Where a stored value is read back. The registry is the one table that
 * decides what persists, so each row also says who consumes the value —
 * otherwise a row can outlive its reader and keep writing a preference no
 * code path honours (`registry.test.ts` fails on a key with no consumer).
 *
 * - `ui`: a component reads it (directly, or through its `ui` binding).
 * - `store`: another store or action consumes it, not a rendered surface.
 * - `server`: host code reads it (routes, runtimes, notifications).
 * - `shell`: the Electron main process reads it.
 */
type SettingsEffect = 'ui' | 'store' | 'server' | 'shell';

export type SettingsFieldSpec<T> = {
 scope: SettingsScope;
 /** Who consumes the stored value; see `SettingsEffect`. */
 effect: readonly SettingsEffect[];
 /** Persisted for compatibility, without a current runtime consumer. */
 reserved?: string;
 parse(value: unknown, raw: SettingsRawDocument): T | undefined;
 /**
  * Serialisable write-validation descriptor, written verbatim into
  * `settings-registry.json`; the server sanitizer re-validates every write
  * against it, dispatching `custom` kinds to a named handler table. Optional
  * only for server-emitted `computed` fields, which writes never carry.
  */
 validate?: SettingsValidation;
 ui?: SettingsUiBinding<T>;
 /** Profile fields the owner chose to store per surface kind (change on a phone stays on phones). */
 perSurface?: true;
 /** Surfaces that have this field; absent means all. */
 surfaces?: readonly SettingsSurface[];
 /** Workspace pointers: adopted only on a bootstrap-grade sync (see `SettingsSyncedDetail`). */
 adopt?: 'bootstrap-only';
 /** Computed by the writer from other fields; never edited directly. */
 derived?: true;
 /** Accepted on write, never returned by a read. */
 secret?: true;
 /** Emitted by the server for this build/process; never accepted on a write, never persisted. */
 computed?: true;
};

const field = <T>(spec: SettingsFieldSpec<T>): SettingsFieldSpec<T> => spec;

type UIStoreState = ReturnType<typeof useUIStore.getState>;

const uiStore = <K extends keyof UIStoreState>(
 key: K,
 write: (value: UIStoreState[K], snapshot: SettingsSiblingView) => void,
 options: { autoSave?: boolean } = {},
): SettingsUiBinding<UIStoreState[K]> => ({
 read: () => useUIStore.getState()[key],
 write,
 field: key,
 autoSave: options.autoSave ?? true,
});

const setUi = <K extends keyof UIStoreState>(key: K) => (value: UIStoreState[K]): void => {
 // SAFETY: a single-key patch built from the key it is typed by.
 useUIStore.setState({ [key]: value } as Pick<UIStoreState, K>);
};

const configStore = () => globalThis.window?.__zustand_config_store__ ?? null;

type ConfigStoreState = NonNullable<ReturnType<NonNullable<ReturnType<typeof configStore>>['getState']>>;

const configField = <K extends keyof ConfigStoreState>(
 key: K,
): SettingsUiBinding<ConfigStoreState[K]> => ({
 read: () => configStore()?.getState()[key],
 write: (value) => {
  // SAFETY: a single-key patch built from the key it is typed by.
  configStore()?.setState({ [key]: value } as Pick<ConfigStoreState, K>);
 },
 field: key,
 // The config store's own setters write these through `updateDesktopSettings`.
 autoSave: false,
});

type SessionDisplayState = ReturnType<typeof useSessionDisplayStore.getState>;

const sessionDisplayField = <K extends keyof SessionDisplayState>(
 key: K,
): SettingsUiBinding<SessionDisplayState[K]> => ({
 read: () => useSessionDisplayStore.getState()[key],
 write: (value) => {
  // SAFETY: a single-key patch built from the key it is typed by.
  useSessionDisplayStore.setState({ [key]: value } as Pick<SessionDisplayState, K>);
 },
 field: key,
 autoSave: false,
});

const sessionCostField = <K extends keyof SessionCostSettings>(key: K): SettingsUiBinding<SessionCostSettings[K]> => ({
 read: () => readSessionCostSettings()[key],
 write: (value) => {
  // SAFETY: a single-key patch built from the key it is typed by.
  writeSessionCostSettings({ [key]: value } as Pick<SessionCostSettings, K>);
 },
 autoSave: false,
});

const parseSessionCostAmount: SettingsParser<number> = (value, raw) => {
 const amount = parsePositiveNumber(value, raw);
 if (amount === undefined) return undefined;
 const amountOr = (key: 'sessionCostWarnThreshold' | 'sessionCostCriticalThreshold'): number => (
  parsePositiveNumber(raw[key], raw) ?? DEFAULT_SESSION_COST_SETTINGS[key]
 );
 return isUsableSessionCostPair(amountOr('sessionCostWarnThreshold'), amountOr('sessionCostCriticalThreshold')) ? amount : undefined;
};


const parseTerminalShell: SettingsParser<TerminalShell> = parseGuarded(isTerminalShell);
const parseUiFont: SettingsParser<UiFontOption> = parseGuarded(isUiFontOption);
const parseMonoFont: SettingsParser<MonoFontOption> = parseGuarded(isMonoFontOption);
const parseInputHistoryScope: SettingsParser<InputHistoryScope> = fromSchema(z.string().refine(isInputHistoryScope));
const parseInputHistoryLimit: SettingsParser<number> = fromSchema(z.number().refine(isInputHistoryLimit));
const parseMobileKeyboardModeValue = mapParser(parseTrimmedString, (value) => normalizeMobileKeyboardMode(value, undefined));
const parseDraftStarters: SettingsParser<DraftStarterRef[]> = mapParser(fromSchema(z.array(z.unknown())), sanitizeStarterRefs);
const parseWorkStatusHiddenSections: SettingsParser<string[]> = mapParser(fromSchema(z.array(z.unknown())), (value) => sanitizeWorkStatusHiddenSections(value));
const parseLargeTextPasteBehavior: SettingsParser<LargeTextPasteBehavior> = parseOneOf(['ask', 'attach', 'inline', 'inline-double-paste']);
const parseDocumentAttachBehavior: SettingsParser<DocumentAttachBehavior> = parseOneOf(['ask', 'save', 'convert']);
const parseFileEditorKeymap: SettingsParser<FileEditorKeymap> = parseOneOf(['default', 'vim']);
const parseResponseStylePreset: SettingsParser<ResponseStylePreset> = parseGuarded(isResponseStylePreset);

/**
 * The Host-owned per-session permission policy and its monotonic revision.
 * An entry is a mode, or a boolean from before the modes existed; the
 * permission runtime converts those on its first read. `settings-helpers.js`
 * builds the same shape and drops entries that are neither, so an invalid
 * entry is dropped here rather than failing the whole policy.
 */
// A stored `'safety'` entry predates the mode's removal and reads as `'ask'`,
// the same migration the wire schema applies.
const permissionStoredEntrySchema = z.union([z.boolean(), z.enum(['ask', 'safety', 'auto']).transform((mode) => (mode === 'safety' ? 'ask' : mode))]);
type PermissionStoredEntry = z.infer<typeof permissionStoredEntrySchema>;
const permissionSessionsSchema = z.record(z.string(), z.unknown()).transform((entries) => {
 const sessions: Record<string, PermissionStoredEntry> = {};
 for (const [sessionId, entry] of Object.entries(entries)) {
  if (!sessionId) continue;
  const parsed = permissionStoredEntrySchema.safeParse(entry);
  if (parsed.success) sessions[sessionId] = parsed.data;
 }
 return sessions;
});
const permissionAutoAcceptSchema = z.object({
 sessions: permissionSessionsSchema.catch({}).default({}),
 revision: z.number().int().nonnegative().catch(0).default(0),
});
type PermissionAutoAcceptPolicy = z.infer<typeof permissionAutoAcceptSchema>;
const parsePermissionAutoAccept: SettingsParser<PermissionAutoAcceptPolicy> = fromSchema(permissionAutoAcceptSchema);

const withOfferedBuiltInStarters = (starters: DraftStarterRef[], snapshot: SettingsSiblingView): DraftStarterRef[] => {
 let next = starters;
 const insertAfter = (name: string, after: string) => {
  if (next.some((starter) => starter.type === 'command' && starter.name === name)) return;
  const anchor = next.findIndex((starter) => starter.type === 'command' && starter.name === after);
  const insertAt = anchor >= 0 ? anchor + 1 : next.length;
  next = [...next.slice(0, insertAt), { type: 'command', name }, ...next.slice(insertAt)];
 };
 if (snapshot.draftStartersCraftGoalAdded !== true) insertAfter('craft-goal', 'plan-feature');
 if (snapshot.draftStartersScheduleTaskAdded !== true) insertAfter('schedule-task', 'craft-goal');
 return next;
};

export const SETTINGS_REGISTRY = {
 chatWidth: field({ scope: 'profile', effect: ['ui'], perSurface: true, parse: parseChatWidth, validate: validateEnum(['default', 'wider', 'full']), ui: uiStore('chatWidth', (v) => useUIStore.getState().setChatWidth(v)) }),
 wideChatLayoutEnabled: field({ scope: 'profile', effect: ['store', 'ui'], perSurface: true, parse: parseBoolean, validate: validateBoolean() }),
 cornerRadius: field({ scope: 'profile', effect: [], reserved: 'Legacy appearance preference retained for rollback; no current renderer reads it.', perSurface: true, parse: parseFiniteNumber, validate: validateClampedInteger(0, 32), ui: uiStore('cornerRadius', (v) => useUIStore.getState().setCornerRadius(v)) }),
 fileEditorWrapLines: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('fileEditorWrapLines', (v) => useUIStore.getState().setFileEditorWrapLines(v)) }),
 terminalOpenOnProjectAction: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('terminalOpenOnProjectAction', (v) => useUIStore.getState().setTerminalOpenOnProjectAction(v)) }),
 agentBrowserSharesLogins: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentBrowserSharesLogins', (v) => useUIStore.getState().setAgentBrowserSharesLogins(v)) }),
 agentTerminalToolEnabled: field({ scope: 'profile', effect: ['ui', 'server'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentTerminalToolEnabled', (v) => useUIStore.getState().setAgentTerminalToolEnabled(v)) }),
 agentActionsToolEnabled: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentActionsToolEnabled', (v) => useUIStore.getState().setAgentActionsToolEnabled(v)) }),
 agentScriptWaitsEnabled: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentScriptWaitsEnabled', (v) => useUIStore.getState().setAgentScriptWaitsEnabled(v)) }),
 questionsInChat: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('questionsInChat', (v) => useUIStore.getState().setQuestionsInChat(v)) }),
 savePastedImagesAsFiles: field({ scope: 'profile', effect: ['ui', 'server'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('savePastedImagesAsFiles', (v) => useUIStore.getState().setSavePastedImagesAsFiles(v)) }),
 collapsedModelProviders: field({ scope: 'profile', effect: ['store'], parse: parseStringSet, validate: validateCustom('normalizedStringArray'), ui: uiStore('collapsedModelProviders', setUi('collapsedModelProviders'), { autoSave: false }) }),
 recentAgents: field({ scope: 'profile', effect: ['store'], parse: parseStringSet, validate: validateCustom('normalizedStringArray'), ui: uiStore('recentAgents', setUi('recentAgents'), { autoSave: false }) }),
 recentEfforts: field({ scope: 'profile', effect: ['store'], parse: parseStringRecordOfStringLists, validate: validateCustom('recentEfforts'), ui: uiStore('recentEfforts', setUi('recentEfforts'), { autoSave: false }) }),
 layoutAnimations: field({ scope: 'profile', effect: ['ui'], surfaces: ['web', 'desktop'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('layoutAnimations', (v) => useUIStore.getState().setLayoutAnimations(v)) }),
 openLinksInBrowserPanel: field({ scope: 'profile', effect: ['ui'], surfaces: ['desktop'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('openLinksInBrowserPanel', (v) => useUIStore.getState().setOpenLinksInBrowserPanel(v)) }),
 liveBrowserTabLimit: field({ scope: 'profile', effect: ['ui'], surfaces: ['desktop'], parse: parseIntegerInRange(LIVE_BROWSER_TABS_MIN, LIVE_BROWSER_TABS_MAX), validate: validateIntegerInRange(LIVE_BROWSER_TABS_MIN, LIVE_BROWSER_TABS_MAX), ui: uiStore('liveBrowserTabLimit', (v) => useUIStore.getState().setLiveBrowserTabLimit(v)) }),
 openTrackerLinksOnBoard: field({ scope: 'profile', effect: ['ui'], surfaces: ['web', 'desktop', 'mobile'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('openTrackerLinksOnBoard', (v) => useUIStore.getState().setOpenTrackerLinksOnBoard(v)) }),
 worktreeArchiveOnDoneEnabled: field({ scope: 'instance', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('worktreeArchiveOnDoneEnabled', (v) => useUIStore.getState().setWorktreeArchiveOnDoneEnabled(v)) }),
 agentKnowledgeToolEnabled: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentKnowledgeToolEnabled', (v) => useUIStore.getState().setAgentKnowledgeToolEnabled(v)) }),
 agentRenderToolEnabled: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentRenderToolEnabled', (v) => useUIStore.getState().setAgentRenderToolEnabled(v)) }),

 permissionDefaultMode: field({ scope: 'profile', effect: ['server', 'store', 'ui'], parse: fromSchema(z.enum(['ask', 'safety', 'auto']).transform((mode) => (mode === 'safety' ? 'ask' : mode))), validate: validateCustom('permissionDefaultMode'), ui: uiStore('permissionDefaultMode', (v) => useUIStore.getState().setPermissionDefaultMode(v)) }),
 // The Host-owned per-session policy, written by the permission runtime and
 // read back by it after a restart; it travels in the settings document, the
 // client mirrors it, and no UI control edits it directly.
 permissionAutoAccept: field<PermissionAutoAcceptPolicy>({ scope: 'profile', effect: ['server', 'store', 'ui'], parse: parsePermissionAutoAccept, validate: validateCustom('permissionAutoAccept') }),
 sessionGoalChecker: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseOneOf(['classifier', 'small-model']), validate: validateEnum(['classifier', 'small-model']), ui: uiStore('sessionGoalChecker', (v) => useUIStore.getState().setSessionGoalChecker(v)) }),
 sessionGoalMaxAutoTurns: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseIntegerInRange(1, SESSION_GOAL_MAX_AUTO_TURNS_LIMIT), validate: validateIntegerInRange(1, SESSION_GOAL_MAX_AUTO_TURNS_LIMIT), ui: uiStore('sessionGoalMaxAutoTurns', (v) => useUIStore.getState().setSessionGoalMaxAutoTurns(v)) }),
 planModeAllowAgents: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('planModeAllowAgents', (v) => useUIStore.getState().setPlanModeAllowAgents(v)) }),
 agentWorkflowToolEnabled: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentWorkflowToolEnabled', (v) => useUIStore.getState().setAgentWorkflowToolEnabled(v)) }),
 mobileReturnKeySends: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('mobileReturnKeySends', (v) => useUIStore.getState().setMobileReturnKeySends(v)) }),

 // ── Theme (profile, per surface; ThemeSystemContext owns the live copy) ──
 themeId: field({ scope: 'profile', effect: ['server', 'ui'], perSurface: true, parse: parseNonEmptyString, validate: validateNonEmptyString() }),
 useSystemTheme: field({ scope: 'profile', effect: ['server', 'shell', 'ui'], perSurface: true, parse: parseBoolean, validate: validateBoolean() }),
 themeVariant: field({ scope: 'profile', effect: ['server', 'shell', 'ui'], derived: true, parse: parseOneOf(['light', 'dark']), validate: validateEnum(['light', 'dark']) }),
 lightThemeId: field({ scope: 'profile', effect: ['server', 'ui'], perSurface: true, parse: parseNonEmptyString, validate: validateNonEmptyString() }),
 darkThemeId: field({ scope: 'profile', effect: ['server', 'ui'], perSurface: true, parse: parseNonEmptyString, validate: validateNonEmptyString() }),
 sttPrompt: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseTextUpTo(STT_PROMPT_MAX_LENGTH), validate: validateStringCapped(STT_PROMPT_MAX_LENGTH), ui: { read: readTranscriptionPrompt, write: setTranscriptionPrompt, autoSave: false } }),

 // ── Interface language (profile; the i18n store owns the live copy and keeps
 // browser storage as the first-paint copy; the language picker writes it) ──
 locale: field({
  scope: 'profile',
  effect: ['server', 'shell', 'ui'],
  parse: parseOneOf(LOCALES),
  validate: validateEnum(LOCALES),
  ui: {
   read: () => useI18nStore.getState().locale,
   write: (value) => useI18nStore.getState().setLocale(value),
   autoSave: false,
  },
 }),

 // ── Workspace pointers and instance facts ──
 lastDirectory: field({ scope: 'instance', effect: ['server', 'store', 'ui'], adopt: 'bootstrap-only', parse: parseNonEmptyString, validate: validateCustom('lastDirectory') }),
 homeDirectory: field({ scope: 'instance', effect: ['server', 'shell', 'store', 'ui'], parse: parseNonEmptyString, validate: validateCustom('homeDirectory') }),
 projects: field<ProjectEntry[]>({ scope: 'instance', effect: ['server', 'shell', 'store', 'ui'], parse: parseProjects, validate: validateCustom('projects') }),
 activeProjectId: field({ scope: 'instance', effect: ['server', 'store', 'ui'], adopt: 'bootstrap-only', parse: parseNonEmptyString, validate: validateNonEmptyString() }),
 pinnedDirectories: field({ scope: 'instance', effect: [], reserved: 'Legacy directory pins retained on the instance; current sidebar pins have a separate owner.', parse: parseStringSet, validate: validateCustom('pinnedDirectories') }),
 desktopLanAccessEnabled: field({ scope: 'instance', effect: ['shell', 'ui'], surfaces: ['desktop'], parse: parseBoolean, validate: validateBoolean() }),
 desktopKeepAwakeEnabled: field({ scope: 'instance', effect: ['shell'], surfaces: ['desktop'], parse: parseBoolean, validate: validateBoolean() }),
 desktopMinimizeToTrayEnabled: field({ scope: 'instance', effect: ['shell'], surfaces: ['desktop'], parse: parseBoolean, validate: validateBoolean() }),
 desktopMacMenuBarEnabled: field({ scope: 'instance', effect: ['shell', 'ui'], surfaces: ['desktop'], parse: parseBoolean, validate: validateBoolean() }),
 desktopLinuxNativeFrame: field({ scope: 'instance', effect: ['shell', 'ui'], surfaces: ['desktop'], parse: parseBoolean, validate: validateBoolean() }),
 // Write-only: the desktop network page learns whether one is set from
 // `hasDesktopUiPassword` and sends a value only when the user types a new
 // one (or removes it with an empty string).
 desktopUiPassword: field({ scope: 'instance', effect: ['shell', 'ui'], secret: true, surfaces: ['desktop'], parse: parseTrimmedString, validate: validateTrimmedString() }),
 hasDesktopUiPassword: field({ scope: 'instance', effect: ['ui'], computed: true, surfaces: ['desktop'], parse: parseBoolean }),
 desktopLanAccessActive: field({ scope: 'instance', effect: ['ui'], computed: true, surfaces: ['desktop'], parse: parseBoolean }),
 desktopLanAccessBlockedReason: field({ scope: 'instance', effect: ['ui'], computed: true, surfaces: ['desktop'], parse: parseTrimmedString }),
 githubClientId: field({ scope: 'instance', effect: ['server'], parse: parseNonEmptyTrimmedString, validate: validateNonEmptyTrimmedString() }),
 githubScopes: field({ scope: 'instance', effect: ['server'], parse: parseNonEmptyTrimmedString, validate: validateNonEmptyTrimmedString() }),
 gitlabClientId: field({ scope: 'instance', effect: ['server'], parse: parseNonEmptyTrimmedString, validate: validateNonEmptyTrimmedString() }),
 skillCatalogs: field<SkillCatalogConfig[]>({ scope: 'instance', effect: ['server', 'ui'], parse: parseSkillCatalogs, validate: validateCustom('skillCatalogs') }),
 defaultGitIdentityId: field({ scope: 'instance', effect: ['store', 'ui'], parse: parseTrimmedString, validate: validateCustom('clearableString') }),
 // The server keeps the message search index only while this is on.
 messageSearchEnabled: field({
  scope: 'instance',
  effect: ['server', 'ui'],
  surfaces: ['web', 'desktop', 'mobile'],
  parse: parseBoolean,
  validate: validateBoolean(),
  ui: uiStore('messageSearchEnabled', (v) => useUIStore.getState().setMessageSearchEnabled(v)),
 }),
 // Agent reasoning in the same index; the server re-reads agent records when it turns on.
 messageSearchReasoningEnabled: field({
  scope: 'instance',
  effect: ['server', 'ui'],
  surfaces: ['web', 'desktop', 'mobile'],
  parse: parseBoolean,
  validate: validateBoolean(),
  ui: uiStore('messageSearchReasoningEnabled', (v) => useUIStore.getState().setMessageSearchReasoningEnabled(v)),
 }),
 agentControlToolEnabled: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentControlToolEnabled', (v) => useUIStore.getState().setAgentControlToolEnabled(v)) }),
 agentScheduleToolEnabled: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentScheduleToolEnabled', (v) => useUIStore.getState().setAgentScheduleToolEnabled(v)) }),
 agentUsageToolEnabled: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentUsageToolEnabled', (v) => useUIStore.getState().setAgentUsageToolEnabled(v)) }),
 agentSecretToolEnabled: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentSecretToolEnabled', (v) => useUIStore.getState().setAgentSecretToolEnabled(v)) }),
 agentWebToolEnabled: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentWebToolEnabled', (v) => useUIStore.getState().setAgentWebToolEnabled(v)) }),
 // `builtin` or an installed extension id; the server falls back to `builtin` when that extension cannot serve.
 browserProvider: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseNonEmptyString, validate: validateNonEmptyTrimmedString(), ui: uiStore('browserProvider', (v) => useUIStore.getState().setBrowserProvider(v)) }),
 agentNotifyToolEnabled: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('agentNotifyToolEnabled', (v) => useUIStore.getState().setAgentNotifyToolEnabled(v)) }),
 // Server-owned: whether this build has agent workflows (`OHPICHAMBER_WORKFLOWS_ENABLE`).
 agentWorkflowFeatureAvailable: field({
  scope: 'instance',
  effect: ['ui'],
  computed: true,
  parse: parseBoolean,
  ui: uiStore('agentWorkflowFeatureAvailable', (v) => useUIStore.getState().setAgentWorkflowFeatureAvailable(v), { autoSave: false }),
 }),
 // Server-owned: whether this build mounts the overview page
 // (`OHPICHAMBER_OVERVIEW_ENABLED`). Without this field the server's answer never
 // reaches the store, so the page and its command stay unreachable.
 overviewFeatureAvailable: field({
  scope: 'instance',
  effect: ['store', 'ui'],
  computed: true,
  parse: parseBoolean,
  ui: uiStore('overviewFeatureAvailable', (v) => useUIStore.getState().setOverviewFeatureAvailable(v), { autoSave: false }),
 }),
 autoDeleteEnabled: field({ scope: 'instance', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('autoDeleteEnabled', (v) => useUIStore.getState().setAutoDeleteEnabled(v)) }),
 autoDeleteAfterDays: field({ scope: 'instance', effect: ['ui'], parse: parseIntegerInRange(1, 365), validate: validateClampedInteger(1, 365), ui: uiStore('autoDeleteAfterDays', (v) => useUIStore.getState().setAutoDeleteAfterDays(v)) }),
 // Apply scope before action so leaving archived-only mode can restore an incoming archive choice.
 sessionRetentionOnlyArchived: field({ scope: 'instance', effect: ['store', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('sessionRetentionOnlyArchived', (v) => useUIStore.getState().setSessionRetentionOnlyArchived(v)) }),
 sessionRetentionIncludeInWork: field({ scope: 'instance', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('sessionRetentionIncludeInWork', (v) => useUIStore.getState().setSessionRetentionIncludeInWork(v)) }),
 sessionRetentionAction: field({ scope: 'instance', effect: ['store', 'ui'], parse: parseOneOf(['archive', 'delete']), validate: validateEnum(['archive', 'delete']), ui: uiStore('sessionRetentionAction', (v) => useUIStore.getState().setSessionRetentionAction(v)) }),
 mergedWorktreeCleanupEnabled: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('mergedWorktreeCleanupEnabled', (v) => useUIStore.getState().setMergedWorktreeCleanupEnabled(v)) }),
 terminalShell: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseTerminalShell, validate: validateCustom('terminalShell'), ui: uiStore('terminalShell', (v) => useUIStore.getState().setTerminalShell(v)) }),
 terminalLoginShells: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseTerminalShells(isTerminalShell), validate: validateCustom('terminalLoginShells'), ui: uiStore('terminalLoginShells', (v) => useUIStore.getState().setTerminalLoginShells(v)) }),
 openInAppId: field({ scope: 'instance', effect: ['store'], parse: parseNonEmptyTrimmedString, validate: validateNonEmptyTrimmedString() }),
 dictationEnabled: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: configField('dictationEnabled') }),
 dictationAutoSend: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: configField('dictationAutoSend') }),
 sttProvider: field({ scope: 'instance', effect: ['store', 'ui'], parse: parseSttProvider, validate: validateCustom('sttProvider'), ui: configField('sttProvider') }),
 sttServerUrl: field({ scope: 'instance', effect: ['store', 'ui'], parse: parseTrimmedStringUpTo(2048), validate: validateTrimmedStringMax(2048), ui: configField('sttServerUrl') }),
 sttEndpointPath: field({ scope: 'instance', effect: ['store', 'ui'], parse: fromSchema(z.string().trim().max(1024)), validate: validateTrimmedStringMax(1024), ui: configField('sttEndpointPath') }),
 sttModel: field({ scope: 'instance', effect: ['store', 'ui'], parse: parseTrimmedStringUpTo(256), validate: validateTrimmedStringMax(256), ui: configField('sttModel') }),
 sttLocalModel: field({ scope: 'instance', effect: ['store', 'ui'], parse: parseTrimmedStringUpTo(256), validate: validateTrimmedStringMax(256), ui: configField('sttLocalModel') }),
 sttLanguage: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseTrimmedStringUpTo(64), validate: validateTrimmedStringMax(64), ui: configField('sttLanguage') }),
 sttCorrectTranscript: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: configField('sttCorrectTranscript') }),

 // ── Tunnels (instance) ──
 tunnelProvider: field({ scope: 'instance', effect: ['server', 'ui'], parse: mapParser(parseNonEmptyTrimmedString, (value) => value.toLowerCase()), validate: validateCustom('tunnelProvider') }),
 tunnelMode: field({ scope: 'instance', effect: ['server', 'ui'], parse: fromSchema(z.string().transform((value) => value.trim().toLowerCase()).pipe(z.enum(['quick', 'managed-remote', 'managed-local', 'serve', 'funnel']))), validate: validateCustom('tunnelMode') }),
 tunnelHttpsPort: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseIntegerInRange(1, 65535), validate: validateIntegerInRange(1, 65535) }),
 tunnelBootstrapTtlMs: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseNullableFiniteNumber, validate: validateCustom('tunnelBootstrapTtl') }),
 tunnelSessionTtlMs: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseFiniteNumber, validate: validateCustom('tunnelSessionTtl') }),
 managedLocalTunnelConfigPath: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseNullableTrimmedPath, validate: validateCustom('managedLocalTunnelConfigPath') }),
 managedRemoteTunnelHostname: field({ scope: 'instance', effect: ['server', 'ui'], parse: parseTrimmedString, validate: validateCustom('managedRemoteTunnelHostname') }),
 managedRemoteTunnelToken: field({ scope: 'instance', effect: ['server', 'ui'], secret: true, parse: parseNullableTrimmedString, validate: validateCustom('managedRemoteTunnelToken') }),
 hasManagedRemoteTunnelToken: field({ scope: 'instance', effect: ['server', 'ui'], computed: true, parse: parseBoolean }),
 managedRemoteTunnelPresets: field<ManagedRemoteTunnelPreset[]>({ scope: 'instance', effect: ['server', 'ui'], parse: parseManagedRemoteTunnelPresets, validate: validateCustom('managedRemoteTunnelPresets') }),
 // Write-only: the tunnel page learns which presets have a token from the
 // tunnel status endpoint (`managedRemoteTunnelTokenPresetIds`), never from here.
 managedRemoteTunnelPresetTokens: field({ scope: 'instance', effect: ['ui'], secret: true, parse: parseManagedRemoteTunnelPresetTokens, validate: validateCustom('managedRemoteTunnelPresetTokens') }),

 // ── Sidebar display (profile; useSessionDisplayStore) ──
 sidebarProjectDisplayMode: field({ scope: 'profile', effect: ['ui'], parse: parseOneOf(['all', 'single']), validate: validateEnum(['all', 'single']), ui: sessionDisplayField('projectDisplayMode') }),
 sidebarListSessionGrouping: field({ scope: 'profile', effect: ['store'], perSurface: true, parse: parseOneOf(['project', 'time']), validate: validateEnum(['project', 'time']), ui: sessionDisplayField('listSessionGrouping') }),
 sidebarGrouping: field({ scope: 'profile', effect: ['store', 'ui'], perSurface: true, parse: parseOneOf(['project', 'time']), validate: validateEnum(['project', 'time']), ui: sessionDisplayField('sidebarGrouping') }),
 sidebarKeepWorkInPlace: field({ scope: 'profile', effect: ['ui'], perSurface: true, parse: parseBoolean, validate: validateBoolean(), ui: sessionDisplayField('keepWorkInPlace') }),
 sidebarKeepPinnedInPlace: field({ scope: 'profile', effect: ['ui'], perSurface: true, parse: parseBoolean, validate: validateBoolean(), ui: sessionDisplayField('keepPinnedInPlace') }),
 sessionWorkIncludesPinned: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: sessionDisplayField('pinnedInWork') }),
 sidebarSessionBatchSize: field<number | null>({ scope: 'profile', effect: ['ui'], perSurface: true, parse: (value, raw) => value === null ? null : parseIntegerInRange(SIDEBAR_SESSION_BATCH_MIN, SIDEBAR_SESSION_BATCH_MAX)(value, raw), validate: validateClampedInteger(SIDEBAR_SESSION_BATCH_MIN, SIDEBAR_SESSION_BATCH_MAX), ui: sessionDisplayField('sessionBatchSize') }),
 sidebarProjectSortOrder: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseOneOf(['manual', 'a-z', 'z-a', 'date-added', 'recent']), validate: validateEnum(['manual', 'a-z', 'z-a', 'date-added', 'recent']), ui: sessionDisplayField('projectSortOrder') }),
 sidebarShowChatsSection: field({ scope: 'profile', effect: ['store', 'ui'], perSurface: true, parse: parseBoolean, validate: validateBoolean(), ui: sessionDisplayField('showChatsSection') }),
 sidebarShowWorkSection: field({ scope: 'profile', effect: ['ui'], perSurface: true, parse: parseBoolean, validate: validateBoolean(), ui: sessionDisplayField('showWorkSection') }),
 sidebarShowPinnedSection: field({ scope: 'profile', effect: ['ui'], perSurface: true, parse: parseBoolean, validate: validateBoolean(), ui: sessionDisplayField('showPinnedSection') }),
 sidebarDetailedZoneRows: field({ scope: 'profile', effect: ['ui'], perSurface: true, parse: parseBoolean, validate: validateBoolean(), ui: sessionDisplayField('detailedZoneRows') }),
 sidebarShowSubagentSessions: field({ scope: 'profile', effect: ['store', 'ui'], perSurface: true, parse: parseBoolean, validate: validateBoolean(), ui: sessionDisplayField('showSubagentSessions') }),
 // The sections and pin lists are one arrangement for every surface; which of
 // the user's sections a surface shows is its own. They are written through the
 // store's setters, which record the instance they came from.
 sidebarSections: field({ scope: 'profile', effect: ['store', 'ui'], parse: fromSchema(sidebarSectionsSchema), validate: validateCustom('sidebarSections'), ui: { read: () => useSessionDisplayStore.getState().sections, write: (value) => useSessionDisplayStore.getState().setSections(value), autoSave: false } }),
 sidebarPinLists: field({ scope: 'profile', effect: ['ui'], parse: fromSchema(sidebarPinListsSchema), validate: validateCustom('sidebarPinLists'), ui: { read: () => useSessionDisplayStore.getState().pinLists, write: (value) => useSessionDisplayStore.getState().setPinLists(value), autoSave: false } }),
 sidebarHiddenSections: field({ scope: 'profile', effect: ['ui'], perSurface: true, parse: fromSchema(hiddenSidebarSectionsSchema), validate: validateCustom('sidebarHiddenSections'), ui: { read: () => useSessionDisplayStore.getState().hiddenSections, write: (value) => useSessionDisplayStore.getState().setHiddenSections(value), autoSave: false } }),
 sidebarPageOrder: field({ scope: 'profile', effect: ['store', 'ui'], parse: fromSchema(sidebarPageIdsSchema), validate: validateCustom('sidebarPageOrder'), ui: { field: 'pageOrder', read: () => useSessionDisplayStore.getState().pageOrder, write: (value) => useSessionDisplayStore.getState().setPageOrder(value), autoSave: false } }),
 sidebarHiddenPages: field({ scope: 'profile', effect: ['store', 'ui'], parse: fromSchema(sidebarPageIdsSchema), validate: validateCustom('sidebarHiddenPages'), ui: { field: 'hiddenPages', read: () => useSessionDisplayStore.getState().hiddenPages, write: (value) => useSessionDisplayStore.getState().setHiddenPages(value), autoSave: false } }),

 // ── Work status ──
 workStatusSectionOrder: field({
  scope: 'profile',
  effect: ['store', 'ui'],
  parse: mapParser(parseStringList, sanitizeWorkStatusSectionOrder),
  validate: validateStringSet(),
  ui: uiStore('workStatusSectionOrder', (value) => useUIStore.getState().setWorkStatusSectionOrder(value)),
 }),
 workStatusPanelEnabled: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('workStatusPanelEnabled', (v) => useUIStore.getState().setWorkStatusPanelEnabled(v)) }),
 workStatusHiddenSections: field({
  scope: 'profile',
  effect: ['store', 'ui'],
  parse: parseWorkStatusHiddenSections,
  validate: validateStringSet(),
  ui: {
   read: () => useUIStore.getState().workStatusHiddenSections,
   // The explicit marker distinguishes chosen lists from the old telemetry
   // default; both land in one store update so subscribers never see the
   // list without its marker.
   write: (value, snapshot) => {
    const explicit = snapshot.workStatusHiddenSectionsExplicit === true;
    useUIStore.setState({
     workStatusHiddenSections: sanitizeWorkStatusHiddenSections(value, explicit),
     workStatusHiddenSectionsExplicit: explicit,
    });
   },
   autoSave: true,
  },
 }),
 workStatusHiddenSectionsExplicit: field({
  scope: 'profile',
  effect: ['store'],
  parse: parseBoolean,
  validate: validateBoolean(),
  // Applied together with the list above.
  ui: uiStore('workStatusHiddenSectionsExplicit', () => undefined),
 }),

 // ── Chat and rendering (profile) ──
 showReasoningTraces: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('showReasoningTraces', (v) => useUIStore.getState().setShowReasoningTraces(v)) }),
 streamingAutoFollowEnabled: field({ scope: 'profile', effect: ['ui'], perSurface: true, parse: parseBoolean, validate: validateBoolean(), ui: uiStore('streamingAutoFollowEnabled', (v) => useUIStore.getState().setStreamingAutoFollowEnabled(v)) }),
 collapsibleThinkingBlocks: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('collapsibleThinkingBlocks', (v) => useUIStore.getState().setCollapsibleThinkingBlocks(v)) }),
 expandReasoningWhileStreaming: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('expandReasoningWhileStreaming', (v) => useUIStore.getState().setExpandReasoningWhileStreaming(v)) }),
 showTextJustificationActivity: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean() }),
 chatRenderMode: field({ scope: 'profile', effect: ['ui'], parse: parseOneOf(['sorted', 'live']), validate: validateTrimmedEnum(['sorted', 'live']), ui: uiStore('chatRenderMode', (v) => useUIStore.getState().setChatRenderMode(v)) }),
 activityRenderMode: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseActivityRenderMode, validate: validateCustom('activityRenderMode'), ui: uiStore('activityRenderMode', (v) => useUIStore.getState().setActivityRenderMode(v)) }),
 mermaidRenderingMode: field({ scope: 'profile', effect: ['ui'], parse: parseOneOf(['svg', 'ascii']), validate: validateTrimmedEnum(['svg', 'ascii']), ui: uiStore('mermaidRenderingMode', (v) => useUIStore.getState().setMermaidRenderingMode(v)) }),
 userMessageRenderingMode: field({ scope: 'profile', effect: ['ui'], parse: parseOneOf(['markdown', 'plain']), validate: validateTrimmedEnum(['markdown', 'plain']), ui: uiStore('userMessageRenderingMode', (v) => useUIStore.getState().setUserMessageRenderingMode(v)) }),
 collapsibleUserMessages: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('collapsibleUserMessages', (v) => useUIStore.getState().setCollapsibleUserMessages(v)) }),
 stickyUserHeader: field({ scope: 'profile', effect: ['ui'], perSurface: true, parse: parseBoolean, validate: validateBoolean(), ui: uiStore('stickyUserHeader', (v) => useUIStore.getState().setStickyUserHeader(v)) }),
 promptNavigatorEnabled: field({ scope: 'profile', effect: ['ui'], perSurface: true, parse: parseBoolean, validate: validateBoolean(), ui: uiStore('promptNavigatorEnabled', (v) => useUIStore.getState().setPromptNavigatorEnabled(v)) }),
 showSplitAssistantMessageActions: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('showSplitAssistantMessageActions', (v) => useUIStore.getState().setShowSplitAssistantMessageActions(v)) }),
 showToolFileIcons: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('showToolFileIcons', (v) => useUIStore.getState().setShowToolFileIcons(v)) }),
 codeBlockLineWrap: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('codeBlockLineWrap', (v) => useUIStore.getState().setCodeBlockLineWrap(v)) }),
 tableCellWrap: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('tableCellWrap', (v) => useUIStore.getState().setTableCellWrap(v)) }),
 copyMessagesAsPlainText: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('copyMessagesAsPlainText', (v) => useUIStore.getState().setCopyMessagesAsPlainText(v)) }),
 showTurnChangedFiles: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('showTurnChangedFiles', (v) => useUIStore.getState().setShowTurnChangedFiles(v)) }),
 toolJsonViewMode: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseOneOf(['summary', 'formatted', 'raw']), validate: validateTrimmedEnum(['summary', 'formatted', 'raw']), ui: uiStore('toolJsonViewMode', (v) => useUIStore.getState().setToolJsonViewMode(v)) }),
 timeFormatPreference: field({ scope: 'profile', effect: ['ui'], parse: parseOneOf(['auto', '12h', '24h']), validate: validateTrimmedEnum(['auto', '12h', '24h']), ui: uiStore('timeFormatPreference', (v) => useUIStore.getState().setTimeFormatPreference(v)) }),
 weekStartPreference: field({ scope: 'profile', effect: ['ui'], parse: parseOneOf(['auto', 'sunday', 'monday']), validate: validateTrimmedEnum(['auto', 'sunday', 'monday']), ui: uiStore('weekStartPreference', (v) => useUIStore.getState().setWeekStartPreference(v)) }),
 diffLayoutPreference: field({ scope: 'profile', effect: ['ui'], parse: parseOneOf(['dynamic', 'inline', 'side-by-side']), validate: validateTrimmedEnum(['dynamic', 'inline', 'side-by-side']), ui: uiStore('diffLayoutPreference', (v) => useUIStore.getState().setDiffLayoutPreference(v)) }),
 diffWrapLines: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('diffWrapLines', (v) => useUIStore.getState().setDiffWrapLines(v)) }),
 diffHideWhitespace: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('diffHideWhitespace', (v) => useUIStore.getState().setDiffHideWhitespace(v)) }),
 ...REFERENCE_PREVIEW_DISPLAY_FIELDS,
 gitChangesViewMode: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseOneOf(['flat', 'tree']), validate: validateTrimmedEnum(['flat', 'tree']), ui: uiStore('gitChangesViewMode', (v) => useUIStore.getState().setGitChangesViewMode(v)) }),
 gitmojiEnabled: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseBoolean, validate: validateBoolean() }),
 // Commit-message controls. A missing value is not `false`:
 // `lib/gitCommitSettings.ts` owns the defaults (generation on, the rest off),
 // so an install that never touched these keeps generating as it always did.
 generateCommitMessages: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean() }),
 commitMessageReasoning: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean() }),
 commitMessageNotes: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean() }),
 commitMessageChangeId: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean() }),
 defaultFileViewerPreview: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: configField('settingsDefaultFileViewerPreview') }),
 directoryShowHidden: field({
  scope: 'profile',
  effect: ['ui'],
  parse: parseBoolean,
  validate: validateBoolean(),
  ui: { read: getDirectoryShowHidden, write: (v) => setDirectoryShowHidden(v, { persist: false }), autoSave: false },
 }),
 filesViewShowGitignored: field({
  scope: 'profile',
  effect: ['ui'],
  parse: parseBoolean,
  validate: validateBoolean(),
  ui: { read: getFilesViewShowGitignored, write: (v) => setFilesViewShowGitignored(v, { persist: false }), autoSave: false },
 }),
 fileEditorKeymap: field({ scope: 'profile', effect: ['ui'], parse: parseFileEditorKeymap, validate: validateTrimmedEnum(['default', 'vim']), ui: uiStore('fileEditorKeymap', (v) => useUIStore.getState().setFileEditorKeymap(v)) }),
 fileEditorVimMappings: field({ scope: 'profile', effect: ['ui'], parse: parseTextUpTo(10_000), validate: validateStringMax(10_000), ui: uiStore('fileEditorVimMappings', (v) => useUIStore.getState().setFileEditorVimMappings(v)) }),
 autoSaveEnabled: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('autoSaveEnabled', (v) => useUIStore.getState().setAutoSaveEnabled(v)) }),
 confirmFileTreeMove: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('confirmFileTreeMove', (v) => useUIStore.getState().setConfirmFileTreeMove(v)) }),
 autoCreateWorktree: field({ scope: 'profile', effect: ['store'], parse: parseBoolean, validate: validateBoolean() }),
 terminalCloseOnExit: field({ scope: 'profile', effect: ['ui'], surfaces: ['web', 'desktop', 'mobile'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('terminalCloseOnExit', (v) => useUIStore.getState().setTerminalCloseOnExit(v)) }),
 sessionTabsEnabled: field({ scope: 'profile', effect: ['ui'], surfaces: ['web', 'desktop'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('sessionTabsEnabled', (v) => useUIStore.getState().setSessionTabsEnabled(v)) }),
 sessionTabsPerWorkspace: field({ scope: 'profile', effect: ['ui'], surfaces: ['web', 'desktop'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('sessionTabsPerWorkspace', (v) => useUIStore.getState().setSessionTabsPerWorkspace(v)) }),
 allowPromptingSubagentSessions: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('allowPromptingSubagentSessions', (v) => useUIStore.getState().setAllowPromptingSubagentSessions(v)) }),

 // ── Composer (profile) ──
 inputSpellcheckEnabled: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('inputSpellcheckEnabled', (v) => useUIStore.getState().setInputSpellcheckEnabled(v)) }),
 enterToSend: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('enterToSend', (v) => useUIStore.getState().setEnterToSend(v)) }),
 enterToSendConfigured: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('enterToSendConfigured', (v) => useUIStore.getState().setEnterToSendConfigured(v)) }),
 persistChatDraft: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('persistChatDraft', (v) => useUIStore.getState().setPersistChatDraft(v)) }),
 largeTextPasteBehavior: field({ scope: 'profile', effect: ['ui'], parse: parseLargeTextPasteBehavior, validate: validateTrimmedEnum(['ask', 'attach', 'inline', 'inline-double-paste']), ui: uiStore('largeTextPasteBehavior', (v) => useUIStore.getState().setLargeTextPasteBehavior(v)) }),
 selectionApprovalText: field({ scope: 'profile', effect: ['ui'], parse: parseTextUpTo(1000), validate: validateStringMax(1000), ui: uiStore('selectionApprovalText', (v) => useUIStore.getState().setSelectionApprovalText(v)) }),
 followUpBehavior: field({
  scope: 'profile',
  effect: ['server', 'store', 'ui'],
  parse: parseFollowUpBehavior,
  validate: validateCustom('followUpBehavior'),
  ui: {
   read: () => useMessageQueueStore.getState().followUpBehavior,
   write: (v) => useMessageQueueStore.getState().setFollowUpBehavior(v),
   autoSave: false,
  },
 }),
 /** Legacy boolean that `followUpBehavior` absorbs at parse time. */
 queueModeEnabled: field({ scope: 'profile', effect: ['server', 'store', 'ui'], parse: parseBoolean, validate: validateCustom('queueModeEnabled') }),
 inputHistoryScope: field({
  scope: 'profile',
  effect: ['store', 'ui'],
  parse: parseInputHistoryScope,
  validate: validateEnum(['global', 'session']),
  ui: { read: () => useInputHistoryStore.getState().scope, write: (v) => useInputHistoryStore.getState().applyScope(v), autoSave: false },
 }),
 inputHistoryLimit: field({
  scope: 'profile',
  effect: ['store', 'ui'],
  parse: parseInputHistoryLimit,
  validate: validateIntegerInRange(MIN_INPUT_HISTORY_LIMIT, MAX_INPUT_HISTORY_LIMIT),
  ui: { field: 'entryLimit', read: () => useInputHistoryStore.getState().entryLimit, write: (v) => useInputHistoryStore.getState().applyEntryLimit(v), autoSave: false },
 }),
 draftStarters: field<DraftStarterRef[]>({
  scope: 'profile',
  effect: ['server', 'store', 'ui'],
  parse: parseDraftStarters,
  validate: validateCustom('draftStarters'),
  ui: {
   read: () => useUIStore.getState().globalDraftStarters ?? undefined,
   write: (value, snapshot) => useUIStore.getState().setGlobalDraftStarters(withOfferedBuiltInStarters(value, snapshot)),
   // useDraftStarters writes the list together with its markers.
   autoSave: false,
  },
 }),
 draftStartersVisible: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('draftStartersVisible', (v) => useUIStore.getState().setDraftStartersVisible(v)) }),
 draftStartersCraftGoalAdded: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean() }),
 draftStartersScheduleTaskAdded: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean() }),
 chatsDefaultModel: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseNonEmptyString, validate: validateCustom('clearableString'), ui: configField('chatsDefaultModel') }),
 chatsDefaultVariant: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseNonEmptyString, validate: validateCustom('clearableString'), ui: configField('chatsDefaultVariant') }),
 documentAttachBehavior: field({ scope: 'profile', effect: ['ui'], parse: parseDocumentAttachBehavior, validate: validateTrimmedEnum(['ask', 'save', 'convert']), ui: uiStore('documentAttachBehavior', (v) => useUIStore.getState().setDocumentAttachBehavior(v)) }),

 // ── Typography (profile; sizes per surface) ──
 fontSize: field({ scope: 'profile', effect: ['store', 'ui'], perSurface: true, parse: parseFiniteNumber, validate: validateClampedInteger(50, 200), ui: uiStore('fontSize', (v) => useUIStore.getState().setFontSize(v)) }),
 chatFontSize: field({ scope: 'profile', effect: ['ui'], perSurface: true, parse: parseFiniteNumber, validate: validateClampedInteger(50, 200), ui: uiStore('chatFontSize', (v) => useUIStore.getState().setChatFontSize(v)) }),
 terminalFontSize: field({ scope: 'profile', effect: ['store', 'ui'], perSurface: true, parse: parseFiniteNumber, validate: validateClampedInteger(9, 52), ui: uiStore('terminalFontSize', (v) => useUIStore.getState().setTerminalFontSize(v)) }),
 editorFontSize: field({ scope: 'profile', effect: ['store', 'ui'], perSurface: true, parse: parseFiniteNumber, validate: validateClampedInteger(9, 32), ui: uiStore('editorFontSize', (v) => useUIStore.getState().setEditorFontSize(v)) }),
 uiFont: field({ scope: 'profile', effect: ['ui'], parse: parseUiFont, validate: validateNonEmptyString(), ui: uiStore('uiFont', (v) => useUIStore.getState().setUiFont(v)) }),
 monoFont: field({ scope: 'profile', effect: ['ui'], parse: parseMonoFont, validate: validateNonEmptyString(), ui: uiStore('monoFont', (v) => useUIStore.getState().setMonoFont(v)) }),
 customUiFont: field({ scope: 'profile', effect: ['ui'], parse: parseTextUpTo(100), validate: validateStringMax(100), ui: uiStore('customUiFont', (v) => useUIStore.getState().setCustomUiFont(v)) }),
 customMonoFont: field({ scope: 'profile', effect: ['ui'], parse: parseTextUpTo(100), validate: validateStringMax(100), ui: uiStore('customMonoFont', (v) => useUIStore.getState().setCustomMonoFont(v)) }),
 uiFontWeight: field({ scope: 'profile', effect: ['ui'], parse: parseOneOf(UI_FONT_WEIGHT_OPTIONS), validate: validateEnum(UI_FONT_WEIGHT_OPTIONS), ui: uiStore('uiFontWeight', (v) => useUIStore.getState().setUiFontWeight(v)) }),
 padding: field({ scope: 'profile', effect: ['server', 'store', 'ui'], perSurface: true, parse: parseFiniteNumber, validate: validateClampedInteger(50, 200), ui: uiStore('padding', (v) => useUIStore.getState().setPadding(v)) }),
 shortcutOverrides: field({
  scope: 'profile',
  effect: ['store', 'ui'],
  parse: parseShortcutOverrides,
  validate: validateCustom('shortcutOverrides'),
  ui: uiStore('shortcutOverrides', setUi('shortcutOverrides')),
 }),

 // ── Models and agents (profile) ──
 // New-session model and thinking level belong to OMP (`modelRoles.default`,
 // `defaultThinkingLevel`); the app no longer keeps a second default.
 zenModel: field({ scope: 'profile', effect: ['server', 'store', 'ui'], parse: parseNonEmptyTrimmedString, validate: validateCustom('clearableString') }),
 // The model-prefs auto-save owns these six with its own debounce.
 favoriteModels: field<ModelRef[]>({ scope: 'profile', effect: ['server', 'store', 'ui'], parse: parseModelRefs(64), validate: validateCustom('favoriteModels'), ui: uiStore('favoriteModels', setUi('favoriteModels'), { autoSave: false }) }),
 hiddenModels: field<ModelRef[]>({ scope: 'profile', effect: ['server', 'store', 'ui'], parse: parseModelRefs(1024), validate: validateCustom('hiddenModels'), ui: uiStore('hiddenModels', setUi('hiddenModels'), { autoSave: false }) }),
 customProviderIcons: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseCustomProviderIcons, validate: validateCustom('customProviderIcons'), ui: uiStore('customProviderIcons', setUi('customProviderIcons'), { autoSave: false }) }),
 // Written by the server's provider logo routes along with the image file.
 customProviderLogos: field({ scope: 'profile', effect: ['server', 'store', 'ui'], parse: parseCustomProviderLogos, validate: validateCustom('customProviderLogos'), ui: uiStore('customProviderLogos', setUi('customProviderLogos'), { autoSave: false }) }),
 recentModels: field<ModelRef[]>({ scope: 'profile', effect: ['server', 'store', 'ui'], parse: parseModelRefs(16), validate: validateCustom('recentModels'), ui: uiStore('recentModels', setUi('recentModels'), { autoSave: false }) }),
 lastSelectedModel: field({ scope: 'profile', effect: ['store'], parse: parseNonEmptyString, validate: validateCustom('lastSelectedModel'), ui: uiStore('lastSelectedModel', setUi('lastSelectedModel')) }),
 favoriteAgents: field({ scope: 'profile', effect: ['store'], parse: parseStringSet, validate: validateCustom('normalizedStringArray'), ui: uiStore('favoriteAgents', setUi('favoriteAgents'), { autoSave: false }) }),
 lastUsedEfforts: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseLastUsedEfforts, validate: validateCustom('lastUsedEfforts'), ui: uiStore('lastUsedEfforts', setUi('lastUsedEfforts'), { autoSave: false }) }),
 providerOrder: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseStringSet, validate: validateCustom('normalizedStringArray'), ui: uiStore('providerOrder', (v) => useUIStore.getState().setProviderOrder(v)) }),

 // ── Sessions and summaries (profile) ──
 sessionRecapEnabled: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('sessionRecapEnabled', (v) => useUIStore.getState().setSessionRecapEnabled(v)) }),
 suggestionGenerator: field({ scope: 'profile', effect: ['ui'], parse: parseOneOf(['session', 'small', 'off'] as const), validate: validateEnum(['session', 'small', 'off']), ui: uiStore('suggestionGenerator', (v) => useUIStore.getState().setSuggestionGenerator(v)) }),
 sessionWorkEnabled: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('sessionWorkEnabled', (v) => useUIStore.getState().setSessionWorkEnabled(v)) }),
 sessionWorkAutoOpen: field({ scope: 'profile', effect: ['server', 'ui'], surfaces: ['web', 'desktop', 'mobile'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('sessionWorkAutoOpen', (v) => useUIStore.getState().setSessionWorkAutoOpen(v)) }),
 sessionReviewOfferEnabled: field({ scope: 'profile', effect: ['server', 'ui'], surfaces: ['web', 'desktop', 'mobile'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('sessionReviewOfferEnabled', (v) => useUIStore.getState().setSessionReviewOfferEnabled(v)) }),
 sessionGoalDefaultBudgetEnabled: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('sessionGoalDefaultBudgetEnabled', (v) => useUIStore.getState().setSessionGoalDefaultBudgetEnabled(v)) }),
 sessionGoalDefaultBudget: field({ scope: 'profile', effect: ['server', 'ui'], parse: parsePositiveInteger, validate: validatePositiveInteger(), ui: uiStore('sessionGoalDefaultBudget', (v) => useUIStore.getState().setSessionGoalDefaultBudget(v)) }),
 sessionCostAlertsEnabled: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: sessionCostField('sessionCostAlertsEnabled') }),
 sessionCostWarnThreshold: field({ scope: 'profile', effect: ['ui'], parse: parseSessionCostAmount, validate: validateCustom('positiveNumber'), ui: sessionCostField('sessionCostWarnThreshold') }),
 sessionCostCriticalThreshold: field({ scope: 'profile', effect: ['ui'], parse: parseSessionCostAmount, validate: validateCustom('positiveNumber'), ui: sessionCostField('sessionCostCriticalThreshold') }),
 maxLastMessageLength: field({ scope: 'profile', effect: ['server'], parse: parseIntegerAtLeast(10), validate: validateIntegerAtLeast(10), ui: uiStore('maxLastMessageLength', (v) => useUIStore.getState().setMaxLastMessageLength(v)) }),
 showDeletionDialog: field({ scope: 'profile', effect: ['ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('showDeletionDialog', (v) => useUIStore.getState().setShowDeletionDialog(v)) }),
 defaultSessionMode: field({ scope: 'profile', effect: ['ui'], parse: parseOneOf(['main', 'plan', 'vibe', 'goal']), validate: validateTrimmedEnum(['main', 'plan', 'vibe', 'goal']), ui: uiStore('defaultSessionMode', (v) => useUIStore.getState().setDefaultSessionMode(v)) }),

 // ── Notifications (profile) ──
 nativeNotificationsEnabled: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('nativeNotificationsEnabled', (v) => useUIStore.getState().setNativeNotificationsEnabled(v)) }),
 notificationMode: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseOneOf(['always', 'hidden-only']), validate: validateTrimmedEnum(['always', 'hidden-only']), ui: uiStore('notificationMode', (v) => useUIStore.getState().setNotificationMode(v)) }),
 notifyOnSubtasks: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('notifyOnSubtasks', (v) => useUIStore.getState().setNotifyOnSubtasks(v)) }),
 notifyOnCompletion: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('notifyOnCompletion', (v) => useUIStore.getState().setNotifyOnCompletion(v)) }),
 notifyOnError: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('notifyOnError', (v) => useUIStore.getState().setNotifyOnError(v)) }),
 notifyOnQuestion: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('notifyOnQuestion', (v) => useUIStore.getState().setNotifyOnQuestion(v)) }),
 notifyOnPullRequests: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean(), ui: uiStore('notifyOnPullRequests', (v) => useUIStore.getState().setNotifyOnPullRequests(v)) }),
 notificationTemplates: field<NotificationTemplates>({
  scope: 'profile',
  effect: ['server', 'store', 'ui'],
  parse: parseNotificationTemplates,
  validate: validateCustom('notificationTemplates'),
  ui: uiStore('notificationTemplates', (v) => useUIStore.getState().setNotificationTemplates(v)),
 }),

 // ── Usage page (profile; the page reads and writes these itself) ──
 usageDisplayMode: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseOneOf(['usage', 'remaining']), validate: validateEnum(['usage', 'remaining']) }),
 usageDropdownProviders: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseStringList, validate: validateCustom('normalizedStringArray') }),
 usageSelectedModels: field({ scope: 'profile', effect: ['store', 'ui'], parse: parseStringRecordOfStringLists, validate: validateStringRecordOfStringLists() }),
 usageExpandedFamilies: field({ scope: 'profile', effect: ['store'], parse: parseStringRecordOfStringLists, validate: validateStringRecordOfStringLists() }),

 // ── Behavior page (profile; the page writes these itself) ──
 // AGENTS.md rules live in the files OMP loads natively; only the resolved
 // response-style instruction travels with a prompt.
 // The resolved instruction of the selected preset. `default` and a blank
 // custom preset store '' — the zero-injection case.
 responseStyleInstruction: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseTextUpTo(100_000), validate: validateStringMax(100_000) }),
 responseStyleEnabled: field({ scope: 'profile', effect: ['server', 'ui'], parse: parseBoolean, validate: validateBoolean() }),
 responseStylePreset: field({ scope: 'profile', effect: ['ui'], parse: parseResponseStylePreset, validate: validateEnum(RESPONSE_STYLE_PRESETS) }),
 responseStyleCustomInstructions: field({ scope: 'profile', effect: ['ui'], parse: parseTextUpTo(50_000), validate: validateStringCapped(50_000) }),

 // The server serves the PWA manifest from these, so they are facts about
 // the instance even though only the installed web app shows them.
 pwaAppName: field({ scope: 'instance', effect: ['server', 'ui'], surfaces: ['web'], parse: parsePwaAppName, validate: validateCustom('pwaAppName') }),
 pwaOrientation: field({ scope: 'instance', effect: ['server', 'ui'], surfaces: ['web'], parse: parseOneOf(['system', 'portrait', 'landscape']), validate: validateCustom('pwaOrientation') }),

 // ── Device fields: never written to the server; an old settings.json that
 // still carries one is read once as a seed for the local store. ──
 mobileKeyboardMode: field({
  scope: 'device',
  effect: ['store', 'ui'],
  surfaces: ['mobile'],
  parse: parseMobileKeyboardModeValue,
  validate: validateTrimmedEnum(['native', 'resize-content']),
  ui: uiStore('mobileKeyboardMode', (v) => useUIStore.getState().setMobileKeyboardMode(v)),
 }),
 desktopWindowControlsPosition: field<DesktopWindowControlsPosition>({
  scope: 'device',
  effect: ['store', 'ui'],
  surfaces: ['desktop'],
  parse: parseDesktopWindowControlsPosition,
  validate: validateCustom('desktopWindowControlsPosition'),
  ui: uiStore('desktopWindowControlsPosition', (v) => useUIStore.getState().setDesktopWindowControlsPosition(v)),
 }),
 desktopWindowControlsStyle: field<DesktopWindowControlsStyle>({
  scope: 'device',
  effect: ['ui'],
  surfaces: ['desktop'],
  parse: parseOneOf(['classic', 'traffic-lights']),
  validate: validateTrimmedEnum(['classic', 'traffic-lights']),
  ui: uiStore('desktopWindowControlsStyle', (v) => useUIStore.getState().setDesktopWindowControlsStyle(v)),
 }),
 inputBarOffset: field({ scope: 'device', effect: ['ui'], surfaces: ['mobile', 'web'], parse: parseFiniteNumber, validate: validateClampedInteger(0, 100), ui: uiStore('inputBarOffset', (v) => useUIStore.getState().setInputBarOffset(v)) }),
} as const;

type SettingsKey = keyof typeof SETTINGS_REGISTRY;

type FieldValue<S> = S extends SettingsFieldSpec<infer T> ? T : never;

export type DesktopSettings = { -readonly [K in SettingsKey]?: FieldValue<(typeof SETTINGS_REGISTRY)[K]> };

export const LOCAL_DEVICE_KEYS = [
 'workStatusSectionOrderExplicit',
 'sidebarSection',
 'isSessionCreateDialogOpen',
 'messageLimit',
 'mobileKeepScreenAwake',
 'sessionSuggestionEnabled',
 'sessionGoalEnabled',
 'summaryLength',
 'summarizeLastMessage',
 'summaryThreshold',
 'theme',
 'isSidebarOpen',
 'sidebarWidth',
 'contextPanelByDirectory',
 'contextRailOrder',
 'contextRailHiddenSurfaces',
 'mobileWorkspaceTabOrder',
 'mobileWorkspaceHiddenTabs',
 'mobileWorkStatusHiddenSections',
 'contextEditorTreeVisible',
 'contextEditorVisible',
 'contextEditorTreeWidth',
 'gitSidebarWidth',
 'workStatusExpandedSections',
 'messageQueueExpanded',
 'workStatusScrollTop',
 'isSessionSwitcherOpen',
 'settingsPage',
 'settingsHasOpenedOnce',
 'settingsProjectsSelectedId',
 'settingsRemoteInstancesSelectedId',
 'autoDeleteLastRunAt',
 'walkthroughTocWidth',
 'diffFileListMode',
 'diffFileTreeWidth',
 'showTerminalQuickKeysOnDesktop',
 'dockBadgeEnabled',
 'alwaysShowScrollbars',
 // Workspace zones (task 09): device layout, not settings.
 'sidebarFoldedForExpandedZone',
 'contextSurfaceZones',
 'fileTreeSide',
 'contextZoneSizes',
 'contextZoneExpandedChatSizes',
] as const;

export const DESKTOP_SHELL_KEYS = [
 'desktopSplashColors',
 'desktopHosts',
 'desktopDefaultHostId',
 'desktopInstallId',
 'desktopLocalPort',
 'desktopSshInstances',
 'desktopWindowState',
] as const;

const isSettingsKey = (key: string): key is SettingsKey => Object.prototype.hasOwnProperty.call(SETTINGS_REGISTRY, key);

export const SETTINGS_KEYS: SettingsKey[] = Object.keys(SETTINGS_REGISTRY).filter(isSettingsKey);

export const isDeviceSettingsKey = (key: SettingsKey): boolean => SETTINGS_REGISTRY[key].scope === 'device';

type SettingsValue = DesktopSettings[SettingsKey];

const specOf = (key: SettingsKey): SettingsFieldSpec<SettingsValue> => SETTINGS_REGISTRY[key];

export const isWritableSettingsKey = (key: SettingsKey): boolean => !SETTINGS_REGISTRY[key].computed && !isDeviceSettingsKey(key);

const rawDocumentSchema = z.record(z.string(), z.unknown());

export const parseSettingsDocument = (payload: unknown): DesktopSettings | null => {
 const document = rawDocumentSchema.safeParse(payload);
 if (!document.success) {
  return null;
 }
 const raw = document.data;
 if (raw.sessionWorkKeepInGroup !== undefined && raw.sidebarKeepWorkInPlace === undefined) {
  raw.sidebarKeepWorkInPlace = raw.sessionWorkKeepInGroup;
 }
 const result: DesktopSettings = {};
 for (const key of SETTINGS_KEYS) {
  const spec = specOf(key);
  const parsed = spec.parse(raw[key], raw);
  if (parsed !== undefined) {
   Object.assign(result, { [key]: parsed });
  }
 }
 return result;
};

const isSameValue = (left: SettingsValue, right: SettingsValue): boolean => {
 if (left === right) return true;
 if (left === undefined || right === undefined) return false;
 return JSON.stringify(left) === JSON.stringify(right);
};

export const applySettingsToStores = (snapshot: DesktopSettings): void => {
 for (const key of SETTINGS_KEYS) {
  const spec = specOf(key);
  if (!spec.ui) continue;
  const value = snapshot[key];
  if (value === undefined) continue;
  if (isSameValue(spec.ui.read(), value)) continue;
  spec.ui.write(value, snapshot);
 }
};

export const AUTO_SAVE_KEYS = SETTINGS_KEYS.filter((key) => {
 const spec = specOf(key);
 return spec.ui?.autoSave === true;
});

export const readAutoSaveSnapshot = (): DesktopSettings => {
 const snapshot: DesktopSettings = {};
 for (const key of AUTO_SAVE_KEYS) {
  const spec = specOf(key);
  const value = spec.ui?.read();
  if (value !== undefined) Object.assign(snapshot, { [key]: value });
 }
 return snapshot;
};

export const MIRRORED_KEYS = SETTINGS_KEYS.filter((key) => {
 const spec = specOf(key);
 return spec.scope !== 'device' && !spec.secret && !spec.computed;
});

type SettingsRegistrySnapshotField = {
 scope: SettingsScope;
 perSurface?: true;
 surfaces?: readonly SettingsSurface[];
 adopt?: 'bootstrap-only';
 derived?: true;
 secret?: true;
 computed?: true;
 local?: true;
 owner?: 'desktop-shell';
 validate?: SettingsValidation;
};

type SettingsRegistrySnapshot = {
 version: 1;
 fields: Record<string, SettingsRegistrySnapshotField>;
};

export const buildSettingsRegistrySnapshot = (): SettingsRegistrySnapshot => {
 const fields: Record<string, SettingsRegistrySnapshotField> = {};
 for (const key of SETTINGS_KEYS) {
  const spec = specOf(key);
  const entry: SettingsRegistrySnapshotField = { scope: spec.scope };
  if (spec.perSurface) entry.perSurface = true;
  if (spec.surfaces) entry.surfaces = spec.surfaces;
  if (spec.adopt) entry.adopt = spec.adopt;
  if (spec.derived) entry.derived = true;
  if (spec.secret) entry.secret = true;
  if (spec.computed) entry.computed = true;
  if (spec.validate) entry.validate = spec.validate;
  fields[key] = entry;
 }
 for (const key of LOCAL_DEVICE_KEYS) {
  fields[key] = { scope: 'device', local: true };
 }
 for (const key of DESKTOP_SHELL_KEYS) {
  fields[key] = { scope: 'instance', owner: 'desktop-shell', surfaces: ['desktop'] };
 }
 return { version: 1, fields };
};
