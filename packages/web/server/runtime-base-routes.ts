import { z } from 'zod';
import { isString } from './lib/shared/object-guards.js';
import type http from 'http';
import { readAdvertisedLanUrl, resolveDirectLanCandidates } from './lib/security/bind-host.js';
import type { Application, Request, Router } from './lib/shared/http-contracts.js';
import type { JsonValue } from './lib/shared/json-values.js';
import express from 'express';
import os from 'os';
import type { detectSayTtsCapability } from './lib/tts/capability-runtime.js';
import { registerCanonicalQueueRoutes } from './lib/message-queue/runtime.js';
import type { createRelayService } from './lib/relay/service.js';
import { registerCanonicalSessionRoutes } from './lib/ohpichamber-sessions/routes.js';
import { createAttachmentRoutes } from './lib/host/attachment-routes.js';
import { quotaProviderIdsForNativeProvider } from './lib/host/private-credential.js';
import { buildQuotaProvidersChangedEventForProvider } from './lib/quota/provider-events.js';
import type { RuntimeFoundation } from './runtime-foundation.js';
import type { RuntimeSessions } from './runtime-sessions.js';
import type { RuntimeSessionServices } from './runtime-session-services.js';
import type { RuntimeServerFrame } from './runtime-server-frame.js';
import type { RuntimeControls } from './runtime-controls.js';
import type { SetupBaseRoutesOptions } from './lib/server-frame/bootstrap-runtime.js';

const providerMutationSchema = z.object({ providerId: z.string() });
const MODELS_DEV_API_URL = 'https://models.dev/api.json';
const MODELS_METADATA_CACHE_TTL = 5 * 60 * 1000;

export function createDirectLanResolver(getServer: () => http.Server | null) {
 const requestReachedLanAddress = (req: Request): string | null => {
  const raw = isString(req.socket?.localAddress) ? req.socket.localAddress : '';
  const address = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(address)) return null;
  if (address.startsWith('127.')) return null;
  return address;
 };
 const advertisedLanUrl = readAdvertisedLanUrl();
 const directCandidates = new WeakMap<Request, string[]>();
 return (req: Request): string[] => {
  if (advertisedLanUrl) return [advertisedLanUrl];
  const cached = directCandidates.get(req);
  if (cached) return cached;
  const bound = getServer()?.address();
  const urls = bound && !isString(bound)
   ? resolveDirectLanCandidates(bound.address, bound.port, os.networkInterfaces, requestReachedLanAddress(req))
   : [];
  directCandidates.set(req, urls);
  return urls;
 };
}

interface BaseRouteOptions {
 app: Application;
 serverStartedAt: SetupBaseRoutesOptions['serverStartedAt'];
 gracefulShutdown: SetupBaseRoutesOptions['gracefulShutdown'];
 apiOnly: boolean;
 port: number;
 uiPassword: string | null;
 getRelayService: () => ReturnType<typeof createRelayService> | null;
 getTunnelContext: () => ReturnType<RuntimeServerFrame['tunnelWiringRuntime']['initialize']> | null;
 resolvePairingTransports: NonNullable<SetupBaseRoutesOptions['getPairingTransports']>;
 resolveDirectLanUrls: NonNullable<SetupBaseRoutesOptions['getDirectCandidateUrls']>;
 sayTTSCapability: ReturnType<typeof detectSayTtsCapability>;
 ensureGlobalWatcherStarted: () => Promise<void>;
 clearPendingPushBadge: () => void;
}

export function setupRuntimeBaseRoutes(
 foundation: RuntimeFoundation,
 sessions: RuntimeSessions,
 services: RuntimeSessionServices,
 frame: RuntimeServerFrame,
 controls: RuntimeControls,
 {
  app, serverStartedAt, gracefulShutdown, apiOnly, port, uiPassword, getRelayService, getTunnelContext,
  resolvePairingTransports, resolveDirectLanUrls, sayTTSCapability, ensureGlobalWatcherStarted, clearPendingPushBadge,
 }: BaseRouteOptions,
) {
 const { uiNotificationClients, uiOhPiChamberEventClients, settingsRuntime, updateUiVisibility } = foundation;
 const {
  OHPICHAMBER_VERSION, OHPICHAMBER_VERBOSE_REQUEST_LOGS, PLAN_MODE_EXPERIMENT_ENABLED, ENV_DESKTOP_NOTIFY,
 } = foundation.config;
 const { normalizeTunnelSessionTtlMs } = foundation.settingsNormalizationRuntime;
 const { readSettingsFromDiskMigrated } = foundation.settingsRuntime;
 const { getUiSessionTokenFromRequest, isRequestOriginAllowed } = foundation.requestSecurityRuntime;
 const {
  getOrCreateVapidKeys, addOrUpdatePushSubscription, removePushSubscription, isUiVisible,
  ensurePushInitialized, setPushInitialized,
 } = foundation.pushRuntime;
 const { addOrUpdateApnsToken, removeApnsToken, resolveApnsStatus } = foundation.apnsRuntime;
 const { writeSseEvent } = foundation.notificationEmitterRuntime;
 const {
  agentScopeRuntime, resolveHostTools, hostAgentRuntime, resolveCredentialHandoff, resolveTtsSelection,
  ttsService, ohPiChamberSessionService, sessionRuntime,
 } = sessions;
 const { attachmentStore } = sessions.hostSessionState;
 const { notificationTriggerRuntime, globalMessageStreamHub, messageQueueRuntime } = services;
 const {
  remoteClientAuthRuntime, clientPairingRuntime, clientPushAccess, featureRoutesRuntime, bootstrapRuntime,
  tunnelAuthController,
 } = frame;
 const { pluginNotificationEmitter } = controls;

 return bootstrapRuntime.setupBaseRoutes(app, {
  process,
  ohpichamberVersion: OHPICHAMBER_VERSION,
  runtimeName: process.env.OHPICHAMBER_RUNTIME || 'web',
  serverStartedAt,
  gracefulShutdown,
  getHealthSnapshot: () => ({
   agentService: hostAgentRuntime.service.getState(),
   desktopNotifyEnabled: ENV_DESKTOP_NOTIFY,
   planModeExperimentalEnabled: PLAN_MODE_EXPERIMENT_ENABLED,
   apiOnly,
  }),
  getServerPort: () => {
   const activePort = getTunnelContext()?.getActivePort?.();
   if (activePort !== undefined && Number.isFinite(activePort) && activePort > 0) return activePort;
   return Number.isFinite(port) && port > 0 ? port : null;
  },
  getTunnelUrl: () => getTunnelContext()?.tunnelService?.getPublicUrl?.() ?? null,
  verboseRequestLogs: OHPICHAMBER_VERBOSE_REQUEST_LOGS,
  uiPassword,
  tunnelAuthController,
  remoteClientAuthRuntime,
  clientPairingRuntime,
  getRelayPairingCandidate: async (candidateOptions) => {
   const relayServiceInstance = getRelayService();
   if (!relayServiceInstance) return null;
   return candidateOptions?.ensureEnabled
    ? relayServiceInstance.ensureEnabledForPairing()
    : relayServiceInstance.getPairingCandidate();
  },
  reconcileRelay: () => {
   const relay = getRelayService();
   return relay ? relay.reconcile() : Promise.resolve();
  },
  removeClientPushDevices: clientPushAccess.removeDevicesOfClients,
  getPairingTransports: resolvePairingTransports,
  getDirectCandidateUrls: resolveDirectLanUrls,
  getServerId: () => {
   const relay = getRelayService();
   return relay ? relay.getServerId() : Promise.resolve(null);
  },
  getServerLabel: () => {
   try {
    const name = os.hostname();
    return isString(name) && name.trim().length > 0 ? name.trim() : 'OhPiChamber';
   } catch {
    return 'OhPiChamber';
   }
  },
  readSettingsFromDiskMigrated,
  normalizeTunnelSessionTtlMs,
  sayTTSCapability,
  ttsService,
  resolveTtsSelection,
  canonicalAgentRoutes: {
   service: hostAgentRuntime.service,
   skillFileOwner: hostAgentRuntime.skillFileOwner,
   resolveWorkspaceScope: hostAgentRuntime.resolveWorkspaceScope,
   resolveWorkspaceDirectory: hostAgentRuntime.resolveWorkspaceDirectory,
   resolveSessionScope: hostAgentRuntime.resolveSessionScope,
   resolveHostSessionScope: hostAgentRuntime.resolveHostSessionScope,
   listProjects: agentScopeRuntime.listProjects,
   listWorkspaces: agentScopeRuntime.listWorkspaces,
   resolveCredentialHandoff,
   getSkillRepositoryDependencies: featureRoutesRuntime.getSkillRepositoryDependencies,
   queueRoutes: (router: Router) => registerCanonicalQueueRoutes(router, messageQueueRuntime, {
    resolveSessionScope: hostAgentRuntime.resolveHostSessionScope,
   }),
   sessionRoutes: (router: Router) => registerCanonicalSessionRoutes(router, ohPiChamberSessionService),
   attachmentRoutes: (router: Router) => router.use(createAttachmentRoutes({
    express, store: attachmentStore, resolveWorkspaceScope: agentScopeRuntime.resolveWorkspaceScope,
   })),
   globalEventHub: globalMessageStreamHub,
   resolveHostTools,
   onProviderConfigurationMutation: (payload: JsonValue) => {
    const parsed = providerMutationSchema.safeParse(payload);
    const providerId = parsed.success ? parsed.data.providerId : '';
    void (async () => {
     try {
      const quota = await import('./lib/quota/index.js');
      const usagePageIds = new Set(quota.listUsagePageProviders().map((provider) => provider.providerId));
      for (const logicalId of quotaProviderIdsForNativeProvider(providerId)) {
       if (!usagePageIds.has(logicalId)) continue;
       const event = buildQuotaProvidersChangedEventForProvider(logicalId);
       if (!event) continue;
       for (const client of uiOhPiChamberEventClients) {
        try {
         writeSseEvent(client, event);
        } catch {
         uiOhPiChamberEventClients.delete(client);
        }
       }
      }
     } catch (error) {
      console.warn('Failed to announce a usage provider change:', error instanceof Error ? error.message : error);
     }
    })();
   },
  },
  ensurePushInitialized,
  ensureGlobalWatcherStarted,
  getOrCreateVapidKeys,
  getUiSessionTokenFromRequest,
  updateSettingsFromDisk: settingsRuntime.updateSettingsFromDisk,
  addOrUpdatePushSubscription,
  removePushSubscription,
  addOrUpdateApnsToken,
  removeApnsToken,
  resolveApnsStatus,
  isLocalOnlyPushRequest: (req, uiSessionToken) => clientPushAccess.isLocalOnlyRequest(req, uiSessionToken),
  updateUiVisibility,
  clearPendingPushBadge: () => clearPendingPushBadge(),
  clearSessionPushNotifications: notificationTriggerRuntime.clearSessionPushNotifications,
  isUiVisible,
  getUiNotificationClients: () => uiNotificationClients,
  writeSseEvent,
  pluginNotificationEmitter,
  sessionRuntime,
  setPushInitialized,
  modelsDevApiUrl: MODELS_DEV_API_URL,
  modelsMetadataCacheTtl: MODELS_METADATA_CACHE_TTL,
  isRequestOriginAllowed,
 });
}
