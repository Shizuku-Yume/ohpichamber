#!/usr/bin/env node
// Fails when a tracked file still holds a merge conflict marker.
//
// A marker line is `<<<<<<< `, an exactly-`=======` line, or `>>>>>>> `. The
// delimiters are matched strictly, so ordinary text such as `<<<<<<<word` or
// an `=======` underline is not a marker.
//
// Usage:
//   node scripts/conflict-markers.mjs              scan every tracked file
//   node scripts/conflict-markers.mjs <paths…>     scan the tracked files under those paths
//
// A flag is a usage error (exit 2), never a path filter: a typo must not turn a
// failing check into a pass.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKER_LINE = /^(?:<<<<<<< |=======$|>>>>>>> )/u;

/** `path:line: text` for every conflict marker in the tracked files under `paths`. */
export const findMarkers = ({ root = REPO_ROOT, paths = [] } = {}) => {
  const targets = paths.length > 0 ? paths : ['.'];
  const tracked = execFileSync('git', ['ls-files', '-z', '--', ...targets], {
    cwd: root, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  }).split('\0').filter(Boolean);
  const found = [];
  for (const file of tracked) {
    let text;
    try {
      text = readFileSync(path.join(root, file), 'utf8');
    } catch { continue; }
    // Skip the line scan only when the file cannot hold one of the delimiters.
    if (!text.includes('<<<<<<<') && !text.includes('=======') && !text.includes('>>>>>>>')) continue;
    text.split('\n').forEach((line, index) => {
      if (MARKER_LINE.test(line)) found.push(`${file}:${index + 1}: ${line}`);
    });
  }
  return found;
};

const main = () => {
  const paths = process.argv.slice(2);
  const flag = paths.find((arg) => arg.startsWith('-'));
  if (flag) {
    console.error(`unknown argument: ${flag}`);
    console.error('usage: node scripts/conflict-markers.mjs [paths…]');
    process.exit(2);
  }
  const markers = findMarkers({ paths });
  if (markers.length > 0) {
    console.error(`conflict markers (${markers.length}):`);
    for (const marker of markers) console.error(`  ${marker}`);
    process.exit(1);
  }
  console.log('no conflict markers');
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
