import type { SimpleGit } from 'simple-git';
import { gitMutationTimeoutMs } from './git-exec.js';
import { createRepositoryGitContext, withGitRepositoryMutationQueue } from './repository-context.js';
import { isString } from '../shared/guards.js';

const STASH_POSITION = /^stash@\{\d+\}$/;
const STASH_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const LISTED_STASH = /^stash@\{\d+\} \(([0-9a-f]+)\)$/;

const stashTarget = (ref: string) => {
  const target = LISTED_STASH.exec(ref)?.[1] ?? ref;
  if (STASH_HASH.test(target) || STASH_POSITION.test(ref)) return target;
  throw Object.assign(new Error('Invalid stash reference'), { statusCode: 400 });
};

async function readStashes(git: SimpleGit) {
  const output = await git.raw(['stash', 'list', '--format=%gd%x1f%H%x1f%cr%x1f%gs']);
  return output.split('\n').filter(Boolean).map((line) => {
    const [position = '', hash = '', relativeTime = '', ...message] = line.split('\x1f');
    if (!STASH_POSITION.test(position) || !STASH_HASH.test(hash)) {
      throw new Error('Could not identify the listed stash');
    }
    return { position, hash, relativeTime, message: message.join('\x1f').trim() };
  });
}

export async function listStashes(directory: string) {
  const { git } = await createRepositoryGitContext(directory);
  return (await readStashes(git)).map(({ position, ...entry }) => ({
    ref: `${position} (${entry.hash})`,
    ...entry,
  }));
}

export async function countStashFiles<Refs>(directory: string, refs?: Refs) {
  const { git } = await createRepositoryGitContext(directory);
  const uniqueRefs = Array.from(new Set((Array.isArray(refs) ? refs : []).map((ref) => String(ref || '').trim()).filter(Boolean)));
  const counts: Record<string, number> = {};
  const concurrency = 4;
  let cursor = 0;

  const worker = async () => {
    while (cursor < uniqueRefs.length) {
      const ref = uniqueRefs[cursor++];
      if (!ref) continue;
      try {
        const names = await git.raw(['stash', 'show', '--include-untracked', '--name-only', stashTarget(ref)]);
        counts[ref] = String(names || '').split('\n').map((line) => line.trim()).filter(Boolean).length;
      } catch {
        counts[ref] = 0;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, uniqueRefs.length) }, () => worker()));
  return counts;
}

const stashPushQueued = async (directory: string, options: { message?: unknown; paths?: unknown } = {}) => {
  const { git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
  const message = isString(options.message) && options.message.trim()
    ? options.message.trim()
    : `OhPiChamber stash ${new Date().toISOString()}`;
  const paths = Array.isArray(options.paths) ? options.paths : [];
  const output = await git.raw(paths.length > 0
    ? ['--literal-pathspecs', 'stash', 'push', '--include-untracked', '-m', message, '--', ...paths]
    : ['stash', 'push', '--include-untracked', '-m', message]);
  return {
    success: true,
    created: !/no local changes/i.test(String(output || '')),
    message,
    output: String(output || '').trim(),
  };
};

export async function stashPush(directory: string, options: { message?: unknown; paths?: unknown } = {}) {
  return withGitRepositoryMutationQueue(directory, () => stashPushQueued(directory, options));
}

type StashOptions = { ref?: unknown };

async function resolveStash(git: SimpleGit, target: string) {
  const entries = await readStashes(git);
  const selected = entries.find((entry) => entry.hash === target || entry.position === target);
  if (!selected) throw new Error('This stash is no longer in the list');
  if (entries.some((entry) => entry !== selected && entry.hash === selected.hash)) {
    throw new Error('This stash is listed more than once; use git to pick the entry');
  }
  return selected;
}

function mutateStash(directory: string, operation: 'apply' | 'drop' | 'pop', options: StashOptions) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const ref = options.ref === undefined ? 'stash@{0}' : isString(options.ref) ? options.ref.trim() : '';
    const target = stashTarget(ref);
    const { git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
    const selected = await resolveStash(git, target);
    if (operation !== 'drop') {
      await git.raw(['stash', 'apply', '--index', selected.hash]).catch(async () => {
        await git.raw(['stash', 'apply', selected.hash]);
      });
    }
    if (operation !== 'apply') {
      const current = operation === 'pop' ? await resolveStash(git, selected.hash) : selected;
      await git.raw(['stash', 'drop', current.position]);
    }
    return { success: true, ref };
  });
}

export async function stashApply(directory: string, options: StashOptions = {}) {
  return mutateStash(directory, 'apply', options);
}

export async function stashDrop(directory: string, options: StashOptions = {}) {
  return mutateStash(directory, 'drop', options);
}

export async function stashPop(directory: string, options: StashOptions = {}) {
  return mutateStash(directory, 'pop', options);
}
