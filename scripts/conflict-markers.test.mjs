#!/usr/bin/env node
// `node --test scripts/conflict-markers.test.mjs`. The fixture is a real
// repository, because the scan reads the files git tracks.

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { findMarkers } from './conflict-markers.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'conflict-markers-'));
after(() => rmSync(root, { recursive: true, force: true }));

const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
const write = (file, lines) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), `${lines.join('\n')}\n`);
};

git('init', '-q');
write('packages/ui/src/conflicted.ts', ['<<<<<<< HEAD', 'fork', '=======', 'upstream', '>>>>>>> upstream']);
// Delimiter-shaped text that is not a conflict marker.
write('packages/ui/src/notes.md', ['<<<<<<<word', '======= not a delimiter', '>>>>>>>word', '========', 'Title', '=====']);
write('packages/sdk/src/manifest.ts', ['manifest']);
git('add', '-A');
// An untracked file is not part of the tree a merge would land.
write('untracked.ts', ['<<<<<<< HEAD']);

test('reports each marker line of tracked files, and only real delimiters', () => {
  assert.deepEqual(findMarkers({ root }), [
    'packages/ui/src/conflicted.ts:1: <<<<<<< HEAD',
    'packages/ui/src/conflicted.ts:3: =======',
    'packages/ui/src/conflicted.ts:5: >>>>>>> upstream',
  ]);
  assert.deepEqual(findMarkers({ root, paths: ['packages/ui/src/notes.md'] }), []);
  assert.deepEqual(findMarkers({ root, paths: ['packages/sdk'] }), []);
});

test('a resolved file no longer reports', () => {
  write('packages/ui/src/conflicted.ts', ['resolved']);
  assert.deepEqual(findMarkers({ root }), []);
});
