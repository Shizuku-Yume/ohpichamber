import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { AGENT_RUNTIME_INDEX_FILE, sha256File, systemTar } from './agent-runtime-install.mjs';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(webRoot, '../..');
const backupKey = createHash('sha256').update(webRoot).digest('hex').slice(0, 12);
const backupPath = path.join(os.tmpdir(), `ohpichamber-package-json-backup-${backupKey}.json`);
// npm rejected the 292.5 MB package that bundled the runtime; stay well below.
const MAX_TARBALL_BYTES = 150 * 1024 * 1024;

export function runPostpack() {
  // 1. Always restore original package.json first to leave the worktree clean
  const manifestPath = path.join(webRoot, 'package.json');
  if (fs.existsSync(backupPath)) {
    fs.copyFileSync(backupPath, manifestPath);
    fs.rmSync(backupPath, { force: true });
    console.log('[web] restored original package.json workspace dependencies');
  }

  // 2. Locate generated tarball
  const { name, version } = JSON.parse(fs.readFileSync(path.join(webRoot, 'package.json'), 'utf8'));
  const tarballName = `${name}-${version}.tgz`;
  const candidates = [
    path.join(webRoot, tarballName),
    path.join(workspaceRoot, tarballName),
  ];
  const tarballPath = candidates.find((file) => fs.existsSync(file));
  if (!tarballPath) {
    console.warn(`[web] no ${tarballName} found to postpack; skipping tarball verification`);
    return null;
  }

  // 3. The tarball carries the runtime index, never the runtime itself
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-postpack-'));
  try {
    execFileSync(systemTar(), ['-xzf', tarballPath, '-C', stagingDir]);
    const unpackedPackage = path.join(stagingDir, 'package');
    if (fs.existsSync(path.join(unpackedPackage, 'resources', 'agent-runtime'))) {
      throw new Error('Tarball must not bundle resources/agent-runtime; the CLI downloads it on first start');
    }
    const index = JSON.parse(fs.readFileSync(path.join(unpackedPackage, 'resources', AGENT_RUNTIME_INDEX_FILE), 'utf8'));
    if (index.version !== version) throw new Error(`Runtime index is for ${index.version}, not ${version}`);

    // 4. Validate package.json inside the tarball
    const packedManifest = JSON.parse(fs.readFileSync(path.join(unpackedPackage, 'package.json'), 'utf8'));
    const dependencies = { ...packedManifest.dependencies, ...packedManifest.devDependencies };
    for (const [name, version] of Object.entries(dependencies)) {
      if (typeof version === 'string' && version.includes('workspace:')) {
        throw new Error(`Tarball manifest contains invalid workspace dependency: ${name} -> ${version}`);
      }
      if (name.startsWith('@ohpichamber/agent-')) {
        throw new Error(`Tarball manifest contains private agent package dependency: ${name}`);
      }
    }

    // Verify private workspace packages remain private: true
    const agentServiceManifest = JSON.parse(fs.readFileSync(path.join(workspaceRoot, 'packages', 'agent-service', 'package.json'), 'utf8'));
    const agentContractManifest = JSON.parse(fs.readFileSync(path.join(workspaceRoot, 'packages', 'agent-contract', 'package.json'), 'utf8'));
    if (!agentServiceManifest.private || !agentContractManifest.private) {
      throw new Error('Private agent packages must remain private: true');
    }

    const { size, sha256 } = sha256File(tarballPath);
    if (size > MAX_TARBALL_BYTES) {
      throw new Error(`Tarball is ${(size / (1024 * 1024)).toFixed(2)} MB, over the ${MAX_TARBALL_BYTES / (1024 * 1024)} MB limit`);
    }

    console.log(`[web] standalone tarball ready: ${tarballPath} (${(size / (1024 * 1024)).toFixed(2)} MB, sha256: ${sha256})`);
    console.log(`[web] runtime index covers ${Object.keys(index.archives).join(', ')}`);

    return { tarballPath, sha256, size, index };
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runPostpack();
}
