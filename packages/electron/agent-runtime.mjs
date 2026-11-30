import fs from 'node:fs';
import path from 'node:path';
import { verifyWindowsAgentLinks } from './windows-agent-links.mjs';
import { withoutInjectedEnv } from 'ohpichamber/server/lib/injected-env.js';

const CODING_AGENT = '@oh-my-pi/pi-coding-agent';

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
  return {
    bunPath, entrypoint, root, manifest, source: 'bundled',
    bunVersion: manifest.bunVersion,
    ompVersion: manifest.packages?.find(({ name }) => name === CODING_AGENT)?.version,
  };
}

export function resolveAgentRuntime(resourcesDirectory, {
  platform = process.platform, env = withoutInjectedEnv(process.env),
} = {}) {
  const bundled = readBundledAgentRuntime(resourcesDirectory, platform);
  const envBun = env.OHPICHAMBER_BUN?.trim();
  const envEntrypoint = env.OHPICHAMBER_AGENT_SERVICE_ENTRYPOINT?.trim();
  const isBundledDefault = Boolean(envBun) && path.resolve(envBun) === path.resolve(bundled.bunPath);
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
