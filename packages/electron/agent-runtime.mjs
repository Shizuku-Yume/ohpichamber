import fs from 'node:fs';
import path from 'node:path';
import { verifyWindowsAgentLinks } from 'ohpichamber/scripts/windows-agent-links.mjs';
import { withoutInjectedEnv } from 'ohpichamber/server/lib/injected-env.js';

const CODING_AGENT = '@oh-my-pi/pi-coding-agent';
/**
 * The runtime layout `resolveAgentRuntime` hands to the Host: the pinned Bun
 * binary, the agent-service entrypoint and the versioned OMP CLI payload.
 * @typedef {object} AgentRuntimeResolution
 * @property {string} bunPath
 * @property {string} entrypoint
 * @property {string} root
 * @property {unknown} manifest
 * @property {string} source
 * @property {string | undefined} [bunVersion]
 * @property {string | undefined} [ompVersion]
 * @property {{ root: string, entrypoint: string, id: string, version: string | undefined }} [cli]
 * @property {string} [path]
 * @property {Record<string, string | undefined>} [env]
 */

export function readBundledAgentRuntime(resourcesDirectory, platform = process.platform) {
  const root = path.resolve(resourcesDirectory, 'agent-runtime');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  if (manifest.platform !== platform || manifest.architecture !== process.arch) {
    throw new Error('Packaged Agent runtime does not match this platform and architecture');
  }
  if (platform === 'win32') verifyWindowsAgentLinks(root, manifest, { create: true });
  const bunPath = path.join(root, platform === 'win32' ? 'bun.exe' : 'bun');
  const entrypoint = path.join(root, 'service', 'dist', 'index.js');
  for (const file of [bunPath, entrypoint, path.join(root, 'service', 'dist', 'worker', 'index.js')]) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`Missing Agent runtime file: ${file}`);
  }
  const ompVersion = manifest.packages?.find(({ name }) => name === CODING_AGENT)?.version;
  return {
    bunPath, entrypoint, root, manifest, source: 'bundled',
    bunVersion: manifest.bunVersion,
    ompVersion,
    cli: readBundledCliRuntime(root, platform, ompVersion, manifest.bunVersion),
  };
}

function readBundledCliRuntime(root, platform, ompVersion, bunVersion) {
  const cliRoot = path.join(root, 'cli');
  const cliEntry = path.join(cliRoot, 'dist', 'cli.js');
  if (!fs.existsSync(cliEntry) || !fs.statSync(cliEntry).isFile()) {
    throw new Error(`Missing Agent runtime file: ${cliEntry}`);
  }
  return {
    root: cliRoot,
    entrypoint: cliEntry,
    id: `omp-${ompVersion ?? 'unknown'}-bun${bunVersion}`,
    version: ompVersion,
  };
}

const COPY_YIELD_INTERVAL = 32;

const yieldToEventLoop = () => new Promise((resolve) => {
  setImmediate(resolve);
});

function createCopyScheduler() {
  let operations = 0;
  return async function yieldPeriodically() {
    operations += 1;
    if (operations % COPY_YIELD_INTERVAL === 0) await yieldToEventLoop();
  };
}

const normalizeDirectoryMode = () => 0o755;

const normalizeFileMode = (sourceMode) => ((sourceMode & 0o111) !== 0 ? 0o755 : 0o644);

async function copyOmpCliPayload(cliRoot, target) {
  const yieldPeriodically = createCopyScheduler();
  const positions = new Map();
  const planPositions = async (directory) => {
    let entries = [];
    try {
      entries = await fs.promises.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      await yieldPeriodically();
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        try {
          const real = await fs.promises.realpath(file);
          if (!positions.has(real)) positions.set(real, path.join(target, path.relative(cliRoot, file)));
        } catch {
          void 0;
        }
      } else if (entry.isDirectory()) {
        await planPositions(file);
      }
    }
  };
  await planPositions(path.join(cliRoot, 'node_modules'));
  const copied = new Map();
  const copyDirectory = async (source, destination) => {
    const entries = await fs.promises.readdir(source, { withFileTypes: true });
    for (const entry of entries) {
      await yieldPeriodically();
      const from = path.join(source, entry.name);
      const to = path.join(destination, entry.name);
      if (entry.isSymbolicLink()) {
        await materialize(from, to);
      } else if (entry.isDirectory()) {
        await fs.promises.mkdir(to, { recursive: true });
        await fs.promises.chmod(to, normalizeDirectoryMode());
        await copyDirectory(from, to);
      } else if (entry.isFile()) {
        await fs.promises.copyFile(from, to);
        const stat = await fs.promises.stat(from);
        await fs.promises.chmod(to, normalizeFileMode(stat.mode));
      }
    }
  };
  const materialize = async (linkPath, destination) => {
    let real;
    try {
      real = await fs.promises.realpath(linkPath);
    } catch {
      return;
    }
    let planned = positions.get(real);
    if (!planned) {
      for (const [rootReal, rootDestination] of positions) {
        if (real === rootReal || real.startsWith(`${rootReal}${path.sep}`)) {
          planned = path.join(rootDestination, path.relative(rootReal, real));
          break;
        }
      }
    }
    if (planned && planned !== destination) {
      await fs.promises.rm(destination, { force: true, recursive: true });
      const stat = await fs.promises.stat(real);
      await fs.promises.symlink(path.relative(path.dirname(destination), planned), destination, stat.isDirectory() ? 'dir' : 'file');
      return;
    }
    const firstCopy = copied.get(real);
    if (firstCopy !== undefined) {
      await fs.promises.rm(destination, { force: true, recursive: true });
      const stat = await fs.promises.stat(real);
      await fs.promises.symlink(path.relative(path.dirname(destination), firstCopy), destination, stat.isDirectory() ? 'dir' : 'file');
      return;
    }
    copied.set(real, destination);
    await fs.promises.rm(destination, { force: true, recursive: true });
    const stat = await fs.promises.stat(real);
    if (stat.isDirectory()) {
      await fs.promises.mkdir(destination, { recursive: true });
      await fs.promises.chmod(destination, normalizeDirectoryMode());
      await copyDirectory(real, destination);
    } else {
      await fs.promises.copyFile(real, destination);
      await fs.promises.chmod(destination, normalizeFileMode(stat.mode));
    }
  };
  await copyDirectory(cliRoot, target);
}

const COPY_COMPLETE_MARKER = '.copy-complete';

async function ompRuntimeCopyComplete(target, bunName) {
  try {
    const marker = await fs.promises.stat(path.join(target, COPY_COMPLETE_MARKER));
    if (!marker.isFile()) return false;
    const bun = await fs.promises.stat(path.join(target, bunName));
    if (!bun.isFile()) return false;
    const cli = await fs.promises.stat(path.join(target, 'dist', 'cli.js'));
    return cli.isFile();
  } catch {
    return false;
  }
}

export async function materializeOmpRuntimeCopy(runtime, copyRoot, { platform = process.platform } = {}) {
  const cli = runtime.cli;
  if (!cli) throw new Error('The bundled Agent runtime carries no terminal omp payload');
  const versionsRoot = copyRoot;
  const target = path.join(versionsRoot, cli.id);
  const bunName = platform === 'win32' ? 'bun.exe' : 'bun';
  const copiedBun = path.join(target, bunName);
  const copiedCli = path.join(target, 'dist', 'cli.js');
  if (!(await ompRuntimeCopyComplete(target, bunName))) {
    const staging = `${target}.staging-${process.pid}`;
    await fs.promises.rm(staging, { recursive: true, force: true });
    try {
      await fs.promises.mkdir(staging, { recursive: true });
      await copyOmpCliPayload(cli.root, staging);
      await fs.promises.copyFile(await fs.promises.realpath(runtime.bunPath), path.join(staging, bunName));
      await fs.promises.chmod(path.join(staging, bunName), 0o755);
      await fs.promises.writeFile(path.join(staging, COPY_COMPLETE_MARKER), `${cli.id}\n`, 'utf8');
      await fs.promises.rm(target, { recursive: true, force: true });
      await fs.promises.rename(staging, target);
    } catch (error) {
      await fs.promises.rm(staging, { recursive: true, force: true });
      throw error;
    }
  }
  const entries = await fs.promises.readdir(versionsRoot, { withFileTypes: true });
  const versions = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === cli.id || entry.name.includes('.staging-')) continue;
    let modified = 0;
    try {
      modified = (await fs.promises.stat(path.join(versionsRoot, entry.name))).mtimeMs;
    } catch {
      continue;
    }
    versions.push({ name: entry.name, modified });
  }
  versions.sort((left, right) => right.modified - left.modified);
  for (const obsolete of versions.slice(1)) {
    try {
      await fs.promises.rm(path.join(versionsRoot, obsolete.name), { recursive: true, force: true });
    } catch {
      void 0;
    }
  }
  return {
    root: target,
    bunPath: copiedBun,
    cliEntry: copiedCli,
    id: cli.id,
    version: cli.version,
  };
}


/**
 * @param {string} resourcesDirectory
 * @param {object} [options]
 * @param {NodeJS.Platform} [options.platform]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @returns {AgentRuntimeResolution}
 */
export function resolveAgentRuntime(resourcesDirectory, {
  platform = process.platform, env = withoutInjectedEnv(process.env),
} = {}) {
  const bundled = readBundledAgentRuntime(resourcesDirectory, platform);
  const envBun = env.OHPICHAMBER_BUN?.trim();
  const envEntrypoint = env.OHPICHAMBER_AGENT_SERVICE_ENTRYPOINT?.trim();
  const isBundledDefault = envBun !== undefined && envBun !== '' && path.resolve(envBun) === path.resolve(bundled.bunPath);
  if (!envBun || isBundledDefault) return bundled;
  return {
    ...bundled,
    bunPath: envBun,
    entrypoint: envEntrypoint || bundled.entrypoint,
    source: 'operator',
    path: envBun,
    env: env.BUN_BE_BUN === '1' ? { BUN_BE_BUN: '1' } : undefined,
  };
}
