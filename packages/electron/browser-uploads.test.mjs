import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createBrowserUploadStaging } from './browser-uploads.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

const createTempRoot = async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'browser-uploads-test-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
};

const ageFolderBeyondCutoff = (folder, cutoffReferenceMs) => {
  const ancient = new Date(cutoffReferenceMs - 2 * DAY_MS);
  for (const entry of fs.readdirSync(folder)) {
    const full = path.join(folder, entry);
    for (const inner of fs.readdirSync(full)) {
      fs.utimesSync(path.join(full, inner), ancient, ancient);
    }
    fs.utimesSync(full, ancient, ancient);
  }
  fs.utimesSync(folder, ancient, ancient);
};

const oneFile = (name = 'notes.txt', text = 'hello') => [
  { name, base64: Buffer.from(text, 'utf8').toString('base64') },
];

const stagedRoots = async (tempDir) => {
  const root = path.join(tempDir, 'ohpichamber-browser-uploads');
  return (await fsp.readdir(root).catch(() => [])).map((entry) => path.join(root, entry));
};

test('staged files land in per-index folders inside the upload root', async (t) => {
  const tempDir = await createTempRoot(t);
  const staging = createBrowserUploadStaging(tempDir);

  const paths = await staging.stage(oneFile());

  assert.equal(paths.length, 1);
  assert.equal(await fsp.readFile(paths[0], 'utf8'), 'hello');
  assert.equal(staging.isStagedUpload(paths[0]), true);
  assert.equal(staging.isStagedUpload(path.join(tempDir, 'outside.txt')), false);
});

test('prune runs again once the keep window passes, removing folders written earlier in a long session', async (t) => {
  const tempDir = await createTempRoot(t);
  let nowMs = 1_000_000;
  const staging = createBrowserUploadStaging(tempDir, { now: () => nowMs });

  const first = await staging.stage(oneFile());
  assert.equal((await stagedRoots(tempDir)).length, 1);

  // An upload one minute later must not prune the folder still in use.
  nowMs += 60 * 1000;
  await staging.stage(oneFile('second.txt'));
  assert.equal((await stagedRoots(tempDir)).length, 2);

  // Age the first folder beyond the keep window, then move the clock past it:
  // the next stage re-prunes and removes it even though the process never restarted.
  // Folder mtimes are filesystem state, so they are aged against the same clock
  // the staging instance reads.
  const firstFolder = path.dirname(path.dirname(first[0]));
  ageFolderBeyondCutoff(firstFolder, nowMs);
  nowMs += DAY_MS + 1000;

  await staging.stage(oneFile('third.txt'));

  const remaining = await stagedRoots(tempDir);
  assert.equal(remaining.includes(firstFolder), false, 'the folder past the cutoff is pruned on a later upload');
  assert.equal(remaining.length, 2);
});

test('prune does not rerun inside the keep window', async (t) => {
  const tempDir = await createTempRoot(t);
  let nowMs = 5_000_000;
  const staging = createBrowserUploadStaging(tempDir, { now: () => nowMs });

  await staging.stage(oneFile());

  // A folder older than the cutoff appearing between stages stays until the
  // re-prune window opens, because pruning once per upload burst is the
  // documented behavior and keeps stat storms off the staging path.
  const root = path.join(tempDir, 'ohpichamber-browser-uploads');
  const straggler = path.join(root, 'straggler');
  await fsp.mkdir(straggler, { recursive: true });
  ageFolderBeyondCutoff(straggler, nowMs);

  nowMs += 60 * 1000;
  await staging.stage(oneFile('second.txt'));
  assert.equal((await stagedRoots(tempDir)).includes(straggler), true);

  nowMs += DAY_MS;
  await staging.stage(oneFile('third.txt'));
  assert.equal((await stagedRoots(tempDir)).includes(straggler), false);
});

test('a failing later file in the batch removes the whole staging folder', async (t) => {
  const tempDir = await createTempRoot(t);
  const staging = createBrowserUploadStaging(tempDir);

  await assert.rejects(
    staging.stage([
      { name: 'good.txt', base64: Buffer.from('good', 'utf8').toString('base64') },
      { name: '..', base64: Buffer.from('bad', 'utf8').toString('base64') },
    ]),
    /Every file needs a name/,
  );

  assert.deepEqual(await stagedRoots(tempDir), [], 'no partial staging survives the failure');
});

test('an oversize batch removes the files already written', async (t) => {
  const tempDir = await createTempRoot(t);
  const staging = createBrowserUploadStaging(tempDir);

  const big = Buffer.alloc(25 * 1024 * 1024, 1).toString('base64');
  await assert.rejects(
    staging.stage([
      { name: 'first.txt', base64: Buffer.from('x', 'utf8').toString('base64') },
      { name: 'big.bin', base64: big },
    ]),
    /larger than an upload may be/,
  );

  assert.deepEqual(await stagedRoots(tempDir), [], 'the bytes of the first file are not abandoned');
});
