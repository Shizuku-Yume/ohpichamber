import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE_PATH = path.join(repoRoot, 'packages', 'web', 'server', 'lib', 'omp-command', 'templates', 'omp.sh');
const TEMPLATE_GENERATION = '3';
const DOCKER_BUN_PATH = '/usr/local/bin/bun';
const DOCKER_CLI_ENTRY = '/home/ohpichamber/packages/agent-service/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js';
const DOCKER_UPDATE_MESSAGE = 'This omp is provided by the OhPiChamber image. Pull or rebuild a newer image to update OMP.';

const shQuote = (value) => value.replaceAll("'", "'\\''");

export function renderDockerOmpLauncher(ompVersion) {
  const template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const rendered = template
    .replaceAll('__RUNTIME_ID__', 'openchamber-docker-image')
    .replaceAll('__RUNTIME_VERSION__', ompVersion)
    .replaceAll('__TEMPLATE_GENERATION__', TEMPLATE_GENERATION)
    .replaceAll('__BUN_PATH__', shQuote(DOCKER_BUN_PATH))
    .replaceAll('__CLI_ENTRY__', shQuote(DOCKER_CLI_ENTRY))
    .replaceAll('__UPDATE_MESSAGE__', shQuote(DOCKER_UPDATE_MESSAGE));
  const left = rendered.match(/__[A-Z_]+__/g);
  if (left) throw new Error(`Unsubstituted launcher placeholders: ${[...new Set(left)].join(', ')}`);
  return rendered;
}

if (process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`) {
  const output = process.argv[2];
  const ompVersion = process.env.OMP_VERSION?.trim();
  if (!output) throw new Error('Usage: OMP_VERSION=<version> node scripts/render-docker-omp-launcher.mjs <output>');
  if (!ompVersion) throw new Error('OMP_VERSION is required');
  fs.writeFileSync(output, renderDockerOmpLauncher(ompVersion), { mode: 0o755 });
  console.log(`[docker] rendered omp launcher for OMP ${ompVersion}: ${output}`);
}
