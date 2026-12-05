import os from 'os';
import path from 'path';
import { isString } from '../shared/guards.js';
import { realpathOf } from './reachable-disk.js';
import { normalizeGitOutputPath } from './output-path.js';

export const normalizeDirectoryPath = <Value>(value: Value) => {
  if (!isString(value)) {
    return value;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return trimmed;
  }

  if (trimmed === '~') {
    return os.homedir();
  }

  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }

  return trimmed;
};

export const toRepositoryDirectoryKey = (directory: string) => {
  const normalized = normalizeDirectoryPath(directory);
  if (!normalized) {
    return '';
  }
  return path.resolve(normalized);
};

export const canonicalPath = async (input: string) => {
  const absolutePath = path.resolve(input);
  const realPath = await realpathOf(absolutePath).catch(() => absolutePath);
  const normalized = path.normalize(realPath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
};

export const toCanonicalRepositoryDirectoryKey = async (directory: string) => {
  const key = toRepositoryDirectoryKey(directory);
  if (!key) {
    return '';
  }
  return canonicalPath(key);
};

const gitRepositoryMutationQueues = new Map<string, Promise<unknown>>();

export const enqueueGitRepositoryMutation = <Result>(key: string, task: () => Promise<Result>) => {
  const previous = gitRepositoryMutationQueues.get(key) || Promise.resolve();
  const current = previous.catch(() => { }).then(task);
  const tail = current.catch(() => { });
  gitRepositoryMutationQueues.set(key, tail);
  const clearWhenSettled = () => {
    if (gitRepositoryMutationQueues.get(key) === tail) {
      gitRepositoryMutationQueues.delete(key);
    }
  };
  void current.then(clearWhenSettled, clearWhenSettled);
  return current;
};

export const createGitMutationQueueRunner = ({ createGit }: {
  createGit: (directory: string) => Promise<{
    raw: (args: string[]) => Promise<string>;
  }>;
}) => {
  return async <Result>(directory: string, task: () => Promise<Result>, { keyWhenNotRepository }: { keyWhenNotRepository?: string } = {}): Promise<Result> => {
    let key = toRepositoryDirectoryKey(directory);
    let isRepository = false;
    try {
      const directoryPath = normalizeDirectoryPath(directory);
      if (directoryPath) {
        const git = await createGit(directoryPath);
        const commonDir = normalizeGitOutputPath((await git.raw(['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim().split(/\r?\n/).pop() ?? '');
        if (commonDir) {
          key = await canonicalPath(path.isAbsolute(commonDir) ? commonDir : path.resolve(directoryPath, commonDir));
          isRepository = true;
        }
      }
    } catch {
      void 0;
    }
    if (!key || !isRepository) {
      return keyWhenNotRepository ? enqueueGitRepositoryMutation(keyWhenNotRepository, task) : task();
    }

    return enqueueGitRepositoryMutation(key, task);
  };
};
