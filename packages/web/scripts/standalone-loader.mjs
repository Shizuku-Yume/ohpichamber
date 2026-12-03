import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { register } from 'node:module';
import { installedAgentRuntimeRoot } from './agent-runtime-install.mjs';
import { verifyWindowsAgentLinks } from './windows-agent-links.mjs';

let configuredRuntimeRoot = null;
let configuredSdkRoot = null;

const webRoot = path.dirname(fileURLToPath(import.meta.resolve('ohpichamber/package.json')));

export async function initialize(data) {
  configuredRuntimeRoot = data?.runtimeRoot ?? configuredRuntimeRoot;
  configuredSdkRoot = data?.sdkRoot ?? configuredSdkRoot;
}

export function findRuntimeRoot(packageRoot = webRoot) {
  const candidates = [
    packageRoot === webRoot ? configuredRuntimeRoot : null,
    packageRoot.includes('.asar') ? path.resolve(packageRoot, '../../..', 'agent-runtime') : null,
    path.join(packageRoot, 'resources', 'agent-runtime'),
    path.join(packageRoot, 'agent-runtime'),
    // npm installs: the CLI downloaded this version's runtime into the data directory.
    installedAgentRuntimeRoot(packageRoot),
  ].filter(Boolean);

  return candidates.find((dir) => {
    if (dir.includes('.asar')) return false;
    return fs.existsSync(path.join(dir, 'manifest.json'));
  }) ?? null;
}

// Replaces only a dangling link or one into another downloaded runtime version,
// so workspace links and real directories stay as they are. Windows gets a
// junction, which needs no symlink privilege.
function linkDirectory(destination, target, runtimesDirectory) {
  if (!fs.existsSync(target)) return;
  let existing;
  try { existing = fs.lstatSync(destination); } catch { }
  if (existing) {
    if (!existing.isSymbolicLink()) return;
    const current = fs.existsSync(destination) ? fs.realpathSync(destination) : null;
    if (current === fs.realpathSync(target)) return;
    if (current && !(runtimesDirectory && current.startsWith(`${runtimesDirectory}${path.sep}`))) return;
    fs.unlinkSync(destination);
  }
  if (process.platform === 'win32') fs.symlinkSync(path.resolve(target), destination, 'junction');
  else fs.symlinkSync(path.relative(path.dirname(destination), target), destination, 'dir');
}

export function ensureAgentRuntimeSymlinks(root, packageRoot = webRoot) {
  if (!root || root.includes('.asar') || packageRoot.includes('.asar')) return;
  const manifestPath = path.join(root, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return;
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return;
  }
  if (!Array.isArray(manifest.files)) return;
  for (const item of manifest.files) {
    if (item?.link !== undefined && item.path) {
      const file = path.join(root, item.path);
      try {
        if (fs.lstatSync(file).isSymbolicLink() && fs.readlinkSync(file) === item.link) {
          continue;
        }
      } catch {
        // missing or mismatched link
      }
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { }
      try { fs.rmSync(file, { force: true, recursive: true }); } catch { }
      try {
        fs.symlinkSync(item.link, file);
      } catch {
        // best effort
      }
    }
  }

  // Ensure node_modules links for the packages the packed server imports by bare
  // specifier. The daemon runs under the bundled Bun, which never consults the
  // resolve hook registered below, so these links are the only resolution the
  // standalone install has.
  const packageNm = path.join(packageRoot, 'node_modules');
  const webNm = path.join(packageNm, '@ohpichamber');
  const installedRoot = installedAgentRuntimeRoot(packageRoot);
  const runtimesDirectory = installedRoot && path.resolve(root) === installedRoot ? fs.realpathSync(path.dirname(installedRoot)) : null;
  try {
    fs.mkdirSync(webNm, { recursive: true });
    const contractPkg = manifest.packages?.find((p) => p.name === '@ohpichamber/agent-contract');
    if (contractPkg) linkDirectory(path.join(webNm, 'agent-contract'), path.join(root, contractPkg.path), runtimesDirectory);
    linkDirectory(path.join(webNm, 'agent-service'), path.join(root, 'service'), runtimesDirectory);
    linkDirectory(path.join(packageNm, 'ohpichamber-sdk'), path.join(packageRoot, 'resources', 'standalone-sdk'), runtimesDirectory);
  } catch {
    // best effort if node_modules is read-only
  }
}

export function resolveWebAgentRuntime(
  packageRoot = webRoot,
  platform = process.platform,
) {
  const root = findRuntimeRoot(packageRoot);
  if (!root) return null;
  ensureAgentRuntimeSymlinks(root, packageRoot);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  if (manifest.platform !== platform || manifest.architecture !== process.arch) {
    throw new Error('Packaged Agent runtime does not match this platform and architecture');
  }
  // Junctions hold absolute paths, so they are created where the runtime lives.
  if (platform === 'win32') verifyWindowsAgentLinks(root, manifest, { create: true });
  const bunPath = path.join(root, platform === 'win32' ? 'bun.exe' : 'bun');
  const entrypoint = path.join(root, 'service', 'dist', 'index.js');
  const worker = path.join(root, 'service', 'dist', 'worker', 'index.js');
  for (const file of [bunPath, entrypoint, worker]) {
    if (!fs.existsSync(file)) throw new Error(`Missing Agent runtime file: ${file}`);
  }
  return { bunPath, entrypoint, worker, root, manifest };
}

export function registerStandaloneLoader({ packageRoot = webRoot, runtimeRoot, sdkRoot } = {}) {
  configuredRuntimeRoot = runtimeRoot ?? findRuntimeRoot(packageRoot);
  configuredSdkRoot = sdkRoot ?? configuredSdkRoot;
  const runtime = configuredRuntimeRoot;
  if (!runtime) return;

  if (globalThis.__ohpichamberStandaloneLoaderRegistered) return;
  globalThis.__ohpichamberStandaloneLoaderRegistered = true;

  ensureAgentRuntimeSymlinks(runtime, packageRoot);

  const bunPath = path.join(runtime, process.platform === 'win32' ? 'bun.exe' : 'bun');
  const entrypoint = path.join(runtime, 'service', 'dist', 'index.js');
  process.env.OHPICHAMBER_BUN ??= bunPath;
  process.env.OHPICHAMBER_AGENT_SERVICE_ENTRYPOINT ??= entrypoint;

  try {
    const loaderUrl = new URL('./standalone-loader.mjs', import.meta.url);
    register(loaderUrl, {
      parentURL: import.meta.url,
      data: { runtimeRoot: configuredRuntimeRoot, sdkRoot: configuredSdkRoot }
    });
  } catch {
    // Already registered or unsupported
  }
}

// Auto-run bootstrap if running in a standalone install with bundled runtime
const detectedRuntime = findRuntimeRoot();
if (detectedRuntime) {
  registerStandaloneLoader();
}

export async function resolve(specifier, context, nextResolve) {
  const runtime = configuredRuntimeRoot ?? findRuntimeRoot();
  if (runtime) {
    if (specifier === '@ohpichamber/agent-contract') {
      const candidate = path.join(runtime, 'service', 'node_modules', '@ohpichamber', 'agent-contract', 'dist', 'index.js');
      if (fs.existsSync(candidate)) {
        return { format: 'module', shortCircuit: true, url: pathToFileURL(candidate).href };
      }
    }
    if (specifier === '@ohpichamber/agent-service/private-protocol') {
      const candidate = path.join(runtime, 'service', 'dist', 'supervisor', 'host-protocol.js');
      if (fs.existsSync(candidate)) {
        return { format: 'module', shortCircuit: true, url: pathToFileURL(candidate).href };
      }
    }
    const sdkRoot = configuredSdkRoot ?? (fs.existsSync(path.join(webRoot, 'resources', 'standalone-sdk', 'dist'))
      ? path.join(webRoot, 'resources', 'standalone-sdk')
      : path.join(webRoot, 'node_modules', 'ohpichamber-sdk'));
    if (specifier === 'ohpichamber-sdk') {
      const candidate = path.join(sdkRoot, 'dist', 'index.js');
      if (fs.existsSync(candidate)) {
        return { format: 'module', shortCircuit: true, url: pathToFileURL(candidate).href };
      }
    }
    if (specifier === 'ohpichamber-sdk/schemas') {
      const candidate = path.join(sdkRoot, 'dist', 'schemas.js');
      if (fs.existsSync(candidate)) {
        return { format: 'module', shortCircuit: true, url: pathToFileURL(candidate).href };
      }
    }
    if (specifier === 'ohpichamber-sdk/ui') {
      const candidate = path.join(sdkRoot, 'dist', 'ui', 'index.js');
      if (fs.existsSync(candidate)) {
        return { format: 'module', shortCircuit: true, url: pathToFileURL(candidate).href };
      }
    }
  }
  return nextResolve(specifier, context);
}
