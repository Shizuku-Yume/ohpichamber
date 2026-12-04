import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { agentRuntimeArchiveName, installAgentRuntime, sha256File, systemTar } from '../../web/scripts/agent-runtime-install.mjs';
import { verifyWindowsAgentLinks } from '../../web/scripts/windows-agent-links.mjs';
import { verifyAgentPayload } from './verify-agent-runtime.mjs';

// Packs a verified runtime for the npm package's first-start download. Only the
// manifest's regular files go in: links are listed in the manifest and the
// installer recreates them, so the archive extracts the same way with GNU tar
// and bsdtar on every platform.
export function archiveAgentRuntime({ runtimeRoot, outDir, version }) {
  const manifest = JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'manifest.json'), 'utf8'));
  const files = ['manifest.json', ...manifest.files.filter((item) => item.link === undefined).map((item) => item.path)];
  const name = agentRuntimeArchiveName(version, manifest.platform, manifest.architecture);
  fs.mkdirSync(outDir, { recursive: true });
  const archive = path.join(outDir, name);
  const list = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-runtime-archive-')), 'files.txt');
  try {
    fs.writeFileSync(list, `${files.join('\n')}\n`);
    const result = spawnSync(systemTar(), ['-czf', archive, '-C', runtimeRoot, '-T', list], { stdio: 'inherit', windowsHide: true });
    if (result.error || result.status !== 0) throw result.error ?? new Error(`tar exited with ${result.status} while writing ${name}`);
  } finally {
    fs.rmSync(path.dirname(list), { recursive: true, force: true });
  }
  return { name, platform: manifest.platform, architecture: manifest.architecture, ...sha256File(archive) };
}

// Installs the archive the way the npm CLI does, into a throwaway data
// directory, and verifies every file digest and the Bun binary of the result.
export async function checkAgentRuntimeArchive({ archive, outDir, version }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-runtime-check-'));
  try {
    const packageRoot = path.join(root, 'package');
    fs.mkdirSync(path.join(packageRoot, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(packageRoot, 'resources', 'agent-runtime-index.json'), JSON.stringify({
      version,
      baseUrl: 'https://invalid.example/',
      archives: { [`${archive.platform}-${archive.architecture}`]: archive },
    }));
    const { root: installed } = await installAgentRuntime({
      packageRoot,
      env: { OHPICHAMBER_DATA_DIR: path.join(root, 'data'), OHPICHAMBER_AGENT_RUNTIME_ARCHIVE: path.join(outDir, archive.name) },
      platform: archive.platform,
      architecture: archive.architecture,
    });
    if (!installed) throw new Error('Agent runtime install did not produce a payload');
    const manifest = JSON.parse(fs.readFileSync(path.join(installed, 'manifest.json'), 'utf8'));
    if (archive.platform === 'win32') verifyWindowsAgentLinks(installed, manifest, { create: true });
    return verifyAgentPayload(installed, { platform: archive.platform, architecture: archive.architecture });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [runtimeRoot, outDir, version] = process.argv.slice(2);
  if (!runtimeRoot || !outDir || !version) {
    console.error('Usage: archive-agent-runtime.mjs <runtime-dir> <out-dir> <version>');
    process.exit(2);
  }
  const archive = archiveAgentRuntime({ runtimeRoot: path.resolve(runtimeRoot), outDir: path.resolve(outDir), version });
  const verification = await checkAgentRuntimeArchive({ archive, outDir: path.resolve(outDir), version });
  console.log(JSON.stringify({ ...archive, installCheck: verification }));
}
