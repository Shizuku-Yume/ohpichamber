import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Arch } from 'electron-builder';
import { setExecutableUuid } from './macos-executable-uuid.mjs';
import { verifyPackagedAppContents } from './packaged-app-contents.mjs';

export default async (context) => {
  const { appInfo } = context.packager;
  const contentsPath = path.join(context.appOutDir, `${appInfo.productFilename}.app`, 'Contents');
  const resourcesPath = context.electronPlatformName === 'darwin'
    ? path.join(contentsPath, 'Resources')
    : path.join(context.appOutDir, 'resources');

  const { verifyAgentPayload } = await import('./verify-agent-runtime.mjs');
  if (context.electronPlatformName === 'win32') {
    const { prepareWindowsAgentLinks } = await import('../../web/scripts/windows-agent-links.mjs');
    prepareWindowsAgentLinks(path.join(resourcesPath, 'agent-runtime'));
  }
  const architecture = ['ia32', 'x64', 'armv7l', 'arm64', 'universal'][context.arch];
  verifyAgentPayload(path.join(resourcesPath, 'agent-runtime'), {
    platform: context.electronPlatformName,
    architecture,
  });
  verifyPackagedAppContents(resourcesPath, { platform: context.electronPlatformName, arch: Arch[context.arch] });
  if (context.electronPlatformName !== 'darwin') return;

  const executablePath = path.join(contentsPath, 'MacOS', appInfo.productFilename);
  setExecutableUuid(executablePath, appInfo.id);
  // The new UUID breaks Electron's ad-hoc signature, and arm64 kills an
  // executable with a broken one. Re-sign ad hoc so builds that skip signing
  // still launch; electron-builder's own signing replaces this. Only arm64:
  // Electron's x64 framework carries no ad-hoc signature, so codesign refuses
  // the executable there, and x64 runs an unsigned one anyway.
  if (context.arch === Arch.arm64) {
    execFileSync('codesign', ['--force', '--sign', '-', executablePath], { stdio: 'inherit' });
  }

  // The compiled catalog sits with the other icons of the build.
  const sourceAssetsPath = fileURLToPath(new URL('../resources/icons/Assets.car', import.meta.url));

  if (!fs.existsSync(sourceAssetsPath)) {
    throw new Error(`Missing compiled app icon asset catalog at ${sourceAssetsPath}`);
  }

  fs.copyFileSync(sourceAssetsPath, path.join(resourcesPath, 'Assets.car'));
};
