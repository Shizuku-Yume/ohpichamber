import type { MCPManager, MCPLoadResult, MCPToolGrant, MCPToolScope } from '@oh-my-pi/pi-coding-agent/mcp/manager';
import type { AgentSession } from '@oh-my-pi/pi-coding-agent';
import { cfgMcpAllowedServers } from '@oh-my-pi/pi-coding-agent/mcp/settings';
import { createLegacyMCPToolName, createMCPToolName } from '@oh-my-pi/pi-coding-agent/mcp/tool-bridge';
import { resolveApproval, resolveApprovalFromContext } from '@oh-my-pi/pi-coding-agent/tools/approval';
import { NativeMcpError } from './mcp-errors.ts';

type NativeTools = MCPLoadResult['tools'];
type TrackedCall = { scope: MCPToolScope; releases: Map<MCPManager, () => void> };

interface ViewOwner {
  isCurrent: () => boolean;
  assertCurrent: () => void;
  active: () => ReadonlyMap<string, MCPManager>;
  settings: () => AgentSession['settings'] | undefined;
  observerFailed: () => void;
}

export class McpToolViews {
  #scopes = new Map<MCPToolScope, MCPToolScope | null | undefined>();
  #scopeManagers = new Set<MCPManager>();
  #calls = new Map<string, TrackedCall>();
  #viewsRevision = 1;
  #toolListeners = new Set<Parameters<MCPManager['addToolsChangedListener']>[0]>();

  constructor(private readonly owner: ViewOwner) {}

  addToolsChangedListener(listener: Parameters<MCPManager['addToolsChangedListener']>[0]): () => void {
    this.#toolListeners.add(listener);
    return () => { this.#toolListeners.delete(listener); };
  }

  release(manager: MCPManager): void {
    if (this.#scopeManagers.delete(manager)) {
      for (const call of this.#calls.values()) {
        call.releases.get(manager)?.();
        call.releases.delete(manager);
      }
      for (const scope of this.#scopes.keys()) manager.closeToolScope(scope);
    }
  }

  close(): void {
    for (const scope of this.#scopes.keys()) this.closeToolScope(scope);
    this.#viewsRevision++;
    this.#toolListeners.clear();
  }

  visibleManager(name: string): MCPManager | undefined {
    return this.owner.isCurrent() && this.allowsServer(name) ? this.owner.active().get(name) : undefined;
  }

  allowsServer(name: string): boolean {
    const settings = this.owner.settings();
    const allowed = settings && cfgMcpAllowedServers.get(settings);
    return !allowed?.length || allowed.includes(name);
  }

  // A view can only narrow native visibility. Prompt/allow decisions still belong to OMP at execution.
  toolPolicy(): (tool: Pick<NativeTools[number], 'name' | 'legacyName'>) => boolean {
    const { approvalMode, userPolicies } = resolveApprovalFromContext({ settings: this.owner.settings() });
    return tool => resolveApproval({ name: tool.name, legacyName: tool.legacyName }, undefined, approvalMode, userPolicies).policy !== 'deny';
  }

  tools(managers: ReadonlyMap<string, MCPManager>, scope?: MCPToolScope): NativeTools {
    const permits = this.toolPolicy();
    return [...managers].flatMap(([name, manager]) => this.allowsServer(name)
      ? manager.getTools(scope).filter(tool => tool.mcpServerName === name && permits(tool)) : []
    ).sort((a, b) => a.name.localeCompare(b.name));
  }

  getTools(scope?: MCPToolScope): NativeTools {
    if (!this.owner.isCurrent() || (scope !== undefined && !this.#scopes.has(scope))) return [];
    return this.tools(this.owner.active(), scope);
  }

  get toolViewsRevision(): number { return this.#viewsRevision; }

  notifyViews(): void {
    this.#viewsRevision++;
    for (const listener of this.#toolListeners) {
      try { listener(); }
      catch { this.owner.observerFailed(); }
    }
  }

  mirrorScopes(manager: MCPManager): void {
    if (this.#scopeManagers.has(manager)) return;
    const opened: MCPToolScope[] = [];
    try {
      for (const [scope, seed] of this.#scopes) {
        if (!manager.openToolScope(scope, seed)) throw new NativeMcpError('CATALOG_CONFLICT', 'MCP tool view is already owned.', false);
        opened.push(scope);
      }
      this.#scopeManagers.add(manager);
    } catch (error) {
      for (const scope of opened) manager.closeToolScope(scope);
      throw error;
    }
  }

  openToolScope(scope: MCPToolScope, seed?: MCPToolScope | null): boolean {
    this.owner.assertCurrent();
    // "owner" is the SDK's implicit root, never a child view we may open or dispose.
    if (!scope || scope === 'owner' || this.#scopes.has(scope)) return false;
    if (seed != null && seed !== 'owner' && !this.#scopes.has(seed)) return false;
    const opened: MCPManager[] = [];
    try {
      for (const manager of this.#scopeManagers) {
        if (!manager.openToolScope(scope, seed)) return false;
        opened.push(manager);
      }
      this.#scopes.set(scope, seed);
      this.#viewsRevision++;
      return true;
    } finally {
      if (!this.#scopes.has(scope)) for (const manager of opened) manager.closeToolScope(scope);
    }
  }

  closeToolScope(scope: MCPToolScope): MCPToolGrant[] {
    if (!this.#scopes.delete(scope)) return [];
    for (const [id, call] of this.#calls) if (call.scope === scope) this.#releaseCall(id, call);
    const grants: MCPToolGrant[] = [];
    for (const manager of this.#scopeManagers) {
      for (const grant of manager.closeToolScope(scope)) {
        if (this.visibleManager(grant.server) === manager && this.#allowsGrant(grant)) grants.push(grant);
      }
    }
    this.#viewsRevision++;
    return grants;
  }

  #allowsGrant(grant: MCPToolGrant): boolean {
    return typeof grant.tool === 'string' && this.toolPolicy()({
      name: createMCPToolName(grant.server, grant.tool), legacyName: createLegacyMCPToolName(grant.server, grant.tool),
    });
  }

  grantToolScope(scope: MCPToolScope, tools: readonly MCPToolGrant[]): void {
    if (!this.owner.isCurrent() || !this.#scopes.has(scope)) return;
    for (const grant of tools) {
      const manager = this.visibleManager(grant.server);
      // Only the current server manager can validate its issuer and the live entry id.
      if (manager && this.#allowsGrant(grant)) manager.grantToolScope(scope, [grant]);
    }
    this.#viewsRevision++;
  }

  trackToolCall(scope: MCPToolScope, toolCallId: string): () => void {
    this.owner.assertCurrent();
    if (!this.#scopes.has(scope) || !toolCallId || this.#calls.has(toolCallId)) {
      throw new NativeMcpError('CATALOG_CONFLICT', 'MCP tool call has no unique live view.', false);
    }
    const call: TrackedCall = { scope, releases: new Map() };
    this.#calls.set(toolCallId, call);
    try {
      for (const manager of this.owner.active().values()) call.releases.set(manager, manager.trackToolCall(scope, toolCallId));
      return () => this.#releaseCall(toolCallId, call);
    } catch (error) {
      this.#releaseCall(toolCallId, call);
      throw error;
    }
  }

  #releaseCall(id: string, call: TrackedCall): void {
    if (this.#calls.get(id) !== call) return;
    this.#calls.delete(id);
    for (const release of call.releases.values()) release();
    call.releases.clear();
  }
}
