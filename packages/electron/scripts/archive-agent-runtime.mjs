import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { agentRuntimeArchiveName, sha256File, systemTar } from '../../web/scripts/agent-runtime-install.mjs';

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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [runtimeRoot, outDir, version] = process.argv.slice(2);
  if (!runtimeRoot || !outDir || !version) {
    console.error('Usage: archive-agent-runtime.mjs <runtime-dir> <out-dir> <version>');
    process.exit(2);
  }
  console.log(JSON.stringify(archiveAgentRuntime({ runtimeRoot: path.resolve(runtimeRoot), outDir: path.resolve(outDir), version })));
}
