import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { readPeArchitecture } from './windows-executable.mjs';

const directories = [];
after(() => {
  for (const directory of directories) fs.rmSync(directory, { recursive: true, force: true });
});

const mkdirectory = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-pe-test-'));
  directories.push(directory);
  return directory;
};

const writePe = (machine) => {
  const filePath = path.join(mkdirectory(), 'ohpichamber.exe');
  const header = Buffer.alloc(0x86);
  header.write('MZ', 0, 'latin1');
  header.writeUInt32LE(0x80, 0x3c);
  header.write('PE\0\0', 0x80, 'latin1');
  header.writeUInt16LE(machine, 0x84);
  fs.writeFileSync(filePath, header);
  return filePath;
};

test('reads the architecture a Windows executable is built for', () => {
  assert.equal(readPeArchitecture(writePe(0x8664)), 'x64');
  assert.equal(readPeArchitecture(writePe(0xaa64)), 'arm64');
});

test('rejects an unsupported PE machine', () => {
  assert.throws(() => readPeArchitecture(writePe(0x14c)), /Unsupported PE machine 0x14c/);
});

test('rejects a file that is not a Windows executable', () => {
  const filePath = path.join(mkdirectory(), 'ohpichamber');
  fs.writeFileSync(filePath, Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
  assert.throws(() => readPeArchitecture(filePath), /Expected a Windows executable/);
});
