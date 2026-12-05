import { simpleGit, type SimpleGit } from 'simple-git';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { stripAppImageLauncherEnv } from '../inherited-env.js';
import { parseGitErrorText } from '../shared/git-error-text.js';
import { overlayEnvironment } from '../environment/variables.js';
import { directoryReachability } from '../directory-reachability/index.js';
import { execFileAsync } from './reachable-disk.js';
import { GIT_LAUNCH_DIRECTORY, launchesFrom } from './git-launch.js';
import { resolveSshAuthSock } from './ssh-auth-sock.js';
import { normalizeDirectoryPath } from './mutation-queue.js';
import { isString } from '../shared/guards.js';
import type {
  GitEnvironment, GitUnsafeOptions, GitFactoryOptions, GitOptions, GitCommandOptions, GitCommandResult,
  ErrorFields,
} from './service-contracts.js';

export const hasErrorFields = (value: unknown): value is ErrorFields => value !== null && value !== undefined;

export const errorField = <Failure>(value: Failure, key: keyof ErrorFields) => hasErrorFields(value) ? value[key] : undefined;



export const isInteger = (value: unknown): value is number => Number.isInteger(value);

export const boundedGitTimeoutMs = (envName: string, fallbackMs: number) => {
  const raw = Number(process.env[envName]);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return fallbackMs;
};

export const gitCommandDefaultTimeoutMs = () => boundedGitTimeoutMs('OHPICHAMBER_GIT_COMMAND_TIMEOUT_MS', 60_000);

export const gitStallDefaultTimeoutMs = () => boundedGitTimeoutMs('OHPICHAMBER_GIT_STALL_TIMEOUT_MS', 60_000);

export const gitMutationTimeoutMs = () => boundedGitTimeoutMs('OHPICHAMBER_GIT_MUTATION_TIMEOUT_MS', 10 * 60_000);

const SIMPLE_GIT_SAFE_BINARY_PATTERN = /^([a-z]:)?([a-z0-9/.\\_~-]+)$/i;

const SIMPLE_GIT_UNSAFE_BINARY_WARNING = 'Invalid value supplied for custom binary, restricted characters must be removed';

export const isExecutableFile = (candidate: string | null): candidate is string => {
  if (typeof candidate !== 'string' || candidate.trim().length === 0) {
    return false;
  }
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) {
      return false;
    }
    if (process.platform === 'win32') {
      const ext = path.extname(candidate).toLowerCase();
      return ext.length === 0 || ext === '.exe' || ext === '.cmd' || ext === '.bat' || ext === '.com';
    }
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

export const normalizeGitExecutableCandidate = (candidate: string) => {
  const trimmed = candidate.trim();
  if (!trimmed) {
    return null;
  }

  const ext = path.extname(trimmed).toLowerCase();
  if (ext === '.cmd' || ext === '.bat' || ext === '.com') {
    const exeCandidate = trimmed.slice(0, -ext.length) + '.exe';
    if (isExecutableFile(exeCandidate)) {
      return exeCandidate;
    }
  }

  return trimmed;
};

export const isSafeSimpleGitBinary = (candidate: string) => (
  SIMPLE_GIT_SAFE_BINARY_PATTERN.test(candidate)
);

export const createSimpleGit = (options: GitFactoryOptions) => {
  if (!options?.unsafe?.allowUnsafeCustomBinary) {
    return simpleGit(options);
  }

  const originalWarn = console.warn;
  console.warn = (...args) => {
    if (String(args[0] || '').includes(SIMPLE_GIT_UNSAFE_BINARY_WARNING)) {
      return;
    }
    originalWarn(...args);
  };

  try {
    return simpleGit(options);
  } finally {
    console.warn = originalWarn;
  }
};

export const listPathExecutableCandidates = (binaryName: string) => {
  const currentPath = process.env.PATH || '';
  const seen = new Set<string>();
  const matches = [];
  for (const segment of currentPath.split(path.delimiter)) {
    const dir = segment.trim();
    if (!dir || seen.has(dir)) {
      continue;
    }
    seen.add(dir);
    matches.push(path.join(dir, binaryName));
  }
  return matches;
};

export const listWindowsGitInstallCandidates = () => {
  const roots = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.LocalAppData,
  ]
    .map((value) => (isString(value) ? value.trim() : ''))
    .filter(Boolean);

  const candidates = [];
  for (const root of roots) {
    candidates.push(path.join(root, 'Git', 'cmd', 'git.exe'));
    candidates.push(path.join(root, 'Git', 'bin', 'git.exe'));
    candidates.push(path.join(root, 'Git', 'mingw64', 'bin', 'git.exe'));
    candidates.push(path.join(root, 'Programs', 'Git', 'cmd', 'git.exe'));
    candidates.push(path.join(root, 'Programs', 'Git', 'bin', 'git.exe'));
  }
  return candidates;
};

export const resolveExplicitGitBinary = () => {
  const explicit = [process.env.GIT_BINARY, process.env.OHPICHAMBER_GIT_BINARY]
    .map((value) => (isString(value) ? value.trim() : ''))
    .filter(Boolean);
  for (const candidate of explicit) {
    const normalized = normalizeGitExecutableCandidate(candidate);
    if (isExecutableFile(normalized)) {
      return /[\\/]/.test(normalized) && !path.win32.isAbsolute(normalized) ? path.resolve(normalized) : normalized;
    }
  }
  return null;
};

let resolvedGitBinary: string | null = null;

export const resolveGitBinary = () => {
  if (process.platform !== 'win32') {
    return resolveExplicitGitBinary() || 'git';
  }
  if (resolvedGitBinary) {
    return resolvedGitBinary;
  }

  const explicit = resolveExplicitGitBinary();
  if (explicit) {
    resolvedGitBinary = explicit;
    return resolvedGitBinary;
  }

  const pathDiscovered = [
    ...listPathExecutableCandidates('git.exe'),
    ...listPathExecutableCandidates('git'),
  ]
    .map(normalizeGitExecutableCandidate)
    .filter(Boolean)
    .filter((candidate) => isExecutableFile(candidate));
  if (pathDiscovered.length > 0) {
    resolvedGitBinary = 'git';
    return resolvedGitBinary;
  }

  const discovered = [
    ...listWindowsGitInstallCandidates(),
  ]
    .map(normalizeGitExecutableCandidate)
    .filter(Boolean)
    .filter((candidate) => isExecutableFile(candidate));

  const preferredExe = discovered.find((candidate) => isSafeSimpleGitBinary(candidate) && candidate.toLowerCase().endsWith('.exe'))
    || discovered.find((candidate) => candidate.toLowerCase().endsWith('.exe'));
  resolvedGitBinary = preferredExe || discovered[0] || 'git.exe';
  return resolvedGitBinary;
};

export const getGitBinary = () => resolveGitBinary();

let gitEnvironment: GitEnvironment | null = null;

export const configureGitEnvironment = (runtime: GitEnvironment | null) => {
  gitEnvironment = runtime;
};

export const readProjectWorktreeDirectory = () => projectWorktreeDirectoryReader;

let projectWorktreeDirectoryReader: ((projectConfigId: string) => Promise<string | null | undefined>) | null = null;

export const configureProjectWorktreeDirectory = (
  reader: ((projectConfigId: string) => Promise<string | null | undefined>) | null,
) => {
  projectWorktreeDirectoryReader = reader instanceof Function ? reader : null;
};

const SIMPLE_GIT_REFUSED_ENV_CATEGORIES = new Map<string, keyof GitUnsafeOptions>([
  ['editor', 'allowUnsafeEditor'],
  ['git_askpass', 'allowUnsafeAskPass'],
  ['git_config', 'allowUnsafeConfigPaths'],
  ['git_config_count', 'allowUnsafeConfigEnvCount'],
  ['git_config_global', 'allowUnsafeConfigPaths'],
  ['git_config_parameters', 'allowUnsafeConfigEnvCount'],
  ['git_config_system', 'allowUnsafeConfigPaths'],
  ['git_editor', 'allowUnsafeEditor'],
  ['git_exec_path', 'allowUnsafeExec'],
  ['git_external_diff', 'allowUnsafeDiffExternal'],
  ['git_pager', 'allowUnsafePager'],
  ['git_proxy_command', 'allowUnsafeGitProxy'],
  ['git_sequence_editor', 'allowUnsafeEditor'],
  ['git_ssh', 'allowUnsafeSshCommand'],
  ['git_ssh_command', 'allowUnsafeSshCommand'],
  ['git_template_dir', 'allowUnsafeTemplateDir'],
  ['pager', 'allowUnsafePager'],
  ['prefix', 'allowUnsafeConfigPaths'],
  ['ssh_askpass', 'allowUnsafeAskPass'],
  ['visual', 'allowUnsafeEditor'],
]);

const isRefusedBySimpleGit = (name: string) => {
  const lower = name.toLowerCase();
  return SIMPLE_GIT_REFUSED_ENV_CATEGORIES.has(lower) || lower.startsWith('git_config_key_') || lower.startsWith('git_config_value_');
};

const REPOSITORY_LOCATION_ENV_NAMES = new Set([
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR', 'GIT_NAMESPACE',
]);

const isKeptOutOfGitOverlay = (name: string) => isRefusedBySimpleGit(name) || REPOSITORY_LOCATION_ENV_NAMES.has(name.toUpperCase());

const directoryEnvironmentForGit = async (directory: string) => {
  if (!gitEnvironment || !directory) return null;
  const variables = await gitEnvironment.forDirectory(normalizeDirectoryPath(directory));
  if (!variables) return null;
  return Object.fromEntries(Object.entries(variables).filter(([name]) => !isKeptOutOfGitOverlay(name)));
};

export const buildGitEnv = async (directory: string) => {
  const inherited = stripAppImageLauncherEnv({ ...process.env });
  const variables = await directoryEnvironmentForGit(directory);
  const env = variables ? overlayEnvironment(inherited, variables) : inherited;
  env.LC_ALL = 'C';
  if (process.platform === 'win32') {
    env.MSYS = [env.MSYS, 'noglob'].filter(Boolean).join(' ');
  }
  if (!env.SSH_AUTH_SOCK || !env.SSH_AUTH_SOCK.trim()) {
    const resolved = await resolveSshAuthSock();
    if (resolved) {
      env.SSH_AUTH_SOCK = resolved;
    }
  }
  if (env.GIT_TERMINAL_PROMPT === undefined || variables?.GIT_TERMINAL_PROMPT !== undefined) {
    env.GIT_TERMINAL_PROMPT = '0';
  }
  return env;
};

export const simpleGitEnvOptions = (env: NodeJS.ProcessEnv) => {
  const unsafe: GitUnsafeOptions = {};
  for (const [key, value] of Object.entries(env)) {
    const category = SIMPLE_GIT_REFUSED_ENV_CATEGORIES.get(key.toLowerCase());
    if (category && process.env[key] === value) {
      unsafe[category] = true;
    }
  }
  return { allowEnvironment: Object.keys(env), unsafe };
};

export const createGit = async (directory: string, { stallTimeoutMs, optionalLocks = true, extraEnv }: GitOptions = {}): Promise<SimpleGit> => {
  await directoryReachability.assertReachable(directory);
  const env = { ...(await buildGitEnv(directory)), ...extraEnv };
  if (!optionalLocks) {
    env.GIT_OPTIONAL_LOCKS = '0';
  }
  const spawnOptions = { windowsHide: true };
  const timeout = { block: stallTimeoutMs !== undefined && stallTimeoutMs > 0 ? stallTimeoutMs : gitStallDefaultTimeoutMs() };
  const binary = getGitBinary();
  const hasCustomBinary = binary.trim() && binary !== 'git' && binary !== 'git.exe';
  const { allowEnvironment, unsafe } = simpleGitEnvOptions(env);
  if (hasCustomBinary) {
    unsafe.allowUnsafeCustomBinary = true;
  }
  const baseDir = normalizeDirectoryPath(directory);
  if (!isString(baseDir) || !baseDir.trim()) {
    throw new Error('Git directory is required');
  }
  const options: GitFactoryOptions = {
    baseDir: GIT_LAUNCH_DIRECTORY,
    spawnOptions,
    binary,
    unsafe,
    allowEnvironment,
    timeout,
  };
  return launchesFrom(createSimpleGit(options), baseDir).env(env);
};

export const createGitForGlobalConfig = async () => createGit(os.homedir());

export const runGitCommand = async (cwd: string, args: string[], { env: envOverride, timeoutMs }: GitCommandOptions = {}): Promise<GitCommandResult> => {
  try {
    await directoryReachability.assertReachable(cwd);
    const options: import('node:child_process').ExecFileOptionsWithStringEncoding = {
      cwd,
      env: envOverride || await buildGitEnv(cwd),
      windowsHide: true,
      maxBuffer: 20 * 1024 * 1024,
    };
    const boundedTimeoutMs = timeoutMs !== undefined && timeoutMs > 0 ? timeoutMs : gitCommandDefaultTimeoutMs();
    options.timeout = boundedTimeoutMs;
    options.killSignal = 'SIGKILL';
    const { stdout, stderr } = await execFileAsync(getGitBinary(), args, options);
    return {
      success: true,
      exitCode: 0,
      stdout: String(stdout || ''),
      stderr: String(stderr || ''),
    };
  } catch (error) {
    const code = errorField(error, 'code');
    return {
      success: false,
      exitCode: isInteger(code) ? code : null,
      stdout: String(errorField(error, 'stdout') || ''),
      stderr: String(errorField(error, 'stderr') || ''),
      message: parseGitErrorText(error) ?? '',
      timedOut: errorField(error, 'killed') === true,
      spawnFailed: code === 'ENOENT' || code === 'EACCES',
    };
  }
};

export const runGitCommandWithoutEditor = async (cwd: string, args: string[]) => {
  const result = await runGitCommand(cwd, args, { env: { GIT_EDITOR: 'true' }, timeoutMs: gitMutationTimeoutMs() });
  if (!result.success) {
    throw new Error(result.message || 'Git command failed');
  }
};

export const runGitCommandOrThrow = async (cwd: string, args: string[], fallbackMessage?: string, options?: GitCommandOptions) => {
  const result = await runGitCommand(cwd, args, options);
  if (!result.success) {
    throw new Error(result.message || fallbackMessage || 'Git command failed');
  }
  return result;
};
