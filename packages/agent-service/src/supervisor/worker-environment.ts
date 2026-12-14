import type { WorkerBootstrap } from '../protocol.ts';

// A worker runs model-invoked tools, including shells, so it must not inherit
// the service's whole environment: the Host's UI password and pairing tokens
// would be readable from the worker process. Only process needs (Bun, the OMP
// profile and XDG paths, locale, proxies and trust roots) are inherited.
// Provider credentials are not inherited from the Host's own environment; the
// Host-authorized per-directory overlay (`input.env`) and OMP AuthStorage are
// the supported sources. This keeps unrelated
// Host tokens written as `*_TOKEN` out of a model-invoked shell while still
// letting a project configure its own provider environment.
const WORKER_ENV_KEYS = Object.freeze([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'USERPROFILE', 'SHELL', 'TERM', 'TMPDIR', 'TEMP', 'TMP',
  'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TZ',
  'SystemRoot', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'WINDIR', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'ProgramFiles', 'ProgramFiles(x86)',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
  'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'CURL_CA_BUNDLE',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR',
  'OMP_PROFILE', 'PI_PROFILE', 'PI_CONFIG_DIR',
  'BUN_INSTALL', 'BUN_INSTALL_BIN',
]);

// A directory overlay comes from user/project settings, but it must not be able
// to forge the process-tree proof, the service token, the selected interpreter
// mode, or the worker's own agent-directory binding. OMP_PROFILE/PI_PROFILE
// remain part of the Host-authorized overlay: named profiles intentionally select their own
// config/plugin roots, while settings and AuthStorage keep the explicit agent
// directory captured by the Host.
const RESERVED_WORKER_ENV_KEYS: Record<string, true> = Object.freeze({
  ohpichamber_internal_secret: true,
  ohpichamber_managed_process_token: true,
  pi_coding_agent_dir: true,
  bun_be_bun: true,
});

export const buildWorkerEnvironment = (input: Pick<WorkerBootstrap, 'env' | 'agentDirectory'>, sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
  const environment: NodeJS.ProcessEnv = {};
  for (const key of WORKER_ENV_KEYS) {
    const value = sourceEnv[key];
    if (value !== undefined) environment[key] = value;
  }
  Object.assign(environment, input.env);
  // Environment names are case-insensitive on Windows; the overlay cannot smuggle
  // a second variant of a reserved name.
  for (const key of Object.keys(environment)) {
    if (Object.hasOwn(RESERVED_WORKER_ENV_KEYS, key.toLowerCase())) delete environment[key];
  }
  environment.PI_CODING_AGENT_DIR = input.agentDirectory;
  if (sourceEnv.BUN_BE_BUN === '1') environment.BUN_BE_BUN = '1';
  const managedToken = sourceEnv.OHPICHAMBER_MANAGED_PROCESS_TOKEN;
  if (managedToken !== undefined) environment.OHPICHAMBER_MANAGED_PROCESS_TOKEN = managedToken;
  return environment;
};
