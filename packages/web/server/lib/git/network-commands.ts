import { killProcessTree } from '../shared/kill-process-tree.js';
import { SAFE_FILTERS } from './lfs-discovery.js';
import { occupied, errorFields, operationError, phaseError } from './network-execution.js';
import { logNullConfigGitFailure } from './null-config-git-log.js';
import { createGitRedactor, redactGitText } from './redaction.js';
import type { ChildProcess } from 'node:child_process';
import type {
  ExecutionControls, LocalGitOptions, PhaseOptions, RunOptions, RunResult, TransportContext, TransportPlan,
} from './network-execution-contracts.js';
import type { NetworkInputs } from './network-execution.js';

const MANAGED_ENV_NAMES = new Set([
  'GIT_ASKPASS', 'SSH_ASKPASS', 'SSH_ASKPASS_REQUIRE', 'GIT_CONFIG_COUNT',
  'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM',
  'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT',
  'GIT_PROXY_COMMAND', 'SSH_AUTH_SOCK', 'OHPICHAMBER_GIT_SSH_KEY', 'OHPICHAMBER_GIT_SSH_PASSPHRASE',
  'OHPICHAMBER_GIT_SSH_EXECUTABLE',
  'GIT_SSL_CERT', 'GIT_SSL_KEY', 'GIT_SSL_CAINFO', 'GIT_SSL_CAPATH',
  'GIT_SSL_CIPHER_LIST', 'GIT_SSL_VERSION', 'GIT_SSL_NO_VERIFY',
  'GIT_SSL_CERT_PASSWORD_PROTECTED', 'CURL_CA_BUNDLE', 'SSL_CERT_FILE',
  'SSL_CERT_DIR', 'SSLKEYLOGFILE', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY',
  'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'NETRC',
]);

const LINE_ENDING_CONFIG_PATTERN = 'core\\.(autocrlf|eol|safecrlf|attributesfile)';

export const managedEnvironment = (source: NodeJS.ProcessEnv, platform: NodeJS.Platform) => {
  const result = { ...source };
  for (const name of Object.keys(result)) {
    const normalized = platform === 'win32' ? name.toUpperCase() : name;
    if (MANAGED_ENV_NAMES.has(normalized)
      || /^GIT_CONFIG_(?:KEY|VALUE)_/.test(normalized)
      || /^GIT_TRACE(?:2)?(?:_|$)/.test(normalized)
      || normalized === 'GIT_CURL_VERBOSE'
      || normalized === 'GIT_REDIRECT_STDERR'
      || /^CURL_/.test(normalized)) delete result[name];
  }
  result.GIT_TERMINAL_PROMPT = '0';
  result.GIT_CONFIG_NOSYSTEM = '1';
  result.GIT_CONFIG_GLOBAL = platform === 'win32' ? 'NUL' : '/dev/null';
  return result;
};

const appendBounded = (chunks: Buffer[], chunk: Buffer, state: { bytes: number }, limit: number) => {
  if (state.bytes >= limit) return;
  const value = Buffer.from(chunk);
  const remaining = limit - state.bytes;
  chunks.push(value.subarray(0, remaining));
  state.bytes += Math.min(value.length, remaining);
};

const transportFailureCode = (text: string) => /authentication failed|permission denied|could not read username/i.test(text)
  ? 'AUTHENTICATION_FAILED' : 'TRANSPORT_FAILED';

type CommandOptions = NetworkInputs<
  'platform' | 'inheritedEnv' | 'gitBinary' | 'timeoutMs' | 'spawnImpl' | 'escalationMs' | 'outputLimitBytes',
  'resolveRef' | 'resolveSymbolicRef' | 'resolveRemoteFetchMapping' | 'trustedDirectoriesConfig'
>;

export type NetworkCommands = ReturnType<typeof createNetworkCommands>;

export function createNetworkCommands({
  platform, inheritedEnv, gitBinary, timeoutMs, spawnImpl, escalationMs, outputLimitBytes,
  resolveRef, resolveSymbolicRef, resolveRemoteFetchMapping, trustedDirectoriesConfig,
}: CommandOptions) {
  const managedGitEnvironment = async () => {
    const env = managedEnvironment(inheritedEnv, platform);
    const trusted = trustedDirectoriesConfig instanceof Function
      ? await trustedDirectoriesConfig().catch(() => null)
      : null;
    if (trusted) env.GIT_CONFIG_GLOBAL = trusted;
    return env;
  };
  const cancelChild = (child: ChildProcess) => void killProcessTree(child, { platform, spawnProcess: spawnImpl, escalationMs, skipIfExited: true, unref: true, bareTaskkill: true });

  async function run(options: RunOptions & { rawOutput: true }): Promise<RunResult<Buffer>>;
  async function run(options: RunOptions & { rawOutput?: false }): Promise<RunResult>;
  async function run(options: RunOptions): Promise<RunResult<string | Buffer>>;
  async function run({
    binary = gitBinary,
    cwd,
    args,
    env,
    controls,
    deadline,
    input,
    allowAfterCancellation = false,
    transfer = false,
    transferRole,
    maxOutputBytes = outputLimitBytes,
    rawOutput = false,
    requireCompleteOutput = false,
    onStdout,
  }: RunOptions): Promise<RunResult<string | Buffer>> {
    if (transfer) await controls?.markTransferStarted(transferRole);
    return new Promise<RunResult<string | Buffer>>((resolve, reject) => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        reject(operationError('TIMEOUT', 'Git network operation timed out', 408, { timedOut: true }));
        return;
      }
      let child;
      try {
        child = spawnImpl(binary, args, {
          cwd, env, shell: false, windowsHide: true, detached: platform !== 'win32',
          stdio: input === undefined ? ['ignore', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
        });
      } catch (error) {
        reject(error);
        return;
      }
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      const stdoutState = { bytes: 0 };
      const stderrState = { bytes: 0 };
      let timedOut = false;
      let settled = false;
      let outputExceeded = false;
      let inputError: unknown;
      let stdoutWork = Promise.resolve();
      let resolveStdoutEnd: () => void = () => { };
      const stdoutEnd = onStdout && child.stdout
        ? new Promise<void>((resolve) => { resolveStdoutEnd = resolve; })
        : Promise.resolve();
      if (onStdout && child.stdout) child.stdout.once('end', () => resolveStdoutEnd());
      child.stdout?.on('data', (chunk) => {
        if (onStdout) {
          child.stdout?.pause();
          stdoutWork = stdoutWork.then(() => onStdout(chunk)).catch((error) => {
            inputError = error;
            cancelChild(child);
          }).finally(() => child.stdout?.resume());
          return;
        }
        if (requireCompleteOutput && !outputExceeded && stdoutState.bytes + chunk.length > maxOutputBytes) {
          outputExceeded = true;
          cancelChild(child);
        }
        appendBounded(stdout, chunk, stdoutState, maxOutputBytes);
      });
      child.stderr?.on('data', (chunk) => appendBounded(stderr, chunk, stderrState, outputLimitBytes));
      const timer = setTimeout(() => {
        timedOut = true;
        cancelChild(child);
      }, remaining);
      timer.unref?.();
      const settle = <Failure>(error: Failure, code: number | null, signal: NodeJS.Signals | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        controls?.detachChild(child);
        const result = {
          code,
          signal,
          timedOut,
          cancelled: controls?.isCancellationRequested() ?? false,
          stdout: rawOutput ? Buffer.concat(stdout) : Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
        };
        if (outputExceeded) reject(operationError('LFS_DISCOVERY_LIMIT_EXCEEDED', 'Checkout discovery output exceeds its byte limit', 409,
          { cancelled: result.cancelled, timedOut: result.timedOut }));
        else if (error || inputError) {
          const cause = error || inputError;
          const causeCode = errorFields(cause).code;
          const updated = Object.assign(cause ?? {}, result);
          if (causeCode) Object.assign(updated, { code: causeCode });
          reject(cause);
        }
        else resolve(result);
      };
      child.once('error', (error) => {
        stdoutWork.then(() => settle(error, null, null), () => settle(error, null, null));
      });
      child.once('close', (code, signal) => {
        Promise.all([stdoutWork, stdoutEnd]).then(
          () => settle(null, code, signal),
          (error) => settle(error, code, signal),
        );
      });
      try {
        controls?.attachChild(child, { allowAfterCancellation });
      } catch (error) {
        cancelChild(child);
        settle(error, null, null);
        return;
      }
      if (input !== undefined) {
        child.stdin?.on('error', (error) => {
          inputError = error;
          cancelChild(child);
        });
        child.stdin?.end(input);
      }
    });
  }

  const queryGit = async (directory: string, args: string[], { controls, deadline = Date.now() + timeoutMs }: PhaseOptions = {}) => {
    const result = await run({
      cwd: directory,
      args,
      env: { ...inheritedEnv, GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
      controls,
      deadline,
    });
    if (result.code !== 0 || result.timedOut || result.cancelled) {
      throw operationError(result.timedOut ? 'TIMEOUT' : 'STALE_CONFIG',
        redactGitText(result.stderr) || 'Git repository state is unavailable', 409, result);
    }
    return result.stdout.trim();
  };
  const resolveRefImpl = resolveRef ?? ((directory, ref, options) => queryGit(
    directory,
    ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`],
    options,
  ));
  const resolveSymbolicRefImpl = resolveSymbolicRef ?? ((directory, options) => queryGit(
    directory,
    ['symbolic-ref', '-q', 'HEAD'],
    options,
  ));
  const resolveRemoteFetchMappingImpl = resolveRemoteFetchMapping ?? (async (directory: string, remoteName: string, { controls, deadline = Date.now() + timeoutMs }: PhaseOptions = {}) => {
    let result;
    try {
      result = await run({
        cwd: directory, args: ['config', '--includes', '--null', '--get-all', `remote.${remoteName}.fetch`],
        env: { ...inheritedEnv, GIT_CONFIG: undefined }, controls, deadline,
        maxOutputBytes: 8192, requireCompleteOutput: true,
      });
    } catch (cause) {
      const error = errorFields(cause);
      if (error.cancelled || error.timedOut) throw cause;
      throw operationError('STALE_CONFIG', 'Remote Fetch configuration is unavailable', 409);
    }
    if (result.cancelled || result.timedOut || (result.code !== 0 && result.code !== 1)) {
      throw operationError('STALE_CONFIG', 'Remote Fetch configuration is unavailable', 409, result);
    }
    return result.stdout;
  });
  const checkBranchNameImpl = async (directory: string, name: string) => {
    const result = await run({
      cwd: directory,
      args: ['check-ref-format', '--branch', name],
      env: { ...inheritedEnv, GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
      deadline: Date.now() + timeoutMs,
    });
    return result.code === 0 && !result.timedOut && !result.cancelled ? result.stdout.trim() : null;
  };

  const commandResult = async (plan: Pick<TransportPlan, 'operationId' | 'directory' | 'destination' | 'temporaryDirectory'>, controls: ExecutionControls, args: string[], context: TransportContext | undefined, deadline: number, options: {
    localRefCleanup?: boolean; cwd?: string; transfer?: boolean; transferRole?: string;
  } = {}) => {
    const localRefCleanup = options.localRefCleanup === true
      && args.length === 3
      && args[0] === 'update-ref'
      && args[1] === '-d'
      && args[2] === `refs/ohpichamber/network/${plan.operationId}`;
    const result = await run({
      cwd: options.cwd ?? plan.directory,
      args: [...occupied(context).configArgs, ...args],
      env: occupied(context).env,
      controls,
      deadline,
      transfer: options.transfer === true,
      transferRole: options.transferRole,
      allowAfterCancellation: localRefCleanup,
    });
    if (result.code === 0 && !result.timedOut && (!result.cancelled || localRefCleanup)) return result;
    logNullConfigGitFailure({
      binary: gitBinary,
      cwd: options.cwd ?? plan.directory,
      args: [...occupied(context).configArgs, ...args],
      env: occupied(context).env,
      result,
      secrets: occupied(context).secrets,
    });
    const redactor = createGitRedactor({
      secrets: [occupied(context).secrets, plan.directory, plan.destination, plan.temporaryDirectory].flat().filter((value): value is string => Boolean(value)),
    });
    const detail = redactor.error(`${result.stderr}\n${result.stdout}`, 'Git transport failed');
    throw operationError(transportFailureCode(detail), detail, 500, result);
  };

  const localIntegrationContext = async (directory: string, controls: ExecutionControls, deadline: number) => {
    const env = {
      ...await managedGitEnvironment(),
      GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_LFS_SKIP_SMUDGE: '1',
    };
    const configArgs = [
      '-c', `core.hooksPath=${platform === 'win32' ? 'NUL' : '/dev/null'}`,
      '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', '-c', 'merge.autoStash=false',
      '-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.required=false',
    ];
    const readConfig = async (configEnv: NodeJS.ProcessEnv, args: string[], unavailable: string): Promise<[string, string?][]> => {
      const result = await run({
        cwd: directory, env: configEnv, controls, deadline, requireCompleteOutput: true,
        args: ['config', '--includes', '--null', ...args],
      });
      if (result.cancelled || result.timedOut) {
        throw operationError(result.timedOut ? 'TIMEOUT' : 'CANCELLED', 'Local integration was interrupted', 409, result);
      }
      if (![0, 1].some((code) => code === result.code) || (result.stdout && !result.stdout.endsWith('\0'))) {
        throw operationError('STALE_CONFIG', unavailable, 409);
      }
      return result.stdout.split('\0').filter(Boolean).map((entry) => {
        const separator = entry.indexOf('\n');
        return separator < 0 ? [entry] : [entry.slice(0, separator), entry.slice(separator + 1)];
      });
    };
    const blocked = phaseError(controls, deadline);
    if (blocked) throw blocked;
    const filterKeys = (await readConfig(env, [
      '--name-only', '--get-regexp', '^filter\\..*\\.(process|smudge|clean|required)$',
    ], 'Local Git filter configuration is unavailable')).map(([key]) => key);
    for (const key of filterKeys) {
      if (!/^filter\.[^\0\r\n=]+\.(process|smudge|clean|required)$/i.test(key)) {
        throw operationError('STALE_CONFIG', 'Local Git filter configuration is invalid', 409);
      }
      configArgs.push('-c', `${key}=${key.toLowerCase().endsWith('.required') ? 'false' : ''}`);
    }
    let lfsClean;
    let lfsExtension = false;
    for (const [key, value] of await readConfig({ ...inheritedEnv, GIT_CONFIG: undefined }, [
      '--get-regexp', `^(${LINE_ENDING_CONFIG_PATTERN}|filter\\.lfs\\.clean|lfs\\.extension\\..*)$`,
    ], 'Git configuration is unavailable')) {
      if (key === 'filter.lfs.clean') lfsClean = value;
      else if (key.startsWith('lfs.extension.')) lfsExtension = true;
      else configArgs.push('-c', value === undefined ? key : `${key}=${value}`);
    }
    if (lfsClean === SAFE_FILTERS['filter.lfs.clean'] && !lfsExtension && !filterKeys.includes('filter.lfs.process')) {
      configArgs.push('-c', `filter.lfs.clean=${lfsClean}`);
    } else {
      configArgs.push('-c', 'filter.lfs.process=', '-c', 'filter.lfs.clean=');
    }
    return { env, configArgs, secrets: [] };
  };

  function localGit(directory: string, args: string[], controls: ExecutionControls | undefined, deadline: number, options: LocalGitOptions & { rawOutput: true }): Promise<Buffer>;
  function localGit(directory: string, args: string[], controls: ExecutionControls | undefined, deadline: number, options?: LocalGitOptions & { rawOutput?: false }): Promise<string>;
  async function localGit(directory: string, args: string[], controls: ExecutionControls | undefined, deadline: number, {
    input, allowedCodes = [0], disableLfsFilters = false,
    maxOutputBytes = outputLimitBytes, rawOutput = false,
    onStdout,
  }: LocalGitOptions = {}): Promise<string | Buffer> {
    const blocked = phaseError(controls, deadline);
    if (blocked) throw blocked;
    const filterArgs = disableLfsFilters ? [
      '-c', 'filter.lfs.process=', '-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.required=false',
    ] : [];
    const env = {
      ...inheritedEnv, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1',
      GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
    };
    const result = await run({
      cwd: directory,
      args: ['-c', `core.hooksPath=${platform === 'win32' ? 'NUL' : '/dev/null'}`, ...filterArgs, ...args],
      env,
      controls, deadline, input,
      maxOutputBytes, rawOutput, onStdout, requireCompleteOutput: !onStdout,
    });
    if (!allowedCodes.includes(result.code) || result.cancelled || result.timedOut) {
      if (result.cancelled || result.timedOut) throw operationError(result.timedOut ? 'TIMEOUT' : 'CANCELLED', 'Checkout hydration was interrupted', result.timedOut ? 408 : 499, result);
      throw operationError('TRANSPORT_FAILED', 'Checkout hydration Git query failed', 500, result);
    }
    return result.stdout;
  }

  return {
    cancelChild, run, commandResult, managedGitEnvironment, localIntegrationContext, localGit,
    resolveRefImpl, resolveSymbolicRefImpl, resolveRemoteFetchMappingImpl, checkBranchNameImpl,
  };
}
