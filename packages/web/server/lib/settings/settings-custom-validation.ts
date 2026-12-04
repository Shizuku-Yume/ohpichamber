import { z } from 'zod';

import { migratePermissionMode } from '../permission-auto-accept/modes.js';
import type { PermissionMode } from '../permission-auto-accept/modes.js';
import { isBoolean, isString, isNonNullObject } from '../shared/object-guards.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import { PROVIDER_LOGO_MIMES } from '../appearance/provider-logo-routes.js';
import type { NormalizedProject, NormalizedModelRef, NormalizedSkillCatalog, ManagedRemoteTunnelPreset, RawValue } from './settings-normalization-runtime.js';
import { normalizeTerminalShell } from '../terminal/shells.js';
import { sanitizeSidebarSections } from './settings-sidebar.js';


const isNumber = (value: unknown): value is number => typeof value === 'number';

const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

export interface SettingsCustomValidationDependencies {
      normalizePathForPersistence: (value: string) => string;
      normalizeTunnelBootstrapTtlMs: (value: RawValue) => number | null;
      normalizeTunnelSessionTtlMs: (value: RawValue) => number;
      normalizeManagedRemoteTunnelHostname: (value: RawValue) => string | undefined;
      normalizeManagedRemoteTunnelPresets: (value: RawValue) => ManagedRemoteTunnelPreset[] | undefined;
      normalizeManagedRemoteTunnelPresetTokens: (value: RawValue) => Record<string, string> | undefined;
      normalizeStringArray: (input: RawValue) => string[];
      sanitizeModelRefs: (input: RawValue, limit: number) => NormalizedModelRef[] | undefined;
      sanitizeSkillCatalogs: (input: RawValue) => NormalizedSkillCatalog[] | undefined;
      sanitizeProjects: (input: RawValue) => NormalizedProject[] | undefined;
      normalizeTunnelProvider: (value: string | null | undefined) => string;
      normalizeTunnelMode: (value: string | null | undefined) => string;
      normalizeOptionalPath: (value: string | null | undefined) => string | null | undefined;
}

export interface CustomValidationContext {
      candidate: JsonObject;
      result: JsonObject;
}

export const CLEARED = Symbol('ohpichamber.settings.cleared');

export type CustomValidationResult =
      | { handled: false }
      | { handled: true; value: JsonValue | typeof CLEARED };

export interface CustomValidationHandler {
      (cause: unknown, context: CustomValidationContext): CustomValidationResult;
}

export interface CustomValidationHandlers {
      [name: string]: CustomValidationHandler;
}

const CUSTOM_PROVIDER_ICONS_MAX = 256;

const HIDDEN_MODELS_MAX = 1024;

const PWA_ORIENTATION_VALUES = new Set(['system', 'portrait', 'landscape']);

const lastSelectedModelSchema = z.string().trim().min(1).max(512);

const lastUsedEffortsSchema = z.record(z.string(), z.string().trim().min(1).nullable().catch(undefined));

const jsonPassthroughSchema = z.json();

const RECENT_EFFORTS_MAX_KEYS = 128;

const RECENT_EFFORTS_MAX_VARIANTS_PER_KEY = 5;

const LAST_USED_EFFORTS_MAX_KEYS = 512;

const SHORTCUT_OVERRIDE_KEY_MAX_LENGTH = 128;

const SHORTCUT_OVERRIDE_VALUE_MAX_LENGTH = 128;

const PWA_APP_NAME_MAX_LENGTH = 64;

const customProviderIconsSchema = z.record(
      z.string().trim().min(1).max(128),
      z.enum(['server', 'cloud', 'database', 'terminal', 'code', 'ai']),
);

const customProviderLogosSchema = z.record(
      z.string().trim().min(1).max(128),
      z.object({
            mime: z.enum(PROVIDER_LOGO_MIMES),
            updatedAt: z.number().int().positive(),
      }),
);

const reject = { handled: false } as const;

const accept = (value: JsonValue | typeof CLEARED): CustomValidationResult => ({ handled: true, value });

const isMigratablePermissionMode = (value: unknown): value is string | boolean | null | undefined => (
      value === null || value === undefined || isString(value) || isBoolean(value)
);

const jsonRecordOf = <Key extends string, Value extends JsonValue>(input: Record<Key, Value>): { [P in Key]: Value } => input;

const acceptJsonEntries = (entries: readonly object[]): CustomValidationResult => accept(entries.map((entry) => ({ ...entry })));

export const createCustomValidationHandlers = (dependencies: SettingsCustomValidationDependencies): CustomValidationHandlers => {
      const {
            normalizePathForPersistence,
            normalizeTunnelBootstrapTtlMs,
            normalizeTunnelSessionTtlMs,
            normalizeTunnelProvider,
            normalizeTunnelMode,
            normalizeOptionalPath,
            normalizeManagedRemoteTunnelHostname,
            normalizeManagedRemoteTunnelPresets,
            normalizeManagedRemoteTunnelPresetTokens,
            normalizeStringArray,
            sanitizeModelRefs,
            sanitizeSkillCatalogs,
            sanitizeProjects,
      } = dependencies;

      const handlers: CustomValidationHandlers = {
            lastDirectory: (value) => {
                  if (!isString(value)) return reject;
                  if (value === '') return accept('');
                  const normalized = normalizePathForPersistence(value);
                  return normalized.length > 0 ? accept(normalized) : reject;
            },
            homeDirectory: (value) => {
                  if (!isString(value) || value.length === 0) return reject;
                  const normalized = normalizePathForPersistence(value);
                  return normalized.length > 0 ? accept(normalized) : reject;
            },
            projects: (value) => {
                  if (!Array.isArray(value)) return reject;
                  const projects = sanitizeProjects(value);
                  return projects ? acceptJsonEntries(projects) : reject;
            },
            permissionAutoAccept: (value) => {
                  if (!isNonNullObject(value) || Array.isArray(value)) return reject;
                  const sessions: Record<string, boolean | PermissionMode> = {};
                  const sourceSessions = value.sessions;
                  if (isNonNullObject(sourceSessions) && !Array.isArray(sourceSessions)) {
                        for (const [sessionId, mode] of Object.entries(sourceSessions)) {
                              if (sessionId && isBoolean(mode)) sessions[sessionId] = mode;
                              else if (sessionId && isMigratablePermissionMode(mode)) { const migrated = migratePermissionMode(mode); if (migrated) sessions[sessionId] = migrated; }
                        }
                  }
                  return accept(jsonRecordOf({
                        sessions: jsonRecordOf(sessions),
                        revision: isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0,
                  }));
            },
            permissionDefaultMode: (value) => {
                  if (!isMigratablePermissionMode(value)) return reject;
                  const migrated = migratePermissionMode(value);
                  return migrated ? accept(migrated) : reject;
            },
            draftStarters: (value) => {
                  if (!Array.isArray(value)) return reject;
                  const seenStarters = new Set();
                  const starters: { type: 'command' | 'skill'; name: string }[] = [];
                  for (const entry of value) {
                        if (!isNonNullObject(entry)) continue;
                        const type = entry.type === 'command' || entry.type === 'skill' ? entry.type : null;
                        const name = isString(entry.name) ? entry.name.trim() : '';
                        if (!type || !name) continue;
                        const key = `${type}:${name}`;
                        if (seenStarters.has(key)) continue;
                        seenStarters.add(key);
                        starters.push({ type, name });
                  }
                  return acceptJsonEntries(starters);
            },
            followUpBehavior: (value, { candidate }) => {
                  if (isString(value)) {
                        if (value === 'immediate') return accept('steer');
                        if (value === 'steer' || value === 'queue') return accept(value);
                        return accept('queue');
                  }
                  if (isBoolean(candidate.queueModeEnabled)) {
                        return accept(candidate.queueModeEnabled === false ? 'steer' : 'queue');
                  }
                  return reject;
            },
            queueModeEnabled: () => reject,
            tunnelProvider: (value) => {
                  if (!isString(value)) return reject;
                  const provider = normalizeTunnelProvider(value);
                  return provider ? accept(provider) : reject;
            },
            tunnelMode: (value) => (
                  isString(value) ? accept(normalizeTunnelMode(value)) : reject
            ),
            tunnelBootstrapTtl: (value) => {
                  if (value === null) return accept(null);
                  if (isNumber(value) && Number.isFinite(value)) {
                        return accept(normalizeTunnelBootstrapTtlMs(value));
                  }
                  return reject;
            },
            tunnelSessionTtl: (value) => (
                  isNumber(value) && Number.isFinite(value)
                        ? accept(normalizeTunnelSessionTtlMs(value))
                        : reject
            ),
            managedLocalTunnelConfigPath: (value) => {
                  if (value === null) return accept(null);
                  if (!isString(value)) return reject;
                  const trimmed = value.trim();
                  if (trimmed.length === 0) return accept(null);
                  const normalized = normalizeOptionalPath(trimmed);
                  return accept(normalized === undefined ? null : normalized);
            },
            managedRemoteTunnelHostname: (value) => {
                  if (!isString(value)) return reject;
                  const hostname = normalizeManagedRemoteTunnelHostname(value);
                  return accept(hostname === undefined ? null : hostname);
            },
            managedRemoteTunnelToken: (value) => {
                  if (value === null) return accept(null);
                  if (!isString(value)) return reject;
                  return accept(value.trim());
            },
            managedRemoteTunnelPresets: (value) => {
                  const presets = normalizeManagedRemoteTunnelPresets(value);
                  return presets ? acceptJsonEntries(presets) : reject;
            },
            managedRemoteTunnelPresetTokens: (value) => {
                  const tokens = normalizeManagedRemoteTunnelPresetTokens(value);
                  return tokens ? accept(jsonRecordOf(tokens)) : reject;
            },
            sidebarSections: (value) => (
                  Array.isArray(value) ? accept(sanitizeSidebarSections(value)) : reject
            ),
            sidebarPinLists: (value) => {
                  if (!Array.isArray(value)) return reject;
                  const result: { id: string; name: string }[] = [];
                  const seen = new Set(['pinned']);
                  for (const entry of value) {
                        if (!isNonNullObject(entry)) continue;
                        const id = isString(entry.id) ? entry.id.trim() : '';
                        const name = isString(entry.name) ? entry.name.trim().slice(0, 60) : '';
                        if (!id || id.length > 64 || !name || seen.has(id) || result.length >= 24) continue;
                        seen.add(id);
                        result.push({ id, name });
                  }
                  return acceptJsonEntries(result);
            },
            sidebarHiddenSections: (value) => {
                  if (!Array.isArray(value)) return reject;
                  const sidebarSectionIdSchema = z.string().trim().min(1).max(64);
                  return accept([...new Set(value.flatMap((entry) => {
                        const parsed = sidebarSectionIdSchema.safeParse(entry);
                        return parsed.success ? [parsed.data] : [];
                  }))]);
            },
            sidebarPageOrder: (value) => acceptSidebarPageIds(value),
            sidebarHiddenPages: (value) => acceptSidebarPageIds(value),
            pinnedDirectories: (value) => {
                  if (!Array.isArray(value)) return reject;
                  return accept(normalizeStringArray(
                        value
                              .map((entry) => (isString(entry) ? normalizePathForPersistence(entry) : entry))
                              .filter((entry) => isString(entry) && entry.length > 0),
                  ));
            },
            normalizedStringArray: (value) => (
                  Array.isArray(value) ? accept(normalizeStringArray(value)) : reject
            ),
            terminalShell: (value) => {
                  if (!isString(value)) return reject;
                  const shell = normalizeTerminalShell(value);
                  return shell ? accept(shell) : reject;
            },
            terminalLoginShells: (value) => {
                  if (!Array.isArray(value)) return reject;
                  return accept([...new Set(value
                        .filter(isString)
                        .map((shell) => normalizeTerminalShell(shell))
                        .filter((shell) => shell !== null))]);
            },
            recentEfforts: (value) => {
                  if (!isNonNullObject(value) || Array.isArray(value)) return reject;
                  const result: Record<string, string[]> = {};
                  const seenKeys = new Set();
                  let count = 0;
                  for (const [rawKey, rawVariants] of Object.entries(value)) {
                        const key = rawKey.trim();
                        if (!key || seenKeys.has(key)) continue;
                        if (!Array.isArray(rawVariants)) continue;
                        const variants = [];
                        const seenVariants = new Set();
                        for (const rawVariant of rawVariants) {
                              const variant = isString(rawVariant) ? rawVariant.trim() : '';
                              if (!variant || seenVariants.has(variant)) continue;
                              seenVariants.add(variant);
                              variants.push(variant);
                              if (variants.length >= RECENT_EFFORTS_MAX_VARIANTS_PER_KEY) break;
                        }
                        if (variants.length === 0) continue;
                        seenKeys.add(key);
                        result[key] = variants;
                        count += 1;
                        if (count >= RECENT_EFFORTS_MAX_KEYS) break;
                  }
                  return count > 0 ? accept(jsonRecordOf(result)) : reject;
            },
            lastUsedEfforts: (value) => {
                  const parsed = lastUsedEffortsSchema.safeParse(value);
                  if (!parsed.success) return reject;
                  const result: Record<string, string | null> = {};
                  const seenKeys = new Set();
                  let count = 0;
                  for (const [rawKey, effort] of Object.entries(parsed.data)) {
                        const key = rawKey.trim();
                        if (!key || seenKeys.has(key)) continue;
                        if (effort === undefined) continue;
                        seenKeys.add(key);
                        result[key] = effort;
                        count += 1;
                        if (count >= LAST_USED_EFFORTS_MAX_KEYS) break;
                  }
                  return count > 0 ? accept(jsonRecordOf(result)) : reject;
            },
            shortcutOverrides: (value) => {
                  const record = z.record(z.string(), z.unknown()).safeParse(value);
                  if (!record.success) return reject;
                  if (!isNonNullObject(value) || Array.isArray(value)) return reject;
                  const result: Record<string, string> = {};
                  for (const [rawKey, rawValue] of Object.entries(value)) {
                        const key = rawKey.trim();
                        const combo = isString(rawValue) ? rawValue.trim() : '';
                        if (!key || !combo) continue;
                        result[key.slice(0, SHORTCUT_OVERRIDE_KEY_MAX_LENGTH)] = combo.slice(0, SHORTCUT_OVERRIDE_VALUE_MAX_LENGTH);
                  }
                  return accept(jsonRecordOf(result));
            },
            favoriteModels: (value) => {
                  const models = sanitizeModelRefs(value, 64);
                  return models ? acceptJsonEntries(models) : reject;
            },
            recentModels: (value) => {
                  const models = sanitizeModelRefs(value, 16);
                  return models ? acceptJsonEntries(models) : reject;
            },
            hiddenModels: (value) => {
                  const models = sanitizeModelRefs(value, HIDDEN_MODELS_MAX);
                  return models ? acceptJsonEntries(models) : reject;
            },
            customProviderIcons: (value) => {
                  const record = z.record(z.string(), z.unknown()).safeParse(value);
                  if (!record.success) return reject;
                  const result: z.infer<typeof customProviderIconsSchema> = {};
                  for (const [providerID, icon] of Object.entries(record.data).slice(0, CUSTOM_PROVIDER_ICONS_MAX)) {
                        const entry = customProviderIconsSchema.safeParse({ [providerID]: icon });
                        if (entry.success) Object.assign(result, entry.data);
                  }
                  return accept(jsonRecordOf(result));
            },
            customProviderLogos: (value) => {
                  const record = z.record(z.string(), z.unknown()).safeParse(value);
                  if (!record.success) return reject;
                  const result: z.infer<typeof customProviderLogosSchema> = {};
                  for (const [providerID, logo] of Object.entries(record.data).slice(0, CUSTOM_PROVIDER_ICONS_MAX)) {
                        const entry = customProviderLogosSchema.safeParse({ [providerID]: logo });
                        if (entry.success) Object.assign(result, entry.data);
                  }
                  return accept(jsonRecordOf(result));
            },
            skillCatalogs: (value) => {
                  const catalogs = sanitizeSkillCatalogs(value);
                  return catalogs ? acceptJsonEntries(catalogs) : reject;
            },
            notificationTemplates: (value) => {
                  if (!isNonNullObject(value)) return reject;
                  const parsed = jsonPassthroughSchema.safeParse(value);
                  return parsed.success ? accept(parsed.data) : reject;
            },
            lastSelectedModel: (value) => {
                  const parsed = lastSelectedModelSchema.safeParse(value);
                  return parsed.success ? accept(parsed.data) : reject;
            },
            clearableString: (value) => {
                  const parsed = z.string().trim().safeParse(value);
                  if (!parsed.success) return reject;
                  return accept(parsed.data.length > 0 ? parsed.data : CLEARED);
            },
            desktopWindowControlsPosition: (value) => {
                  if (!isString(value)) return reject;
                  const mode = value.trim();
                  if (mode === 'auto' || mode === 'right') return accept('right');
                  if (mode === 'left') return accept('left');
                  return reject;
            },
            sttProvider: (value) => {
                  if (!isString(value)) return reject;
                  const provider = value.trim();
                  if (provider === 'local' || provider === 'openai-compatible') return accept(provider);
                  if (provider === 'server') return accept('openai-compatible');
                  if (provider === 'browser' || provider === 'wasm') return accept('local');
                  return reject;
            },
            activityRenderMode: (value) => {
                  const mode = z.string().trim().pipe(z.enum(['collapsed', 'text', 'grouped', 'summary'])).safeParse(value);
                  if (!mode.success) return reject;
                  return accept(mode.data === 'text' ? 'grouped' : mode.data);
            },
            pwaAppName: (value) => {
                  if (!isString(value)) return reject;
                  const normalized = value.trim().replace(/\s+/g, ' ');
                  if (!normalized) return accept('');
                  return accept(normalized.slice(0, PWA_APP_NAME_MAX_LENGTH));
            },
            pwaOrientation: (value) => {
                  if (!isString(value)) return reject;
                  const normalized = value.trim();
                  return accept(PWA_ORIENTATION_VALUES.has(normalized) ? normalized : 'system');
            },
            positiveNumber: (value) => {
                  const amount = z.number().positive().safeParse(value);
                  return amount.success ? accept(amount.data) : reject;
            },
      };

      return handlers;
};

const acceptSidebarPageIds = (value: RawValue): CustomValidationResult => {
      if (!Array.isArray(value)) return reject;
      const schema = z.string().trim().min(1).max(128);
      return accept([...new Set(value.flatMap((entry) => {
            const parsed = schema.safeParse(entry);
            return parsed.success ? [parsed.data] : [];
      }))]);
};
