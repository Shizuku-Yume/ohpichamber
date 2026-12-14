import {
  JsonObjectSchema,
  JsonValueSchema,
  type JsonValue,
  OMP_POWER_CONDITIONS,
  OmpSettingIdSchema,
  OmpSettingSchema,
  OmpSettingsStateSchema,
  type OmpSetting,
  type OmpSettingsState,
  type OmpSettingsUpdateRequest,
} from '@ohpichamber/agent-contract';
import { orderedSettings } from '@oh-my-pi/pi-coding-agent/config/all-settings';
import { lookup, type AnySetting } from '@oh-my-pi/pi-coding-agent/config/registry';
import { isKindRole } from '@oh-my-pi/pi-coding-agent/config/model-roles';
import { parseRetryFallbackSelector } from '@oh-my-pi/pi-coding-agent/session/retry-fallback-chains';
import { cfgRetryFallbackChains } from '@oh-my-pi/pi-coding-agent/session/settings';
import './suggestion.ts';
import { APPROVAL_MODE_SETTING_ID, FORK_APPROVAL_MODE_DEFAULT } from '@oh-my-pi/pi-coding-agent/ohpichamber/session-settings';
import { ProjectionError } from '../projection/journal.ts';
import { OMP_SETTING_EXPOSED_IDS, OMP_SETTING_PLACEMENTS, presentOmpSetting } from './settings-ui.ts';
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { isValidModelPresetName } from '@oh-my-pi/pi-coding-agent/config/model-presets';
import { parseConfiguredThinkingLevel } from '@oh-my-pi/pi-coding-agent/thinking/levels';
import { THINKING_EFFORTS } from '@oh-my-pi/pi-catalog/effort';
import { z } from 'zod';
import type { Settings } from '@oh-my-pi/pi-coding-agent/config/settings';

const byId = new Map<string, AnySetting>();

function linuxPowerBusAvailable(): boolean {
  if (process.env.DBUS_SYSTEM_BUS_ADDRESS) return true;
  try { return statSync('/var/run/dbus/system_bus_socket').isSocket(); }
  catch { return false; }
}

const RESET_POLICY_OVERRIDE = 'resetPolicyUsesSharedConfig';
const RETRY_CHAINS_OVERRIDE = 'retryChainsUseSharedConfig';
const DISCOVERY_OVERRIDE = 'discoveryUsesSharedConfig';
const COMPACTION_OVERRIDE = 'compactionThresholdsUseSharedConfig';

function recordEntries(value: unknown): [string, unknown][] {
  const record = JsonObjectSchema.safeParse(value);
  return record.success ? Object.entries(record.data) : [];
}

function retryChainUpdates(current: unknown, next: unknown): Map<string, string[] | undefined> {
  const before = new Map(recordEntries(current));
  const after = new Map(recordEntries(next));
  const updates = new Map<string, string[] | undefined>();
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const value = after.get(key);
    const previous = before.get(key);
    if (isDeepStrictEqual(previous, value)) continue;
    if (key === 'web') {
      throw new ProjectionError(409, 'CATALOG_CONFLICT', 'Web search owns its fallback chain');
    }
    if (value !== undefined && (!Array.isArray(value) || value.some((selector) => typeof selector !== 'string'))) {
      throw new ProjectionError(400, 'INVALID_REQUEST', 'A retry fallback chain must be an array of selectors');
    }
    if (Array.isArray(value) && !isKindRole(key) && value.some((selector) =>
      !(Array.isArray(previous) && previous.includes(selector)) && !parseRetryFallbackSelector(selector)
    )) {
      throw new ProjectionError(400, 'INVALID_REQUEST', 'Chat fallback entries require a provider/model selector or a provider wildcard');
    }
    updates.set(key, value as string[] | undefined);
  }
  return updates;
}

function inactiveWriteCondition(setting: AnySetting, settings: Settings) {
  if (hasCompactionOverride(setting, settings)) return COMPACTION_OVERRIDE;
  if (setting.id === 'modelPreset' || setting.id === 'modelPresets') {
    const source = settings.getProvenance(setting);
    const project = settings.getProjectSettings();
    if (source === 'runtime' || source === 'overlay'
      || (setting.id === 'modelPreset' && Object.hasOwn(project, 'modelPreset'))
      || (setting.id === 'modelPresets' && project.modelPresets === null)) {
      return 'modelPresetUsesSharedConfig';
    }
  }
  if (setting.id === 'retry.fallbackChains') {
    const provenance = settings.getProvenance(setting);
    const retry = settings.getProjectSettings().retry;
    if (
      (provenance !== 'default' && provenance !== 'global') ||
      (retry && typeof retry === 'object' && Object.hasOwn(retry, 'fallbackChains'))
    ) return RETRY_CHAINS_OVERRIDE;
  }
  const isPower = setting.id === 'power.sleepPrevention';
  const placement = OMP_SETTING_PLACEMENTS[setting.id];
  const isResetPolicy = placement?.type === 'page' && placement.page === 'omp' && placement.section === 'resets';
  const isDiscovery = placement?.type === 'page' && (placement.page === 'commands' || placement.page === 'skills');
  if (!isPower && !isResetPolicy && !isDiscovery) return undefined;
  const provenance = settings.getProvenance(setting);
  if (provenance !== 'global' && provenance !== 'default') {
    if (isPower) return OMP_POWER_CONDITIONS.usesSharedConfig;
    return isResetPolicy ? RESET_POLICY_OVERRIDE : DISCOVERY_OVERRIDE;
  }
  if (isPower && process.platform === 'linux' && !linuxPowerBusAvailable()) return OMP_POWER_CONDITIONS.backendAvailable;
  return undefined;
}

const ROLE_ENTRY = z.union([z.string(), z.array(z.string())]);

type ShadowedRecordId = 'modelRoles' | 'modelTags' | 'modelPresets';

function projectRecordKeys(settings: Settings, id: ShadowedRecordId): string[] {
  const project = rolesRecord(settings.getProjectSettings()[id]);
  return Object.keys(project).filter((key) => {
    if (id === 'modelRoles') return ROLE_ENTRY.safeParse(project[key]).success;
    if (id === 'modelPresets') return project[key] !== undefined && project[key] !== null;
    return JsonObjectSchema.safeParse(project[key]).success;
  });
}

const ModelPresetEntrySchema = z.strictObject({
  modelRoles: z.record(z.string(), z.string().min(1).nullable()),
  defaultThinkingLevel: z.string().optional(),
});

function invalidPreset(reason: string): ProjectionError {
  return new ProjectionError(400, 'INVALID_REQUEST', `Invalid model preset: ${reason}`);
}

function assertModelPreset(name: string, entry: unknown): void {
  if (!isValidModelPresetName(name)) {
    throw invalidPreset(`\`${name}\` is not a valid preset name (a letter, then letters, digits, - or _)`);
  }
  const parsed = ModelPresetEntrySchema.safeParse(entry);
  if (!parsed.success) {
    throw invalidPreset(`\`${name}\` needs a \`modelRoles\` mapping of roles to non-empty selectors or null`);
  }
  for (const [role, selector] of Object.entries(parsed.data.modelRoles)) {
    if (selector !== null && selector.trim() === '') throw invalidPreset(`\`${name}\` role \`${role}\` is not a model selector`);
  }
  const level = parsed.data.defaultThinkingLevel;
  if (level !== undefined) {
    const parsedLevel = parseConfiguredThinkingLevel(level);
    const valid = parsedLevel !== undefined && (parsedLevel === 'auto' || THINKING_EFFORTS.some(effort => effort === parsedLevel));
    if (!valid) throw invalidPreset(`\`${name}\` \`defaultThinkingLevel\` is not a thinking level`);
  }
}

function assertModelPresetsWritable(value: JsonValue, settings: Settings): void {
  const parsedRecord = JsonObjectSchema.safeParse(value);
  if (!parsedRecord.success) throw invalidPreset('the record is not a mapping');
  const stored = rolesRecord(settings.getGlobalSettings().modelPresets);
  for (const [name, entry] of Object.entries(parsedRecord.data)) {
    if (Object.hasOwn(stored, name) && isDeepStrictEqual(stored[name], entry)) continue;
    assertModelPreset(name, entry);
  }
}

// Same-name presets belong to one layer, never a deep merge. Use that same
// representation for the Settings response, the CAS comparison and shadow checks.
function settingValue(setting: AnySetting, settings: Settings): unknown {
  const layered = setting.layered(settings);
  if (setting.id !== 'modelPresets') return layered;
  return Object.fromEntries(Object.keys(rolesRecord(layered)).flatMap(name => {
    const owned = settings.getOwnedModelPreset(name);
    return owned ? [[name, owned.entry]] : [];
  }));
}

function preparePresetSelection(settings: Settings, changes: OmpSettingsUpdateRequest['changes']): void {
  const registry = changes.find(change => change.id === 'modelPresets');
  const selection = changes.find(change => change.id === 'modelPreset');
  if (!registry && !selection) return;
  const global = settings.getGlobalSettings();
  const stored = rolesRecord(global.modelPresets);
  const next = registry ? rolesRecord(registry.value) : stored;
  if (registry?.value === null && projectRecordKeys(settings, 'modelPresets').length > 0) {
    throw new ProjectionError(409, 'CATALOG_CONFLICT', 'Project presets cannot be reset through shared configuration');
  }
  if (!selection) {
    // A name left dangling would silently activate if recreated later. Clear
    // it in the same flush, including for clients deleting just the record.
    const current = global.modelPreset;
    if (typeof current === 'string' && Object.hasOwn(stored, current) && !Object.hasOwn(next, current)) {
      changes.push({ id: 'modelPreset', value: null });
    }
    return;
  }
  const name = selection.value;
  if (name === null) return;
  if (typeof name !== 'string' || !isValidModelPresetName(name)) throw invalidPreset('invalid default preset name');
  const owner = settings.getOwnedModelPreset(name);
  if (owner && owner.source !== 'global') {
    throw new ProjectionError(409, 'CATALOG_CONFLICT', 'A workspace preset cannot become the shared default');
  }
  if (!Object.hasOwn(next, name)) throw invalidPreset('the selected preset does not exist');
  assertModelPreset(name, next[name]);
}

/**
 * The shared record to save for a requested record-setting value. The value
 * the route reads is the merged record, so project keys are put back to the
 * shared layer's own entries; changing one is refused, since no session in
 * this project would read it. Removing a shared key persists: the projected
 * write keeps only entries the shared layer may hold.
 */
function sharedRecordValue(settings: Settings, id: ShadowedRecordId, value: JsonValue): JsonValue {
  const parsed = JsonObjectSchema.safeParse(value);
  if (!parsed.success) return value;
  const next = { ...parsed.data };
  const current = rolesRecord(settingValue(handle(id), settings));
  const shared = rolesRecord(settings.getGlobalSettings()[id]);
  for (const key of projectRecordKeys(settings, id)) {
    if (!isDeepStrictEqual(current[key], next[key])) {
      throw new ProjectionError(409, 'CATALOG_CONFLICT', 'Native configuration overrides the shared setting');
    }
    if (Object.hasOwn(shared, key)) next[key] = JsonValueSchema.parse(shared[key]);
    else delete next[key];
  }
  return next;
}

function rolesRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function hasCompactionOverride(setting: AnySetting, settings: Settings): boolean {
  if (setting.id !== 'compaction.modelThresholds' && setting.id !== 'compaction.modelThresholdsEnabled') return false;
  const provenance = settings.getProvenance(setting);
  if (provenance !== 'default') return provenance !== 'global';
  // OMP reports "default" for explicit project resets as well as absent keys.
  const project = settings.getProjectSettings().compaction;
  const key = setting.id === 'compaction.modelThresholds' ? 'modelThresholds' : 'modelThresholdsEnabled';
  return project === null || (typeof project === 'object' && Object.hasOwn(project, key));
}

/**
 * The settings route is a view over OMP's own registry. It never
 * declares a second schema: ids, types, defaults, enum values and UI metadata
 * come from the pinned package.
 */
const FORK_DEFAULT_OVERRIDES = {
  [APPROVAL_MODE_SETTING_ID]: FORK_APPROVAL_MODE_DEFAULT,
} satisfies Record<string, JsonValue>;

function forkDefaultValue(id: string): JsonValue | undefined {
  const entries: readonly [string, JsonValue][] = Object.entries(FORK_DEFAULT_OVERRIDES);
  return entries.find(([key]) => key === id)?.[1];
}

function userConfiguredSetting(setting: AnySetting, settings: Settings): boolean {
  if (!setting.isConfigured(settings)) return false;
  if (forkDefaultValue(setting.id) === undefined) return true;
  if (settings.getProvenance(setting) === 'runtime') return false;
  return !isDeepStrictEqual(setting.layered(settings), forkDefaultValue(setting.id));
}

export function handle(id: string): AnySetting {
  let setting = byId.get(id);
  if (setting === undefined) {
    setting = lookup(id) ?? orderedSettings().find(candidate => candidate.id === id);
    if (setting === undefined) throw new ProjectionError(400, 'INVALID_REQUEST', `Unknown OMP setting ${id}`);
    if (setting.isCredential) throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', `OMP setting ${id} is credential-backed`);
    byId.set(id, setting);
  }
  return setting;
}

/** One entry of a replayed write: a whole-setting assignment, or one record entry written or removed. */
export type ReplayableSettingsChange =
  | { id: string; value: JsonValue | null; entry?: never }
  | { id: string; entry: string; value: JsonValue | null };

function applySettingsChanges(
  settings: Settings,
  changes: readonly ReplayableSettingsChange[],
): void {
  for (const change of changes) {
    const setting = handle(change.id);
    if (change.entry !== undefined) {
      const entryValue = change.value === null ? undefined : change.value;
      if (change.id === 'modelRoles') {
        // SAFETY: the validation phase rejects every non-string non-null value
        // before this loop is entered, so the entry is a selector or a clear.
        settings.setModelRole(change.entry, entryValue as string | undefined);
        continue;
      }
      // SAFETY: `writeEntry` normalizes and validates the entry through the
      // setting's own definition before staging it, so the erased record-entry
      // type is re-established by the registry itself; the replay path
      // additionally asserts the single-entry record before applying.
      setting.setEntry(settings, change.entry, entryValue as never);
    } else if (change.value === null) setting.unset(settings);
    else setting.set(settings, change.value);
  }
}

function assertReplayableSettingsChange(
  change: ReplayableSettingsChange,
  allowlist: { has(id: string): boolean },
  entries?: Readonly<Record<string, readonly string[]>>,
): void {
  if (!allowlist.has(change.id)) {
    throw new ProjectionError(400, 'INVALID_REQUEST', `OMP setting ${change.id} is not exposed`);
  }
  if (entries !== undefined && change.id in entries) {
    if (change.entry === undefined) {
      throw new ProjectionError(400, 'INVALID_REQUEST', `OMP setting ${change.id} accepts entry-scoped replayed writes only`);
    }
    const allowed = entries[change.id];
    if (allowed === undefined || !allowed.includes(change.entry)) {
      throw new ProjectionError(400, 'INVALID_REQUEST', `OMP setting ${change.id} does not accept a replayed ${change.entry} entry`);
    }
  }
  if (change.id === 'modelRoles' && change.entry !== undefined && change.value !== null && !z.string().safeParse(change.value).success) {
    throw new ProjectionError(400, 'INVALID_REQUEST', `OMP setting ${change.id} accepts model selector strings only`);
  }
  if (change.entry !== undefined) handle(change.id).assertWritable({ [change.entry]: change.value });
  else if (change.value !== null) handle(change.id).assertWritable(change.value);
}

export function applyValidatedSettingsChanges(
  settings: Settings,
  changes: readonly ReplayableSettingsChange[],
  allowlist: { has(id: string): boolean },
  entries?: Readonly<Record<string, readonly string[]>>,
): void {
  for (const change of changes) assertReplayableSettingsChange(change, allowlist, entries);
  applySettingsChanges(settings, changes);
}

export function replaySettingsChange(settings: Settings, change: ReplayableSettingsChange): void {
  applyValidatedSettingsChanges(settings, [change], OMP_SETTING_EXPOSED_IDS);
}

function descriptor(setting: AnySetting, settings: Settings): OmpSetting {
  const ui = setting.ui;
  const options = ui?.options;
  const list = Array.isArray(options)
    ? options.map(option => ({ value: String(option.value), label: option.label, description: option.description }))
    : undefined;
  const rawValue = settingValue(setting, settings);
  const rawDefault = setting.definition.default;
  const id = OmpSettingIdSchema.parse(setting.id);
  const forkDefault = forkDefaultValue(id);
  const userConfigured = userConfiguredSetting(setting, settings);
  const effectiveValue = forkDefault !== undefined && !userConfigured ? forkDefault : rawValue;
  const presentation = presentOmpSetting(id, ui?.condition, settings);
  const descriptor: OmpSetting = {
    id,
    type: setting.definition.type,
    value: effectiveValue === undefined ? null : JsonValueSchema.parse(effectiveValue),
    default: forkDefault ?? (rawDefault === undefined ? null : JsonValueSchema.parse(rawDefault)),
    configured: userConfigured,
    placement: presentation.placement,
  };
  if (presentation.condition !== undefined) {
    descriptor.condition = presentation.condition;
    descriptor.conditionActive = presentation.conditionActive ?? true;
  }
  if (setting.enumValues !== undefined) descriptor.enumValues = setting.enumValues.filter(value => id !== 'edit.mode' || value !== 'magic');
  if (id === 'edit.mode' && descriptor.value === 'magic') descriptor.value = 'none';
  if (list !== undefined) descriptor.options = list;
  if (ui?.label !== undefined) descriptor.label = ui.label;
  if (ui?.description !== undefined) descriptor.description = ui.description;
  if (ui?.group !== undefined) descriptor.group = ui.group;
  if (ui?.tab !== undefined) descriptor.tab = ui.tab;
  const inactiveCondition = inactiveWriteCondition(setting, settings);
  if (inactiveCondition !== undefined) {
    descriptor.condition = inactiveCondition;
    descriptor.conditionActive = false;
  } else if (setting.id === 'retry.fallbackChains') {
    descriptor.condition = RETRY_CHAINS_OVERRIDE;
    descriptor.conditionActive = true;
  }
  return OmpSettingSchema.parse(descriptor);
}

/** The config file the settings write, shown so the page can offer it. OMP reads it inside the agent directory. */
const OMP_CONFIG_FILENAME = 'config.yml';

export class NativeSettings {
  private readonly configFilePath: string | undefined;

  constructor(private readonly settings: Settings, agentDirectory?: string) {
    this.configFilePath = agentDirectory === undefined ? undefined : join(agentDirectory, OMP_CONFIG_FILENAME);
  }

  private state(workspaceId: string, revision: string): OmpSettingsState {
    const all = orderedSettings();
    const exposed = all.filter(s => !s.isCredential && OMP_SETTING_EXPOSED_IDS.has(s.id));
    const data: OmpSettingsState = {
      workspaceId,
      revision,
      totalCount: all.length,
      settings: exposed.map(s => descriptor(s, this.settings)),
    };
    if (this.configFilePath !== undefined) {
      data.configPath = this.configFilePath;
    }
    return OmpSettingsStateSchema.parse(data);
  }

  async read(workspaceId: string, revision: string): Promise<OmpSettingsState> {
    await this.settings.reloadFromDisk();
    return this.state(workspaceId, revision);
  }

  async write(workspaceId: string, revision: string, request: OmpSettingsUpdateRequest): Promise<{ state: OmpSettingsState; applied: ReplayableSettingsChange[] }> {
    await this.settings.reloadFromDisk();
    for (const change of request.changes) {
      if (!OMP_SETTING_EXPOSED_IDS.has(change.id)) {
        throw new ProjectionError(400, 'INVALID_REQUEST', `OMP setting ${change.id} is not exposed`);
      }
    }
    const changes = request.changes.map(change =>
      (change.id === 'modelRoles' || change.id === 'modelTags' || change.id === 'modelPresets') && change.value !== null
        ? { ...change, value: sharedRecordValue(this.settings, change.id, change.value) }
        : change);
    preparePresetSelection(this.settings, changes);
    // Validate every value against the pinned definition before changing any
    // layer. `assertWritable` runs OMP's own validate/normalize checks, so the
    // route cannot invent a looser schema for numbers, enums, records or arrays.
    let retryUpdates: Map<string, string[] | undefined> | undefined;
    for (const change of changes) {
      const setting = handle(change.id);
      const current = JsonValueSchema.parse(settingValue(setting, this.settings) ?? null);
      const isRetryChains = setting.id === cfgRetryFallbackChains.id;
      // OMP uses insertion order to break ties between matching model keys.
      if (change.expectedValue !== undefined && (!isDeepStrictEqual(current, change.expectedValue) ||
        (isRetryChains && !isDeepStrictEqual(recordEntries(current), recordEntries(change.expectedValue))))) {
        throw new ProjectionError(409, 'CATALOG_CONFLICT', 'Native OMP setting changed on disk');
      }
      const inactiveCondition = inactiveWriteCondition(setting, this.settings);
      if (inactiveCondition === OMP_POWER_CONDITIONS.backendAvailable) {
        throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', 'Host sleep prevention is unavailable');
      }
      if (inactiveCondition !== undefined) {
        throw new ProjectionError(409, 'CATALOG_CONFLICT', 'Native configuration overrides the shared setting');
      }
      if (change.value !== null) {
        if (change.id === 'edit.mode' && change.value === 'magic') {
          throw new ProjectionError(400, 'INVALID_REQUEST', 'Magic edit mode is not supported');
        }
        try { setting.assertWritable(change.value); }
        catch (error) {
          throw new ProjectionError(400, 'INVALID_REQUEST', error instanceof Error ? error.message : `Invalid value for ${change.id}`);
        }
        if (change.id === 'modelPresets') assertModelPresetsWritable(change.value, this.settings);
      }
      if (isRetryChains) retryUpdates = retryChainUpdates(current, change.value);
    }
    const applied: ReplayableSettingsChange[] = [];
    for (const change of changes) {
      if (change.id === cfgRetryFallbackChains.id && retryUpdates) {
        for (const [entry, value] of retryUpdates) applied.push({ id: change.id, entry, value: value ?? null });
      } else {
        applied.push({ id: change.id, value: change.value });
      }
    }
    try {
      applySettingsChanges(this.settings, applied);
    } catch (error) {
      // `set`/`unset` can still fail after validation if a definition normalizes
      // or stages later. Reload so a partial staged write is retried/read from
      // disk instead of staying invisible to this instance.
      await this.settings.reloadFromDisk().catch(() => undefined);
      if (error instanceof ProjectionError) throw error;
      throw new ProjectionError(400, 'INVALID_REQUEST', error instanceof Error ? error.message : 'OMP settings could not be written');
    }
    try { await this.settings.flush(); }
    catch {
      // OMP keeps failed writes pending and retries them on the next flush;
      // reloading here retries that flush. Report the failure instead of
      // claiming success; the next read reflects whichever state persisted.
      await this.settings.reloadFromDisk().catch(() => undefined);
      throw new ProjectionError(503, 'INTERNAL_ERROR', 'OMP settings could not be persisted');
    }
    await this.settings.reloadFromDisk();
    return { state: this.state(workspaceId, revision), applied };
  }
}
