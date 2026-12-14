import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const gpgconfCandidates = ['gpgconf', '/opt/homebrew/bin/gpgconf', '/usr/local/bin/gpgconf'];
const GPGCONF_TIMEOUT_MS = 5_000;
type GpgconfResult = { status: 'ok'; stdout: string } | { status: 'failed' } | { status: 'timed-out' };
const isSocketPath = async (candidate: string) => {
  if (!candidate) {
    return false;
  }
  try {
    const stat = await fs.promises.stat(candidate);
    return stat.isSocket();
  } catch {
    return false;
  }
};

const killProcessGroup = (pid: number | undefined) => {
  if (!pid) {
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    return;
  }
};

const runGpgconfCandidate = (command: string, args: string[], env: NodeJS.ProcessEnv) => new Promise<GpgconfResult>((resolve) => {
  let settled = false;
  let stdout = '';
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(command, args, { env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    resolve({ status: 'failed' });
    return;
  }
  const settle = (result: GpgconfResult) => {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(deadline);
    resolve(result);
  };
  const deadline = setTimeout(() => {
    killProcessGroup(child.pid);
    child.stdout?.destroy();
    settle({ status: 'timed-out' });
  }, GPGCONF_TIMEOUT_MS);
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.once('error', () => settle({ status: 'failed' }));
  child.once('close', (code: number | null) => settle(code === 0 ? { status: 'ok', stdout } : { status: 'failed' }));
});

const runGpgconf = async (args: string[], env: NodeJS.ProcessEnv) => {
  for (const candidate of gpgconfCandidates) {
    const result = await runGpgconfCandidate(candidate, args, env);
    if (result.status === 'ok') {
      return result.stdout;
    }
    if (result.status === 'timed-out') {
      return '';
    }
  }
  return '';
};

const RESOLUTION_RETRY_MS = 30_000;
const MAX_SCOPES = 32;
const resolutions = new Map<string, { value: string | null; at: number }>();
const inflights = new Map<string, Promise<string | null>>();

const discoverSocket = async (home: string, env: NodeJS.ProcessEnv) => {
  const gpgSock = path.join(env.GNUPGHOME || path.join(home, '.gnupg'), 'S.gpg-agent.ssh');
  if (await isSocketPath(gpgSock)) return gpgSock;

  const lookup = async () => (await runGpgconf(['--list-dirs', 'agent-ssh-socket'], env)).trim();
  const candidate = await lookup();
  if (!candidate) return null;
  if (await isSocketPath(candidate)) return candidate;
  await runGpgconf(['--launch', 'gpg-agent'], env);
  const retried = await lookup();
  return await isSocketPath(retried) ? retried : null;
};

const resolveInScope = async (scope: string, home: string, env: NodeJS.ProcessEnv) => {
  const cached = resolutions.get(scope);
  if (cached) {
    if (cached.value === null && Date.now() - cached.at < RESOLUTION_RETRY_MS) return null;
    if (cached.value !== null && await isSocketPath(cached.value)) return cached.value;
  }
  const value = await discoverSocket(home, env);
  resolutions.delete(scope);
  if (resolutions.size >= MAX_SCOPES) {
    const oldest = resolutions.keys().next();
    if (!oldest.done) resolutions.delete(oldest.value);
  }
  resolutions.set(scope, { value, at: Date.now() });
  return value;
};

export const resolveSshAuthSock = async () => {
  const existing = process.env.SSH_AUTH_SOCK?.trim();
  if (existing) return existing;
  if (process.platform === 'win32') return null;
  const env = { ...process.env };
  const home = env.HOME || os.homedir();
  const scope = JSON.stringify([home, env.PATH, env.GNUPGHOME]);
  let inflight = inflights.get(scope);
  if (!inflight) {
    inflight = resolveInScope(scope, home, env).finally(() => { inflights.delete(scope); });
    inflights.set(scope, inflight);
  }
  return inflight;
};
