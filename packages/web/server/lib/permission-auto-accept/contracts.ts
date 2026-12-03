import type { JsonValue } from '../shared/json-values.js';
import type { PermissionMode } from './modes.js';

export interface PermissionPolicy {
  sessions: Partial<Record<string, PermissionMode>>;
  revision: number;
}

export interface PermissionPolicySnapshot {
  sessions: Record<string, boolean>;
  modes: PermissionPolicy['sessions'];
  revision: number;
}

export interface PermissionSettings {
  permissionAutoAccept?: JsonValue;
  permissionDefaultMode?: JsonValue;
}

export type PermissionDirectory = JsonValue | undefined;
export type PermissionOutcome = 'ignored' | 'replied' | 'failed';

export type PermissionUiEvent =
  | { type: 'ohpichamber:permission-auto-accept.updated'; properties: PermissionPolicySnapshot };

export interface PermissionAutoAcceptOptions {
  readSettingsFromDiskMigrated: () => Promise<PermissionSettings | null | undefined>;
  persistSettings: (changes: { permissionAutoAccept: PermissionPolicy }) => Promise<PermissionSettings | void>;
  broadcastGlobalUiEvent?: ((event: PermissionUiEvent) => void) | undefined;
  onSessionPolicyChanged?: ((sessionId: string, mode: PermissionMode, directory: PermissionDirectory) => Promise<void> | void) | null | undefined;
  resolveSessionParent?: ((sessionId: string, directory?: PermissionDirectory) => Promise<string | null | undefined> | string | null | undefined) | undefined;
  resolveLegacyEnabledMode?: (() => Promise<PermissionMode>) | undefined;
}
