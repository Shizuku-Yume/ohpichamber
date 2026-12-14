import { spawn } from 'node:child_process';
import path from 'node:path';

const ENV_MARKER = '__OHPICHAMBER_ENV__';
const ENV_END_MARKER = '__OHPICHAMBER_ENV_END__';
const ENV_END_LINE = `\0${ENV_END_MARKER}\n`;
const ENV_COMMAND = `echo ${ENV_MARKER}; env -0 && echo ${ENV_END_MARKER}`;

// external: https://github.com/openchamber/openchamber/issues/8019
// Profile jobs can inherit stdout, so the shell may exit long before the
// pipe closes. Keep draining it without pinning quit or sending jobs SIGPIPE.
const executeShell = (shell, args, { timeout, signal, ...options }) => new Promise((resolve, reject) => {
  signal?.throwIfAborted();
  const child = spawn(shell, args, { ...options, stdio: ['ignore', 'pipe', 'ignore'] });
  const chunks = [];
  let bytes = 0;
  let exited = false;
  let settled = false;
  let failure;

  const finish = (error, stdout) => {
    if (settled) return;
    settled = true;
    clearTimeout(deadline);
    signal?.removeEventListener('abort', abort);
    chunks.length = 0;
    child.stdout.off('data', collect);
    child.stdout.resume();
    /** @type {import('node:net').Socket} */ (child.stdout).unref();
    if (error) reject(error);
    else resolve({ stdout });
  };

  const stop = (error) => {
    if (settled) return;
    failure = error;
    if (exited) finish(error);
    else child.kill('SIGKILL');
  };
  const abort = () => stop(signal.reason);
  const deadline = setTimeout(() => stop(new Error('Shell environment probe timed out')), timeout);
  signal?.addEventListener('abort', abort, { once: true });

  const complete = (closed = false) => {
    if (settled || !exited) return;
    const output = Buffer.concat(chunks);
    const end = output.indexOf(ENV_END_LINE);
    if (end >= 0) finish(null, output.subarray(0, end + 1));
    else if (closed) {
      if (output.includes(`${ENV_MARKER}\n`)) finish(new Error('Incomplete shell environment'));
      else finish(null, output);
    }
  };
  const collect = (chunk) => {
    if (failure) return;
    bytes += chunk.length;
    if (bytes > 1024 * 1024) {
      stop(new Error('Shell environment exceeds the output limit'));
      return;
    }
    chunks.push(chunk);
    complete();
  };
  child.stdout.on('data', collect);
  child.stdout.on('error', stop);
  child.once('error', (error) => finish(error));
  child.once('exit', (code) => {
    exited = true;
    if (failure || code !== 0) finish(failure || new Error('Shell environment probe failed'));
    else complete();
  });
  child.once('close', () => complete(true));
});

const stripShellStartupOutput = (text) => {
  const markerLine = `${ENV_MARKER}\n`;
  const markerIndex = text.lastIndexOf(markerLine);
  return markerIndex === -1 ? text : text.slice(markerIndex + markerLine.length);
};

const parseShellEnv = (stdout) => {
  const env = {};
  for (const entry of stripShellStartupOutput(stdout.toString('utf8')).split('\0')) {
    const separator = entry.indexOf('=');
    if (separator <= 0) continue;
    env[entry.slice(0, separator)] = entry.slice(separator + 1);
  }
  return Object.keys(env).length > 0 ? env : null;
};

export const createShellEnvironmentLoader = ({
  loadWindowsEnv,
  platform = process.platform,
  env = process.env,
  execute = executeShell,
  timeoutMs = 5_000,
  signal,
}) => {
  let pending;

  const probe = async (shell, mode) => {
    try {
      const { stdout } = await execute(shell, [mode, '-c', ENV_COMMAND], {
        timeout: timeoutMs,
        windowsHide: true,
        signal,
      });
      signal?.throwIfAborted();
      return parseShellEnv(stdout);
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  };

  const load = async () => {
    signal?.throwIfAborted();
    if (platform === 'win32') {
      const windowsEnv = await loadWindowsEnv();
      signal?.throwIfAborted();
      return windowsEnv;
    }
    const shell = env.SHELL || '/bin/sh';
    const name = path.basename(shell).toLowerCase();
    if (name === 'nu' || name === 'nu.exe') return null;
    return await probe(shell, '-il') || await probe(shell, '-l');
  };

  return () => {
    pending ??= load();
    return pending;
  };
};
