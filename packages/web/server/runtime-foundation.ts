import type { createRuntimeHostAgent } from './runtime-agent-assembly.js';
import type { Response } from './lib/shared/http-contracts.js';
import type { ScheduledTaskEventClient } from './lib/scheduled-tasks/routes.js';
import type { StreamSocket } from './lib/event-stream/contracts.js';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import http2 from 'node:http2';
import { createManagedTunnelConfigRuntime } from './lib/tunnels/managed-config.js';
import { allowsLocalDevOrigins, createRequestSecurityRuntime } from './lib/security/request-security.js';
import { normalizeOptionalPath, normalizeTunnelMode, normalizeTunnelProvider } from './lib/tunnels/types.js';
import { createGlobalUiEventBroadcaster } from './lib/event-stream/index.js';
import { createProjectDirectoryRuntime } from './lib/projects/project-directory-runtime.js';
import { createSettingsHelpers } from './lib/settings/settings-helpers.js';
import { createThemeRuntime } from './lib/appearance/theme-runtime.js';
import { createSettingsRuntime } from './lib/settings/settings-runtime.js';
import type { createMessageSearchRuntime } from './lib/message-search/runtime.js';
import { createNotificationEmitterRuntime } from './lib/notifications/emitter-runtime.js';
import { createPushRuntime } from './lib/notifications/push-runtime.js';
import { createApnsRuntime } from './lib/notifications/apns-runtime.js';
import { createWorktreeBootstrapStore } from './lib/git/worktree-bootstrap-storage.js';
import { createRelayKeyStore } from './lib/relay/key-store.js';
import { createRuntimeSettingsNormalization, type resolveRuntimeConfig } from './runtime-config.js';

interface FoundationCallbacks {
 getMessageSearch: () => ReturnType<typeof createMessageSearchRuntime>;
 getHostAgent: () => ReturnType<typeof createRuntimeHostAgent>;
 clearPendingPushBadge: () => void;
}

export interface RuntimeFoundation {
 config: ReturnType<typeof resolveRuntimeConfig>;
 fsPromises: typeof fs.promises;
 uiNotificationClients: Set<Response>;
 uiNotificationWsClients: Set<StreamSocket>;
 uiOhPiChamberEventClients: Set<ScheduledTaskEventClient>;
 settingsNormalizationRuntime: ReturnType<typeof createRuntimeSettingsNormalization>;
 themeRuntime: ReturnType<typeof createThemeRuntime>;
 worktreeBootstrapStore: ReturnType<typeof createWorktreeBootstrapStore>;
 managedTunnelConfigRuntime: ReturnType<typeof createManagedTunnelConfigRuntime>;
 settingsHelpers: ReturnType<typeof createSettingsHelpers>;
 projectDirectoryRuntime: ReturnType<typeof createProjectDirectoryRuntime>;
 settingsRuntime: ReturnType<typeof createSettingsRuntime>;
 requestSecurityRuntime: ReturnType<typeof createRequestSecurityRuntime>;
 pushRuntime: ReturnType<typeof createPushRuntime>;
 updateUiVisibility: ReturnType<typeof createPushRuntime>['updateUiVisibility'];
 relayKeyStore: ReturnType<typeof createRelayKeyStore>;
 apnsRuntime: ReturnType<typeof createApnsRuntime>;
 notificationEmitterRuntime: ReturnType<typeof createNotificationEmitterRuntime>;
 broadcastGlobalUiEvent: ReturnType<typeof createGlobalUiEventBroadcaster>;
 broadcastOhPiChamberUiEvent: ReturnType<typeof createGlobalUiEventBroadcaster>;
}

export function createRuntimeFoundation(
 config: RuntimeFoundation['config'],
 { getMessageSearch, getHostAgent, clearPendingPushBadge }: FoundationCallbacks,
): RuntimeFoundation {
 const {
  ENV_DESKTOP_NOTIFY, OHPICHAMBER_USER_THEMES_DIR, OHPICHAMBER_CHATS_DIR, OHPICHAMBER_DATA_DIR,
  SETTINGS_FILE_PATH, PUSH_SUBSCRIPTIONS_FILE_PATH, APNS_TOKENS_FILE_PATH,
  CLOUDFLARE_MANAGED_REMOTE_TUNNELS_FILE_PATH, CLOUDFLARE_LEGACY_NAMED_TUNNELS_FILE_PATH,
 } = config;
 const DESKTOP_NOTIFY_PREFIX = '[OhPiChamberDesktopNotify] ';
 const uiNotificationClients = new Set<Response>();
 const uiNotificationWsClients = new Set<StreamSocket>();
 const uiOhPiChamberEventClients = new Set<ScheduledTaskEventClient>();

 const fsPromises = fs.promises;

 const settingsNormalizationRuntime = createRuntimeSettingsNormalization(process);

 const {
  normalizeDirectoryPath,
  normalizePathForPersistence,
  normalizeSettingsPaths,
  normalizeTunnelBootstrapTtlMs,
  normalizeTunnelSessionTtlMs,
  normalizeManagedRemoteTunnelHostname,
  normalizeManagedRemoteTunnelPresets,
  normalizeManagedRemoteTunnelPresetTokens,
  normalizeStringArray,
  sanitizeModelRefs,
  sanitizeSkillCatalogs,
  sanitizeProjects,
  refreshCanonicalPaths,
 } = settingsNormalizationRuntime;

 const MAX_THEME_JSON_BYTES = 512 * 1024;

 const themeRuntime = createThemeRuntime({
  fsPromises,
  path,
  themesDir: OHPICHAMBER_USER_THEMES_DIR,
  maxThemeJsonBytes: MAX_THEME_JSON_BYTES,
  logger: console,
 });

 const CLOUDFLARE_MANAGED_REMOTE_TUNNELS_VERSION = 1;
 const worktreeBootstrapStore = createWorktreeBootstrapStore({
  filePath: path.join(OHPICHAMBER_DATA_DIR, 'git-worktree-bootstrap.json'),
  fsImpl: fsPromises,
 });

 const managedTunnelConfigRuntime = createManagedTunnelConfigRuntime({
  fsPromises,
  path,
  normalizeManagedRemoteTunnelHostname,
  normalizeManagedRemoteTunnelPresets,
  constants: {
   CLOUDFLARE_MANAGED_REMOTE_TUNNELS_FILE_PATH,
   CLOUDFLARE_LEGACY_NAMED_TUNNELS_FILE_PATH,
   CLOUDFLARE_MANAGED_REMOTE_TUNNELS_VERSION,
  },
 });

 const settingsHelpers = createSettingsHelpers({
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
 });

 const { sanitizeSettingsUpdate, mergePersistedSettings, formatSettingsResponse } = settingsHelpers;

 const projectDirectoryRuntime = createProjectDirectoryRuntime({
  fsPromises,
  path,
  normalizeDirectoryPath,
  getReadSettingsFromDiskMigrated: () => readSettingsFromDiskMigrated,
  sanitizeProjects,
 });

 const { resolveDirectoryCandidate } = projectDirectoryRuntime;
 const { syncManagedRemoteTunnelConfigWithPresets, upsertManagedRemoteTunnelToken } = managedTunnelConfigRuntime;

 const settingsRuntime = createSettingsRuntime({
  fsPromises,
  path,
  crypto,
  SETTINGS_FILE_PATH,
  sanitizeProjects,
  sanitizeSettingsUpdate,
  mergePersistedSettings,
  normalizeSettingsPaths,
  refreshCanonicalPaths,
  normalizeStringArray,
  formatSettingsResponse,
  resolveDirectoryCandidate,
  managedChatsRoot: OHPICHAMBER_CHATS_DIR,
  normalizeManagedRemoteTunnelHostname,
  normalizeManagedRemoteTunnelPresets,
  normalizeManagedRemoteTunnelPresetTokens,
  syncManagedRemoteTunnelConfigWithPresets,
  upsertManagedRemoteTunnelToken,
  onMessageSearchEnabledChanged: (enabled) => getMessageSearch().setEnabled(enabled),
  onMessageSearchReasoningChanged: (enabled) => getMessageSearch().setReasoningEnabled(enabled),
  onPermissionDefaultModeChanged: () => {
   void getHostAgent().service.request('/internal/permission-mode/reconsider', { method: 'POST' })
    .catch((error) => console.warn('[permission-auto-accept] default mode push failed:', error instanceof Error ? error.message : String(error)));
  },
 });

 const { readSettingsFromDiskMigrated, readSettingsFromDiskStrict } = settingsRuntime;

 const requestSecurityRuntime = createRequestSecurityRuntime({
  readSettingsFromDiskMigrated,
  allowLocalDevOrigins: allowsLocalDevOrigins(process.env),
 });

 const pushRuntime = createPushRuntime({
  fsPromises,
  path,
  loadWebPush: () => import('web-push').then((module) => module.default),
  PUSH_SUBSCRIPTIONS_FILE_PATH,
  readSettingsFromDiskMigrated,
  updateSettingsFromDisk: settingsRuntime.updateSettingsFromDisk,
 });

 const updateUiVisibility: typeof pushRuntime.updateUiVisibility = (token, visible, platform, windowId) => {
  if (visible === true) clearPendingPushBadge();
  return pushRuntime.updateUiVisibility(token, visible, platform, windowId);
 };

 const relayKeyStore = createRelayKeyStore({
  fsPromises,
  path,
  dataDir: OHPICHAMBER_DATA_DIR,
  readSettingsFromDiskMigrated,
  readSettingsStrict: readSettingsFromDiskStrict,
  updateSettingsFromDisk: settingsRuntime.updateSettingsFromDisk,
 });

 const apnsRuntime = createApnsRuntime({
  fsPromises,
  path,
  crypto,
  http2,
  APNS_TOKENS_FILE_PATH,
  readSettingsFromDiskMigrated,
  relayKeyStore,
 });

 const notificationEmitterRuntime = createNotificationEmitterRuntime({
  process,
  getDesktopNotifyEnabled: () => ENV_DESKTOP_NOTIFY,
  desktopNotifyPrefix: DESKTOP_NOTIFY_PREFIX,
  getUiNotificationClients: () => uiNotificationClients,
  getOhPiChamberEventClients: () => uiOhPiChamberEventClients,
  getBroadcastGlobalUiEvent: () => broadcastGlobalUiEvent,
 });

 const { writeSseEvent } = notificationEmitterRuntime;
 const broadcastGlobalUiEvent = createGlobalUiEventBroadcaster({
  sseClients: uiNotificationClients,
  wsClients: uiNotificationWsClients,
  writeSseEvent,
 });

 const broadcastOhPiChamberUiEvent = createGlobalUiEventBroadcaster({
  sseClients: uiOhPiChamberEventClients,
  wsClients: uiNotificationWsClients,
  writeSseEvent,
 });

 return {
  config, fsPromises, uiNotificationClients, uiNotificationWsClients, uiOhPiChamberEventClients,
  settingsNormalizationRuntime, themeRuntime, worktreeBootstrapStore, managedTunnelConfigRuntime,
  settingsHelpers, projectDirectoryRuntime, settingsRuntime, requestSecurityRuntime, pushRuntime,
  updateUiVisibility, relayKeyStore, apnsRuntime, notificationEmitterRuntime, broadcastGlobalUiEvent,
  broadcastOhPiChamberUiEvent,
 };
}
