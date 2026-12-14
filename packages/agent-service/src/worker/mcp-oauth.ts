import { createHash, randomUUID } from 'node:crypto';
import {
  EntityIdSchema, MCPOAuthConfigInputSchema, MCPOAuthPendingFlowSchema, MCPOAuthRequestSchema, MCPOAuthResultSchema,
  type CatalogWorkerIdentity, type MCPConfigurationState, type MCPOAuthConfigInput, type MCPOAuthPendingFlow,
  type MCPOAuthRequest, type MCPOAuthResult,
} from '@ohpichamber/agent-contract';
import { parseCallbackInput } from '@oh-my-pi/pi-ai/oauth/callback-server';
import { discoverOAuthEndpoints, type OAuthEndpoints } from '@oh-my-pi/pi-coding-agent/mcp/oauth-discovery';
import { resolveMcpOAuthEndpointsFromServer } from '@oh-my-pi/pi-coding-agent/mcp/oauth-reauth';
import { MCPOAuthFlow, type MCPStoredOAuthCredential } from '@oh-my-pi/pi-coding-agent/mcp/oauth-flow';
import type { MCPServerConfig as SDKMCPServerConfig } from '@oh-my-pi/pi-coding-agent/mcp/types';
import { ProjectionError } from '../projection/journal.ts';
import { operationErrorDetail } from '../protocol.ts';
import { NativeMcpError } from './mcp-errors.ts';
import { readNativeMcpConfiguration } from './mcp-configuration.ts';
import { createManualInputController, resolveOAuthConfigs, toOAuthError, type RemoteServerConfig } from './mcp-oauth-config.ts';
import type { NativeMcpDependencies } from './mcp-dependencies.ts';

type OAuthController = ConstructorParameters<typeof MCPOAuthFlow>[1];

interface OAuthFlowEntry {
  readonly flowId: string;
  readonly serverId: string;
  readonly persistedRevision: string;
  readonly workerGeneration: string;
  readonly server: RemoteServerConfig;
  readonly abort: AbortController;
  requiresCallbackInput: boolean;
  settled: boolean;
  pendingFlow: MCPOAuthPendingFlow | undefined;
  /** A Host policy refusal (`ProjectionError`) keeps its own code, so the panel
   * can answer it as policy instead of as a broken provider connection. */
  error: NativeMcpError | ProjectionError | undefined;
  cancelReason: NativeMcpError | undefined;
  submitInput: ((input: string) => void) | undefined;
  done: Promise<void>;
}

interface OAuthOwner {
  worker: () => CatalogWorkerIdentity;
  assertCurrent: () => void;
  capture: (state: MCPConfigurationState) => MCPConfigurationState;
  serialize: <T>(operation: () => Promise<T>) => Promise<T>;
  active: (name: string) => boolean;
  disconnectServer: (name: string) => Promise<void>;
}

export class McpOAuth {
  #oauth = new Map<string, OAuthFlowEntry>();

  constructor(private readonly deps: NativeMcpDependencies, private readonly owner: OAuthOwner) {}

  abort(name: string): Promise<void> | undefined {
    const entry = this.#oauth.get(name);
    return entry && this.#abortEntry(entry);
  }

  async close(): Promise<void> {
    const pending = [...this.#oauth.values()];
    this.#oauth.clear();
    for (const flow of pending) flow.abort.abort();
    await Promise.allSettled(pending.map(flow => flow.done));
  }

  async oauthRead(serverId: string, captured: MCPConfigurationState): Promise<MCPOAuthResult> {
    const configuration = this.owner.capture(captured);
    await this.retireIncompatible(configuration);
    const server = this.#remoteServer(serverId, configuration);
    await this.#assertPersistedServer(configuration, server);
    const authenticated = await this.#isAuthenticated(server);
    await this.#assertPersistedServer(configuration, server);
    const entry = this.#oauth.get(serverId);
    if (entry && !entry.settled && entry.pendingFlow) {
      return MCPOAuthResultSchema.parse({
        serverId,
        worker: this.owner.worker(),
        persistedRevision: configuration.persistedRevision,
        status: 'pending',
        authenticated,
        pendingFlow: entry.pendingFlow,
      });
    }
    // A flow that fails after the browser handoff settles with an error but has
    // no request left to throw it from: the panel polls this read and would
    // otherwise reset with nothing to show. Report the cause here exactly once,
    // then retire the entry so the next read is a plain unauthenticated answer.
    // A user cancel keeps its neutral result: #abortEntry retires the entry, so no
    // settled entry with an error is left to read.
    const failure = !authenticated && entry?.settled ? entry.error : undefined;
    if (failure) {
      if (this.#oauth.get(serverId) === entry) this.#oauth.delete(serverId);
      return MCPOAuthResultSchema.parse({
        serverId,
        worker: this.owner.worker(),
        persistedRevision: configuration.persistedRevision,
        status: 'unauthenticated',
        authenticated: false,
        error: failure instanceof ProjectionError
          ? { code: failure.code, detail: operationErrorDetail(failure.code, failure.message), retryable: failure.status >= 500 }
          : { code: failure.code, detail: operationErrorDetail(failure.code, failure.message), retryable: failure.retryable },
      });
    }
    return MCPOAuthResultSchema.parse(
      authenticated
        ? {
          serverId,
          worker: this.owner.worker(),
          persistedRevision: configuration.persistedRevision,
          status: 'authenticated',
          authenticated: true,
        }
        : {
          serverId,
          worker: this.owner.worker(),
          persistedRevision: configuration.persistedRevision,
          status: 'unauthenticated',
          authenticated: false,
        },
    );
  }

  async oauthExecute(serverId: string, raw: MCPOAuthRequest, captured: MCPConfigurationState): Promise<MCPOAuthResult> {
    EntityIdSchema.parse(serverId);
    const request = MCPOAuthRequestSchema.parse(raw);
    if (request.workerGeneration !== this.owner.worker().workerGeneration) {
      throw new NativeMcpError('WORKER_GENERATION_CONFLICT', 'The MCP worker generation changed.', false);
    }
    const configuration = this.owner.capture(captured);
    await this.retireIncompatible(configuration);
    if (request.persistedRevision !== configuration.persistedRevision) {
      throw new NativeMcpError('CATALOG_CONFLICT', 'MCP configuration revision changed.', false);
    }
    const server = this.#remoteServer(serverId, configuration);
    switch (request.action) {
      case 'start':
        return this.#oauthStart(serverId, request.oauth, configuration, server);
      case 'complete':
        return this.#oauthComplete(serverId, request.flowId, request.callbackInput, configuration, server);
      case 'cancel':
        return this.#oauthCancel(serverId, request.flowId, configuration, server);
      case 'disconnect':
        return this.#oauthDisconnect(serverId, configuration, server);
    }
  }

  async #oauthStart(
    serverId: string,
    rawOAuth: MCPOAuthConfigInput | undefined,
    configuration: MCPConfigurationState,
    server: RemoteServerConfig,
  ): Promise<MCPOAuthResult> {
    const existing = this.#oauth.get(serverId);
    if (existing && !existing.settled) {
      // Single-flight stays, but a second click is not a catalog conflict the
      // user must decode: the panel renders "sign-in already in progress".
      throw new NativeMcpError('MCP_OAUTH_IN_PROGRESS', 'MCP sign-in is already in progress.', false);
    }
    const flowId = randomUUID();
    const abort = new AbortController();
    const authReady = Promise.withResolvers<MCPOAuthPendingFlow>();
    const entry: OAuthFlowEntry = {
      flowId,
      serverId,
      persistedRevision: configuration.persistedRevision,
      workerGeneration: this.owner.worker().workerGeneration,
      server,
      abort,
      requiresCallbackInput: false,
      settled: false,
      pendingFlow: undefined,
      error: undefined,
      cancelReason: undefined,
      submitInput: undefined,
      done: Promise.resolve(),
    };
    this.#oauth.set(serverId, entry);
    entry.done = this.#runOAuthFlow(entry, rawOAuth, authReady);
    try {
      const pendingFlow = await authReady.promise;
      await this.#assertPersistedFlow(entry);
      const authenticated = await this.#isAuthenticated(server);
      await this.#assertPersistedFlow(entry);
      return MCPOAuthResultSchema.parse({
        serverId,
        worker: this.owner.worker(),
        persistedRevision: configuration.persistedRevision,
        status: 'pending',
        authenticated,
        pendingFlow,
      });
    } catch (error) {
      const wasAborted = entry.abort.signal.aborted;
      const capturedError = error instanceof Error ? error : entry.error;
      entry.abort.abort();
      await entry.done;
      if (this.#oauth.get(serverId) === entry) this.#oauth.delete(serverId);
      throw toOAuthError(capturedError, wasAborted, entry.cancelReason);
    }
  }

  /** OMP's reauth engine probes the server anonymously and reads the
   * `WWW-Authenticate`/`Mcp-Auth-Server` challenge before falling back to
   * well-known metadata, which is the only way a challenge-only server
   * (Linear-style `resource_metadata`, path-scoped issuers) advertises where to
   * sign in. The config is bare on purpose: a saved credential would make the
   * probe succeed and report that reauthorization is unnecessary. A user who
   * names the issuer or the protected-resource metadata keeps that answer. */
  async #discoverOAuthEndpoints(entry: OAuthFlowEntry, input: MCPOAuthConfigInput | undefined): Promise<OAuthEndpoints | null> {
    if (input?.issuerUrl !== undefined || input?.resourceMetadataUrl !== undefined) {
      return discoverOAuthEndpoints(
        entry.server.transport.url,
        input.issuerUrl,
        input.resourceMetadataUrl,
        { signal: entry.abort.signal },
      );
    }
    const serverConfig: SDKMCPServerConfig = { type: entry.server.transport.type, url: entry.server.transport.url, enabled: true };
    return resolveMcpOAuthEndpointsFromServer(serverConfig, {
      signal: entry.abort.signal,
      authStorage: this.deps.authStorage,
      cwd: this.deps.cwd,
    });
  }

  async #runOAuthFlow(
    entry: OAuthFlowEntry,
    rawOAuth: MCPOAuthConfigInput | undefined,
    authReady: PromiseWithResolvers<MCPOAuthPendingFlow>,
  ): Promise<void> {
    try {
      const oauthInput = rawOAuth ? MCPOAuthConfigInputSchema.parse(rawOAuth) : undefined;
      await this.#assertPersistedFlow(entry);
      let discovered: OAuthEndpoints | null = null;
      if (oauthInput?.authorizationUrl === undefined || oauthInput?.tokenUrl === undefined) {
        discovered = await this.#discoverOAuthEndpoints(entry, oauthInput);
        this.#assertFlowCurrent(entry);
        if (!discovered) {
          throw new NativeMcpError('MCP_OAUTH_FAILED', 'MCP OAuth endpoints could not be discovered.', true);
        }
      }
      let clientSecret: string | undefined;
      if (oauthInput?.clientSecretRef) {
        const provider = await this.deps.resolveCredentialRef(oauthInput.clientSecretRef, entry.server.scope);
        const credential = this.deps.authStorage.credentials.get(provider);
        if (credential?.type !== 'api_key') throw new NativeMcpError('MCP_CREDENTIAL_UNAVAILABLE', 'MCP OAuth client secret is unavailable.', false);
        clientSecret = credential.key;
      }
      const { flowConfig, requiresCallbackInput } = resolveOAuthConfigs(entry.server, oauthInput, discovered, clientSecret);
      entry.requiresCallbackInput = requiresCallbackInput;
      await this.#assertPersistedFlow(entry);
      const manualInput = createManualInputController(entry.abort.signal);
      entry.submitInput = manualInput.submit;
      const controller: OAuthController = {
        signal: entry.abort.signal,
        onAuth: info => {
          const pendingCandidate: MCPOAuthPendingFlow = {
            flowId: entry.flowId,
            authorizationUrl: info.url,
          };
          // OMP advertises a `/launch` URL on its loopback listener whenever the
          // redirect has a loopback hostname, even when that listener is only a
          // random-port placeholder or another program's port (an SSH tunnel's
          // route, say). When the code comes back through `complete`, no such
          // listener is serving `/launch`, so the browser would hit a dead port.
          if (info.launchUrl !== undefined && !entry.requiresCallbackInput) pendingCandidate.launchUrl = info.launchUrl;
          if (info.instructions !== undefined) pendingCandidate.instructions = info.instructions;
          const pendingFlow = MCPOAuthPendingFlowSchema.parse(pendingCandidate);
          entry.pendingFlow = pendingFlow;
          authReady.resolve(pendingFlow);
        },
        onManualCodeInput: waitSignal => manualInput.waitForInput(waitSignal),
      };
      const flow = new MCPOAuthFlow(flowConfig, controller);
      const credentials = await flow.login();
      await this.#assertPersistedFlow(entry);
      const stored: MCPStoredOAuthCredential = {
        ...credentials,
        type: 'oauth',
        authorizedAt: Date.now(),
        tokenUrl: flowConfig.tokenUrl,
        clientId: flow.resolvedClientId,
        clientSecret: flowConfig.clientSecret ?? flow.registeredClientSecret,
        resource: flow.resource,
        authorizationUrl: flow.authorizationUrl,
      };
      const provider = await this.credentialProvider(entry.server);
      await this.#assertPersistedFlow(entry);
      // Native credential replacement commits synchronously; reject retirement in this same turn.
      this.#assertFlowCurrent(entry);
      await this.deps.authStorage.credentials.set(provider, stored);
      await this.deps.authStorage.credentials.reload();
      await this.#assertPersistedFlow(entry);
      if (this.deps.authStorage.credentials.get(provider)?.type !== 'oauth') {
        throw new NativeMcpError('MCP_OAUTH_FAILED', 'MCP OAuth credential persistence failed.', true);
      }
    } catch (error) {
      // A Host policy refusal is not a provider failure: keeping its code and
      // status lets the panel answer it as a policy refusal while the
      // provider's own sentence still travels for a genuine sign-in failure.
      const nativeError = error instanceof ProjectionError
        ? error
        : toOAuthError(error instanceof Error ? error : undefined, entry.abort.signal.aborted, entry.cancelReason);
      entry.error = nativeError;
      if (!entry.pendingFlow) {
        if (this.#oauth.get(entry.serverId) === entry) this.#oauth.delete(entry.serverId);
        authReady.reject(nativeError);
      }
    } finally {
      entry.settled = true;
      entry.submitInput = undefined;
      if (!entry.pendingFlow && !entry.error) {
        const missingUrlError = new NativeMcpError('MCP_OAUTH_FAILED', 'MCP OAuth did not produce an authorization URL.', true);
        entry.error = missingUrlError;
        if (this.#oauth.get(entry.serverId) === entry) this.#oauth.delete(entry.serverId);
        authReady.reject(missingUrlError);
      }
    }
  }

  async #oauthComplete(
    serverId: string,
    flowId: string,
    callbackInput: string | undefined,
    configuration: MCPConfigurationState,
    server: RemoteServerConfig,
  ): Promise<MCPOAuthResult> {
    const entry = this.#oauth.get(serverId);
    if (!entry || entry.flowId !== flowId || !entry.pendingFlow) {
      throw new NativeMcpError('MCP_OAUTH_NOT_FOUND', 'No matching MCP OAuth flow is pending.', false);
    }
    await this.#assertPersistedFlow(entry);
    if (callbackInput !== undefined) {
      const parsed = parseCallbackInput(callbackInput);
      const expectedState = new URL(entry.pendingFlow.authorizationUrl).searchParams.get('state');
      if (!parsed.code || (expectedState && parsed.state && parsed.state !== expectedState)) {
        await this.#abortEntry(entry);
        throw new NativeMcpError('MCP_OAUTH_FAILED', 'MCP OAuth callback input is invalid.', false);
      }
      if (!entry.settled && entry.submitInput) {
        entry.submitInput(callbackInput);
      }
    } else if (!entry.settled && entry.requiresCallbackInput) {
      await this.#abortEntry(entry);
      throw new NativeMcpError('MCP_OAUTH_FAILED', 'A non-local OAuth redirect requires callbackInput to complete.', false);
    }
    await entry.done;
    if (this.#oauth.get(serverId) === entry) this.#oauth.delete(serverId);
    if (entry.error) throw entry.error;
    await this.#assertPersistedServer(configuration, server);
    const authenticated = await this.#isAuthenticated(server);
    await this.#assertPersistedServer(configuration, server);
    if (!authenticated) {
      throw new NativeMcpError('MCP_OAUTH_FAILED', 'MCP OAuth credential is not available.', true);
    }
    return MCPOAuthResultSchema.parse({
      serverId,
      worker: this.owner.worker(),
      persistedRevision: configuration.persistedRevision,
      status: 'authenticated',
      authenticated: true,
    });
  }

  async #oauthCancel(
    serverId: string,
    flowId: string,
    configuration: MCPConfigurationState,
    server: RemoteServerConfig,
  ): Promise<MCPOAuthResult> {
    const entry = this.#oauth.get(serverId);
    if (!entry || entry.flowId !== flowId || entry.settled) {
      throw new NativeMcpError('MCP_OAUTH_NOT_FOUND', 'No matching MCP OAuth flow is pending.', false);
    }
    await this.#abortEntry(entry);
    await this.#assertPersistedServer(configuration, server);
    return this.oauthRead(serverId, configuration);
  }

  async #oauthDisconnect(
    serverId: string,
    configuration: MCPConfigurationState,
    server: RemoteServerConfig,
  ): Promise<MCPOAuthResult> {
    const pending = this.#oauth.get(serverId);
    if (pending) await this.#abortEntry(pending);
    return this.owner.serialize(async () => {
      const activeFlow = this.#oauth.get(serverId);
      if (activeFlow) await this.#abortEntry(activeFlow);
      await this.#assertPersistedServer(configuration, server);
      const provider = await this.credentialProvider(server);
      await this.#assertPersistedServer(configuration, server);
      await this.deps.authStorage.credentials.remove(provider);
      await this.deps.authStorage.credentials.reload();
      await this.#assertPersistedServer(configuration, server);
      if (this.deps.authStorage.credentials.get(provider)?.type === 'oauth') {
        throw new NativeMcpError('MCP_OAUTH_FAILED', 'MCP OAuth credential could not be removed.', true);
      }
      // Reapply/reconnect stays explicit; the revoked bearer must not continue
      // in an old transport. Disconnecting an un-applied server is unnecessary.
      if (this.owner.active(serverId)) await this.owner.disconnectServer(serverId);
      return this.oauthRead(serverId, configuration);
    });
  }

  #assertFlowCurrent(entry: OAuthFlowEntry): void {
    this.owner.assertCurrent();
    if (this.#oauth.get(entry.serverId) !== entry) {
      throw entry.cancelReason ?? new NativeMcpError('MCP_OAUTH_CANCELLED', 'MCP OAuth was cancelled.', false);
    }
    if (entry.abort.signal.aborted) {
      throw entry.cancelReason ?? new NativeMcpError('MCP_OAUTH_CANCELLED', 'MCP OAuth was cancelled.', false);
    }
  }
  async #assertPersistedServer(configuration: MCPConfigurationState, server: RemoteServerConfig): Promise<void> {
    this.owner.assertCurrent();
    const persisted = await readNativeMcpConfiguration(this.deps.configPath, this.owner.worker().workspaceId, this.deps.userConfigPath);
    this.owner.assertCurrent();
    if (persisted.persistedRevision !== configuration.persistedRevision) {
      await this.retireIncompatible(persisted);
      throw new NativeMcpError('CATALOG_CONFLICT', 'MCP configuration revision changed.', false);
    }
    const persistedServer = this.#remoteServer(server.serverId, persisted);
    if (JSON.stringify(persistedServer) !== JSON.stringify(server)) {
      await this.retireIncompatible(persisted);
      throw new NativeMcpError('CATALOG_CONFLICT', 'MCP server configuration changed.', false);
    }
  }
  async #assertPersistedFlow(entry: OAuthFlowEntry): Promise<void> {
    this.#assertFlowCurrent(entry);
    const persisted = await readNativeMcpConfiguration(this.deps.configPath, this.owner.worker().workspaceId, this.deps.userConfigPath);
    this.#assertFlowCurrent(entry);
    const persistedServer = persisted.config.servers.find(item => item.serverId === entry.serverId);
    if (persisted.persistedRevision !== entry.persistedRevision
      || !persistedServer
      || JSON.stringify(persistedServer) !== JSON.stringify(entry.server)) {
      const conflict = new NativeMcpError('CATALOG_CONFLICT', 'MCP configuration changed during OAuth.', false);
      entry.cancelReason = conflict;
      entry.abort.abort();
      if (this.#oauth.get(entry.serverId) === entry) this.#oauth.delete(entry.serverId);
      throw conflict;
    }
  }
  markIncompatible(configuration: MCPConfigurationState): void {
    for (const [serverId, entry] of this.#oauth) {
      const currentServer = configuration.config.servers.find(item => item.serverId === serverId);
      if (entry.persistedRevision !== configuration.persistedRevision
        || !currentServer
        || JSON.stringify(currentServer) !== JSON.stringify(entry.server)) {
        entry.cancelReason = new NativeMcpError('CATALOG_CONFLICT', 'MCP configuration changed during OAuth.', false);
        entry.abort.abort();
      }
    }
  }
  async retireIncompatible(configuration: MCPConfigurationState): Promise<void> {
    const incompatible: OAuthFlowEntry[] = [];
    for (const [serverId, entry] of this.#oauth) {
      const currentServer = configuration.config.servers.find(item => item.serverId === serverId);
      if (entry.persistedRevision !== configuration.persistedRevision
        || !currentServer
        || JSON.stringify(currentServer) !== JSON.stringify(entry.server)) {
        entry.cancelReason = new NativeMcpError('CATALOG_CONFLICT', 'MCP configuration changed during OAuth.', false);
        incompatible.push(entry);
      }
    }
    for (const entry of incompatible) await this.#abortEntry(entry);
  }
  async #abortEntry(entry: OAuthFlowEntry): Promise<void> {
    entry.abort.abort();
    await entry.done;
    if (this.#oauth.get(entry.serverId) === entry) this.#oauth.delete(entry.serverId);
  }
  async credentialProvider(server: RemoteServerConfig): Promise<string> {
    return server.transport.credentialRef
      ? await this.deps.resolveCredentialRef(server.transport.credentialRef, server.scope)
      : `ohpichamber-mcp-oauth-${createHash('sha256').update(JSON.stringify([this.owner.worker().workspaceId, server.serverId, server.transport.url])).digest('hex')}`;
  }
  async #isAuthenticated(server: RemoteServerConfig): Promise<boolean> {
    const provider = await this.credentialProvider(server);
    await this.deps.authStorage.credentials.reload();
    this.owner.assertCurrent();
    return this.deps.authStorage.credentials.get(provider)?.type === 'oauth';
  }

  #remoteServer(serverId: string, configuration: MCPConfigurationState): RemoteServerConfig {
    EntityIdSchema.parse(serverId);
    const server = configuration.config.servers.find(item => item.serverId === serverId);
    if (!server || server.transport.type === 'stdio') throw new NativeMcpError('MCP_OAUTH_FAILED', 'OAuth requires a configured HTTP or SSE server.', false);
    return { ...server, transport: server.transport };
  }
}
