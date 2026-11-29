import { describe, expect, it, vi, afterEach } from 'vitest';
import fsPromises, { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createProjectValidation } from './project-validation.js';
import { directoryReachability } from '../directory-reachability/index.js';

afterEach(() => vi.restoreAllMocks());

const withTempDir = async (run) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'oc-project-validation-'));
  try {
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

describe('validateProjectEntries', () => {
  it('keeps a project whose folder does not answer instead of dropping it', () => withTempDir(async (root) => {
    vi.spyOn(directoryReachability, 'isUnreachable').mockImplementation(async (directory) => directory.startsWith('/offline'));
    const validate = createProjectValidation(fsPromises);
    const offline = { id: 'nas', path: '/offline/share/project' };
    const result = await validate([offline, { id: 'local', path: root }]);
    expect(result).toContain(offline);
    expect(result).toHaveLength(2);
  }));

  it('drops a project whose directory no longer exists on a disk that answers', () => withTempDir(async (root) => {
    vi.spyOn(directoryReachability, 'isUnreachable').mockImplementation(async () => false);
    const validate = createProjectValidation(fsPromises);
    const missing = { id: 'gone', path: path.join(root, 'missing') };
    const present = { id: 'here', path: root };
    const result = await validate([missing, present]);
    expect(result).toEqual([present]);
  }));

  it('drops a project whose path is a file, not a directory', () => withTempDir(async (root) => {
    vi.spyOn(directoryReachability, 'isUnreachable').mockImplementation(async () => false);
    const file = path.join(root, 'file.txt');
    await writeFile(file, 'x');
    const validate = createProjectValidation(fsPromises);
    const result = await validate([{ id: 'file', path: file }, { id: 'dir', path: root }]);
    expect(result).toEqual([{ id: 'dir', path: root }]);
  }));

  it('keeps a project whose stat hangs past the wait instead of freezing the write', () => withTempDir(async (root) => {
    vi.spyOn(directoryReachability, 'isUnreachable').mockImplementation(async () => false);
    const hanging = { id: 'hung', path: path.join(root, 'hung') };
    await mkdir(hanging.path);
    const stat = (target) => (target === hanging.path ? new Promise(() => {}) : fsPromises.stat(target));
    const validate = createProjectValidation({ stat });
    const started = Date.now();
    const result = await validate([hanging, { id: 'here', path: root }]);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result).toHaveLength(2);
    expect(result).toContain(hanging);
  }), 10_000);

  it('drops entries with missing or empty paths', async () => {
    vi.spyOn(directoryReachability, 'isUnreachable').mockImplementation(async () => false);
    const validate = createProjectValidation(fsPromises);
    const warnings = [];
    const original = console.warn;
    console.warn = (...args) => warnings.push(args);
    try {
      const result = await validate([{ id: 'x' }, { id: 'y', path: '' }, null]);
      expect(result).toEqual([]);
      expect(warnings.length).toBeGreaterThan(0);
    } finally {
      console.warn = original;
    }
  });
});
