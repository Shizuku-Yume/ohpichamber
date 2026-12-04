import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { prepareAgentRuntime } from '../../electron/scripts/prepare-agent-runtime.mjs';
import { verifyAgentPayload } from '../../electron/scripts/verify-agent-runtime.mjs';
import { archiveAgentRuntime } from '../../electron/scripts/archive-agent-runtime.mjs';
import { AGENT_RUNTIME_INDEX_FILE, AGENT_RUNTIME_PLATFORMS, agentRuntimeArchiveName, sha256File } from './agent-runtime-install.mjs';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(webRoot, '../..');

export function resolveBunExecutable(specified) {
  if (specified && path.isAbsolute(specified) && fs.existsSync(specified)) return specified;
  if (process.env.OHPICHAMBER_BUN && fs.existsSync(process.env.OHPICHAMBER_BUN)) return process.env.OHPICHAMBER_BUN;
  if (typeof globalThis.Bun !== 'undefined') return process.execPath;
  const which = (() => {
    try {
      return spawnSync(process.platform === 'win32' ? 'where' : 'which', ['bun'], { encoding: 'utf8', windowsHide: true });
    } catch {
      return null;
    }
  })();
  if (which?.status === 0 && which.stdout.trim()) {
    const line = which.stdout.trim().split(/\r?\n/)[0];
    if (fs.existsSync(line)) return line;
  }
  return 'bun';
}

export function prepareWebAgentRuntime({
  bunPath = resolveBunExecutable(),
  output = path.join(webRoot, 'resources', 'agent-runtime'),
} = {}) {
  const resolvedBun = resolveBunExecutable(bunPath);
  // Ensure the guest SDK dist is fresh before staging so the web surface matches.
  const sdkDir = path.join(workspaceRoot, 'packages', 'sdk');
  const sdkBuild = spawnSync(resolvedBun, ['run', 'build'], { cwd: sdkDir, stdio: 'inherit', windowsHide: true });
  if (sdkBuild.status !== 0) {
    throw sdkBuild.error ?? new Error('Building ohpichamber-sdk failed');
  }

  const staged = prepareAgentRuntime({ bunPath: resolvedBun, output });
  const verification = verifyAgentPayload(staged);
  console.log(`[web] verified Agent runtime payload (bun ${verification.bunVersion}, ${verification.packageCount} packages)`);
  return staged;
}

const releaseBaseUrl = (manifest, version) => {
  const repository = manifest.repository?.url?.replace(/^git\+/, '').replace(/\.git$/, '');
  if (!repository?.startsWith('https://github.com/')) throw new Error('packages/web/package.json needs a GitHub repository URL');
  return `${repository}/releases/download/v${version}/`;
};

// Writes the index the CLI uses to download this version's runtime. A release
// passes the directory holding all six platform archives; without one, the
// host platform's runtime is staged and archived for a local pack.
export function writeAgentRuntimeIndex({
  bunPath = resolveBunExecutable(),
  archivesDir = process.env.OHPICHAMBER_AGENT_RUNTIME_ARCHIVES?.trim() || undefined,
} = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(webRoot, 'package.json'), 'utf8'));
  const { version } = manifest;
  let directory = archivesDir && path.resolve(archivesDir);
  let platforms = AGENT_RUNTIME_PLATFORMS;
  if (!directory) {
    directory = path.join(webRoot, 'resources', 'agent-runtime-archives');
    fs.rmSync(directory, { recursive: true, force: true });
    const archive = archiveAgentRuntime({ runtimeRoot: prepareWebAgentRuntime({ bunPath }), outDir: directory, version });
    platforms = [`${archive.platform}-${archive.architecture}`];
  }
  const archives = {};
  for (const key of platforms) {
    const separator = key.indexOf('-');
    const name = agentRuntimeArchiveName(version, key.slice(0, separator), key.slice(separator + 1));
    const file = path.join(directory, name);
    if (!fs.existsSync(file)) throw new Error(`Agent runtime archive ${name} is missing from ${directory}`);
    archives[key] = { name, ...sha256File(file) };
  }
  const index = { version, baseUrl: releaseBaseUrl(manifest, version), archives };
  const target = path.join(webRoot, 'resources', AGENT_RUNTIME_INDEX_FILE);
  fs.writeFileSync(target, `${JSON.stringify(index, null, 2)}\n`);
  console.log(`[web] wrote ${AGENT_RUNTIME_INDEX_FILE} for ${Object.keys(archives).join(', ')} (archives in ${directory})`);
  return { index, archivesDir: directory };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const staged = prepareWebAgentRuntime();
  console.log(`[web] staged Agent runtime: ${staged}`);
}
