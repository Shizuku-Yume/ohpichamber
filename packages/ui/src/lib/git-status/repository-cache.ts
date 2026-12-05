import { getRuntimeKey } from '../runtime-switch';
import { subscribeGitStatusInvalidations } from '../gitStatusInvalidation';

const GIT_REPO_CHECK_CACHE_TTL_MS = 5000;

const gitRepoCache = new Map<string, { value: boolean; expiresAt: number }>();
const gitRepoInFlight = new Map<string, Promise<boolean>>();

const getDirectoryCacheKey = (runtimeKey: string, directory: string): string =>
  JSON.stringify([runtimeKey, directory.trim()]);

export const seedGitRepositoryCache = (runtimeKey: string, directory: string, isGitRepository: boolean): void => {
  gitRepoCache.set(getDirectoryCacheKey(runtimeKey, directory), {
    value: isGitRepository,
    expiresAt: Date.now() + GIT_REPO_CHECK_CACHE_TTL_MS,
  });
};

subscribeGitStatusInvalidations((directory) => {
  gitRepoCache.delete(getDirectoryCacheKey(getRuntimeKey(), directory));
});

export const readGitRepositoryCache = async (
  directory: string,
  read: () => Promise<boolean>,
): Promise<boolean> => {
  const key = getDirectoryCacheKey(getRuntimeKey(), directory);
  const now = Date.now();
  const cached = gitRepoCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const inFlight = gitRepoInFlight.get(key);
  if (inFlight) {
    return inFlight;
  }

  const task = read().then((isGitRepository) => {
    seedGitRepositoryCache(getRuntimeKey(), directory, isGitRepository);
    return isGitRepository;
  });
  gitRepoInFlight.set(key, task);
  try {
    return await task;
  } finally {
    if (gitRepoInFlight.get(key) === task) {
      gitRepoInFlight.delete(key);
    }
  }
};
