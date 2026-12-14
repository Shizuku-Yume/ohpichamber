import { z } from 'zod';

import { createRequire } from 'node:module';

import { isOverviewFeatureAvailable } from '../overview/feature-flag.js';

const isWorkflowFeatureAvailable = () => true;

import { isBoolean, isPlainOrNullPrototypeObject, isString } from '../shared/object-guards.js';

import type { JsonValue } from '../shared/json-values.js';

import { validateSettingsValue, isGenericValidationKind, type ValidationDescriptor } from './settings-validation.js';
import { createCustomValidationHandlers, CLEARED, type SettingsCustomValidationDependencies, type CustomValidationHandler } from './settings-custom-validation.js';
import { keepOmittedBuiltinSections, sanitizeSidebarSections } from './settings-sidebar.js';
import { sessionWorkResponseFields } from './settings-session-work.js';
import { keepOrderedSessionCostAmounts } from './settings-session-limits.js';

const settingsDocumentSchema = z.looseObject({});

export type SettingsDocument = z.infer<typeof settingsDocumentSchema>;

const hasSettingsFields = (value: unknown): value is { [key: string]: JsonValue | undefined } => Boolean(value && typeof value === 'object');


export interface SettingsRegistrySnapshotField {
      computed?: boolean;
      local?: boolean;
      owner?: string;
      secret?: boolean;
      validate?: ValidationDescriptor;
}

const settingsRegistry: { fields: Record<string, SettingsRegistrySnapshotField> } = createRequire(import.meta.url)('./settings-registry.json');

export type SettingsHelpersDependencies = SettingsCustomValidationDependencies & {
      settingsRegistryFields?: Record<string, SettingsRegistrySnapshotField>;
};

const SECRET_SETTINGS_KEYS = Object.freeze(
      Object.entries(settingsRegistry.fields)
            .filter(([, field]) => field.secret === true)
            .map(([key]) => key),
);

import {
      DEFAULT_INPUT_HISTORY_LIMIT,
      DEFAULT_INPUT_HISTORY_SCOPE,
      isInputHistoryLimit,
      isInputHistoryScope,
} from './input-history-scope.js';

export interface AppNameFields {
      pwaAppName?: string;
}

export interface DesktopSettingsFields {
      desktopLanAccessActive?: boolean;
      desktopLanAccessBlockedReason?: 'missing-password' | null;
}

export type SanitizedSettings = { [key: string]: JsonValue | undefined };

export const isMessageSearchEnabled = (settings: SettingsDocument | null | undefined) => settings?.messageSearchEnabled !== false;

export const createSettingsHelpers = (dependencies: SettingsHelpersDependencies) => {
      const customHandlers = createCustomValidationHandlers(dependencies);
      const registryFields = dependencies.settingsRegistryFields ?? settingsRegistry.fields;
      const persistableEntries = Object.entries(registryFields)
            .filter(([, field]) => !field.computed && !field.local && field.owner !== 'desktop-shell')
            .map(([key, field]) => [key, field] as const);
      const isPersistableKey = (key: string) => {
            const field = registryFields[key];
            if (!field) return false;
            if (field.computed || field.local) return false;
            if (field.owner === 'desktop-shell') return false;
            return true;
      };

      const normalizePwaAppName = (value: SettingsDocument[string], fallback = '') => {
            if (!isString(value)) {
                  return fallback;
            }
            const normalized = value.trim().replace(/\s+/g, ' ');
            if (!normalized) {
                  return fallback;
            }
            return normalized.slice(0, 64);
      };

      const normalizePwaOrientation = (value: SettingsDocument[string], fallback = 'system') => {
            if (!isString(value)) {
                  return fallback;
            }
            const normalized = value.trim();
            if (normalized === 'system' || normalized === 'portrait' || normalized === 'landscape') {
                  return normalized;
            }
            return fallback;
      };

      function normalizeMobileKeyboardMode(value: SettingsDocument[string], fallback: string): string;
      function normalizeMobileKeyboardMode(value: SettingsDocument[string], fallback?: string | null): string | null;
      function normalizeMobileKeyboardMode(value: SettingsDocument[string], fallback: string | null = 'native'): string | null {
            if (!isString(value)) {
                  return fallback;
            }
            const normalized = value.trim();
            if (normalized === 'native' || normalized === 'resize-content') {
                  return normalized;
            }
            return fallback;
      }

      const sanitizeOne = (
            key: string,
            descriptor: ValidationDescriptor,
            handler: CustomValidationHandler | undefined,
            candidate: SanitizedSettings,
            result: SanitizedSettings,
      ) => {
            const value = candidate[key];
            const usageMap = key === 'usageSelectedModels' || key === 'usageExpandedFamilies';
            if (usageMap || key === 'recentEfforts' || key === 'lastUsedEfforts') {
                  if (!isPlainOrNullPrototypeObject(value)) return;
                  const entries = Object.values(value);
                  if (entries.length === 0 || (usageMap && entries.every((list) => Array.isArray(list) && list.length === 0))) {
                        result[key] = {};
                        return;
                  }
            }
            if (handler) {
                  const outcome = handler(value, { candidate, result });
                  if (!outcome.handled) return;
                  result[key] = outcome.value === CLEARED ? undefined : outcome.value;
                  return;
            }
            const validated = validateSettingsValue(descriptor, value);
            if (validated === undefined) return;
            result[key] = validated;
      };

      const sanitizeSettingsUpdate = (payload: JsonValue | SettingsDocument | undefined) => {
            if (!hasSettingsFields(payload)) {
                  return {};
            }

            const candidate = payload;
            const result: SanitizedSettings = {};

            for (const [key, field] of persistableEntries) {
                  const descriptor = field.validate;
                  if (!descriptor) continue;
                  if (!Object.prototype.hasOwnProperty.call(candidate, key)) {
                        if (!(key === 'followUpBehavior' && Object.prototype.hasOwnProperty.call(candidate, 'queueModeEnabled'))) continue;
                  }
                  if (descriptor.kind === 'custom') {
                        const handler = customHandlers[descriptor.name ?? ''];
                        if (!handler) continue;
                        sanitizeOne(key, descriptor, handler, candidate, result);
                  } else if (isGenericValidationKind(descriptor.kind)) {
                        sanitizeOne(key, descriptor, undefined, candidate, result);
                  }
            }

            const costAmounts = z.looseObject({
                  sessionCostWarnThreshold: z.number(),
                  sessionCostCriticalThreshold: z.number(),
            }).safeParse(result);
            if (costAmounts.success && costAmounts.data.sessionCostWarnThreshold >= costAmounts.data.sessionCostCriticalThreshold) {
                  delete result.sessionCostWarnThreshold;
                  delete result.sessionCostCriticalThreshold;
            }

            for (const key of Object.keys(result)) {
                  if (!isPersistableKey(key)) {
                        Reflect.deleteProperty(result, key);
                  }
            }

            return result;
      };

      const mergePersistedSettings = (current: SettingsDocument, changes: SettingsDocument): SettingsDocument => {
            const merged: SettingsDocument = { ...current, ...changes };
            delete merged.defaultAgent;
            delete merged.sessionWorkKeepInGroup;
            delete merged.messageStreamTransport;
            if (Array.isArray(merged.projects)) {
                  merged.projects = merged.projects.map((proj) => {
                        if (!hasSettingsFields(proj) || !('defaultAgent' in proj)) return proj;
                        const copy = { ...proj };
                        delete copy.defaultAgent;
                        return copy;
                  });
            }
            if (Array.isArray(changes.sidebarSections) && Array.isArray(current.sidebarSections)) {
                  merged.sidebarSections = keepOmittedBuiltinSections(sanitizeSidebarSections(current.sidebarSections), changes.sidebarSections);
            }
            keepOrderedSessionCostAmounts(current, merged);
            return merged;
      };

      const formatSettingsResponse = (settings: SettingsDocument) => {
            const sanitized = sanitizeSettingsUpdate(settings);
            for (const key of SECRET_SETTINGS_KEYS) {
                  Reflect.deleteProperty(sanitized, key);
            }
            const hasManagedRemoteTunnelToken = isString(settings?.managedRemoteTunnelToken) && settings.managedRemoteTunnelToken.trim().length > 0;
            const hasDesktopUiPassword = isString(settings?.desktopUiPassword) && settings.desktopUiPassword.trim().length > 0;
            const pwaAppName = normalizePwaAppName(settings?.pwaAppName, '');
            const pwaOrientation = normalizePwaOrientation(settings?.pwaOrientation, 'system');
            const mobileKeyboardMode = normalizeMobileKeyboardMode(settings?.mobileKeyboardMode, 'native');
            const inputHistoryScope = isInputHistoryScope(sanitized.inputHistoryScope) ? sanitized.inputHistoryScope : DEFAULT_INPUT_HISTORY_SCOPE;
            const inputHistoryLimit = isInputHistoryLimit(sanitized.inputHistoryLimit) ? sanitized.inputHistoryLimit : DEFAULT_INPUT_HISTORY_LIMIT;

            const response: SanitizedSettings & AppNameFields & DesktopSettingsFields & {
                  hasManagedRemoteTunnelToken: boolean;
                  hasDesktopUiPassword: boolean;
                  overviewFeatureAvailable: boolean;
                  agentWorkflowFeatureAvailable: boolean;
                  pwaOrientation: string;
                  mobileKeyboardMode: string;
                  inputHistoryScope: 'session' | 'global';
                  inputHistoryLimit: number;
                  pinnedDirectories: string[];
                  sessionWorkIncludesPinned: boolean;
                  collapsibleThinkingBlocks: boolean;
            } = {
                  ...sanitized,
                  hasManagedRemoteTunnelToken,
                  hasDesktopUiPassword,
                  overviewFeatureAvailable: isOverviewFeatureAvailable(),
                  agentWorkflowFeatureAvailable: isWorkflowFeatureAvailable(),
                  pwaOrientation,
                  mobileKeyboardMode,
                  inputHistoryScope,
                  inputHistoryLimit,
                  pinnedDirectories: dependencies.normalizeStringArray(settings.pinnedDirectories),
                  ...sessionWorkResponseFields(sanitized),
                  collapsibleThinkingBlocks:
                        isBoolean(settings.collapsibleThinkingBlocks)
                              ? settings.collapsibleThinkingBlocks
                              : isBoolean(sanitized.collapsibleThinkingBlocks)
                                    ? sanitized.collapsibleThinkingBlocks
                                    : true,
            };

            if (pwaAppName) {
                  response.pwaAppName = pwaAppName;
            }
            if (process.env.OHPICHAMBER_RUNTIME === 'desktop') {
                  response.desktopLanAccessActive = process.env.OHPICHAMBER_DESKTOP_LAN_ACCESS_ACTIVE === 'true';
                  response.desktopLanAccessBlockedReason =
                        process.env.OHPICHAMBER_DESKTOP_LAN_ACCESS_BLOCKED_REASON === 'missing-password'
                              ? process.env.OHPICHAMBER_DESKTOP_LAN_ACCESS_BLOCKED_REASON
                              : null;
            }

            return response;
      };

      return {
            normalizePwaAppName,
            normalizePwaOrientation,
            normalizeMobileKeyboardMode,
            sanitizeSettingsUpdate,
            mergePersistedSettings,
            formatSettingsResponse,
      };
};


export type FormattedSettings = ReturnType<ReturnType<typeof createSettingsHelpers>['formatSettingsResponse']>;
