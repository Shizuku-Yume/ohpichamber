import { afterDelay } from '@/lib/timing/afterDelay';

export const HYDRATE_RETRY_DELAYS_MS = [500, 1000, 2000] as const;

type HydrateEpisode = { retriesLeft: number; live: boolean };

type HydrateRetrier = {
  runEpisode: (isCurrent: () => boolean) => void;
  endEpisodes: () => void;
};

export const createHydrateRetrier = (
  read: () => Promise<void>,
  setStatus: (status: 'loading' | 'ready' | 'error') => void,
): HydrateRetrier => {
  let cancelPending: (() => void) | null = null;
  let currentEpisode: HydrateEpisode | null = null;
  let inFlight: Promise<void> | null = null;

  const cancelRetry = (): void => {
    cancelPending?.();
    cancelPending = null;
  };

  const settleFailure = (episode: HydrateEpisode): void => {
    if (!episode.live || currentEpisode !== episode) return;
    setStatus('error');
    if (episode.retriesLeft <= 0) return;
    const delay = HYDRATE_RETRY_DELAYS_MS[HYDRATE_RETRY_DELAYS_MS.length - episode.retriesLeft];
    episode.retriesLeft -= 1;
    cancelPending = afterDelay(delay, () => {
      cancelPending = null;
      if (!episode.live || currentEpisode !== episode) return;
      startAttempt(episode);
    });
  };

  const startAttempt = (episode: HydrateEpisode): void => {
    setStatus('loading');
    if (inFlight === null) {
      const owned = read();
      inFlight = owned;
      const release = () => { if (inFlight === owned) inFlight = null };
      void owned.then(release, release);
    }
    const source = inFlight;
    void source.then(
      () => {
        if (!episode.live || currentEpisode !== episode) return;
        setStatus('ready');
      },
      () => settleFailure(episode),
    );
  };

  const runEpisode = (isCurrent: () => boolean): void => {
    cancelRetry();
    if (currentEpisode) currentEpisode.live = false;
    const episode: HydrateEpisode = { retriesLeft: HYDRATE_RETRY_DELAYS_MS.length, live: true };
    currentEpisode = episode;
    if (!isCurrent()) return;
    startAttempt(episode);
  };

  const endEpisodes = (): void => {
    cancelRetry();
    if (currentEpisode) currentEpisode.live = false;
  };

  return { runEpisode, endEpisodes };
};
