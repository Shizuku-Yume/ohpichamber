import { z } from 'zod';

import { migratePermissionMode } from '../permission-auto-accept/modes.js';
import type { PermissionMode } from '../permission-auto-accept/modes.js';
import { isBoolean, isString } from '../shared/object-guards.js';
import { PROVIDER_LOGO_MIMES } from '../appearance/provider-logo-routes.js';
import type { NormalizedProject, NormalizedModelRef, NormalizedSkillCatalog, ManagedRemoteTunnelPreset } from './settings-normalization-runtime.js';
import { sanitizeSidebarSections } from './settings-sidebar.js';

const hasSettingsFields = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object');

const isNumber = (value: unknown): value is number => typeof value === 'number';

const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

export interface SettingsCustomValidationDependencies {
      normalizePathForPersistence: (value: string) => string;
      normalizeTunnelBootstrapTtlMs: (value: unknown) => number | null;
      normalizeTunnelSessionTtlMs: (value: unknown) => number;
      normalizeManagedRemoteTunnelHostname: (value: unknown) => string | undefined;
      normalizeManagedRemoteTunnelPresets: (value: unknown) => ManagedRemoteTunnelPreset[] | undefined;
      normalizeManagedRemoteTunnelPresetTokens: (value: unknown) => Record<string, string> | undefined;
      normalizeStringArray: (input: unknown) => string[];
      sanitizeModelRefs: (input: unknown, limit: number) => NormalizedModelRef[] | undefined;
      sanitizeSkillCatalogs: (input: unknown) => NormalizedSkillCatalog[] | undefined;
      sanitizeProjects: (input: unknown) => NormalizedProject[] | undefined;
      normalizeTunnelProvider: (value: string | null | undefined) => string;
      normalizeTunnelMode: (value: string | null | undefined) => string;
      normalizeOptionalPath: (value: string) => string;
}

export type CustomValidationContext = {
      candidate: Record<string, unknown>;
      result: Record<string, unknown>;
};

export const CLEARED = Symbol('ohpichamber.settings.cleared');

export type CustomValidationResult =
      | { handled: false }
      | { handled: true; value: unknown };

export type CustomValidationHandler = (
      value: unknown,
      context: CustomValidationContext,
) => CustomValidationResult;

const CUSTOM_PROVIDER_ICONS_MAX = 256;

const HIDDEN_MODELS_MAX = 1024;

const TERMINAL_SHELL_VALUES = new Set(['auto', 'bash', 'zsh', 'sh', 'fish', 'pwsh', 'powershell', 'cmd', 'dash', 'ksh', 'nu']);

const PWA_ORIENTATION_VALUES = new Set(['system', 'portrait', 'landscape']);

const lastSelectedModelSchema = z.string().trim().min(1).max(512);

const lastUsedEffortsSchema = z.record(z.string(), z.string().trim().min(1).nullable().catch(undefined));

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

const accept = (value: unknown): CustomValidationResult => ({ handled: true, value });

export const createCustomValidationHandlers = (dependencies: SettingsCustomValidationDependencies) => {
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

      const handlers: Record<string, CustomValidationHandler> = {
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
                  return projects ? accept(projects) : reject;
            },
            permissionAutoAccept: (value) => {
                  if (!hasSettingsFields(value) || Array.isArray(value)) return reject;
                  const sessions: Record<string, boolean | PermissionMode> = {};
                  const sourceSessions = value.sessions;
                  if (hasSettingsFields(sourceSessions) && !Array.isArray(sourceSessions)) {
                        for (const [sessionId, mode] of Object.entries(sourceSessions)) {
                              if (sessionId && isBoolean(mode)) sessions[sessionId] = mode;
                              else if (sessionId) { const migrated = migratePermissionMode(mode); if (migrated) sessions[sessionId] = migrated; }
                        }
                  }
                  return accept({
                        sessions,
                        revision: isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0,
                  });
            },
            permissionDefaultMode: (value) => {
                  const migrated = migratePermissionMode(value);
                  return migrated ? accept(migrated) : reject;
            },
            draftStarters: (value) => {
                  if (!Array.isArray(value)) return reject;
                  const seenStarters = new Set();
                  const starters: { type: 'command' | 'skill'; name: string }[] = [];
                  for (const entry of value) {
                        if (!hasSettingsFields(entry)) continue;
                        const type = entry.type === 'command' || entry.type === 'skill' ? entry.type : null;
                        const name = isString(entry.name) ? entry.name.trim() : '';
                        if (!type || !name) continue;
                        const key = `${type}:${name}`;
                        if (seenStarters.has(key)) continue;
                        seenStarters.add(key);
                        starters.push({ type, name });
                  }
                  return accept(starters);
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
                  return accept(trimmed.length > 0 ? normalizeOptionalPath(trimmed) : null);
            },
            managedRemoteTunnelHostname: (value) => {
                  if (!isString(value)) return reject;
                  return accept(normalizeManagedRemoteTunnelHostname(value));
            },
            managedRemoteTunnelToken: (value) => {
                  if (value === null) return accept(null);
                  if (!isString(value)) return reject;
                  return accept(value.trim());
            },
            managedRemoteTunnelPresets: (value) => {
                  const presets = normalizeManagedRemoteTunnelPresets(value);
                  return presets ? accept(presets) : reject;
            },
            managedRemoteTunnelPresetTokens: (value) => {
                  const tokens = normalizeManagedRemoteTunnelPresetTokens(value);
                  return tokens ? accept(tokens) : reject;
            },
            sidebarSections: (value) => (
                  Array.isArray(value) ? accept(sanitizeSidebarSections(value)) : reject
            ),
            sidebarPinLists: (value) => {
                  if (!Array.isArray(value)) return reject;
                  const result: { id: string; name: string }[] = [];
                  const seen = new Set(['pinned']);
                  for (const entry of value) {
                        if (!hasSettingsFields(entry)) continue;
                        const id = isString(entry.id) ? entry.id.trim() : '';
                        const name = isString(entry.name) ? entry.name.trim().slice(0, 60) : '';
                        if (!id || id.length > 64 || !name || seen.has(id) || result.length >= 24) continue;
                        seen.add(id);
                        result.push({ id, name });
                  }
                  return accept(result);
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
                  const shell = value.trim().toLowerCase();
                  return TERMINAL_SHELL_VALUES.has(shell) ? accept(shell) : reject;
            },
            terminalLoginShells: (value) => {
                  if (!Array.isArray(value)) return reject;
                  return accept([...new Set(value
                        .filter(isString)
                        .map((shell) => shell.trim().toLowerCase())
                        .filter((shell) => TERMINAL_SHELL_VALUES.has(shell)))]);
            },
            recentEfforts: (value) => {
                  if (!hasSettingsFields(value) || Array.isArray(value)) return reject;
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
                  return count > 0 ? accept(result) : reject;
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
                  return count > 0 ? accept(result) : reject;
            },
            shortcutOverrides: (value) => {
                  const record = z.record(z.string(), z.unknown()).safeParse(value);
                  if (!record.success) return reject;
                  if (!hasSettingsFields(value) || Array.isArray(value)) return reject;
                  const result: Record<string, string> = {};
                  for (const [rawKey, rawValue] of Object.entries(value)) {
                        const key = rawKey.trim();
                        const combo = isString(rawValue) ? rawValue.trim() : '';
                        if (!key || !combo) continue;
                        result[key.slice(0, SHORTCUT_OVERRIDE_KEY_MAX_LENGTH)] = combo.slice(0, SHORTCUT_OVERRIDE_VALUE_MAX_LENGTH);
                  }
                  return accept(result);
            },
            favoriteModels: (value) => {
                  const models = sanitizeModelRefs(value, 64);
                  return models ? accept(models) : reject;
            },
            recentModels: (value) => {
                  const models = sanitizeModelRefs(value, 16);
                  return models ? accept(models) : reject;
            },
            hiddenModels: (value) => {
                  const models = sanitizeModelRefs(value, HIDDEN_MODELS_MAX);
                  return models ? accept(models) : reject;
            },
            customProviderIcons: (value) => {
                  const record = z.record(z.string(), z.unknown()).safeParse(value);
                  if (!record.success) return reject;
                  const result: z.infer<typeof customProviderIconsSchema> = {};
                  for (const [providerID, icon] of Object.entries(record.data).slice(0, CUSTOM_PROVIDER_ICONS_MAX)) {
                        const entry = customProviderIconsSchema.safeParse({ [providerID]: icon });
                        if (entry.success) Object.assign(result, entry.data);
                  }
                  return accept(result);
            },
            customProviderLogos: (value) => {
                  const record = z.record(z.string(), z.unknown()).safeParse(value);
                  if (!record.success) return reject;
                  const result: z.infer<typeof customProviderLogosSchema> = {};
                  for (const [providerID, logo] of Object.entries(record.data).slice(0, CUSTOM_PROVIDER_ICONS_MAX)) {
                        const entry = customProviderLogosSchema.safeParse({ [providerID]: logo });
                        if (entry.success) Object.assign(result, entry.data);
                  }
                  return accept(result);
            },
            skillCatalogs: (value) => {
                  const catalogs = sanitizeSkillCatalogs(value);
                  return catalogs ? accept(catalogs) : reject;
            },
            notificationTemplates: (value) => (
                  hasSettingsFields(value) ? accept(value) : reject
            ),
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

const acceptSidebarPageIds = (value: unknown): CustomValidationResult => {
      if (!Array.isArray(value)) return reject;
      const schema = z.string().trim().min(1).max(128);
      return accept([...new Set(value.flatMap((entry) => {
            const parsed = schema.safeParse(entry);
            return parsed.success ? [parsed.data] : [];
      }))]);
};
