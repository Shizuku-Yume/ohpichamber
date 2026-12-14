// Run with the repository's Bun before install. No dependencies or lifecycle hooks.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const checkOnly = process.argv[2] === '--check';
if (process.argv.length !== (checkOnly ? 3 : 2)) throw new Error('Expected no arguments or --check');
const dir = import.meta.dirname;
const root = resolve(dir, '../../..');
const manifest = JSON.parse(readFileSync(join(dir, 'copy-manifest.json'), 'utf8'));
const { files, registryArtifacts, sourceRevision, artifactSetSha256 } = manifest;
const { packages, overrides } = Bun.JSONC.parse(readFileSync(join(root, 'bun.lock'), 'utf8'));
const sha256 = data => createHash('sha256').update(data).digest('hex');
const canonical = JSON.stringify({ files, registryArtifacts }, (_, value) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
    : value);
if (sha256(canonical) !== artifactSetSha256 || sourceRevision.slice(0, 8) !== basename(dir)) {
  throw new Error('OMP copy manifest digest or revision mismatch');
}

const version = registryArtifacts[0]?.version;
const expected = new Set(Object.keys(packages).filter(name => name.startsWith('@oh-my-pi/')));
if (files.length !== 12 || registryArtifacts.length !== 6 || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error('Incomplete OMP pin set');
}
function verifyPin(name, spec, source) {
  const id = name.split('/')[1];
  const pin = packages[name];
  if (!/^@oh-my-pi\/[a-z0-9-]+$/.test(name) || !expected.delete(name)
    || source !== `https://registry.npmjs.org/${name}/-/${id}-${version}.tgz`
    || overrides[name] !== spec || pin?.[0] !== `${name}@${spec.replace(/^file:/, '')}`) {
    throw new Error(`Unexpected OMP pin: ${name}`);
  }
  return pin.at(-1);
}

for (const leaf of registryArtifacts) {
  if (leaf.version !== version || verifyPin(leaf.name, version, leaf.url) !== leaf.integrity) {
    throw new Error(`Native registry pin mismatch: ${leaf.name}`);
  }
}
const archives = files.map(({ source, destination, size, sha256: digest }) => {
  const name = `@oh-my-pi/${source.split('/')[4]}`;
  const file = `oh-my-pi-${name.split('/')[1]}-${version}.tgz`;
  if (destination !== `vendor/omp/${basename(dir)}/tarballs/${file}`) throw new Error(`Bad path for ${name}`);
  const integrity = verifyPin(name, `file:${destination}`, source);
  return { file, source, size, digest, integrity };
});
if (expected.size) throw new Error(`Missing OMP pins: ${[...expected].join(', ')}`);

const tarballs = join(dir, 'tarballs');
if (!checkOnly) mkdirSync(tarballs, { recursive: true });
if (!lstatSync(tarballs).isDirectory()) throw new Error('Expected a real tarballs directory');
for (const { file, source, size, digest, integrity } of archives) {
  const path = join(tarballs, file);
  const local = lstatSync(path, { throwIfNoEntry: false });
  let bytes;
  if (local) {
    if (!local.isFile() || local.size !== size) throw new Error(`Unexpected file: ${file}`);
    bytes = readFileSync(path);
  } else {
    if (checkOnly) throw new Error(`Missing archive: ${file}`);
    const response = await fetch(source, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (bytes.length !== size || sha256(bytes) !== digest
    || `sha512-${createHash('sha512').update(bytes).digest('base64')}` !== integrity) {
    throw new Error(`Integrity mismatch: ${file}`);
  }
  if (!local) writeFileSync(path, bytes, { flag: 'wx' });
}
console.log(`OMP ${version}: verified ${archives.length} archives and ${registryArtifacts.length} native lock pins`);
