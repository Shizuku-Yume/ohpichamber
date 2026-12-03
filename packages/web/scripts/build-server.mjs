import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertServerProgramBoundary } from './server-program-boundary.mjs';
import { assertServerRuntimeClosure } from './server-runtime-closure.mjs';

const webRoot = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const compiler = path.join(path.dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');

const isTestFile = (name) => /\.(?:test|spec|test-support|fixture)\./.test(name) || /-live-support\./.test(name);
const copiedExtensions = new Set(['.js', '.mjs', '.json', '.txt', '.cjs', '.sh', '.cmd']);

export async function buildServer(outputDirectory = path.join(webRoot, 'build')) {
  assertServerProgramBoundary();
  await fs.rm(outputDirectory, { recursive: true, force: true });
  const result = spawnSync(process.execPath, [
    compiler, '--project', path.join(webRoot, 'tsconfig.server.json'), '--outDir', outputDirectory,
  ], { cwd: webRoot, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Server compilation failed with exit code ${result.status}`);

  const runtimeModules = new Set(['server/index.js', 'server/runtime.js', 'bin/cli.js']);
  const copyAssets = async (relative) => {
    for (const entry of await fs.readdir(path.join(webRoot, relative), { withFileTypes: true })) {
      if (isTestFile(entry.name) || entry.name === 'test-support') continue;
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) {
        if (child === path.join('server', 'built-in-extensions')) {
          await fs.cp(path.join(webRoot, child), path.join(outputDirectory, child), { recursive: true });
        } else {
          await copyAssets(child);
        }
      } else {
        if (/\.(?:js|mjs|cjs)$/.test(entry.name)) runtimeModules.add(child);
        if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) runtimeModules.add(child.replace(/\.ts$/, '.js'));
        if (!entry.name.endsWith('.d.ts') && !copiedExtensions.has(path.extname(entry.name))) continue;
        await fs.mkdir(path.dirname(path.join(outputDirectory, child)), { recursive: true });
        try {
          await fs.copyFile(path.join(webRoot, child), path.join(outputDirectory, child), fs.constants.COPYFILE_EXCL);
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
        }
      }
    }
  };
  await copyAssets('server');
  await copyAssets('bin');
  await fs.mkdir(path.join(outputDirectory, 'scripts'), { recursive: true });
  // The loader and the two modules it imports run as plain files next to the build.
  for (const script of ['standalone-loader.mjs', 'agent-runtime-install.mjs', 'windows-agent-links.mjs']) {
    await fs.copyFile(path.join(webRoot, 'scripts', script), path.join(outputDirectory, 'scripts', script));
    runtimeModules.add(`scripts/${script}`);
  }
  const verified = await assertServerRuntimeClosure(outputDirectory, runtimeModules);
  await fs.chmod(path.join(outputDirectory, 'bin', 'cli.js'), 0o755);
  console.log(`Server runtime closure verified: ${verified} files`);
  console.log(`Server build ready: ${outputDirectory}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await buildServer();
}
