import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { buildGitEnv, gitMutationTimeoutMs, runGitCommandOrThrow } from './git-exec.js';

const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const savedChild = z.object({
  link: z.string().min(1),
  parent: z.number().int().min(-1),
  head: oid,
  branch: z.string(),
  snapshot: oid,
  stash: z.array(z.object({ commit: oid, message: z.string() })),
});
type SavedChild = z.infer<typeof savedChild>;
type State = { head: string; tree: string; staged: string };
type Child = { link: string; parent: number; directory: string; state: State };

const quiet = [
  '-c', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
  '-c', 'submodule.recurse=false', '-c', 'gc.auto=0', '-c', 'core.fsmonitor=false',
];

const git = async (directory: string, args: string[], extra?: NodeJS.ProcessEnv) => {
  const env = {
    ...await buildGitEnv(directory), ...extra,
    GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_LFS_SKIP_SMUDGE: '1',
  };
  const result = await runGitCommandOrThrow(directory, [...quiet, ...args], 'Local submodule archive failed', {
    env, timeoutMs: gitMutationTimeoutMs(),
  });
  return result.stdout;
};

const links = async (directory: string, tree: string) => {
  const result = new Map<string, string>();
  for (const line of (await git(directory, ['ls-tree', '-r', '-z', tree])).split('\0')) {
    if (!line.startsWith('160000 ')) continue;
    const tab = line.indexOf('\t');
    const name = line.slice(tab + 1);
    if (tab < 0 || name.includes('\ufffd') || name.includes('\\') || name.includes(':')
      || name.split('/').some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
      throw new Error('Unsafe worktree submodule path');
    }
    result.set(name, oid.parse(line.slice('160000 commit '.length, tab)));
  }
  return result;
};

const statEntry = async (file: string) => {
  try { return await fs.lstat(file); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
};

const childPath = async (root: string, link: string) => {
  let directory = root;
  for (const part of link.split('/')) {
    directory = path.join(directory, part);
    const entry = await statEntry(directory);
    if (entry && !entry.isDirectory()) throw new Error('Unsafe worktree submodule directory');
  }
  return directory;
};

const describeRefs = async (directory: string) => {
  const refs = (await git(directory, ['for-each-ref', '--format=%(refname) %(objectname)'])).trim().split('\n').filter(Boolean);
  const unsupported = refs.some((ref) => !/^refs\/(?:(?:heads|tags|remotes)\/|stash )/.test(ref));
  if (unsupported) throw new Error('The submodule has unsupported local refs; the checkout was kept');
  const branch = (await git(directory, ['rev-parse', '--symbolic-full-name', 'HEAD'])).trim();
  const stash = [];
  if (refs.some((ref) => ref.startsWith('refs/stash '))) {
    const entries = await git(directory, ['log', '-g', '--format=%H%x00%gs', 'refs/stash']);
    for (const entry of entries.split('\n').filter(Boolean)) {
      const [commit, message = ''] = entry.split('\0');
      stash.push({ commit: oid.parse(commit), message });
    }
    if (!stash.length) throw new Error('Cannot enumerate submodule stash');
  }
  return { refs, branch, stash };
};

export const inspectArchiveChildren = async (root: string, tree: string, read: (directory: string) => Promise<State>) => {
  const children: Child[] = [];
  const visit = async (directory: string, currentTree: string, parent: number) => {
    for (const [link, head] of await links(directory, currentTree)) {
      const child = await childPath(directory, link);
      if (!await statEntry(child)) continue;
      const marker = await statEntry(path.join(child, '.git'));
      if (!marker && !(await fs.readdir(child)).length) continue;
      if (!marker || marker.isSymbolicLink()
        || await fs.realpath((await git(child, ['rev-parse', '--show-toplevel'])).trim()) !== await fs.realpath(child)) {
        throw new Error('Cannot safely archive a populated submodule directory without its own repository');
      }
      const state = await read(child);
      if (head !== state.head) throw new Error('Submodule changed during archive');
      const index = children.push({ directory: child, link, parent, state }) - 1;
      await visit(child, state.tree, index);
    }
  };
  await visit(root, tree, -1);
  return children;
};

export const childFingerprint = async (children: Child[]) => {
  const hash = crypto.createHash('sha256');
  for (const { directory, ...child } of children) {
    hash.update(JSON.stringify([child, await describeRefs(directory)]));
  }
  return hash.digest('hex');
};

export const saveArchiveChildren = async (root: string, children: Child[], identity: NodeJS.ProcessEnv) => {
  if (!children.length) return null;
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'ohpichamber-bundles-'));
  const indexEnv = { GIT_INDEX_FILE: path.join(temp, 'index') };
  const records: SavedChild[] = [];
  try {
    for (const { link, parent, directory, state } of children) {
      const { branch, stash } = await describeRefs(directory);
      const stage = (await git(directory, ['commit-tree', state.staged, '-p', state.head, '-m', 'OhPiChamber submodule index'], identity)).trim();
      const snapshot = (await git(directory, [
        'commit-tree', state.tree, '-p', state.head, '-p', stage, ...stash.flatMap(({ commit }) => ['-p', commit]),
        '-m', 'OhPiChamber submodule snapshot',
      ], identity)).trim();
      const ref = `refs/ohpichamber/archive-save/${crypto.randomUUID()}`;
      const bundle = path.join(temp, `child-${records.length}`);
      await git(directory, ['update-ref', ref, snapshot, '']);
      try {
        await git(directory, ['bundle', 'create', bundle, '--branches', '--tags', '--remotes', ref]);
      } finally {
        await git(directory, ['update-ref', '-d', ref, snapshot]);
      }
      const blob = (await git(root, ['hash-object', '-w', '--no-filters', '--', bundle])).trim();
      await git(root, ['update-index', '--add', '--cacheinfo', `100644,${blob},${records.length}`], indexEnv);
      records.push({ link, parent, head: state.head, branch, stash, snapshot });
    }
    const tree = (await git(root, ['write-tree'], indexEnv)).trim();
    return (await git(root, ['commit-tree', tree, '-m', JSON.stringify(records)], identity)).trim();
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
};

const unpack = async (root: string, store: string, index: number, child: string, record: SavedChild, identity: NodeJS.ProcessEnv) => {
  const blob = (await git(root, ['rev-parse', '--verify', `${store}:${index}`])).trim();
  const gitDir = (await git(root, ['rev-parse', '--absolute-git-dir'])).trim();
  const format = record.head.length === 64 ? 'sha256' : 'sha1';
  await git(child, ['init', '--quiet', '--template=', `--object-format=${format}`]);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'ohpichamber-unbundle-'));
  try {
    const file = (await git(temp, [`--git-dir=${gitDir}`, 'unpack-file', oid.parse(blob)])).trim();
    if (!/^\.merge_file_[a-zA-Z0-9]+$/.test(file)) throw new Error('Unexpected local Git bundle path');
    const heads = await git(child, ['bundle', 'unbundle', path.join(temp, file)]);
    for (const line of heads.split('\n')) {
      const [commit, ref] = line.split(' ');
      if (!ref || !/^refs\/(heads|tags|remotes)\//.test(ref)) continue;
      await git(child, ['update-ref', ref, oid.parse(commit), '']);
    }
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
  if (record.branch === 'HEAD') await git(child, ['update-ref', '--no-deref', 'HEAD', record.head]);
  else {
    if (!record.branch.startsWith('refs/heads/')) throw new Error('Invalid archived submodule branch');
    await git(child, ['symbolic-ref', 'HEAD', record.branch]);
  }
  const parents = (await git(child, ['rev-parse', 'HEAD', `${record.snapshot}^1`])).trim().split('\n');
  if (parents[0] !== record.head || parents[1] !== record.head) throw new Error('Archived submodule HEAD mismatch');
  await git(child, ['read-tree', '--reset', '-u', record.snapshot]);
  await git(child, ['read-tree', `${record.snapshot}^2`]);
  for (const entry of [...record.stash].reverse()) {
    await git(child, ['stash', 'store', '-m', entry.message, entry.commit], identity);
  }
};

export const restoreArchiveChildren = async (directory: string, commit: string, store: string, identity: NodeJS.ProcessEnv) => {
  const records = z.array(savedChild).min(1).parse(JSON.parse(await git(directory, ['show', '-s', '--format=%B', store])));
  const restored: { directory: string; tree: string }[] = [];
  for (const [index, record] of records.entries()) {
    const parent = record.parent === -1 ? { directory, tree: commit } : restored[record.parent];
    if (!parent || (await links(parent.directory, parent.tree)).get(record.link) !== record.head) {
      throw new Error('Invalid archived submodule link');
    }
    const child = await childPath(parent.directory, record.link);
    if (await statEntry(child) && (await fs.readdir(child)).length) {
      throw new Error('The restore target already contains submodule files');
    }
    await fs.mkdir(child, { recursive: true });
    const pending = await fs.mkdtemp(path.join(path.dirname(child), '.ohpichamber-restore-'));
    try {
      await unpack(directory, store, index, pending, record, identity);
      await fs.rmdir(child);
      await fs.rename(pending, child);
    } finally {
      await fs.rm(pending, { recursive: true, force: true });
    }
    restored.push({ directory: child, tree: record.snapshot });
  }
};
