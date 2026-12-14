import {
  CatalogWorkerIdentitySchema, CounterSchema, EntityIdSchema, JsonObjectSchema,
  MCPApplyRequestSchema, MCPAppliedRevisionsSchema, MCPCatalogReadSchema,
  MCPCatalogStateSchema, MCPConfigurationStateSchema, MCPConfigureRequestSchema,
  type MCPOAuthRequest, type MCPOAuthResult, MCPReconnectRequestSchema,
  MCPToolSchema, MCPWorkerApplyOutcomeSchema,
  type CatalogWorkerIdentity, type MCPApplyRequest,
  type MCPAppliedRevisions, type MCPCatalogRead, type MCPCatalogState,
  type MCPConfigurationState, type MCPConfigureRequest, type MCPReconnectRequest,
  type MCPWorkerApplyOutcome,
} from '@ohpichamber/agent-contract';
import type { MCPConnectionTestResult } from '@ohpichamber/agent-contract';
import type { AgentSession } from '@oh-my-pi/pi-coding-agent';
import {
  MCPManager, type MCPAuthHandler, type MCPLoadResult, type MCPServerDetail,
  type MCPServerSummary, type MCPToolGrant, type MCPToolScope,
} from '@oh-my-pi/pi-coding-agent/mcp/manager';
import { cfgMcpAllowedServers } from '@oh-my-pi/pi-coding-agent/mcp/settings';
import { cfgToolsApproval } from '@oh-my-pi/pi-coding-agent/tools/settings';
import type { AuthStorage as SDKAuthStorage } from '@oh-my-pi/pi-coding-agent/session/auth-storage';
import { ProjectionError } from '../projection/journal.ts';
import { MCPDiscoveredToolSchema, MCPToolDiscoverySchema, type MCPDiscoveredTool, type MCPToolDiscovery } from './mcp/protocol.ts';
import { NativeMcpError } from './mcp-errors.ts';
import { readNativeMcpConfiguration, writeNativeMcpConfiguration } from './mcp-configuration.ts';
import type { NativeMcpDependencies } from './mcp-dependencies.ts';
import { McpOAuth } from './mcp-oauth.ts';
import { McpToolViews } from './mcp-tool-views.ts';
import { McpTransports } from './mcp-transport.ts';

export { readNativeMcpConfigurationIfPresent, writeNativeMcpConfiguration } from './mcp-configuration.ts';
export type { NativeMcpDependencies } from './mcp-dependencies.ts';
export * from './mcp/protocol.ts';
export { NativeMcpError } from './mcp-errors.ts';

type NativeTools = MCPLoadResult['tools'];
type McpSession = Pick<AgentSession, 'isDisposed' | 'settings' | 'refreshMCPTools' | 'refreshBaseSystemPrompt'>;

/**
 * Stable native factory manager. Each server has a real SDK manager so replacement
 * handshakes cannot tear down the last usable connection. The root publishes all
 * definitions/tools together; reconnect replaces only its addressed server.
 */
export class WorkerMcp extends MCPManager {
  #active = new Map<string, MCPManager>();
  readonly #oauth: McpOAuth;
  readonly #views: McpToolViews;
  readonly #transports: McpTransports;
  #session: McpSession | undefined;
  #stopPolicyWatch: (() => void) | undefined;
  #promptManagers: Map<string, MCPManager> | undefined;
  #closed = false;
  #tail: Promise<void> = Promise.resolve();
  #catalog: MCPCatalogState;
  #configuration: MCPConfigurationState | undefined;
  #notificationListeners = new Set<Parameters<MCPManager['addNotificationListener']>[0]>();
  #statusListeners = new Set<Parameters<MCPManager['addConnectionStatusListener']>[0]>();
  #catalogListeners = new Set<Parameters<MCPManager['addCatalogChangeListener']>[0]>();
  #toolsHandler: Parameters<MCPManager['setOnToolsChanged']>[0] | undefined;
  #resourcesHandler: Parameters<MCPManager['setOnResourcesChanged']>[0] | undefined;
  #promptsHandler: Parameters<MCPManager['setOnPromptsChanged']>[0] | undefined;
  #authHandler: MCPAuthHandler | undefined;
  #notificationsEnabled = false;

  /**
   * The root session this catalog names. A completed `/btw` branch rekeys the
   * native session in place, so every published catalog and the persisted
   * configuration read must address the minted id.
   */
  private worker: CatalogWorkerIdentity;

  constructor(private readonly deps: NativeMcpDependencies) {
    super(deps.cwd);
    this.worker = CatalogWorkerIdentitySchema.parse(deps.worker);
    this.#oauth = new McpOAuth(deps, {
      worker: () => this.worker,
      assertCurrent: () => this.#assertCurrent(),
      capture: state => this.#capture(state),
      serialize: operation => this.#serialize(operation),
      active: name => this.#active.has(name),
      disconnectServer: name => this.disconnectServer(name),
    });
    this.#views = new McpToolViews({
      isCurrent: () => !this.#closed && deps.isCurrent(),
      assertCurrent: () => this.#assertCurrent(),
      active: () => this.#active,
      settings: () => this.#session?.settings,
      observerFailed: () => deps.onRuntimeFailure({ code: 'MCP_OBSERVER_FAILED', detail: 'An MCP catalog observer failed.', retryable: false }),
    });
    this.#transports = new McpTransports(deps, {
      assertCurrent: () => this.#assertCurrent(),
      allowsServer: name => this.#views.allowsServer(name),
      credentialProvider: server => this.#oauth.credentialProvider(server),
      authHandler: () => this.#authHandler,
      notificationsEnabled: () => this.#notificationsEnabled,
      wire: (name, manager) => this.#wire(name, manager),
      releaseScopes: manager => this.#views.release(manager),
    });
    this.#catalog = MCPCatalogStateSchema.parse({
      worker: this.worker, runtimeStatus: 'unavailable',
      appliedRevision: null, catalogRevision: '0', activeServers: [], tools: [],
    });
  }

  /**
   * Follow the native session rekey. The worker generation and workspace stay
   * put; only the addressed root moves, so the published catalog keeps naming
   * the live session the Host now binds.
   */
  rekey(rootSessionId: string): void {
    if (this.worker.rootSessionId === rootSessionId) return;
    this.worker = CatalogWorkerIdentitySchema.parse({ ...this.worker, rootSessionId });
    this.#catalog = { ...this.#catalog, worker: this.worker };
    this.deps.onCatalog(this.#catalog);
  }

  /** Pass this manager with enableMCP:true, then attach the factory's real session. */
  attachSession(session: McpSession): void {
    this.#assertCurrent();
    if (this.#session && this.#session !== session) throw new NativeMcpError('CATALOG_CONFLICT', 'MCP session is already attached.', false);
    if (this.#session === session) return;
    this.#session = session;
    this.#stopPolicyWatch = session.settings.onEffectiveChange([cfgToolsApproval, cfgMcpAllowedServers], () => {
      this.#views.notifyViews();
      void this.#serialize(async () => {
        if (!this.#configuration) return;
        const permitted = new Map([...this.#active].filter(([name]) => this.#views.allowsServer(name)));
        await this.#publish(permitted, this.#configuration, this.#catalog.appliedRevision);
      }).catch(() => {
        if (!this.#closed) this.deps.onRuntimeFailure({ code: 'MCP_APPLY_FAILED', detail: 'MCP policy refresh failed.', retryable: true });
      });
    });
  }

  read(captured: MCPConfigurationState): MCPCatalogRead {
    const configuration = this.#capture(captured);
    const usable = this.#catalog.runtimeStatus === 'ready' && this.#catalog.appliedRevision !== null
      && [...this.#active].every(([name, manager]) => manager.getConnectionStatus(name) === 'connected'
        && manager.getConnection(name)?.tools !== undefined);
    return MCPCatalogReadSchema.parse({
      configuration, workerCatalog: { ...this.#catalog, runtimeStatus: usable ? 'ready' : 'unavailable' },
    });
  }

  /** A real isolated handshake; never publishes session tools or replaces a live connection. */
  test(serverId: string, captured: MCPConfigurationState): Promise<MCPConnectionTestResult> {
    return this.#serialize(async () => {
      const configuration = this.#capture(captured);
      const owner = { workspaceId: configuration.workspaceId, serverId: EntityIdSchema.parse(serverId), persistedRevision: configuration.persistedRevision };
      const server = configuration.config.servers.find(candidate => candidate.serverId === serverId);
      if (!server) throw new NativeMcpError('CATALOG_CONFLICT', 'MCP server is not configured.', false);
      let manager: MCPManager | undefined;
      try {
        manager = await this.#transports.stage(server);
        return { ...owner, status: 'connected', toolCount: manager.getTools().length };
      } catch (error) {
        if (error instanceof ProjectionError) throw error;
        return {
          ...owner, status: 'failed', error: error instanceof NativeMcpError ? error.operationError
            : { code: 'MCP_RECONNECT_FAILED', detail: 'MCP connection test failed.', retryable: true }
        };
      } finally { if (manager) await this.#transports.release([manager]); }
    });
  }

  /**
   * Names the tools of every enabled server through a real isolated handshake.
   * It publishes nothing and keeps no transport, because the workspace tool
   * catalog must answer before any session owns an applied MCP runtime.
   */
  discover(captured: MCPConfigurationState): Promise<MCPToolDiscovery> {
    return this.#serialize(async () => {
      const configuration = this.#capture(captured);
      const enabled = configuration.config.servers.filter(server => server.enabled && this.#views.allowsServer(server.serverId));
      const staged = await Promise.allSettled(enabled.map(async server => ({ server, manager: await this.#transports.stage(server) })));
      const tools: MCPDiscoveredTool[] = [];
      const managers: MCPManager[] = [];
      try {
        for (const attempt of staged) {
          // A server that cannot connect contributes no tools: configure and
          // apply already report that failure, and one bad server must not hide
          // the tools a sibling server serves.
          if (attempt.status !== 'fulfilled') continue;
          managers.push(attempt.value.manager);
          for (const tool of attempt.value.manager.getTools()) {
            tools.push(MCPDiscoveredToolSchema.parse({
              serverId: attempt.value.server.serverId, name: tool.name, description: tool.description ?? '',
            }));
          }
        }
      } finally {
        await this.#transports.release(managers).catch(() => { /* discovery commits no runtime to keep */ });
      }
      return MCPToolDiscoverySchema.parse({
        workspaceId: configuration.workspaceId, persistedRevision: configuration.persistedRevision,
        tools: tools.sort((left, right) => left.serverId.localeCompare(right.serverId) || left.name.localeCompare(right.name)),
      });
    });
  }

  /** Called once by the serialized workspace owner, never once per fan-out root. */
  persist(raw: MCPConfigureRequest, next: MCPConfigurationState): Promise<MCPConfigurationState> {
    return this.#serialize(async () => {
      const request = MCPConfigureRequestSchema.parse(raw);
      const configuration = this.#capture(next);
      const current = await readNativeMcpConfiguration(this.deps.configPath, this.worker.workspaceId, this.deps.userConfigPath);
      if (current.config.servers.some(s => s.managed === false && s.scope === 'project')) {
        throw new NativeMcpError('CATALOG_CONFLICT', 'Hand-written or unmanaged MCP configuration cannot be mutated in place.', false);
      }
      if (request.expectedPersistedRevision !== current.persistedRevision
        || BigInt(configuration.persistedRevision) <= BigInt(current.persistedRevision)
        || JSON.stringify(configuration.config) !== JSON.stringify(request.config)) {
        throw new NativeMcpError('CATALOG_CONFLICT', 'MCP configuration revision changed.', false);
      }
      const persisted = await writeNativeMcpConfiguration(this.deps.configPath, configuration, this.deps.userConfigPath);
      await this.#oauth.retireIncompatible(persisted);
      return persisted;
    });
  }

  apply(raw: MCPApplyRequest, captured: MCPConfigurationState): Promise<MCPWorkerApplyOutcome> {
    return this.#serialize(async () => {
      const request = MCPApplyRequestSchema.parse(raw);
      const configuration = this.#capture(captured);
      if (request.persistedRevision !== configuration.persistedRevision) {
        throw new NativeMcpError('CATALOG_CONFLICT', 'MCP configuration revision changed.', false);
      }
      await this.#oauth.retireIncompatible(configuration);
      const next = new Map<string, MCPManager>();
      const attempts = await Promise.allSettled(configuration.config.servers.filter(server => server.enabled && this.#views.allowsServer(server.serverId)).map(async server => {
        const manager = await this.#transports.stage(server);
        next.set(server.serverId, manager);
      }));
      if (attempts.some(attempt => attempt.status === 'rejected')) {
        await this.#transports.release(next.values());
        const rejections = attempts.filter((a): a is PromiseRejectedResult => a.status === 'rejected');
        const authRejection = rejections.find(r => r.reason instanceof NativeMcpError && r.reason.code === 'MCP_AUTH_REQUIRED');
        const chosen = authRejection ?? rejections[0];
        const code = chosen?.reason instanceof NativeMcpError ? chosen.reason.code : 'MCP_APPLY_FAILED';
        const detail = chosen?.reason instanceof Error ? chosen.reason.message : 'MCP runtime application failed; the prior catalog is retained.';
        return this.#failed(configuration, code, detail);
      }
      try {
        await this.#publish(next, configuration, configuration.persistedRevision);
        return MCPWorkerApplyOutcomeSchema.parse({ worker: this.worker, outcome: 'applied', revisions: this.#revisions(configuration) });
      } catch {
        await this.#transports.release([...next.values()].filter(manager => ![...this.#active.values()].includes(manager)));
        return this.#failed(configuration, 'MCP_APPLY_FAILED', 'MCP runtime application or cleanup failed.');
      }
    });
  }

  reconnect(serverId: string, raw: MCPReconnectRequest, captured: MCPConfigurationState): Promise<MCPCatalogRead> {
    return this.#serialize(async () => {
      EntityIdSchema.parse(serverId);
      const request = MCPReconnectRequestSchema.parse(raw);
      if (request.workerGeneration !== this.worker.workerGeneration) {
        throw new NativeMcpError('WORKER_GENERATION_CONFLICT', 'The MCP worker generation changed.', false);
      }
      const configuration = this.#capture(captured);
      if (request.persistedRevision !== configuration.persistedRevision
        || request.expectedCatalogRevision !== this.#catalog.catalogRevision
        || this.#catalog.appliedRevision !== configuration.persistedRevision) {
        throw new NativeMcpError('CATALOG_CONFLICT', 'MCP applied configuration or catalog changed.', false, this.read(configuration));
      }
      const server = configuration.config.servers.find(item => item.serverId === serverId && item.enabled);
      if (!server || !this.#active.has(serverId)) {
        throw new NativeMcpError('MCP_RECONNECT_FAILED', 'The configured MCP runtime is not available.', true, this.read(configuration));
      }
      let candidate: MCPManager | undefined;
      try {
        candidate = await this.#transports.stage(server);
        const next = new Map(this.#active);
        next.set(serverId, candidate);
        await this.#publish(next, configuration, configuration.persistedRevision);
        return this.read(configuration);
      } catch {
        if (candidate && this.#active.get(serverId) !== candidate) await this.#transports.release([candidate]);
        throw new NativeMcpError('MCP_RECONNECT_FAILED', 'MCP reconnect failed; retained runtime state is included.', true, this.read(configuration));
      }
    });
  }

  oauthRead(serverId: string, captured: MCPConfigurationState): Promise<MCPOAuthResult> {
    return this.#oauth.oauthRead(serverId, captured);
  }

  oauthExecute(serverId: string, raw: MCPOAuthRequest, captured: MCPConfigurationState): Promise<MCPOAuthResult> {
    return this.#oauth.oauthExecute(serverId, raw, captured);
  }

  #wire(name: string, manager: MCPManager): void {
    const current = () => this.#views.visibleManager(name) === manager;
    // The SDK emits a child-only grant without notifying the owner's prompt handler.
    manager.addToolsChangedListener(() => { if (current()) this.#views.notifyViews(); });
    manager.setOnToolsChanged(async () => {
      if (!current()) return;
      await this.#serialize(async () => {
        if (!current() || !this.#configuration || manager.getConnection(name)?.tools === undefined) return;
        try { await this.#publish(new Map(this.#active), this.#configuration, this.#catalog.appliedRevision); }
        catch { if (current()) this.deps.onRuntimeFailure({ code: 'MCP_APPLY_FAILED', detail: 'MCP tool schema rebuild failed.', retryable: true }); }
      });
    });
    manager.addConnectionStatusListener(event => {
      if (!current()) return;
      if (this.#configuration) this.deps.onCatalog(this.read(this.#configuration).workerCatalog);
      for (const listener of this.#statusListeners) {
        try { listener(event); }
        catch { this.deps.onRuntimeFailure({ code: 'MCP_OBSERVER_FAILED', detail: 'An MCP connection observer failed.', retryable: false }); }
      }
    });
    manager.addCatalogChangeListener(event => {
      if (current()) for (const listener of this.#catalogListeners) listener(event);
    });
    manager.addNotificationListener((...args) => {
      if (current()) for (const listener of this.#notificationListeners) listener(...args);
    });
    manager.setOnResourcesChanged((...args) => { if (current()) this.#resourcesHandler?.(...args); });
    manager.setOnPromptsChanged((...args) => { if (current()) this.#promptsHandler?.(...args); });
  }

  async #publish(next: Map<string, MCPManager>, configuration: MCPConfigurationState, appliedRevision: string | null): Promise<void> {
    this.#assertCurrent();
    const session = this.#session;
    if (!session || session.isDisposed) throw new NativeMcpError('MCP_APPLY_FAILED', 'The MCP session is not available.', true);
    const nativeTools = this.#views.tools(next);
    const tools = nativeTools.map(tool => MCPToolSchema.parse(this.deps.sanitizeTool(MCPToolSchema.parse({
      serverId: tool.mcpServerName, toolId: tool.name, name: tool.name,
      description: tool.description ?? '', inputSchema: JsonObjectSchema.parse(tool.parameters),
    }))));
    if ([...next].some(([name, manager]) => !this.#views.allowsServer(name) || manager.getConnectionStatus(name) !== 'connected')) throw new Error('MCP connection lost');
    const catalog = MCPCatalogStateSchema.parse({
      worker: this.worker, runtimeStatus: 'ready', appliedRevision,
      catalogRevision: CounterSchema.parse((BigInt(this.#catalog.catalogRevision) + 1n).toString()),
      activeServers: [...next.keys()].sort(), tools,
    });
    const previous = this.#active;
    // Only the prompt builder needs the candidate before commit. Calls, grants and
    // followers keep the previous issuer until the whole publication succeeds.
    this.#promptManagers = next;
    try {
      await session.refreshMCPTools(nativeTools);
      await session.refreshBaseSystemPrompt();
      await this.#toolsHandler?.(nativeTools);
      this.#assertCurrent();
      if (session.isDisposed || [...next].some(([name, manager]) => !this.#views.allowsServer(name) || manager.getConnectionStatus(name) !== 'connected')) throw new Error('MCP runtime retired');
      for (const manager of next.values()) this.#views.mirrorScopes(manager);
    } catch (error) {
      this.#promptManagers = undefined;
      if (this.#closed || session.isDisposed) throw error;
      try {
        await session.refreshMCPTools(this.getTools());
        await session.refreshBaseSystemPrompt();
        await this.#toolsHandler?.(this.getTools());
      } catch {
        this.#catalog = { ...this.#catalog, runtimeStatus: 'unavailable' };
        this.deps.onRuntimeFailure({ code: 'MCP_APPLY_FAILED', detail: 'MCP tool registry rollback failed.', retryable: false });
      }
      throw error;
    }
    this.#promptManagers = undefined;
    this.#active = next;
    this.#catalog = catalog;
    this.#configuration = configuration;
    this.deps.onCatalog(catalog);
    this.#views.notifyViews();
    try {
      await this.#transports.release([...previous.values()].filter(manager => ![...next.values()].includes(manager)));
    } catch {
      // The new runtime is already committed. Keep ownership of the old
      // transport for close(), and report cleanup separately from apply.
      this.deps.onRuntimeFailure({ code: 'MCP_CLEANUP_FAILED', detail: 'A replaced MCP transport could not be closed.', retryable: true });
    }
  }

  #revisions(configuration: MCPConfigurationState): MCPAppliedRevisions {
    const { runtimeStatus, appliedRevision, catalogRevision } = this.read(configuration).workerCatalog;
    return MCPAppliedRevisionsSchema.parse({ runtimeStatus, appliedRevision, catalogRevision });
  }
  #failed(configuration: MCPConfigurationState, code: string, detail: string): MCPWorkerApplyOutcome {
    return MCPWorkerApplyOutcomeSchema.parse({
      worker: this.worker, outcome: 'failed',
      revisions: this.#revisions(configuration), error: { code, detail, retryable: true }
    });
  }
  #capture(raw: MCPConfigurationState): MCPConfigurationState {
    this.#assertCurrent();
    const configuration = MCPConfigurationStateSchema.parse(raw);
    if (configuration.workspaceId !== this.worker.workspaceId) throw new NativeMcpError('CATALOG_CONFLICT', 'MCP workspace does not match this worker.', false);
    if (this.#catalog.appliedRevision !== null && BigInt(configuration.persistedRevision) < BigInt(this.#catalog.appliedRevision)) throw new NativeMcpError('CATALOG_CONFLICT', 'MCP configuration capture is stale.', false);
    this.#oauth.markIncompatible(configuration);
    return configuration;
  }
  #assertCurrent(): void {
    if (this.#closed || !this.deps.isCurrent()) throw new NativeMcpError('WORKER_GENERATION_CONFLICT', 'The MCP worker generation is retired.', false);
  }
  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(() => { this.#assertCurrent(); return operation(); });
    this.#tail = result.then(() => undefined, () => undefined);
    return result;
  }

  override getTools(scope?: MCPToolScope): NativeTools { return this.#views.getTools(scope); }
  override get toolViewsRevision(): number { return this.#views.toolViewsRevision; }

  override openToolScope(scope: MCPToolScope, seed?: MCPToolScope | null): boolean {
    return this.#views.openToolScope(scope, seed);
  }

  override closeToolScope(scope: MCPToolScope): MCPToolGrant[] {
    return this.#views.closeToolScope(scope);
  }

  override grantToolScope(scope: MCPToolScope, tools: readonly MCPToolGrant[]): void {
    this.#views.grantToolScope(scope, tools);
  }

  override trackToolCall(scope: MCPToolScope, toolCallId: string): () => void {
    return this.#views.trackToolCall(scope, toolCallId);
  }

  override listServers(): MCPServerSummary[] {
    return [...this.#active.keys()].sort().flatMap(name => {
      const detail = this.describeServer(name);
      return detail ? [{ name, origin: detail.origin, transport: detail.transport, status: detail.status, tools: detail.tools }] : [];
    });
  }

  override describeServer(name: string): MCPServerDetail | undefined {
    const manager = this.#views.visibleManager(name);
    const detail = manager?.describeServer(name);
    if (!manager || !detail) return undefined;
    return {
      name, origin: 'config', transport: detail.transport, status: detail.status,
      tools: manager.getTools().filter(this.#views.toolPolicy()).map(tool => tool.name),
      resources: detail.resources, resourceTemplates: detail.resourceTemplates, prompts: detail.prompts,
    };
  }

  override async mountServer(..._args: Parameters<MCPManager['mountServer']>): Promise<never> {
    throw new NativeMcpError('UNSUPPORTED_CAPABILITY', 'MCP mounts require Host configuration.', false);
  }
  override async unmountServer(_name: string): Promise<never> {
    throw new NativeMcpError('UNSUPPORTED_CAPABILITY', 'MCP removal requires Host configuration.', false);
  }
  override async restartServer(_name: string): Promise<never> {
    throw new NativeMcpError('UNSUPPORTED_CAPABILITY', 'MCP restart requires a revision-checked Host reconnect.', false);
  }
  override getConnectedServers(): string[] { return this.getAllServerNames().filter(name => this.getConnectionStatus(name) === 'connected'); }
  override getAllServerNames(): string[] { return [...this.#active.keys()].filter(name => this.#views.visibleManager(name)); }
  override getConnection(name: string) { return this.#views.visibleManager(name)?.getConnection(name); }
  override getConnectionStatus(name: string) { return this.#views.visibleManager(name)?.getConnectionStatus(name) ?? 'disconnected'; }
  override getServerConfig(name: string) { return this.#views.visibleManager(name)?.getServerConfig(name); }
  override getSource(name: string) { return this.#views.visibleManager(name)?.getSource(name); }
  override getServerResources(name: string) { return this.#views.visibleManager(name)?.getServerResources(name); }
  override getServerPrompts(name: string) { return this.#views.visibleManager(name)?.getServerPrompts(name); }
  override getServerInstructions(): Map<string, string> {
    if (this.#closed || !this.deps.isCurrent()) return new Map();
    return new Map([...(this.#promptManagers ?? this.#active)].flatMap(([name, manager]) =>
      this.#views.allowsServer(name) ? [...manager.getServerInstructions()] : []));
  }
  override async waitForConnection(name: string) { const manager = this.#views.visibleManager(name); if (!manager) throw new NativeMcpError('MCP_RECONNECT_FAILED', 'MCP server is not active.', true); return manager.waitForConnection(name); }
  override async ensureServerResources(name: string): Promise<void> { const manager = this.#views.visibleManager(name); if (!manager) throw new NativeMcpError('MCP_APPLY_FAILED', 'MCP server is not active.', true); await manager.ensureServerResources(name); }
  override async readServerResource(...args: Parameters<MCPManager['readServerResource']>) { return this.#views.visibleManager(args[0])?.readServerResource(...args); }
  override async executePrompt(...args: Parameters<MCPManager['executePrompt']>) { return this.#views.visibleManager(args[0])?.executePrompt(...args); }
  override async refreshServerTools(name: string): Promise<void> { const manager = this.#views.visibleManager(name); if (!manager) throw new NativeMcpError('MCP_APPLY_FAILED', 'MCP server is not active.', true); await manager.refreshServerTools(name); }
  override async refreshAllTools(): Promise<void> { await Promise.all([...this.#active.values()].map(manager => manager.refreshAllTools())); }
  override async refreshServerResources(name: string): Promise<void> {
    const manager = this.#views.visibleManager(name);
    if (!manager) throw new NativeMcpError('MCP_APPLY_FAILED', 'MCP server is not active.', true);
    await manager.refreshServerResources(name);
  }
  override async refreshServerPrompts(name: string): Promise<void> {
    const manager = this.#views.visibleManager(name);
    if (!manager) throw new NativeMcpError('MCP_APPLY_FAILED', 'MCP server is not active.', true);
    await manager.refreshServerPrompts(name);
  }
  override async reconcileBrowserFilter(enabled: boolean): Promise<void> {
    await Promise.all([...this.#active.values()].map(manager => manager.reconcileBrowserFilter(enabled)));
    if (this.#session && !this.#session.isDisposed) {
      await this.#session.refreshMCPTools(this.getTools());
      await this.#session.refreshBaseSystemPrompt();
    }
    if (this.#configuration) this.deps.onCatalog(this.read(this.#configuration).workerCatalog);
  }
  override async reconcileProjectConfig(enabled: boolean): Promise<void> {
    await Promise.all([...this.#active.values()].map(manager => manager.reconcileProjectConfig(enabled)));
    if (this.#session && !this.#session.isDisposed) {
      await this.#session.refreshMCPTools(this.getTools());
      await this.#session.refreshBaseSystemPrompt();
    }
    if (this.#configuration) this.deps.onCatalog(this.read(this.#configuration).workerCatalog);
  }
  override async waitForPendingConnections(): Promise<void> { await Promise.all([...this.#active.values()].map(manager => manager.waitForPendingConnections())); }
  override async waitForStartup(timeoutMs: number) { const states = await Promise.all([...this.#active.values()].map(manager => manager.waitForStartup(timeoutMs))); return { connected: states.flatMap(state => state.connected), pending: states.flatMap(state => state.pending), failed: states.flatMap(state => state.failed) }; }
  override setAuthStorage(storage: SDKAuthStorage): void { if (storage !== this.deps.authStorage) throw new NativeMcpError('CATALOG_CONFLICT', 'MCP must use the session credential owner.', false); }
  override setAuthHandler(handler: MCPAuthHandler | undefined): void { this.#authHandler = handler; for (const manager of this.#active.values()) manager.setAuthHandler(handler); }
  override setNotificationsEnabled(enabled: boolean): void { this.#notificationsEnabled = enabled; for (const manager of this.#active.values()) manager.setNotificationsEnabled(enabled); }
  override getNotificationState() { return { enabled: this.#notificationsEnabled, subscriptions: new Map([...this.#active.values()].flatMap(manager => [...manager.getNotificationState().subscriptions])) }; }
  override addToolsChangedListener(listener: Parameters<MCPManager['addToolsChangedListener']>[0]): () => void {
    return this.#views.addToolsChangedListener(listener);
  }
  override addNotificationListener(listener: Parameters<MCPManager['addNotificationListener']>[0]): () => void { this.#notificationListeners.add(listener); return () => { this.#notificationListeners.delete(listener); }; }
  override addConnectionStatusListener(listener: Parameters<MCPManager['addConnectionStatusListener']>[0]): () => void { this.#statusListeners.add(listener); return () => { this.#statusListeners.delete(listener); }; }
  override addCatalogChangeListener(listener: Parameters<MCPManager['addCatalogChangeListener']>[0]): () => void { this.#catalogListeners.add(listener); return () => { this.#catalogListeners.delete(listener); }; }
  override setOnToolsChanged(handler: Parameters<MCPManager['setOnToolsChanged']>[0]): void { this.#toolsHandler = handler; }
  override setOnResourcesChanged(handler: Parameters<MCPManager['setOnResourcesChanged']>[0]): void { this.#resourcesHandler = handler; }
  override setOnPromptsChanged(handler: Parameters<MCPManager['setOnPromptsChanged']>[0]): void { this.#promptsHandler = handler; for (const name of this.getConnectedServers()) if (this.getServerPrompts(name)?.length) handler(name); }
  override async disconnectServer(name: string): Promise<void> {
    const pending = this.#oauth.abort(name);
    if (pending) await pending;
    const manager = this.#active.get(name);
    if (!manager) throw new NativeMcpError('MCP_RECONNECT_FAILED', 'MCP server is not active.', false);
    await manager.disconnectServer(name);
    this.#catalog = { ...this.#catalog, runtimeStatus: 'unavailable' };
    if (this.#session && !this.#session.isDisposed) await this.#session.refreshMCPTools(this.getTools());
    this.deps.onCatalog(this.#catalog);
  }
  override async reconnectServer(name: string, options?: Parameters<MCPManager['reconnectServer']>[1]) {
    this.#assertCurrent();
    const manager = this.#views.visibleManager(name);
    if (!manager) throw new NativeMcpError('MCP_RECONNECT_FAILED', 'MCP server is not active.', true);
    return manager.reconnectServer(name, options);
  }
  override async disconnectAll(): Promise<void> { await this.close(); }
  async close(): Promise<void> {
    this.#closed = true;
    this.#stopPolicyWatch?.();
    this.#stopPolicyWatch = undefined;
    this.#views.close();
    await this.#oauth.close();
    await this.#transports.close();
    await this.#tail;
    this.#active.clear();
    this.#session = undefined;
  }
}
