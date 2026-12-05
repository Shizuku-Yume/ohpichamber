import { gitMutationTimeoutMs } from './git-exec.js';
import { createRepositoryGitContext, withGitRepositoryMutationQueue } from './repository-context.js';
import { isString } from '../shared/guards.js';

export async function listStashes(directory: string) {
  const { git } = await createRepositoryGitContext(directory);
  const output = await git.raw(['stash', 'list', '--format=%gd%x1f%gs%x1f%cr%x1f%H']);
  return String(output || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [ref = '', message = '', relativeTime = '', hash = ''] = line.split('\x1f');
      return { ref, message, relativeTime, hash };
    })
    .filter((entry) => entry.ref);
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
        const names = await git.raw(['stash', 'show', '--include-untracked', '--name-only', ref]);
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

const stashApplyQueued = async (directory: string, options: { ref?: unknown } = {}) => {
  const { git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
  const ref = isString(options.ref) && options.ref.trim() ? options.ref.trim() : 'stash@{0}';
  await git.raw(['stash', 'apply', '--index', ref]).catch(async () => {
    await git.raw(['stash', 'apply', ref]);
  });
  return { success: true, ref };
};

export async function stashApply(directory: string, options: { ref?: unknown } = {}) {
  return withGitRepositoryMutationQueue(directory, () => stashApplyQueued(directory, options));
}

const stashDropQueued = async (directory: string, options: { ref?: unknown } = {}) => {
  const { git } = await createRepositoryGitContext(directory, { stallTimeoutMs: gitMutationTimeoutMs() });
  const ref = isString(options.ref) && options.ref.trim() ? options.ref.trim() : 'stash@{0}';
  await git.raw(['stash', 'drop', ref]);
  return { success: true, ref };
};

export async function stashDrop(directory: string, options: { ref?: unknown } = {}) {
  return withGitRepositoryMutationQueue(directory, () => stashDropQueued(directory, options));
}

export async function stashPop(directory: string, options: { ref?: unknown } = {}) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const ref = isString(options.ref) && options.ref.trim() ? options.ref.trim() : 'stash@{0}';
    await stashApplyQueued(directory, { ref });
    await stashDropQueued(directory, { ref });
    return { success: true, ref };
  });
}
