import { isString } from './lib/shared/object-guards.js';
import type { Application } from './lib/shared/http-contracts.js';
import type { FormattedSettings, SettingsDocument } from './lib/settings/settings-helpers.js';
import express from 'express';
import path from 'path';
import type http from 'http';
import os from 'os';
import crypto from 'crypto';
import { spawn } from 'node:child_process';
import type { createUiAuth } from './lib/ui-auth/ui-auth.js';
import { isNetworkExposedBindHost, resolveDirectLanCandidates } from './lib/security/bind-host.js';
import { createFsSearchRuntime as createFsSearchRuntimeFactory } from './lib/fs/search.js';
import { createSettingsFolderWatch } from './lib/server-frame/feature-folder-watches.js';
import { preferencesFilePathFor } from './lib/settings/settings-files.js';
import { registerSettingsRoutes } from './lib/host/settings-routes.js';
import { resolvePrimaryWorktreeRoot, resolveWorktreeTopLevel } from './lib/git/repository-reads.js';
import { createDevServerScanner } from './lib/dev-servers/routes.js';
import { createDevTunnelRuntime } from './lib/dev-tunnel/runtime.js';
import { registerBrowserControlRoutes } from './lib/browser-control/routes.js';
import { registerUploadRoute } from './lib/browser-control/uploads.js';
import { resolveHostToolsFromSettings } from './lib/ohpichamber-control/host-tools.js';
import { isWorkflowFeatureAvailable } from './lib/workflows/routes.js';
import type { RuntimeFoundation } from './runtime-foundation.js';
import type { RuntimeSessions } from './runtime-sessions.js';
import type { RuntimeSessionServices } from './runtime-session-services.js';
import type { RuntimeServerFrame } from './runtime-server-frame.js';
import type { RuntimeControls } from './runtime-controls.js';

interface FeatureRouteOptions {
 app: Application;
 server: http.Server;
 getServer: () => http.Server | null;
 uiAuthController: ReturnType<typeof createUiAuth>;
 uiPassword: string | null;
 tunnelRuntimeContext: ReturnType<RuntimeServerFrame['tunnelWiringRuntime']['initialize']>;
 setSettingsFolderWatch: (watch: ReturnType<typeof createSettingsFolderWatch>) => void;
}

export function registerRuntimeFeatureRoutes(
 foundation: RuntimeFoundation,
 sessions: RuntimeSessions,
 services: RuntimeSessionServices,
 frame: RuntimeServerFrame,
 controls: RuntimeControls,
 { app, server, getServer, uiAuthController, uiPassword, tunnelRuntimeContext, setSettingsFolderWatch }: FeatureRouteOptions,
) {
 const { fsPromises, uiOhPiChamberEventClients, worktreeBootstrapStore, settingsRuntime } = foundation;
 const {
  OHPICHAMBER_USER_CONFIG_ROOT, OHPICHAMBER_CHATS_DIR, OHPICHAMBER_DATA_DIR, SETTINGS_FILE_PATH,
 } = foundation.config;
 const { normalizeDirectoryPath, sanitizeSkillCatalogs, sanitizeProjects } = foundation.settingsNormalizationRuntime;
 const { readCustomThemesFromDisk, saveImportedTheme, deleteImportedTheme } = foundation.themeRuntime;
 const { formatSettingsResponse } = foundation.settingsHelpers;
 const { validateDirectoryPath, resolveProjectDirectory } = foundation.projectDirectoryRuntime;
 const { readSettingsFromDiskMigrated, readSettingsFromDisk, persistSettings } = foundation.settingsRuntime;
 const { rejectWebSocketUpgrade, isRequestOriginAllowed } = foundation.requestSecurityRuntime;
 const { writeSseEvent } = foundation.notificationEmitterRuntime;
 const {
  hostAgentRuntime, worktreeLeaseControl, resolveCredential, resolveQuotaSelection, listQuotaSelections,
  readNativeReports, listQueueScopes, sessionWorktreeMoveBridge, ohPiChamberSessionService,
 } = sessions;
 const { sessionFoldersStore } = sessions.hostSessionState;
 const {
  projectConfigRuntime, projectContextRuntime, autoReviewRuntime, prWatchRuntime, sessionKnowledgeRuntime,
  globalMessageStreamHub, waitsRuntime, laterPagesRuntime, sharePagesRuntime, receivedPagesRuntime,
  permissionAutoAcceptRuntime, messageQueueRuntime, workflowsModule, messageSearchRuntime,
 } = services;
 const {
  serverUtilsRuntime, environmentStore, listConfiguredProjects, environmentRuntime, featureRoutesRuntime,
 } = frame;
 const {
  scheduledWorktreeBridge, scheduledTasksRuntime, scheduledTaskService, browserClientEvents,
  browserControlBroker, browserUploads, ohPiChamberControlService,
 } = controls;

 registerBrowserControlRoutes(app, { express, broker: browserControlBroker, preferredClient: browserClientEvents.preferredClient });
 registerUploadRoute(app, { store: browserUploads });

 const devServerScanner = createDevServerScanner({ spawn, platform: process.platform });
 const listDevServers = () => devServerScanner.discover({
 });

 createDevTunnelRuntime({
  server,
  discoverDevServers: listDevServers,
  uiAuthController,
  isRequestOriginAllowed,
  rejectWebSocketUpgrade,
  logger: console,
 });

 registerSettingsRoutes(app, {
  readSettingsFromDiskMigrated,
  formatSettingsResponse: (settings) => {
   const response = formatSettingsResponse(settings);
   const bound = getServer()?.address();
   if (!bound || isString(bound)) return response;
   const uiPasswordConfigured = Boolean(uiPassword?.trim());
   const lanAccessActive = isNetworkExposedBindHost(bound.address);
   const uiPasswordSource = !uiPasswordConfigured ? 'none'
    : process.env.OHPICHAMBER_RUNTIME === 'desktop' ? 'desktop-setting' : 'env-or-cli';
   return {
    ...response,
    uiPasswordConfigured,
    uiPasswordSource,
    listenHost: bound.address,
    listenPort: bound.port,
    lanAccessActive,
    lanUrls: resolveDirectLanCandidates(bound.address, bound.port, os.networkInterfaces),
   };
  },
  persistSettings: (changes: SettingsDocument, options?: { surface?: SettingsDocument[string]; preserveProjectIcons?: boolean }) => persistSettings(changes, { ...options, preserveProjectIcons: true }),
  onSettingsUpdated: async (settings: FormattedSettings | SettingsDocument) => {
   try {
    const tools = resolveHostToolsFromSettings({ ...settings }, { workflowAvailable: isWorkflowFeatureAvailable() });
    await hostAgentRuntime.service.request('/internal/workers/host-tools', {
     method: 'POST',
     headers: { 'Content-Type': 'application/json' },
     body: JSON.stringify({ tools }),
    });
   } catch {
    void 0;
   }
  },
 });

 const emitSettingsChanged = (change: { source: string; changedKeys: string[] }) => {
  for (const client of uiOhPiChamberEventClients) {
   try {
    writeSseEvent(client, { type: 'ohpichamber:settings-changed', properties: { source: change.source, changedKeys: change.changedKeys } });
   } catch {
    uiOhPiChamberEventClients.delete(client);
   }
  }
 };
 setSettingsFolderWatch(createSettingsFolderWatch({
  settingsFilePath: SETTINGS_FILE_PATH,
  preferencesFilePath: preferencesFilePathFor(SETTINGS_FILE_PATH, path),
  emitSettingsChanged,
  reconcileExternalSettings: settingsRuntime.reconcileExternalSettings,
  subscribeTakenInSettings: settingsRuntime.subscribeTakenInSettings,
 }));
 return featureRoutesRuntime.registerRoutes(app, {
  autoReviewRuntime,
  prWatchRuntime,
  waitsRuntime,
  laterPagesRuntime,
  sharePagesRuntime,
  receivedPagesRuntime,
  persistResolvedSettings: settingsRuntime.persistResolvedSettings,
  environmentStore,
  environmentRuntime,
  listConfiguredProjects,
  messageSearchRuntime,
  sessionFoldersStore,
  isRequestOriginAllowed,
  resolveWorkspaceScope: hostAgentRuntime.resolveWorkspaceScope,
  resolveWorkspaceDirectory: hostAgentRuntime.resolveWorkspaceDirectory,
  resolveRepositoryWorkspace: hostAgentRuntime.resolveRepositoryWorkspace,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
  resolveHostSessionScope: hostAgentRuntime.resolveHostSessionScope,
  listQueueScopes,
  workflows: workflowsModule,
  resolveQuotaSelection,
  listQuotaSelections,
  resolveCredential,
  readNativeReports,
  crypto,
  os,
  path,
  fsPromises,
  spawn,
  createFsSearchRuntime: createFsSearchRuntimeFactory,
  ohpichamberDataDir: OHPICHAMBER_DATA_DIR,
  ohpichamberUserConfigRoot: OHPICHAMBER_USER_CONFIG_ROOT,
  managedChatsRoot: OHPICHAMBER_CHATS_DIR,
  normalizeDirectoryPath,
  resolveProjectDirectory,
  readWorktreeSetup: (projectId) => projectConfigRuntime.readProjectSetup(projectId),
  validateDirectoryPath,
  readCustomThemesFromDisk,
  saveImportedTheme,
  deleteImportedTheme,
  readSettingsFromDisk,
  readSettingsFromDiskMigrated,
  persistSettings,
  sanitizeProjects,
  sanitizeSkillCatalogs: (raw) => sanitizeSkillCatalogs(raw) ?? [],
  devServerScanner,
  getOwnPorts: () => {
   const activePort = tunnelRuntimeContext.getActivePort();
   return Number.isInteger(activePort) && activePort > 0 ? [activePort] : [];
  },
  getActivePort: () => {
   const address = getServer()?.address();
   return address && !isString(address) && Number.isInteger(address.port) ? address.port : null;
  },
  getActiveHost: () => {
   const address = getServer()?.address();
   return address && !isString(address) ? address.address : null;
  },
  buildAugmentedPath: () => serverUtilsRuntime.buildAugmentedPath(),
  resolveGitBinaryForSpawn: () => (process.platform === 'win32' ? 'git.exe' : 'git'),
  projectConfigRuntime,
  resolvePrimaryWorktreeRoot,
  resolveWorktreeTopLevel,
  projectContextRuntime,
  sessionKnowledgeRuntime,
  scheduledTasksRuntime,
  scheduledTaskService,
  scheduledWorktreeBridge,
  sessionWorktreeMoveBridge,
  ohPiChamberSessionService,
  ohPiChamberControlService,
  getOhPiChamberEventClients: () => uiOhPiChamberEventClients,
  writeSseEvent,
  globalEventHub: globalMessageStreamHub,
  worktreeBootstrapStore,
  worktreeLeaseControl,
  worktreeArchiveSessionService: ohPiChamberSessionService,
  messageQueueRuntime,
  permissionAutoAcceptRuntime,
 });
}
