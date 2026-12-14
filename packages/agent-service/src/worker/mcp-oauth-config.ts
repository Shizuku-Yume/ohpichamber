import {
  MCP_OAUTH_LOOPBACK_CALLBACK_PATH, MCP_OAUTH_LOOPBACK_CALLBACK_PORT, MCPOAuthPublicConfigurationSchema,
  type MCPOAuthConfigInput, type MCPOAuthPublicConfiguration, type MCPServerConfig,
} from '@ohpichamber/agent-contract';
import type { OAuthEndpoints } from '@oh-my-pi/pi-coding-agent/mcp/oauth-discovery';
import type { MCPOAuthConfig } from '@oh-my-pi/pi-coding-agent/mcp/oauth-flow';
import { ProjectionError } from '../projection/journal.ts';
import { NativeMcpError } from './mcp-errors.ts';

export type RemoteServerConfig = MCPServerConfig & { transport: Exclude<MCPServerConfig['transport'], { type: 'stdio' }> };

function publicOAuthConfig(input: MCPOAuthConfigInput | undefined): MCPOAuthPublicConfiguration {
  const candidate: MCPOAuthPublicConfiguration = {};
  if (!input) return MCPOAuthPublicConfigurationSchema.parse(candidate);
  if (input.authorizationUrl !== undefined) candidate.authorizationUrl = input.authorizationUrl;
  if (input.tokenUrl !== undefined) candidate.tokenUrl = input.tokenUrl;
  if (input.issuerUrl !== undefined) candidate.issuerUrl = input.issuerUrl;
  if (input.registrationUrl !== undefined) candidate.registrationUrl = input.registrationUrl;
  if (input.resourceMetadataUrl !== undefined) candidate.resourceMetadataUrl = input.resourceMetadataUrl;
  if (input.clientId !== undefined) candidate.clientId = input.clientId;
  if (input.scopes !== undefined) candidate.scopes = input.scopes;
  if (input.prompt !== undefined) candidate.prompt = input.prompt;
  if (input.redirectUri !== undefined) candidate.redirectUri = input.redirectUri;
  if (input.callbackPort !== undefined) candidate.callbackPort = input.callbackPort;
  if (input.callbackPath !== undefined) candidate.callbackPath = input.callbackPath;
  if (input.resource !== undefined) candidate.resource = input.resource;
  if (input.stripSameOriginResource !== undefined) candidate.stripSameOriginResource = input.stripSameOriginResource;
  return MCPOAuthPublicConfigurationSchema.parse(candidate);
}

export function resolveOAuthConfigs(
  server: RemoteServerConfig,
  input: MCPOAuthConfigInput | undefined,
  discovered: OAuthEndpoints | null,
  clientSecret: string | undefined,
) {
  const authorizationUrl = input?.authorizationUrl ?? discovered?.authorizationUrl;
  const tokenUrl = input?.tokenUrl ?? discovered?.tokenUrl;
  if (!authorizationUrl || !tokenUrl) {
    throw new NativeMcpError('MCP_OAUTH_FAILED', 'MCP OAuth authorization and token endpoints are required.', false);
  }
  const discoveredClientId = discovered?.clientId && discovered.clientId.trim().length > 0
    ? discovered.clientId.trim()
    : undefined;
  const issuerUrl = input?.issuerUrl ?? discovered?.issuerUrl;
  const registrationUrl = input?.registrationUrl ?? discovered?.registrationUrl;
  const resourceMetadataUrl = input?.resourceMetadataUrl;
  const clientId = input?.clientId ?? discoveredClientId;
  const scopes = input?.scopes ?? discovered?.scopes;
  const prompt = input?.prompt;
  // A runtime whose browser can reach this machine signs in on the Agent
  // Service's own loopback listener. Pinning it (rather than OMP's port 3000
  // with a random fallback) keeps the redirect stable across attempts, which
  // is what a provider's registered client expects. A caller that names a
  // Host callback (remote web, mobile) keeps that URI, and the flow then
  // completes through the `complete` action instead of the loopback listener.
  const redirectUri = input?.redirectUri
    ?? `http://localhost:${input?.callbackPort ?? MCP_OAUTH_LOOPBACK_CALLBACK_PORT}${input?.callbackPath ?? MCP_OAUTH_LOOPBACK_CALLBACK_PATH}`;
  const callbackPort = input?.callbackPort;
  const callbackPath = input?.callbackPath;
  const advertisedResource = input?.resource ?? discovered?.resource;
  const resource = advertisedResource ?? server.transport.url;
  const stripSameOriginResource = input?.stripSameOriginResource ?? advertisedResource === undefined;
  let publicConfig: MCPOAuthPublicConfiguration;
  try {
    publicConfig = publicOAuthConfig({
      authorizationUrl,
      tokenUrl,
      issuerUrl,
      registrationUrl,
      resourceMetadataUrl,
      clientId,
      scopes,
      prompt,
      redirectUri,
      callbackPort,
      callbackPath,
      resource,
      stripSameOriginResource,
    });
  } catch {
    throw new NativeMcpError('MCP_OAUTH_FAILED', 'MCP OAuth configuration or discovered endpoints are invalid.', false);
  }
  const flowConfig: MCPOAuthConfig = {
    authorizationUrl,
    tokenUrl,
    resource,
    stripSameOriginResource,
  };
  if (publicConfig.issuerUrl !== undefined) flowConfig.issuerUrl = publicConfig.issuerUrl;
  if (publicConfig.registrationUrl !== undefined) flowConfig.registrationUrl = publicConfig.registrationUrl;
  if (publicConfig.clientId !== undefined) flowConfig.clientId = publicConfig.clientId;
  if (clientSecret !== undefined) flowConfig.clientSecret = clientSecret;
  if (publicConfig.scopes !== undefined) flowConfig.scopes = publicConfig.scopes;
  if (publicConfig.prompt !== undefined) flowConfig.prompt = publicConfig.prompt;
  if (publicConfig.redirectUri !== undefined) flowConfig.redirectUri = publicConfig.redirectUri;
  if (publicConfig.callbackPort !== undefined) flowConfig.callbackPort = publicConfig.callbackPort;
  if (publicConfig.callbackPath !== undefined) flowConfig.callbackPath = publicConfig.callbackPath;
  const listenerPort = publicConfig.callbackPort ?? MCP_OAUTH_LOOPBACK_CALLBACK_PORT;
  const listenerPath = publicConfig.callbackPath ?? MCP_OAUTH_LOOPBACK_CALLBACK_PATH;
  const redirect = publicConfig.redirectUri ? new URL(publicConfig.redirectUri) : undefined;
  // A redirect completes locally only when it is exactly the listener this
  // flow binds. Any other URI — a Host route, a custom scheme, or a loopback
  // port that belongs to something else (an SSH tunnel, say) — reaches a
  // different listener, so the code has to arrive through the `complete`
  // action instead of this one.
  const localLoopback = redirect !== undefined
    && redirect.protocol === 'http:'
    && (redirect.hostname === 'localhost' || redirect.hostname === '127.0.0.1' || redirect.hostname === '[::1]')
    && Number(redirect.port || '80') === listenerPort
    && redirect.pathname === listenerPath;
  const requiresCallbackInput = redirect !== undefined && !localLoopback;
  // A non-local redirect never returns here, and OMP would otherwise bind its
  // default port 3000 (and refuse to sign in at all when a dev server holds
  // it) or a loopback port that is already someone else's. A random port keeps
  // the unused listener out of everyone's way; the code arrives through the
  // `complete` action instead.
  if (requiresCallbackInput && flowConfig.callbackPort === undefined) flowConfig.callbackPort = 0;
  return { publicConfig, flowConfig, requiresCallbackInput };
}

export function createManualInputController(flowSignal: AbortSignal) {
  let queued: string | undefined;
  let waiter: ((value: string) => void) | undefined;
  return {
    submit: (input: string) => {
      if (waiter) {
        const resolve = waiter;
        waiter = undefined;
        resolve(input);
        return;
      }
      queued = input;
    },
    waitForInput: (waitSignal?: AbortSignal) => {
      if (flowSignal.aborted || waitSignal?.aborted) {
        return Promise.resolve('');
      }
      if (queued !== undefined) {
        const value = queued;
        queued = undefined;
        return Promise.resolve(value);
      }
      const deferred = Promise.withResolvers<string>();
      const cleanup = () => {
        flowSignal.removeEventListener('abort', onAbort);
        waitSignal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        cleanup();
        if (waiter === resolveInput) waiter = undefined;
        deferred.resolve('');
      };
      const resolveInput = (value: string) => {
        cleanup();
        deferred.resolve(value);
      };
      waiter = resolveInput;
      flowSignal.addEventListener('abort', onAbort, { once: true });
      waitSignal?.addEventListener('abort', onAbort, { once: true });
      return deferred.promise;
    },
  };
}

/** The provider's own sentence is the diagnostic: OMP writes DCR rejection,
 * issuer mismatch, token exchange, port-in-use and state-mismatch causes for a
 * reader, and replacing them with one opaque line hides the only actionable
 * detail the user has. A native code wins because it carries the status map;
 * a Host policy refusal keeps its own code so the panel can answer it as
 * policy rather than as a provider failure. */
export function toOAuthError(error: Error | undefined, aborted: boolean, cancelReason?: NativeMcpError): NativeMcpError | ProjectionError {
  if (cancelReason) return cancelReason;
  if (error instanceof NativeMcpError || error instanceof ProjectionError) return error;
  if (aborted) return new NativeMcpError('MCP_OAUTH_CANCELLED', 'MCP OAuth was cancelled.', false);
  if (error?.message.trim()) {
    // OMP folds a rejected dynamic client registration into one sentence
    // (`#missingClientIdError`: "…dynamic client registration was rejected
    // (POST … → HTTP 403 — unapproved_client)…"); the stable code lets the
    // panel pre-fill and focus its client-ID field.
    const rejected = /dynamic client registration was rejected|unapproved_client/i.test(error.message);
    return new NativeMcpError(rejected ? 'MCP_OAUTH_CLIENT_REGISTRATION_REJECTED' : 'MCP_OAUTH_FAILED', error.message, false);
  }
  return new NativeMcpError('MCP_OAUTH_FAILED', 'MCP OAuth authentication failed.', true);
}
