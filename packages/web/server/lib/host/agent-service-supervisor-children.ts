import type { ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { AgentServiceRegistry } from './agent-service-supervisor.js';
import {
  createManagedProcessRegistry,
  reapOrphanedProcesses,
  registerManagedProcess,
  terminateManagedProcess,
  unregisterManagedProcess,
} from './managed-process-registry.js';

const defaultRegistry: AgentServiceRegistry = {
  registerManagedProcess,
  unregisterManagedProcess,
  reapOrphanedProcesses,
  terminateManagedProcess,
};

const SERVICE_ENV_KEYS: readonly string[] = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'USERPROFILE', 'SHELL', 'TERM', 'TMPDIR', 'TEMP', 'TMP',
  'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TZ',
  'SystemRoot', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'WINDIR', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'ProgramFiles', 'ProgramFiles(x86)',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
  'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'CURL_CA_BUNDLE',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR',
  'OHPICHAMBER_BUN',
  'OMP_PROFILE', 'PI_PROFILE', 'PI_CONFIG_DIR', 'PI_CODING_AGENT_DIR',
  'BUN_BE_BUN',
  'BUN_INSTALL', 'BUN_INSTALL_BIN',
  'OHPICHAMBER_AGENT_DIAGNOSTICS_LEVEL',
];
const SERVICE_ENV_KEY_SET = new Set(SERVICE_ENV_KEYS);

export const buildServiceEnvironment = (overrides: Record<string, string> = {}) => {
  const environment: NodeJS.ProcessEnv = {};
  for (const key of SERVICE_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) environment[key] = value;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (SERVICE_ENV_KEY_SET.has(key) && value !== undefined) environment[key] = value;
  }
  return environment;
};

export const createManagedServiceChildren = (
  bunPath: string,
  entrypoint: string,
  dataDir: string | undefined,
  registry: AgentServiceRegistry | null,
) => {
  const processRegistry = registry ?? (dataDir
    ? createManagedProcessRegistry({ registryDir: path.join(dataDir, 'managed-processes'), bunPath })
    : defaultRegistry);
  const reapPreviousManagedChildren = async (): Promise<void> => {
    try {
      await processRegistry.reapOrphanedProcesses();
    } catch { void 0; }
  };
  const registerManagedChild = async (launched: ChildProcess, ownershipToken: string): Promise<void> => {
    if (!Number.isInteger(launched?.pid) || launched.pid === undefined) return;
    try {
      await processRegistry.registerManagedProcess({
        pid: launched.pid,
        ownerPid: process.pid,
        kind: 'agent-service',
        binary: bunPath,
        entrypoint,
        ownershipToken,
      });
    } catch { void 0; }
  };

  const unregisterManagedChild = async (pid: number, pending?: Promise<void>): Promise<void> => {
    const unregister = async () => {
      try { await processRegistry.unregisterManagedProcess(pid); } catch { void 0; }
    };
    if (pending) void pending.then(unregister);
    else await unregister();
  };

  return { processRegistry, reapPreviousManagedChildren, registerManagedChild, unregisterManagedChild };
};
