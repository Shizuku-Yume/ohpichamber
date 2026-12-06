import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { writeAgentRuntimeIndex, resolveBunExecutable } from './prepare-agent-runtime.mjs';
import { stageChangelog } from './stage-changelog.mjs';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(webRoot, '../..');
const backupKey = createHash('sha256').update(webRoot).digest('hex').slice(0, 12);
const backupPath = path.join(os.tmpdir(), `ohpichamber-package-json-backup-${backupKey}.json`);

export function runPrepack() {
  const bunPath = resolveBunExecutable();

  // 1. Stage the bundled changelog the release-notes route reads; the app has
  // no network source for its notes.
  stageChangelog({ root: webRoot, repoRoot: workspaceRoot });

  // 2. Write the per-platform runtime index (the runtime itself is downloaded on
  // first start) unless running lightweight unit-test pack checks under Vitest
  if (process.env.VITEST !== 'true') {
    writeAgentRuntimeIndex({ bunPath });
  }

  // 3. Backup package.json once (idempotent if prepack is invoked nested)
  const manifestPath = path.join(webRoot, 'package.json');
  const currentContent = fs.readFileSync(manifestPath, 'utf8');
  const originalContent = fs.existsSync(backupPath)
    ? fs.readFileSync(backupPath, 'utf8')
    : currentContent;
  if (!fs.existsSync(backupPath)) {
    fs.writeFileSync(backupPath, originalContent, 'utf8');
  }

  // 4. Transform package.json for clean standalone distribution
  const manifest = JSON.parse(originalContent);
  if (manifest.dependencies) {
    delete manifest.dependencies['@ohpichamber/agent-contract'];
    delete manifest.dependencies['@ohpichamber/agent-service'];
  }

  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log('[web] prepared standalone manifest for packing (stripped workspace:* dependencies)');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runPrepack();
}
