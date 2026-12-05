import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { resolveTargetArchitecture } from './target-architecture.mjs';

const electronRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(electronRoot, '../..');
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const compatible = (values, actual) => !values || (!values.includes(`!${actual}`)
  && (values.every(value => value.startsWith('!')) || values.includes(actual)));

function installedDependency(name, owner) {
  // Resolve installed package directories, not runtime entrypoints. Bun treats
  // names such as "ws" as builtins (resolve.paths returns null), but those
  // names still represent real declared packages in the installed SDK closure.
  let directory = owner;
  while (true) {
    if (path.basename(directory) !== 'node_modules') {
      const candidate = path.join(directory, 'node_modules', name, 'package.json');
      if (fs.existsSync(candidate)) return fs.realpathSync(path.dirname(candidate));
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return null;
}

// Preserve each installed package's own dependency resolution, including multiple
// versions and cycles. All links remain relative and entirely inside the payload.
/**
 * @param {string} source
 * @param {string} destination
 * @param {object} [options]
 * @param {string} [options.platform]
 * @param {string} [options.architecture]
 * @param {string} [options.windowsArm64Tokenizer]
 */
export function stageDependencyClosure(source, destination, {
  platform = process.platform,
  architecture = process.arch,
  windowsArm64Tokenizer,
} = {}) {
  const seen = new Map();
  const packages = [];
  const copy = (directory, target) => {
    const real = fs.realpathSync(directory);
    if (seen.has(real)) return seen.get(real);
    const manifest = json(path.join(real, 'package.json'));
    if (!compatible(manifest.os, platform) || !compatible(manifest.cpu, architecture)) return null;
    const output = target ?? path.join(destination, 'packages', String(packages.length));
    seen.set(real, output);
    packages.push({ name: manifest.name, version: manifest.version, path: path.relative(destination, output).split(path.sep).join('/') });
    fs.cpSync(real, output, {
      filter: file => {
        const relative = path.relative(real, file).split(path.sep);
        if (relative[0] === 'node_modules') return false;
        if (manifest.name === 'onnxruntime-node' && relative[0] === 'bin' && /^napi-v\d+$/.test(relative[1] ?? '')) {
          if (relative[2] && relative[2] !== platform) return false;
          if (relative[3] && relative[3] !== architecture) return false;
        }
        return true;
      },
      recursive: true, dereference: true,
    });
    if (windowsArm64Tokenizer && manifest.name === '@anush008/tokenizers' && platform === 'win32' && architecture === 'arm64') {
      const expectedVersion = '0.6.0';
      if (manifest.version !== expectedVersion) throw new Error(`Windows ARM64 tokenizer was built for ${expectedVersion}, not ${manifest.version}`);
      fs.copyFileSync(windowsArm64Tokenizer, path.join(output, 'tokenizers.win32-arm64-msvc.node'));
    }
    const dependencies = { ...manifest.peerDependencies, ...manifest.dependencies, ...manifest.optionalDependencies };
    for (const name of Object.keys(dependencies).sort()) {
      const optional = Object.hasOwn(manifest.optionalDependencies ?? {}, name)
        || manifest.peerDependenciesMeta?.[name]?.optional === true;
      const installed = installedDependency(name, real);
      if (!installed) {
        if (optional) continue;
        throw new Error(`Missing installed runtime dependency ${name} required by ${manifest.name}`);
      }
      const child = copy(installed);
      if (!child) {
        if (optional) continue;
        throw new Error(`Runtime dependency ${name} does not support ${platform}-${architecture}`);
      }
      const link = path.join(output, 'node_modules', name);
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(path.relative(path.dirname(link), child), link, 'dir');
    }
    return output;
  };
  copy(source, path.join(destination, 'service'));
  const platformNatives = packages.find(item => item.name === `@oh-my-pi/pi-natives-${platform}-${architecture}`);
  const nativeLoader = packages.find(item => item.name === '@oh-my-pi/pi-natives');
  if (platformNatives && nativeLoader) {
    const nativeDirectory = path.join(destination, nativeLoader.path, 'native');
    fs.mkdirSync(nativeDirectory, { recursive: true });
    const platformDirectory = path.join(destination, platformNatives.path);
    for (const entry of fs.readdirSync(platformDirectory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.node')) continue;
      const link = path.join(nativeDirectory, entry.name);
      fs.symlinkSync(path.relative(path.dirname(link), path.join(platformDirectory, entry.name)), link, 'file');
    }
  }
  return packages;

}
export function assertNativeRuntimePackageAvailable(rootManifest, { platform = process.platform, architecture = process.arch } = {}) {
  const packageName = `@oh-my-pi/pi-natives-${platform}-${architecture}`;
  const override = rootManifest.overrides?.[packageName];
  if (typeof override !== 'string' || !/^\d+\.\d+\.\d+$/.test(override)) {
    throw new Error(
      `Agent Runtime staging for ${platform}-${architecture} requires an exact registry version for ${packageName}`,
    );
  }
}

export function prepareAgentRuntime({ bunPath = process.execPath, output = path.join(electronRoot, 'resources', 'agent-runtime') } = {}) {
  const target = resolveTargetArchitecture({ builderArgs: process.argv.slice(2) });
  if (target.node !== process.arch) throw new Error('Agent runtime staging requires a native target host');
  const rootManifest = json(path.join(workspaceRoot, 'package.json'));
  assertNativeRuntimePackageAvailable(rootManifest, { platform: process.platform, architecture: target.node });
  const expectedBunVersion = rootManifest.packageManager.replace(/^bun@/, '');
  const version = spawnSync(bunPath, ['--version'], { encoding: 'utf8', windowsHide: true });
  if (version.status !== 0 || version.stdout.trim() !== expectedBunVersion) {
    throw new Error(`Stage with pinned Bun ${expectedBunVersion}; received ${version.stdout?.trim() || version.error || 'no version'}`);
  }
  const run = (args, cwd) => {
    const result = spawnSync(bunPath, args, { cwd, stdio: 'inherit', windowsHide: true });
    if (result.error || result.status !== 0) throw result.error ?? new Error(`Bun ${args.join(' ')} failed`);
  };
  run(['run', 'build'], path.join(workspaceRoot, 'packages', 'agent-contract'));
  run(['run', 'build'], path.join(workspaceRoot, 'packages', 'agent-service'));
  const temporary = `${output}.staging`;
  fs.rmSync(temporary, { recursive: true, force: true });
  fs.mkdirSync(temporary, { recursive: true });
  try {
    const packages = stageDependencyClosure(path.join(workspaceRoot, 'packages', 'agent-service'), temporary, {
      windowsArm64Tokenizer: process.env.OHPICHAMBER_WIN_ARM64_TOKENIZER,
    });
    const cliSource = installedDependency('@oh-my-pi/pi-coding-agent', path.join(workspaceRoot, 'packages', 'agent-service'));
    if (!cliSource) throw new Error('Installed @oh-my-pi/pi-coding-agent is missing');
    const cliRoot = path.join(temporary, 'cli');
    const cliDist = path.join(cliRoot, 'dist');
    fs.mkdirSync(cliDist, { recursive: true });
    for (const entry of fs.readdirSync(path.join(cliSource, 'dist'), { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (entry.name === 'cli.js' || entry.name.endsWith('.zst') || entry.name.endsWith('.txt') || entry.name.startsWith('CHANGELOG-')) {
        fs.copyFileSync(path.join(cliSource, 'dist', entry.name), path.join(cliDist, entry.name));
      }
    }
    if (!fs.existsSync(path.join(cliDist, 'cli.js'))) throw new Error('Installed OMP CLI entry dist/cli.js is missing');
    const cliNodeModules = path.join(cliRoot, 'node_modules');
    fs.mkdirSync(path.join(cliNodeModules, '@oh-my-pi'), { recursive: true });
    const linkPackage = (name) => {
      const staged = packages.find((item) => item.name === name);
      if (!staged) throw new Error(`CLI payload needs ${name}, which the service closure did not stage`);
      const link = path.join(cliNodeModules, name);
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(path.relative(path.dirname(link), path.join(temporary, staged.path)), link, 'dir');
    };
    linkPackage('@oh-my-pi/pi-natives');
    linkPackage(`@oh-my-pi/pi-natives-${process.platform}-${process.arch}`);
    linkPackage('puppeteer-core');
    const native = packages.find(item => item.name === `@oh-my-pi/pi-natives-${process.platform}-${process.arch}`);
    if (!native || native.version !== rootManifest.overrides[native.name]) throw new Error('Install the pinned platform pi-natives package before staging');
    // The SDK closure can hold several onnxruntime-node copies (fastembed pins an older
    // napi-v3 build); the staged runtime needs the napi-v6 addon the SDK loads.
    const onnxAddon = packages
      .filter(item => item.name === 'onnxruntime-node')
      .map(item => path.join(temporary, item.path, 'bin', 'napi-v6', process.platform, process.arch, 'onnxruntime_binding.node'))
      .find(candidate => fs.existsSync(candidate));
    if (!onnxAddon) throw new Error('Installed ONNX runtime native addon is missing');
    const binary = path.join(temporary, process.platform === 'win32' ? 'bun.exe' : 'bun');
    fs.copyFileSync(fs.realpathSync(bunPath), binary);
    fs.chmodSync(binary, 0o755);
    const files = [];
    const visit = directory => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const file = path.join(directory, entry.name);
        const relative = path.relative(temporary, file).split(path.sep).join('/');
        if (entry.isDirectory()) visit(file);
        else if (entry.isSymbolicLink()) files.push({ path: relative, link: fs.readlinkSync(file) });
        else files.push({ path: relative, sha256: digest(file) });
      }
    };
    visit(temporary);
    fs.writeFileSync(path.join(temporary, 'manifest.json'), `${JSON.stringify({ platform: process.platform, architecture: target.node, bunVersion: expectedBunVersion, packages, files }, null, 2)}\n`);
    fs.rmSync(output, { recursive: true, force: true });
    fs.renameSync(temporary, output);
    return output;
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`[electron] staged Agent runtime: ${prepareAgentRuntime()}`);
}
