import type { TunnelController } from './lib/tunnels/contracts.js';
import express from 'express';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import { spawn } from 'node:child_process';
import { createUiAuth, getBearerTokenFromRequest } from './lib/ui-auth/ui-auth.js';
import { createTunnelAuth } from './lib/tunnels/tunnel-auth.js';
import { createTunnelProviderRegistry } from './lib/tunnels/registry.js';
import { createCloudflareTunnelProvider } from './lib/tunnels/providers/cloudflare.js';
import { createNgrokTunnelProvider } from './lib/tunnels/providers/ngrok.js';
import { createTailscaleTunnelProvider } from './lib/tunnels/providers/tailscale.js';
import {
 TUNNEL_MODE_MANAGED_REMOTE, TUNNEL_PROVIDER_CLOUDFLARE, TunnelServiceError, isSupportedTunnelMode,
 normalizeOptionalPath, normalizeTunnelMode, normalizeTunnelProvider,
} from './lib/tunnels/types.js';
import { registerTtsRoutes } from './lib/tts/routes.js';
import { createTerminalRuntime } from './lib/terminal/runtime.js';
import { createDictationRuntime } from './lib/dictation/runtime.js';
import { createMessageStreamWsRuntime } from './lib/event-stream/index.js';
import {
 isRequestAuthorized, registerAuthAndAccessRoutes, registerCommonRequestMiddleware,
 registerServerStatusRoutes,
} from './lib/server-frame/core-routes.js';
import { registerOhPiChamberRoutes } from './lib/self-update/ohpichamber-routes.js';
import { createStaticRoutesRuntime } from './lib/server-frame/static-routes-runtime.js';
import { listPwaSessions } from './lib/host/pwa-session-shortcuts.js';
import { createServerUtilsRuntime } from './lib/server-frame/server-utils-runtime.js';
import { createFeatureRoutesRuntime } from './lib/server-frame/feature-routes-runtime.js';
import { createBootstrapRuntime } from './lib/server-frame/bootstrap-runtime.js';
import { createServerStartupRuntime } from './lib/server-frame/server-startup-runtime.js';
import { createTunnelWiringRuntime } from './lib/tunnels/tunnel-wiring-runtime.js';
import { createStartupPipelineRuntime } from './lib/server-frame/startup-pipeline-runtime.js';
import { registerNotificationRoutes } from './lib/notifications/routes.js';
import { configureGitEnvironment } from './lib/git/git-exec.js';
import { createEnvironmentStore } from './lib/environment/store.js';
import { createEnvironmentRuntime } from './lib/environment/runtime.js';
import { createRemoteClientAuthRuntime } from './lib/client-auth/remote-clients.js';
import { createClientPairingRuntime } from './lib/client-auth/pairing.js';
import { createClientPushAccess } from './lib/notifications/client-push-access.js';
import type { RuntimeFoundation } from './runtime-foundation.js';
import type { RuntimeSessions } from './runtime-sessions.js';

export interface RuntimeTunnelState {
 activeTunnelController: TunnelController | null;
 runtimeManagedRemoteTunnelHostname: string | null;
 runtimeManagedRemoteTunnelToken: string | null;
}

export interface RuntimeServerFrame {
 serverUtilsRuntime: ReturnType<typeof createServerUtilsRuntime>;
 environmentStore: ReturnType<typeof createEnvironmentStore>;
 listConfiguredProjects: NonNullable<Parameters<typeof createEnvironmentRuntime>[0]['listProjects']>;
 environmentRuntime: ReturnType<typeof createEnvironmentRuntime>;
 staticRoutesRuntime: ReturnType<typeof createStaticRoutesRuntime>;
 remoteClientAuthRuntime: ReturnType<typeof createRemoteClientAuthRuntime>;
 clientPairingRuntime: ReturnType<typeof createClientPairingRuntime>;
 clientPushAccess: ReturnType<typeof createClientPushAccess>;
 featureRoutesRuntime: ReturnType<typeof createFeatureRoutesRuntime>;
 bootstrapRuntime: ReturnType<typeof createBootstrapRuntime>;
 tunnelAuthController: ReturnType<typeof createTunnelAuth>;
 tunnelWiringRuntime: ReturnType<typeof createTunnelWiringRuntime>;
 startupPipelineRuntime: ReturnType<typeof createStartupPipelineRuntime>;
}

export function createRuntimeServerFrame(
 foundation: RuntimeFoundation,
 sessions: RuntimeSessions,
 tunnels: RuntimeTunnelState,
 getUiAuthController: () => ReturnType<typeof createUiAuth> | null,
): RuntimeServerFrame {
 const { fsPromises, pushRuntime, apnsRuntime } = foundation;
 const {
  OHPICHAMBER_USER_CONFIG_ROOT, REMOTE_CLIENTS_FILE_PATH, CLIENT_PAIRING_SESSIONS_FILE_PATH,
 } = foundation.config;
 const {
  normalizeTunnelBootstrapTtlMs, normalizeTunnelSessionTtlMs, normalizeManagedRemoteTunnelHostname,
  sanitizeProjects,
 } = foundation.settingsNormalizationRuntime;
 const {
  readManagedRemoteTunnelConfigFromDisk, upsertManagedRemoteTunnelToken, resolveManagedRemoteTunnelToken,
 } = foundation.managedTunnelConfigRuntime;
 const { normalizePwaAppName, normalizePwaOrientation } = foundation.settingsHelpers;
 const { resolveProjectDirectory } = foundation.projectDirectoryRuntime;
 const { readSettingsFromDiskMigrated } = foundation.settingsRuntime;
 const { ohPiChamberSessionService } = sessions;
 const { agentScopeStore } = sessions.hostSessionState;

 const serverUtilsRuntime = createServerUtilsRuntime({
  os,
  path,
  process,
 });

 const environmentStore = createEnvironmentStore({
  filePath: path.join(OHPICHAMBER_USER_CONFIG_ROOT, 'environment.json'),
 });
 const listConfiguredProjects = async () => {
  const settings = await readSettingsFromDiskMigrated();
  return sanitizeProjects(settings?.projects || []) ?? [];
 };
 const environmentRuntime = createEnvironmentRuntime({
  store: environmentStore,
  listProjects: listConfiguredProjects,
  spawn,
  commandBaseEnv: () => ({ ...process.env, PATH: serverUtilsRuntime.buildAugmentedPath() }),
 });
 configureGitEnvironment(environmentRuntime);
 const staticRoutesRuntime = createStaticRoutesRuntime({
  fs,
  path,
  process,
  express,
  resolveProjectDirectory,
  listSessions: (directory) => listPwaSessions({
   directory,
   listWorkspaces: () => agentScopeStore.listWorkspaces(),
   listSessions: ohPiChamberSessionService.list,
  }),
  readSettingsFromDiskMigrated,
  normalizePwaAppName,
  normalizePwaOrientation,
  isRequestAuthorized: (req, res) => isRequestAuthorized(req, res, { tunnelAuthController, uiAuthController: getUiAuthController() }),
 });
 const remoteClientAuthRuntime = createRemoteClientAuthRuntime({
  fsPromises,
  path,
  crypto,
  storePath: REMOTE_CLIENTS_FILE_PATH,
 });
 const clientPairingRuntime = createClientPairingRuntime({
  fsPromises,
  path,
  crypto,
  storePath: CLIENT_PAIRING_SESSIONS_FILE_PATH,
  remoteClientAuthRuntime,
 });
 const clientPushAccess = createClientPushAccess({
  listClients: remoteClientAuthRuntime.listClients,
  removeDevicesOfSessions: [apnsRuntime.removeApnsDevicesOfSessions, pushRuntime.removePushDevicesOfSessions],
  authenticateBearerClient: async (req) => (await remoteClientAuthRuntime.authenticateBearerToken(getBearerTokenFromRequest(req), req))?.client ?? null,
 });
 const featureRoutesRuntime = createFeatureRoutesRuntime();
 const bootstrapRuntime = createBootstrapRuntime({
  createUiAuth,
  registerServerStatusRoutes,
  registerCommonRequestMiddleware,
  registerAuthAndAccessRoutes,
  registerTtsRoutes,
  registerNotificationRoutes,
  registerOhPiChamberRoutes,
  express,
 });
 const tunnelProviderRegistry = createTunnelProviderRegistry([
  createCloudflareTunnelProvider(),
  createNgrokTunnelProvider(),
  createTailscaleTunnelProvider(),
 ]);
 const tunnelAuthController = createTunnelAuth();
 const tunnelWiringRuntime = createTunnelWiringRuntime({
  crypto,
  URL,
  tunnelProviderRegistry,
  tunnelAuthController,
  readSettingsFromDiskMigrated,
  readManagedRemoteTunnelConfigFromDisk,
  normalizeTunnelProvider,
  normalizeTunnelMode,
  normalizeOptionalPath,
  normalizeManagedRemoteTunnelHostname,
  normalizeTunnelBootstrapTtlMs,
  normalizeTunnelSessionTtlMs,
  isSupportedTunnelMode,
  upsertManagedRemoteTunnelToken,
  resolveManagedRemoteTunnelToken,
  TUNNEL_MODE_MANAGED_REMOTE,
  TUNNEL_PROVIDER_CLOUDFLARE,
  TunnelServiceError,
  getActiveTunnelController: () => tunnels.activeTunnelController,
  setActiveTunnelController: (value) => {
   tunnels.activeTunnelController = value;
  },
  getRuntimeManagedRemoteTunnelHostname: () => tunnels.runtimeManagedRemoteTunnelHostname ?? undefined,
  setRuntimeManagedRemoteTunnelHostname: (value) => {
   tunnels.runtimeManagedRemoteTunnelHostname = value ?? null;
  },
  getRuntimeManagedRemoteTunnelToken: () => tunnels.runtimeManagedRemoteTunnelToken,
  setRuntimeManagedRemoteTunnelToken: (value) => {
   tunnels.runtimeManagedRemoteTunnelToken = value;
  },
 });
 const startupPipelineRuntime = createStartupPipelineRuntime({
  createTerminalRuntime,
  createDictationRuntime,
  createMessageStreamWsRuntime,
  createServerStartupRuntime,
 });

 return {
  serverUtilsRuntime, environmentStore, listConfiguredProjects, environmentRuntime, staticRoutesRuntime,
  remoteClientAuthRuntime, clientPairingRuntime, clientPushAccess, featureRoutesRuntime, bootstrapRuntime,
  tunnelAuthController, tunnelWiringRuntime, startupPipelineRuntime,
 };
}
