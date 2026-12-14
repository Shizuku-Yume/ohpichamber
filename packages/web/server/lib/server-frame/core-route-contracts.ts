import { z } from 'zod';
import type { AuthContext, ClientAuthentication } from '../ui-auth/ui-auth.js';
import type { BearerRequest, ClientInput, CreatedClient, PairingInput, PairingSession, RedemptionInput, RemoteClient } from '../client-auth/contracts.js';
import type { BootstrapExchangeResult, TunnelSession, createTunnelAuth } from '../tunnels/tunnel-auth.js';
import type { RawValue } from '../settings/settings-normalization-runtime.js';
import type { ExpressFactory, Request, RequestHandler, Response } from '../shared/http-contracts.js';
import type { HealthSnapshot } from './health-route.js';
import type { RelayPairingCandidate } from '../relay/service.js';

export type RequestScope = ReturnType<ReturnType<typeof createTunnelAuth>['classifyRequestScope']>;

export interface TunnelAuthControllerContract {
  classifyRequestScope?: (req: Request) => RequestScope;
  getTunnelSessionFromRequest: (req: Request) => TunnelSession | null;
  requireTunnelSession?: RequestHandler;
  clearTunnelSessionCookie: (req: Request, res: Response) => void;
  exchangeBootstrapToken: (input: { req: Request; res: Response; token: string; sessionTtlMs: number }) => BootstrapExchangeResult;
}

export interface UiAuthControllerContract {
  enabled?: boolean;
  requireAuth?: RequestHandler;
  requireSessionAuth?: RequestHandler;
  resolveAuthContext?: (req: Request, res: Response, options?: { allowClientAuth?: boolean; allowUrlToken?: boolean }) => Promise<AuthContext | null>;
  handleSessionStatus: (req: Request, res: Response) => Promise<void | Response> | void | Response;
  handleSessionCreate: (req: Request, res: Response) => Promise<void | Response> | void | Response;
  handleUrlAuthToken: (req: Request, res: Response) => Promise<void | Response> | void | Response;
  handlePasskeyStatus: (req: Request, res: Response) => Promise<void | Response> | void | Response;
  handlePasskeyAuthenticationOptions: (req: Request, res: Response) => Promise<void | Response> | void | Response;
  handlePasskeyAuthenticationVerify: (req: Request, res: Response) => Promise<void | Response> | void | Response;
  handlePasskeyRegistrationOptions: (req: Request, res: Response) => Promise<void | Response> | void | Response;
  handlePasskeyRegistrationVerify: (req: Request, res: Response) => Promise<void | Response> | void | Response;
  handlePasskeyList: (req: Request, res: Response) => Promise<void | Response> | void | Response;
  handlePasskeyRevoke: (req: Request, res: Response) => Promise<void | Response> | void | Response;
  handlePasskeyRename?: (req: Request, res: Response) => Promise<void | Response> | void | Response;
  handleResetAuth: (req: Request, res: Response) => Promise<void | Response> | void | Response;
}

export type { HealthSnapshot };

export interface ServerStatusRouteDependencies {
  express: Pick<ExpressFactory, 'json'>;
  process: Pick<NodeJS.Process, 'env' | 'platform' | 'pid' | 'ppid' | 'kill' | 'exit'>;
  ohpichamberVersion: string;
  runtimeName: string;
  serverStartedAt: string;
  gracefulShutdown: (options?: { exitProcess?: boolean }) => Promise<void>;
  getHealthSnapshot: () => HealthSnapshot;
  getServerPort?: (() => number | null) | undefined;
  getTunnelUrl?: (() => string | null) | undefined;
  getOmpVersion?: (() => string | null | undefined) | null | undefined;
  getServerId?: (() => Promise<string | null> | string | null) | undefined;
  tunnelAuthController?: Pick<TunnelAuthControllerContract, 'classifyRequestScope' | 'getTunnelSessionFromRequest' | 'requireTunnelSession'> | null | undefined;
  uiAuthController?: Pick<UiAuthControllerContract, 'requireAuth' | 'resolveAuthContext'> | null | undefined;
}

export type CandidateEntry = {
  type: string;
  url: string;
  priority: number;
} | RelayPairingCandidate;

export interface AuthAndAccessRouteDependencies {
  express: Pick<ExpressFactory, 'json'>;
  tunnelAuthController: TunnelAuthControllerContract;
  uiAuthController: UiAuthControllerContract;
  remoteClientAuthRuntime: {
    listClients: () => Promise<RemoteClient[]>;
    createClient: (input: ClientInput) => Promise<CreatedClient>;
    revokeClient: (id: string) => Promise<{ revoked: boolean; client?: RemoteClient }>;
    purgeRevokedClients: () => Promise<{ purged: number }>;
    authenticateBearerToken: (token: string, req: BearerRequest) => Promise<ClientAuthentication | null>;
  };
  clientPairingRuntime: {
    createPairingSession: (input: PairingInput) => Promise<{ pairing: PairingSession }>;
    listPendingSessions: () => Promise<PairingSession[]>;
    cancelPairingSession: (id: string) => Promise<{ cancelled: boolean }>;
    redeemPairingSession: (input: RedemptionInput) => Promise<{
      pairing: PairingSession;
      client: RemoteClient;
      token: string;
      replacedClientIds: string[];
    }>;
  };
  readSettingsFromDiskMigrated: () => Promise<{ tunnelSessionTtlMs?: RawValue } | null | undefined>;
  normalizeTunnelSessionTtlMs: (value: RawValue) => number;
  getRelayPairingCandidate?: ((options: { ensureEnabled: boolean }) => Promise<CandidateEntry | null>) | undefined;
  reconcileRelay?: (() => Promise<void> | void) | undefined;
  removeClientPushDevices?: ((clientIds: string[]) => Promise<void>) | undefined;
  getLegacyDataPresence?: (() => Promise<boolean> | boolean) | undefined;
  getPairingTransports?: ((req: Request) => Promise<{ local: string | null; lan: string | null; relayAvailable: boolean }> | { local: string | null; lan: string | null; relayAvailable: boolean }) | undefined;
  getDirectCandidateUrls?: ((req: Request) => string[]) | undefined;
  getServerId?: (() => Promise<string | null> | string | null) | undefined;
  getServerLabel?: (() => string) | undefined;
}

export interface CommonRequestMiddlewareDependencies {
  express: Pick<ExpressFactory, 'json' | 'urlencoded'>;
  verboseRequestLogs?: boolean | undefined;
  skipBodyParsing?: ((req: Request) => boolean) | undefined;
}

export const errorDetailsSchema = z.object({
  message: z.string().optional(),
  statusCode: z.number().optional(),
});
