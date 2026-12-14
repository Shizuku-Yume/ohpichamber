import { connectRuntimeIntegrateSessions } from './runtime-agent-assembly.js';
import { createRuntimeAgentLifecycle } from './runtime-agent-lifecycle.js';
import { createRuntimeHttpApp } from './runtime-http-app.js';
import { asNonEmptyString, isBoolean, isString } from './lib/shared/object-guards.js';
import type { Application, Request } from './lib/shared/http-contracts.js';
import type { DesktopRuntimeConfig } from './lib/realtime-proxy.js';
import type { NotificationPayload } from './lib/notifications/contracts.js';
import type { ListenOptions } from './lib/server-frame/server-startup-runtime.js';
import { webPackagePaths } from './lib/web-package-paths.js';
import 'reflect-metadata';
import express from 'express';
import path from 'path';
import fs from 'fs';
import type http from 'http';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import type { createUiAuth } from './lib/ui-auth/ui-auth.js';
import { isNetworkExposedBindHost } from './lib/security/bind-host.js';
import {
 TUNNEL_MODE_MANAGED_LOCAL, TUNNEL_MODE_MANAGED_REMOTE, TUNNEL_MODE_QUICK, TUNNEL_PROVIDER_CLOUDFLARE,
 normalizeOptionalPath, normalizeTunnelStartRequest, normalizeTunnelProvider,
} from './lib/tunnels/types.js';
import { detectSayTtsCapability } from './lib/tts/capability-runtime.js';
import type { createTerminalRuntime } from './lib/terminal/runtime.js';
import type { createDictationRuntime } from './lib/dictation/runtime.js';
import type { createMessageStreamWsRuntime } from './lib/event-stream/index.js';
import { parseServeCliOptions } from './lib/server-frame/cli-options.js';
import { createGracefulShutdownRuntime } from './lib/server-frame/shutdown-runtime.js';
import { runCliEntryIfMain } from './lib/server-frame/cli-entry-runtime.js';
import type { createScheduledTasksRuntime } from './lib/scheduled-tasks/runtime.js';
import type { createTunnelWiringRuntime } from './lib/tunnels/tunnel-wiring-runtime.js';
import { ensureChatsDir, migrateLegacyUserDirs } from './lib/data-dir-migration.js';
import { attachRealtimeProxy } from './lib/realtime-proxy.js';
import type { createRelayService } from './lib/relay/service.js';
import { createRuntimeRelay, startRuntimeRelayReconciliation } from './runtime-relay.js';
import { applyConnectAttemptTimeout } from './lib/network-defaults.js';
import { applyOutboundProxyFromEnv } from './lib/outbound-proxy.js';
import { applySystemCertificates } from './lib/system-ca.js';
import { collectDesktopUpdateIdle } from './lib/desktop-update-idle-status.js';
import { isEnvFlagEnabled } from './lib/server-frame/env-flags.js';
import { resolveRuntimeConfig } from './runtime-config.js';
import { createRuntimeFoundation } from './runtime-foundation.js';
import { createRuntimeSessions } from './runtime-sessions.js';
import { createRuntimeSessionServices } from './runtime-session-services.js';
import { createRuntimeServerFrame, type RuntimeTunnelState } from './runtime-server-frame.js';
import { createRuntimeControls } from './runtime-controls.js';
import { createDirectLanResolver, setupRuntimeBaseRoutes } from './runtime-base-routes.js';
import { registerRuntimeFeatureRoutes } from './runtime-feature-routes.js';

applyConnectAttemptTimeout();
applySystemCertificates();
applyOutboundProxyFromEnv();

export interface QuitRiskStatus {
 tunnel: { active: boolean };
 scheduledTasks: ReturnType<typeof createScheduledTasksRuntime>['getStatus'] extends () => infer Status ? Status : never;
}

export interface WebUiServerController {
 expressApp: Application;
 httpServer: http.Server;
 getPort: () => number;
 startAgentService: () => ReturnType<typeof hostAgentRuntime.service.getState> | Promise<ReturnType<typeof hostAgentRuntime.service.getState>>;
 stopAgentService: () => Promise<void>;
 getAgentServiceState: () => ReturnType<typeof hostAgentRuntime.service.getState>;
 getTunnelUrl: () => string | null;
 getQuitRiskStatus: () => QuitRiskStatus;
 getUpdateIdleStatus: () => Promise<{ state: 'idle' | 'busy' | 'unknown' }>;
 stop: (options?: { exitProcess?: boolean }) => Promise<void>;
}

export interface StartWebUiServerOptions {
 port?: number | undefined;
 host?: string | undefined;
 attachSignals?: boolean | undefined;
 exitOnShutdown?: boolean | undefined;
 apiOnly?: boolean | undefined;
 uiPassword?: string | null | undefined;
 tryCfTunnel?: boolean | undefined;
 tunnelProvider?: string | undefined;
 tunnelMode?: string | undefined;
 tunnelConfigPath?: string | null | undefined;
 tunnelToken?: string | undefined;
 tunnelHostname?: string | undefined;
 onTunnelReady?: ListenOptions['onTunnelReady'] | undefined;
 onDesktopNotification?: ((payload: NotificationPayload) => void) | undefined;
 getIsWindowFocused?: (() => boolean) | undefined;
 getDesktopRuntimeConfig?: (() => DesktopRuntimeConfig | null) | undefined;
}

const __filename = fileURLToPath(new URL('./index.js', import.meta.url));
const __dirname = path.join(webPackagePaths.root, 'server');
let exitOnShutdown = false;
let isShuttingDown = false;
const tunnels: RuntimeTunnelState = {
 activeTunnelController: null,
 runtimeManagedRemoteTunnelHostname: null,
 runtimeManagedRemoteTunnelToken: null,
};
let server: http.Server | null = null;
let uiAuthController: ReturnType<typeof createUiAuth> | null = null;
let realtimeProxyRuntime: ReturnType<typeof attachRealtimeProxy> | null = null;
let relayServiceInstance: ReturnType<typeof createRelayService> | null = null;
let terminalRuntime: ReturnType<typeof createTerminalRuntime> | null = null;
let dictationRuntime: ReturnType<typeof createDictationRuntime> | null = null;
let messageStreamRuntime: ReturnType<typeof createMessageStreamWsRuntime> | null = null;
let signalsAttached = false;
let relayReconcileTimer: ReturnType<typeof setInterval> | null = null;

const DEFAULT_PORT = 3000;
const SHUTDOWN_TIMEOUT = 10000;
const TERMINAL_INPUT_WS_HEARTBEAT_INTERVAL_MS = 15 * 1000;

let clearPendingPushBadge = () => { };

const foundation = createRuntimeFoundation(resolveRuntimeConfig(__dirname, process), {
 getMessageSearch: () => services.messageSearchRuntime,
 getHostAgent: () => sessions.hostAgentRuntime,
 clearPendingPushBadge: () => clearPendingPushBadge(),
});
const sessions = createRuntimeSessions(foundation, {
 getEnvironment: () => frame.environmentRuntime,
 getControlService: () => controls.ohPiChamberControlService,
 getStreamHub: () => services.globalMessageStreamHub,
 getPromptDelivery: () => controls.hostPromptDeliveryRuntime,
});

const {
 fsPromises, uiNotificationWsClients, uiOhPiChamberEventClients, settingsRuntime, relayKeyStore,
 notificationEmitterRuntime,
} = foundation;
const {
 OHPICHAMBER_DEFAULT_CONFIG_ROOT, OHPICHAMBER_USER_CONFIG_ROOT, OHPICHAMBER_CHATS_DIR,
 OHPICHAMBER_DATA_DIR,
} = foundation.config;
const {
 normalizeTunnelBootstrapTtlMs, normalizeManagedRemoteTunnelHostname,
} = foundation.settingsNormalizationRuntime;
const { readSettingsFromDiskMigrated } = foundation.settingsRuntime;
const { rejectWebSocketUpgrade, isRequestOriginAllowed } = foundation.requestSecurityRuntime;
const { writeSseEvent } = foundation.notificationEmitterRuntime;

const movedUserDirs = await migrateLegacyUserDirs({
 fsPromises,
 path,
 dataDir: OHPICHAMBER_USER_CONFIG_ROOT,
 legacyRoot: OHPICHAMBER_DEFAULT_CONFIG_ROOT,
 warn: (message) => console.warn(`[data-dir] ${message}`),
});
if (movedUserDirs.length > 0) {
 console.log(`[data-dir] Copied ${movedUserDirs.join(', ')} into ${OHPICHAMBER_USER_CONFIG_ROOT}`);
}

const services = createRuntimeSessionServices(foundation, sessions, {
 getIsShuttingDown: () => isShuttingDown,
 getPromptDelivery: () => controls.hostPromptDeliveryRuntime,
 getScheduledTasks: () => controls.scheduledTasksRuntime,
 setClearPendingPushBadge: (clear) => { clearPendingPushBadge = clear; },
});
const frame = createRuntimeServerFrame(foundation, sessions, tunnels, () => uiAuthController);
const controls = createRuntimeControls(foundation, sessions, services, () => terminalRuntime);

const { hostSessionState, agentScopeRuntime, hostAgentRuntime, ohPiChamberSessionService, sessionRuntime } = sessions;
const { agentScopeStore } = sessions.hostSessionState;
const {
 notificationTriggerRuntime, autoReviewRuntime, prWatchRuntime, sessionAssistRuntime,
 contextObligatoryRuntime, globalMessageStreamHub, chatDirectoryCleanupRuntime, waitsRuntime,
 sharePagesRuntime, sessionWorkRuntime, messageQueueRuntime, dispatchResultsRuntime, workflowsModule,
 messageSearchRuntime,
} = services;
const {
 serverUtilsRuntime, environmentRuntime, staticRoutesRuntime, remoteClientAuthRuntime,
 clientPairingRuntime, featureRoutesRuntime, tunnelAuthController, tunnelWiringRuntime,
 startupPipelineRuntime,
} = frame;
const { scheduledTasksRuntime, convertLegacyQueue } = controls;

const { ensureGlobalWatcherStarted, startAgentService, stopAgentService } = createRuntimeAgentLifecycle({
 getIsShuttingDown: () => isShuttingDown,
 hostAgentRuntime,
 globalMessageStreamHub,
 ohPiChamberSessionService,
 workflowsModule,
 convertLegacyQueue,
 messageQueueRuntime,
 scheduledTasksRuntime,
 sessionRuntime,
});
const gracefulShutdownRuntime = createGracefulShutdownRuntime({
 process,
 shutdownTimeoutMs: SHUTDOWN_TIMEOUT,
 getExitOnShutdown: () => exitOnShutdown,
 getIsShuttingDown: () => isShuttingDown,
 setIsShuttingDown: (value) => {
  isShuttingDown = value;
 },
 syncToHmrState: () => { },
 globalMessageStreamHub,
 hostAgentRuntime,
 ohPiChamberSessionService,
 chatDirectoryCleanupRuntime,
 sessionAssistRuntime,
 sessionWorkRuntime,
 contextObligatoryRuntime,
 autoReviewRuntime,
 prWatchRuntime,
 waitsRuntime,
 messageQueueRuntime,
 dispatchResultsRuntime,
 messageSearchRuntime,
 sessionRuntime,
 getTerminalRuntime: () => terminalRuntime,
 setTerminalRuntime: (value) => {
  terminalRuntime = value;
 },
 getMessageStreamRuntime: () => messageStreamRuntime,
 setMessageStreamRuntime: (value) => {
  messageStreamRuntime = value;
 },
 getServer: () => server,
 getUiAuthController: () => uiAuthController,
 setUiAuthController: (value) => {
  uiAuthController = value;
 },
 getActiveTunnelController: () => tunnels.activeTunnelController,
 setActiveTunnelController: (value) => {
  tunnels.activeTunnelController = value;
 },
 tunnelAuthController,
 scheduledTasksRuntime,
 hostSessionState,
 getRealtimeProxyRuntime: () => realtimeProxyRuntime,
 getDictationRuntime: () => dictationRuntime,
 getRelayService: () => relayServiceInstance,
 getRelayReconcileTimer: () => relayReconcileTimer,
});

let settingsFolderWatch: { stop: () => void } | null = null;

const gracefulShutdown: typeof gracefulShutdownRuntime.gracefulShutdown = (...args) => {
 settingsFolderWatch?.stop();
 settingsFolderWatch = null;
 featureRoutesRuntime.dispose();
 return gracefulShutdownRuntime.gracefulShutdown(...args);
};

async function main(options: StartWebUiServerOptions = {}): Promise<WebUiServerController> {
 await hostSessionState.initialize();
 await agentScopeRuntime.initialize();
 applyOutboundProxyFromEnv();
 const port = options.port !== undefined && Number.isFinite(options.port) && options.port >= 0
  ? Math.trunc(options.port)
  : DEFAULT_PORT;
 const host = isString(options.host) && options.host.length > 0 ? options.host : undefined;
 const envBindHost = asNonEmptyString(process.env.OHPICHAMBER_HOST);
 const effectiveBindHost = host || envBindHost || '127.0.0.1';
 await ensureChatsDir({ fsPromises, chatsDir: OHPICHAMBER_CHATS_DIR, warn: (message) => console.warn(`[data-dir] ${message}`) });

 const resolveDirectLanUrls = createDirectLanResolver(() => server);
 const resolvePairingTransports = async (req: Request) => {
  const activePort = tunnelRuntimeContext.getActivePort() || port;
  const relayAvailable = relayServiceInstance ? await relayServiceInstance.isConfigured() : false;
  return { local: `http://127.0.0.1:${activePort}`, lan: resolveDirectLanUrls(req)[0] ?? null, relayAvailable };
 };
 const uiPassword = isString(options.uiPassword)
  ? options.uiPassword
  : (isString(process.env.OHPICHAMBER_UI_PASSWORD) ? process.env.OHPICHAMBER_UI_PASSWORD : null);
 if (
  isNetworkExposedBindHost(effectiveBindHost)
  && !(isString(uiPassword) && uiPassword.trim().length > 0)
 ) {
  console.warn(`[server] Listening on ${effectiveBindHost} without a UI password; LAN clients can connect directly.`);
 }
 const tryCfTunnel = options.tryCfTunnel === true;
 const apiOnly = options.apiOnly === true || isEnvFlagEnabled(process.env.OHPICHAMBER_API_ONLY);
 const shouldUseCanonicalTunnelConfig = isString(options.tunnelMode)
  || isString(options.tunnelProvider)
  || options.tunnelConfigPath === null
  || isString(options.tunnelConfigPath)
  || isString(options.tunnelToken)
  || isString(options.tunnelHostname);
 const startupTunnelRequest = shouldUseCanonicalTunnelConfig
  ? normalizeTunnelStartRequest({
   provider: normalizeTunnelProvider(options.tunnelProvider),
   mode: options.tunnelMode,
   configPath: normalizeOptionalPath(options.tunnelConfigPath),
   token: isString(options.tunnelToken) ? options.tunnelToken.trim() : '',
   hostname: normalizeManagedRemoteTunnelHostname(options.tunnelHostname),
  })
  : (tryCfTunnel
   ? {
    provider: TUNNEL_PROVIDER_CLOUDFLARE,
    mode: TUNNEL_MODE_QUICK,
    configPath: undefined,
    token: '',
    hostname: undefined,
   }
   : null);
 const attachSignals = options.attachSignals !== false;
 const onTunnelReady = options.onTunnelReady ?? null;
 if (isBoolean(options.exitOnShutdown)) {
  exitOnShutdown = options.exitOnShutdown;
 }
 if (options.onDesktopNotification) {
  notificationEmitterRuntime.setOnDesktopNotification(options.onDesktopNotification);
 }
 if (options.getIsWindowFocused) {
  notificationTriggerRuntime.setGetIsWindowFocused(options.getIsWindowFocused);
 }
 const getDesktopRuntimeConfig = options.getDesktopRuntimeConfig ?? null;

 console.log(`Starting OhPiChamber on port ${port === 0 ? 'auto' : port}`);

 const sayTTSCapability = detectSayTtsCapability(process);

 const { app, httpServer, serverStartedAt } = createRuntimeHttpApp();
 server = httpServer;
 gracefulShutdownRuntime.trackServerConnections(server);
 let tunnelRuntimeContextHolder: ReturnType<ReturnType<typeof createTunnelWiringRuntime>['initialize']> | null = null;
 const bootstrapResult = setupRuntimeBaseRoutes(foundation, sessions, services, frame, controls, {
  app, serverStartedAt, gracefulShutdown, apiOnly, port, uiPassword, sayTTSCapability,
  getRelayService: () => relayServiceInstance,
  getTunnelContext: () => tunnelRuntimeContextHolder,
  resolvePairingTransports, resolveDirectLanUrls, ensureGlobalWatcherStarted,
  clearPendingPushBadge: () => clearPendingPushBadge(),
 });
 uiAuthController = bootstrapResult.uiAuthController;
 realtimeProxyRuntime = attachRealtimeProxy({
  app,
  server,
  getDesktopRuntimeConfig,
  getUiAuthController: () => uiAuthController,
  isRequestOriginAllowed,
 });

 const tunnelRuntimeContext = tunnelWiringRuntime.initialize(app, port, Boolean(uiPassword?.trim()));
 const { tunnelService, startTunnelWithNormalizedRequest } = tunnelRuntimeContext;
 tunnelRuntimeContextHolder = tunnelRuntimeContext;

 const relayService = createRuntimeRelay({
  dataDir: OHPICHAMBER_DATA_DIR,
  readSettingsFromDiskMigrated,
  updateSettingsFromDisk: settingsRuntime.updateSettingsFromDisk,
  relayKeyStore,
  sharePagesRuntime,
  getLocalPort: () => tunnelRuntimeContext.getActivePort(),
  clientPairingRuntime,
  remoteClientAuthRuntime,
 });
 relayServiceInstance = relayService;
 relayService.registerRoutes(app, server);

 await registerRuntimeFeatureRoutes(foundation, sessions, services, frame, controls, {
  app, server, getServer: () => server, uiAuthController, uiPassword, tunnelRuntimeContext,
  setSettingsFolderWatch: (watch) => { settingsFolderWatch = watch; },
 });

 const startupPipelineResult = await startupPipelineRuntime.run({
  app,
  server,
  express,
  fs,
  path,
  uiAuthController,
  buildAugmentedPath: () => serverUtilsRuntime.buildAugmentedPath(),
  searchPathFor: (name, searchPath) => serverUtilsRuntime.searchPathFor(name, searchPath),
  isRequestOriginAllowed,
  rejectWebSocketUpgrade,
  globalEventHub: globalMessageStreamHub,
  messageStreamWsClients: uiNotificationWsClients,
  terminalHeartbeatIntervalMs: TERMINAL_INPUT_WS_HEARTBEAT_INTERVAL_MS,
  environmentRuntime,
  broadcastUiEvent: (event) => {
   for (const client of uiOhPiChamberEventClients) {
    try {
     writeSseEvent(client, event);
    } catch {
     uiOhPiChamberEventClients.delete(client);
    }
   }
  },
  startAgentService: async () => {
   try {
    await startAgentService();
    connectRuntimeIntegrateSessions({
     agentScopeStore,
     agentScopeRuntime,
     ohPiChamberSessionService,
     readSettingsFromDiskMigrated,
    });
   } catch (error) {
    console.error('Agent Service startup failed:', error instanceof Error ? error.message : String(error));
   }
  },
  onListenerReady: async () => {
   try { await featureRoutesRuntime.publishRepositoryCredentialEndpoint(); }
   catch (error) { console.warn('Git credential helper endpoint was not published:', error instanceof Error ? error.message : String(error)); }
  },
  staticRoutesRuntime,
  process,
  crypto,
  normalizeTunnelBootstrapTtlMs,
  readSettingsFromDiskMigrated,
  tunnelAuthController,
  startTunnelWithNormalizedRequest,
  gracefulShutdown,
  getSignalsAttached: () => signalsAttached,
  setSignalsAttached: (value) => { signalsAttached = value; },
  syncToHmrState: () => { },
  TUNNEL_MODE_QUICK,
  TUNNEL_MODE_MANAGED_LOCAL,
  TUNNEL_MODE_MANAGED_REMOTE,
  host,
  port,
  startupTunnelRequest,
  onTunnelReady,
  tunnelRuntimeContext,
  attachSignals,
  apiOnly,
  dictationModelsDir: path.join(OHPICHAMBER_USER_CONFIG_ROOT, 'speech-models'),
 });
 terminalRuntime = startupPipelineResult.terminalRuntime;
 dictationRuntime = startupPipelineResult.dictationRuntime;
 messageStreamRuntime = startupPipelineResult.messageStreamRuntime;

 relayReconcileTimer = startRuntimeRelayReconciliation(relayService);

 return {
  expressApp: app,
  httpServer: server,
  getPort: () => tunnelRuntimeContext.getActivePort(),
  startAgentService,
  stopAgentService,
  getAgentServiceState: () => hostAgentRuntime.service.getState(),
  getTunnelUrl: () => tunnelService.getPublicUrl(),
  getQuitRiskStatus: () => ({
   tunnel: {
    active: Boolean(tunnelService.getPublicUrl()),
   },
   scheduledTasks: scheduledTasksRuntime.getStatus(),
  }),
  getUpdateIdleStatus: () => collectDesktopUpdateIdle({
   canReadSessions: () => hostAgentRuntime.service.getState().phase === 'ready',
   sessionRuntime,
   terminalRuntime,
   scheduledTasksRuntime,
   workflowRuntime: workflowsModule.workflowRuntime ?? null,
   messageQueueRuntime,
   autoReviewRuntime,
  }),
  stop: (shutdownOptions = {}) => gracefulShutdown({ exitProcess: shutdownOptions.exitProcess ?? false }),
 };
}

runCliEntryIfMain({
 process,
 currentFilename: __filename,
 parseServeCliOptions,
 defaultPort: DEFAULT_PORT,
 cloudflareProvider: TUNNEL_PROVIDER_CLOUDFLARE,
 managedLocalMode: TUNNEL_MODE_MANAGED_LOCAL,
 setExitOnShutdown: (value) => {
  exitOnShutdown = value;
 },
 startServer: main,
});

export {
 gracefulShutdown,
 main as startWebUiServer,
 parseServeCliOptions as parseArgs,
};
