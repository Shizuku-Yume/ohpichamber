import type * as nodeCrypto from 'node:crypto';
import type * as nodeFsPromises from 'node:fs/promises';
import type * as nodePath from 'node:path';
import type { createProjectDirectoryRuntime } from '../projects/project-directory-runtime.js';
import type { createManagedTunnelConfigRuntime } from '../tunnels/managed-config.js';
import type { SettingsDocument, createSettingsHelpers } from './settings-helpers.js';
import type { createSettingsNormalizationRuntime } from './settings-normalization-runtime.js';

type SettingsHelpers = ReturnType<typeof createSettingsHelpers>;
type SettingsNormalization = ReturnType<typeof createSettingsNormalizationRuntime>;
type ManagedTunnelConfig = ReturnType<typeof createManagedTunnelConfigRuntime>;
type ProjectDirectory = ReturnType<typeof createProjectDirectoryRuntime>;

export interface SettingsRuntimeDependencies {
  fsPromises: Pick<typeof nodeFsPromises, 'access' | 'chmod' | 'copyFile' | 'mkdir' | 'open' | 'readFile' | 'readdir' | 'realpath' | 'rename' | 'rm' | 'stat' | 'writeFile'>;
  path: Pick<typeof nodePath, 'basename' | 'dirname' | 'isAbsolute' | 'join' | 'relative' | 'sep'>;
  crypto: Pick<typeof nodeCrypto, 'createHash'>;
  SETTINGS_FILE_PATH: string;
  sanitizeProjects: SettingsNormalization['sanitizeProjects'];
  sanitizeSettingsUpdate: SettingsHelpers['sanitizeSettingsUpdate'];
  mergePersistedSettings: SettingsHelpers['mergePersistedSettings'];
  normalizeSettingsPaths: SettingsNormalization['normalizeSettingsPaths'];
  refreshCanonicalPaths?: (...documents: SettingsDocument[]) => Promise<void>;
  normalizeStringArray: SettingsNormalization['normalizeStringArray'];
  formatSettingsResponse: SettingsHelpers['formatSettingsResponse'];
  resolveDirectoryCandidate: ProjectDirectory['resolveDirectoryCandidate'];
  managedChatsRoot?: string | null;
  normalizeManagedRemoteTunnelHostname: SettingsNormalization['normalizeManagedRemoteTunnelHostname'];
  normalizeManagedRemoteTunnelPresets: SettingsNormalization['normalizeManagedRemoteTunnelPresets'];
  normalizeManagedRemoteTunnelPresetTokens: SettingsNormalization['normalizeManagedRemoteTunnelPresetTokens'];
  syncManagedRemoteTunnelConfigWithPresets: ManagedTunnelConfig['syncManagedRemoteTunnelConfigWithPresets'];
  upsertManagedRemoteTunnelToken: ManagedTunnelConfig['upsertManagedRemoteTunnelToken'];
  onMessageSearchEnabledChanged?: (enabled: boolean) => void;
  onMessageSearchReasoningChanged?: (enabled: boolean) => void;
  onPermissionDefaultModeChanged?: () => void;
}

export const isObjectLike = (value: unknown): value is SettingsDocument => Boolean(value && typeof value === 'object');
export const hasErrorCode = (value: unknown): value is { code?: unknown } => Boolean(value && typeof value === 'object');
