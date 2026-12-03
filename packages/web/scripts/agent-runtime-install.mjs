import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { verifyWindowsAgentLinks } from './windows-agent-links.mjs';

// The npm package carries an index of per-platform runtime archives instead of
// the runtime itself; the CLI installs the matching archive on first start.
export const AGENT_RUNTIME_ARCHIVE_ENV = 'OHPICHAMBER_AGENT_RUNTIME_ARCHIVE';
export const AGENT_RUNTIME_INDEX_FILE = 'agent-runtime-index.json';
export const AGENT_RUNTIME_PLATFORMS = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64'];

const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;
const ABANDONED_TEMP_AGE_MS = 60 * 60 * 1000;

export class AgentRuntimeInstallError extends Error { }

export const agentRuntimeArchiveName = (version, platform, architecture) =>
  `ohpichamber-agent-runtime-${version}-${platform}-${architecture}.tar.gz`;

// GNU tar from Git for Windows reads `C:` in a path as a remote host, so Windows
// always uses the bsdtar the OS ships.
export const systemTar = (platform = process.platform, env = process.env) =>
  platform === 'win32' ? path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

export function sha256File(file) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1 << 20);
  const fd = fs.openSync(file, 'r');
  let size = 0;
  try {
    for (let read; (read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) {
      hash.update(buffer.subarray(0, read));
      size += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { size, sha256: hash.digest('hex') };
}

export const resolveDataDir = (env = process.env) => {
  const configured = env.OHPICHAMBER_DATA_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(os.homedir(), '.config', 'ohpichamber');
};

export function readAgentRuntimeIndex(packageRoot) {
  let text;
  try {
    text = fs.readFileSync(path.join(packageRoot, 'resources', AGENT_RUNTIME_INDEX_FILE), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const index = JSON.parse(text);
  if (typeof index?.version !== 'string' || typeof index.baseUrl !== 'string' || typeof index.archives !== 'object' || index.archives === null) {
    throw new Error(`Malformed ${AGENT_RUNTIME_INDEX_FILE} in ${packageRoot}`);
  }
  return index;
}

const agentRuntimeDirectory = (env) => path.join(resolveDataDir(env), 'agent-runtime');

export function installedAgentRuntimeRoot(packageRoot, { env = process.env, platform = process.platform, architecture = process.arch } = {}) {
  const index = readAgentRuntimeIndex(packageRoot);
  if (!index) return null;
  return path.join(agentRuntimeDirectory(env), `${index.version}-${platform}-${architecture}`);
}

const within = (root, relative) => {
  const resolved = path.resolve(root, relative);
  if (!resolved.startsWith(`${path.resolve(root)}${path.sep}`)) throw new Error(`Agent runtime path escapes its directory: ${relative}`);
  return resolved;
};

async function copyVerified(source, destination, entry, { signal, onProgress }) {
  const hash = createHash('sha256');
  let received = 0;
  const fd = fs.openSync(destination, 'w');
  const idle = new AbortController();
  let timer;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(new Error(`no data for ${DOWNLOAD_IDLE_TIMEOUT_MS / 1000} seconds`)), DOWNLOAD_IDLE_TIMEOUT_MS);
  };
  try {
    touch();
    let body;
    if (/^https?:\/\//i.test(source)) {
      const response = await fetch(source, { signal: signal ? AbortSignal.any([signal, idle.signal]) : idle.signal });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      body = response.body;
    } else {
      body = fs.createReadStream(source.startsWith('file:') ? fileURLToPath(source) : source, { signal });
    }
    for await (const chunk of body) {
      touch();
      received += chunk.length;
      if (received > entry.size) throw new Error(`archive is larger than the expected ${entry.size} bytes`);
      hash.update(chunk);
      fs.writeSync(fd, chunk);
      onProgress?.({ phase: 'download', received, total: entry.size });
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    const reason = idle.signal.aborted ? idle.signal.reason.message : error.message;
    throw new Error(received > 0 ? `download stopped after ${received} of ${entry.size} bytes (${reason})` : reason, { cause: error });
  } finally {
    clearTimeout(timer);
    fs.closeSync(fd);
  }
  if (received !== entry.size) throw new Error(`archive ended after ${received} of ${entry.size} bytes`);
  if (hash.digest('hex') !== entry.sha256) throw new Error('archive checksum does not match this ohpichamber version');
}

function extract(archive, destination, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(systemTar(), ['-xzf', archive, '-C', destination], { stdio: ['ignore', 'ignore', 'pipe'], signal, windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exited with ${code}: ${stderr.trim()}`))));
  });
}

function checkExtractedRuntime(root, { platform, architecture }) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  if (manifest.platform !== platform || manifest.architecture !== architecture) {
    throw new Error(`archive holds a ${manifest.platform}-${manifest.architecture} runtime`);
  }
  // POSIX links are relative, so they survive the rename into place. Windows
  // junctions are absolute: only their targets are checked here, and the
  // standalone loader creates them where the runtime ends up.
  if (platform === 'win32') verifyWindowsAgentLinks(root, manifest);
  for (const item of manifest.files) {
    if (item.link === undefined) continue;
    const link = within(root, item.path);
    within(root, path.relative(root, path.resolve(path.dirname(link), item.link)));
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(item.link, link);
  }
  for (const required of [platform === 'win32' ? 'bun.exe' : 'bun', 'service/dist/index.js', 'service/dist/worker/index.js', 'cli/dist/cli.js']) {
    if (!fs.existsSync(path.join(root, required))) throw new Error(`archive is missing ${required}`);
  }
}

// Keeps the installed version and the newest other one: a daemon started before
// an upgrade may still be running from it.
function pruneOtherVersions(directory, current) {
  // A concurrent start may remove its own temporary entry while this runs.
  const entries = fs.readdirSync(directory).flatMap((name) => {
    try {
      return [{ name, mtime: fs.statSync(path.join(directory, name)).mtimeMs }];
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  });
  const now = Date.now();
  const previous = entries
    .filter((entry) => !entry.name.startsWith('.') && entry.name !== current)
    .sort((a, b) => b.mtime - a.mtime);
  const abandoned = entries.filter((entry) => entry.name.startsWith('.') && now - entry.mtime > ABANDONED_TEMP_AGE_MS);
  for (const entry of [...previous.slice(1), ...abandoned]) {
    fs.rmSync(path.join(directory, entry.name), { recursive: true, force: true });
  }
}

export async function installAgentRuntime({
  packageRoot,
  env = process.env,
  platform = process.platform,
  architecture = process.arch,
  signal,
  onProgress,
}) {
  const index = readAgentRuntimeIndex(packageRoot);
  if (!index) return { status: 'not-needed', root: null };
  const directory = agentRuntimeDirectory(env);
  const name = `${index.version}-${platform}-${architecture}`;
  const root = path.join(directory, name);
  if (fs.existsSync(path.join(root, 'manifest.json'))) return { status: 'present', root };

  const entry = index.archives[`${platform}-${architecture}`];
  if (!entry) {
    throw new AgentRuntimeInstallError(
      `ohpichamber ${index.version} has no Agent runtime for ${platform}-${architecture}. Supported: ${Object.keys(index.archives).join(', ')}.`,
    );
  }
  const override = env[AGENT_RUNTIME_ARCHIVE_ENV]?.trim();
  const source = override || new URL(entry.name, index.baseUrl).href;
  const token = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const download = path.join(directory, `.download-${token}.tar.gz`);
  const staging = path.join(directory, `.staging-${token}`);
  fs.mkdirSync(staging, { recursive: true });
  try {
    onProgress?.({ phase: 'download', received: 0, total: entry.size, source });
    await copyVerified(source, download, entry, { signal, onProgress });
    onProgress?.({ phase: 'extract' });
    await extract(download, staging, signal);
    checkExtractedRuntime(staging, { platform, architecture });
    try {
      fs.renameSync(staging, root);
    } catch (error) {
      // Another start finished the same version first; its copy is complete.
      if (!fs.existsSync(path.join(root, 'manifest.json'))) throw error;
      return { status: 'present', root };
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new AgentRuntimeInstallError(
      `Could not install the Agent runtime from ${source}: ${reason}. `
      + `To install without this download, set ${AGENT_RUNTIME_ARCHIVE_ENV} to a local path or URL of ${entry.name}.`,
      { cause: error },
    );
  } finally {
    fs.rmSync(download, { force: true });
    fs.rmSync(staging, { recursive: true, force: true });
  }
  pruneOtherVersions(directory, name);
  return { status: 'installed', root };
}
