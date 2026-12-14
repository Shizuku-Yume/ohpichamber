import type { MCPServerConfig } from '@ohpichamber/agent-contract';
import { LocalMcpHost } from '@oh-my-pi/pi-coding-agent/mcp/host/local';
import { mcpUpstreams } from '@oh-my-pi/pi-coding-agent/mcp/host/peers';
import { McpStore } from '@oh-my-pi/pi-coding-agent/mcp/host/store';
import { refreshStoredManagedMcpOAuthCredential } from '@oh-my-pi/pi-coding-agent/mcp/oauth-credentials';
import type { MCPHttpServerConfig, MCPSseServerConfig, MCPServerConfig as SDKMCPServerConfig } from '@oh-my-pi/pi-coding-agent/mcp/types';
import { MCPManager, type MCPAuthHandler } from '@oh-my-pi/pi-coding-agent/mcp/manager';
import { mcpAuthRequired } from '../mcp-auth.ts';
import { NativeMcpError } from './mcp-errors.ts';
import type { RemoteServerConfig } from './mcp-oauth-config.ts';
import type { NativeMcpDependencies } from './mcp-dependencies.ts';

/** A transport/handshake failure that means the server wants authorization.
 * The rule is shared with the supervisor, because which apply path runs depends
 * only on whether a session is open. */
function isAuthError(detail: string, config?: SDKMCPServerConfig): boolean {
  return mcpAuthRequired({ detail, config });
}

/**
 * The child's own error text can quote what it was given, including an injected
 * credential (a provider that prints its DSN). The worker holds the resolved
 * values it handed this transport, so remove them from the detail here — the one
 * place a failure detail is formed — before it reaches the catalog, the problem
 * body or a toast. Values under four characters are skipped: blanking a token
 * that short would mangle ordinary prose without hiding anything.
 */
function scrubCredentialValues(detail: string, config: SDKMCPServerConfig): string {
  const remote = config.type === 'http' || config.type === 'sse';
  const values = remote
    ? Object.values(config.headers ?? {}).flatMap(value => value.startsWith('Bearer ') ? [value, value.slice('Bearer '.length)] : [value])
    : Object.values(config.env ?? {});
  let scrubbed = detail;
  for (const value of values.filter(value => value.trim().length >= 4).sort((left, right) => right.length - left.length)) {
    scrubbed = scrubbed.split(value).join('[redacted]');
  }
  return scrubbed;
}

interface TransportOwner {
  assertCurrent: () => void;
  allowsServer: (name: string) => boolean;
  credentialProvider: (server: RemoteServerConfig) => Promise<string>;
  authHandler: () => MCPAuthHandler | undefined;
  notificationsEnabled: () => boolean;
  wire: (name: string, manager: MCPManager) => void;
  releaseScopes: (manager: MCPManager) => void;
}

export class McpTransports {
  #owned = new Map<MCPManager, LocalMcpHost>();

  constructor(private readonly deps: NativeMcpDependencies, private readonly owner: TransportOwner) {}

  async #nativeConfig(server: MCPServerConfig): Promise<SDKMCPServerConfig> {
    await this.deps.authStorage.credentials.reload();
    if (server.transport.type === 'stdio') {
      const env: Record<string, string> = {};
      for (const [name, reference] of Object.entries(server.transport.envCredentialRefs ?? {})) {
        const provider = await this.deps.resolveCredentialRef(reference, server.scope);
        const credential = this.deps.authStorage.credentials.get(provider);
        if (!credential) throw new NativeMcpError('MCP_CREDENTIAL_UNAVAILABLE', 'An MCP credential is not available.', false);
        if (credential.type === 'oauth') {
          const refreshed = await refreshStoredManagedMcpOAuthCredential(this.deps.authStorage, provider);
          if (!refreshed.credential) throw new NativeMcpError('MCP_CREDENTIAL_UNAVAILABLE', 'An MCP credential is not available.', false);
          env[name] = refreshed.credential.access;
        } else env[name] = credential.key;
      }
      return {
        type: 'stdio', command: await this.deps.resolveCommand(server.transport), args: server.transport.args,
        cwd: this.deps.cwd, env, envPolicy: 'literal', enabled: true
      };
    }
    let remote: MCPHttpServerConfig | MCPSseServerConfig = { type: server.transport.type, url: server.transport.url, enabled: true };
    if (server.transport.credentialRef) {
      const provider = await this.deps.resolveCredentialRef(server.transport.credentialRef, server.scope);
      const credential = this.deps.authStorage.credentials.get(provider);
      if (!credential) throw new NativeMcpError('MCP_CREDENTIAL_UNAVAILABLE', 'An MCP credential is not available.', false);
      remote = credential.type === 'oauth'
        ? { ...remote, auth: { type: 'oauth', credentialId: provider } }
        : { ...remote, headers: { Authorization: `Bearer ${credential.key}` }, headerPolicy: 'origin-locked' };
    }
    const headerCredentialRefs = server.transport.headerCredentialRefs ?? {};
    const headers = { ...remote.headers };
    for (const [name, reference] of Object.entries(headerCredentialRefs)) {
      const provider = await this.deps.resolveCredentialRef(reference, server.scope);
      const credential = this.deps.authStorage.credentials.get(provider);
      if (!credential) throw new NativeMcpError('MCP_CREDENTIAL_UNAVAILABLE', 'An MCP credential is not available.', false);
      if (credential.type === 'oauth') {
        const refreshed = await refreshStoredManagedMcpOAuthCredential(this.deps.authStorage, provider);
        if (!refreshed.credential) throw new NativeMcpError('MCP_CREDENTIAL_UNAVAILABLE', 'An MCP credential is not available.', false);
        headers[name] = refreshed.credential.access;
      } else headers[name] = credential.key;
    }
    if (!server.transport.credentialRef) {
      const provider = await this.owner.credentialProvider({ ...server, transport: server.transport });
      if (this.deps.authStorage.credentials.get(provider)?.type === 'oauth') remote = { ...remote, auth: { type: 'oauth', credentialId: provider } };
    }
    if (Object.keys(headers).length > 0) return { ...remote, headers, headerPolicy: 'origin-locked' };
    return remote;
  }

  async stage(server: MCPServerConfig): Promise<MCPManager> {
    if (!server.enabled) {
      throw new NativeMcpError('CATALOG_CONFLICT', 'MCP server is disabled in the persisted configuration.', false);
    }
    if (!this.owner.allowsServer(server.serverId)) throw new NativeMcpError('CATALOG_CONFLICT', 'MCP server is outside the session policy.', false);
    const config = await this.#nativeConfig(server);
    this.owner.assertCurrent();
    if (!this.owner.allowsServer(server.serverId)) throw new NativeMcpError('CATALOG_CONFLICT', 'MCP server is outside the session policy.', false);
    const host = new LocalMcpHost({ store: McpStore.memory(), upstreams: mcpUpstreams });
    const manager = new MCPManager(this.deps.cwd, async () => ({
      configs: { [server.serverId]: config }, sources: {}, exaApiKeys: [],
    }), 0, host);
    manager.setAuthStorage(this.deps.authStorage);
    manager.setAuthHandler(this.owner.authHandler());
    manager.setNotificationsEnabled(this.owner.notificationsEnabled());
    this.#owned.set(manager, host);
    try {
      const result = await manager.connectServers({ [server.serverId]: config }, {}, undefined, 0);
      const status = await manager.waitForStartup(30_000);
      this.owner.assertCurrent();
      const failedEntry = status.failed.find(f => f.name === server.serverId);
      const errorMsg = failedEntry?.error || result.errors.get(server.serverId);
      if (errorMsg || status.pending.length || !status.connected.includes(server.serverId) || !manager.getConnection(server.serverId)?.tools) {
        const detail = scrubCredentialValues(errorMsg || (status.pending.length ? 'MCP handshake timed out' : 'MCP handshake or tools failed'), config);
        const isAuth = isAuthError(detail, config);
        throw new NativeMcpError(isAuth ? 'MCP_AUTH_REQUIRED' : 'MCP_APPLY_FAILED', detail, true);
      }
      this.owner.wire(server.serverId, manager);
      return manager;
    } catch (err) {
      await this.release([manager]);
      if (err instanceof NativeMcpError) throw err;
      const detail = scrubCredentialValues(err instanceof Error ? err.message : String(err), config);
      const isAuth = isAuthError(detail, config);
      throw new NativeMcpError(isAuth ? 'MCP_AUTH_REQUIRED' : 'MCP_APPLY_FAILED', detail, true);
    }
  }

  async release(managers: Iterable<MCPManager>): Promise<void> {
    const results = await Promise.allSettled([...managers].map(async manager => {
      this.owner.releaseScopes(manager);
      try { await manager.disconnectAll(); }
      finally { await this.#owned.get(manager)?.dispose(); }
      this.#owned.delete(manager);
    }));
    if (results.some(result => result.status === 'rejected')) throw new NativeMcpError('MCP_APPLY_FAILED', 'MCP transport cleanup failed.', true);
  }

  close(): Promise<void> {
    return this.release(this.#owned.keys());
  }
}
