import type {
  CatalogOperationError, CatalogWorkerIdentity, MCPCatalogState, MCPServerConfig, MCPServerScope, MCPTool,
} from '@ohpichamber/agent-contract';
import type { AuthStorage as SDKAuthStorage } from '@oh-my-pi/pi-coding-agent/session/auth-storage';

export interface NativeMcpDependencies {
  readonly cwd: string;
  readonly configPath: string;
  readonly userConfigPath?: string;
  readonly worker: CatalogWorkerIdentity;
  readonly authStorage: SDKAuthStorage;
  /** Host-authorized opaque reference -> private AuthStorage provider namespace, in the namespace scope the server's owning file assigns it. */
  readonly resolveCredentialRef: (reference: string, scope: MCPServerScope) => Promise<string>;
  readonly resolveCommand: (server: Extract<MCPServerConfig['transport'], { type: 'stdio' }>) => Promise<string>;
  readonly sanitizeTool: (tool: MCPTool) => MCPTool;
  readonly onCatalog: (state: MCPCatalogState) => void;
  /** Non-throwing observer; MCP_CLEANUP_FAILED does not undo a committed catalog. */
  readonly onRuntimeFailure: (error: CatalogOperationError) => void;
  readonly isCurrent: () => boolean;
}
