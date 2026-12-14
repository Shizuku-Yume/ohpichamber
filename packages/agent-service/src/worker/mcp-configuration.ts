import { lstat, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { MCPConfigurationStateSchema, type MCPConfigurationState, type MCPServerConfig } from '@ohpichamber/agent-contract';
import { readMCPConfigFile, writeMCPConfigFile } from '@oh-my-pi/pi-coding-agent/mcp/config-writer';
import type { MCPConfigFile } from '@oh-my-pi/pi-coding-agent/mcp/types';
import { withFileLock } from '@oh-my-pi/pi-utils/file-lock';
import { NativeMcpError } from './mcp-errors.ts';
import {
  definition, projectUnmanagedMcpConfiguration, projectUserServers, writeUserServers,
} from './mcp-user-file.ts';

type ManagedFile = MCPConfigFile & { ohpichamber: MCPConfigurationState };

// Only the service's definition-only native format is projected. An arbitrary
// SDK file containing secret headers/env is not silently rewritten or exposed.
const DefinitionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('stdio'), command: z.string().min(1), args: z.array(z.string()), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('http'), url: z.string(), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('sse'), url: z.string(), enabled: z.boolean() }),
]);
const ManagedFileSchema = z.strictObject({
  $schema: z.string().optional(),
  mcpServers: z.record(z.string(), DefinitionSchema),
  disabledServers: z.array(z.string()),
  ohpichamber: MCPConfigurationStateSchema,
});

function managedFile(configuration: MCPConfigurationState): ManagedFile {
  return {
    mcpServers: Object.fromEntries(configuration.config.servers.map(server => [server.serverId, definition(server)])),
    disabledServers: configuration.config.servers.filter(server => !server.enabled).map(server => server.serverId),
    ohpichamber: configuration,
  };
}


function stripManaged(server: MCPServerConfig): MCPServerConfig {
  const copy = { ...server };
  delete copy.managed;
  return copy;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
    throw new NativeMcpError('MCP_CONFIG_WRITE_FAILED', 'MCP configuration could not be checked.', true);
  }
}

/** Project ids the managed file owns. A hand-written or other-workspace file is refused, never overwritten. */
async function managedProjectServerIds(configPath: string, workspaceId: string): Promise<Set<string>> {
  if (!await pathExists(configPath)) return new Set();
  let raw: MCPConfigFile;
  try {
    raw = await readMCPConfigFile(configPath);
  } catch {
    throw new NativeMcpError('CATALOG_CONFLICT', 'Hand-written or unmanaged MCP configuration cannot be mutated in place.', false);
  }
  const managed = ManagedFileSchema.safeParse(raw);
  if (!managed.success || managed.data.ohpichamber.workspaceId !== workspaceId) {
    throw new NativeMcpError('CATALOG_CONFLICT', 'Hand-written or unmanaged MCP configuration cannot be mutated in place.', false);
  }
  return new Set(Object.keys(managed.data.mcpServers));
}

/** Rewrites only the project-owned managed file; the user file is never touched here. */
async function writeProjectServers(configPath: string, configuration: MCPConfigurationState): Promise<void> {
  const servers = configuration.config.servers
    .filter(server => server.scope !== 'user')
    .map(server => ({ ...stripManaged(server), scope: 'project' as const }));
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
  try {
    await withFileLock(configPath, async () => {
      await writeMCPConfigFile(configPath, managedFile({
        workspaceId: configuration.workspaceId,
        persistedRevision: configuration.persistedRevision,
        config: { servers },
      }));
    });
  } catch (error) {
    if (error instanceof NativeMcpError) throw error;
    throw new NativeMcpError('MCP_CONFIG_WRITE_FAILED', 'MCP configuration could not be committed.', true);
  }
}

/** Project servers commit last: the project file carries the persisted revision. */
export async function writeNativeMcpConfiguration(
  configPath: string,
  captured: MCPConfigurationState,
  userConfigPath?: string,
): Promise<MCPConfigurationState> {
  const configuration = MCPConfigurationStateSchema.parse(captured);
  const userServers = configuration.config.servers.filter(server => server.scope === 'user');
  if (userServers.length > 0 && userConfigPath === undefined) {
    throw new NativeMcpError('MCP_CONFIG_WRITE_FAILED', 'Global user MCP storage is unavailable.', true);
  }
  const projectIds = await managedProjectServerIds(configPath, configuration.workspaceId);
  const committedProjectIds = new Set(configuration.config.servers.filter(server => server.scope !== 'user').map(server => server.serverId));
  const effectiveProjectIds = new Set([...projectIds, ...committedProjectIds]);
  if (userConfigPath !== undefined) {
    await writeUserServers(userConfigPath, configuration.workspaceId, userServers.map(stripManaged), effectiveProjectIds);
  }
  await writeProjectServers(configPath, configuration);
  return { ...configuration, config: { servers: configuration.config.servers.map(stripManaged) } };
}

/** First-use storage may be absent; malformed or unreadable configured files still fail closed. */
export async function readNativeMcpConfigurationIfPresent(
  configPath: string,
  workspaceId: string,
  userConfigPath?: string,
): Promise<MCPConfigurationState | null> {
  let hasProject = false;
  let hasUser = false;
  try {
    await lstat(configPath);
    hasProject = true;
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw new NativeMcpError('MCP_CONFIG_READ_FAILED', 'MCP configuration could not be read.', true);
    }
  }
  if (userConfigPath) {
    try {
      await lstat(userConfigPath);
      hasUser = true;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw new NativeMcpError('MCP_CONFIG_READ_FAILED', 'MCP configuration could not be read.', true);
      }
    }
  }
  if (!hasProject && !hasUser) return null;
  return readNativeMcpConfiguration(configPath, workspaceId, userConfigPath);
}

export async function readNativeMcpConfiguration(
  configPath: string,
  workspaceId: string,
  userConfigPath?: string,
): Promise<MCPConfigurationState> {
  let projectServers: MCPServerConfig[] = [];
  let persistedRevision = '0';

  try {
    const raw = await readMCPConfigFile(configPath);
    const managedResult = ManagedFileSchema.safeParse(raw);
    if (managedResult.success && managedResult.data.ohpichamber.workspaceId === workspaceId) {
      const file = managedResult.data;
      const expected = managedFile(file.ohpichamber);
      if (JSON.stringify(file.mcpServers) === JSON.stringify(expected.mcpServers)
        && JSON.stringify(file.disabledServers) === JSON.stringify(expected.disabledServers)) {
        projectServers = file.ohpichamber.config.servers.map(s => ({ ...s, scope: 'project' as const }));
        persistedRevision = file.ohpichamber.persistedRevision;
      } else {
        projectServers = projectUnmanagedMcpConfiguration(raw, workspaceId, 'project', false).config.servers;
      }
    } else {
      projectServers = projectUnmanagedMcpConfiguration(raw, workspaceId, 'project', false).config.servers;
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      // Absent project file is ok
    } else if (error instanceof NativeMcpError) {
      throw error;
    } else {
      throw new NativeMcpError('MCP_CONFIG_READ_FAILED', 'MCP configuration is absent, invalid or unreadable.', true);
    }
  }

  let userServers: MCPServerConfig[] = [];
  if (userConfigPath) {
    try {
      userServers = projectUserServers(await readMCPConfigFile(userConfigPath), workspaceId);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        // Absent user file is ok
      } else if (error instanceof NativeMcpError) {
        throw error;
      } else {
        throw new NativeMcpError('MCP_CONFIG_READ_FAILED', 'User MCP configuration is absent, invalid or unreadable.', true);
      }
    }
  }

  const seen = new Set<string>();
  const mergedServers: MCPServerConfig[] = [];
  for (const server of projectServers) {
    if (!seen.has(server.serverId)) {
      seen.add(server.serverId);
      mergedServers.push(server);
    }
  }
  for (const server of userServers) {
    if (!seen.has(server.serverId)) {
      seen.add(server.serverId);
      mergedServers.push(server);
    }
  }

  return {
    workspaceId,
    persistedRevision,
    config: { servers: mergedServers },
  };
}
