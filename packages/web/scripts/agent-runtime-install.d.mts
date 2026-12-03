export const AGENT_RUNTIME_ARCHIVE_ENV: 'OHPICHAMBER_AGENT_RUNTIME_ARCHIVE';
export const AGENT_RUNTIME_INDEX_FILE: 'agent-runtime-index.json';
export const AGENT_RUNTIME_PLATFORMS: readonly string[];

export interface AgentRuntimeArchiveEntry {
  name: string;
  size: number;
  sha256: string;
}

export interface AgentRuntimeIndex {
  version: string;
  baseUrl: string;
  archives: Partial<Record<string, AgentRuntimeArchiveEntry>>;
}

export type AgentRuntimeInstallProgress =
  | { phase: 'download'; received: number; total: number; source?: string }
  | { phase: 'extract' };

export interface AgentRuntimeInstallResult {
  status: 'not-needed' | 'present' | 'installed';
  root: string | null;
}

export class AgentRuntimeInstallError extends Error {}

export function agentRuntimeArchiveName(version: string, platform: string, architecture: string): string;
export function systemTar(platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv): string;
export function sha256File(file: string): { size: number; sha256: string };
export function resolveDataDir(env?: NodeJS.ProcessEnv): string;
export function readAgentRuntimeIndex(packageRoot: string): AgentRuntimeIndex | null;
export function installedAgentRuntimeRoot(
  packageRoot: string,
  options?: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; architecture?: string },
): string | null;
export function installAgentRuntime(options: {
  packageRoot: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  architecture?: string;
  signal?: AbortSignal;
  onProgress?: (progress: AgentRuntimeInstallProgress) => void;
}): Promise<AgentRuntimeInstallResult>;
