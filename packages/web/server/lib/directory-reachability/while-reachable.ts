import { directoryReachability, directoryUnreachableError, type Reachability } from './index.js';

const RECHECK_MS = 3000;

export interface WhileReachableOptions {
  checkDirectory?: (directory: string) => Promise<Reachability>;
  recheckMs?: number;
}

export const whileReachable = <Result>(
  directory: string,
  task: () => Promise<Result>,
  { checkDirectory = directoryReachability.check, recheckMs = RECHECK_MS }: WhileReachableOptions = {},
): Promise<Result> => new Promise<Result>((resolve, reject) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const finish = (settle: () => void) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    settle();
  };
  const watch = () => {
    timer = setTimeout(() => {
      void (async () => {
        if (await checkDirectory(directory) === 'unreachable') {
          finish(() => reject(directoryUnreachableError(directory)));
        } else if (!done) {
          watch();
        }
      })();
    }, recheckMs);
    timer.unref?.();
  };
  void (async () => {
    if (await checkDirectory(directory) === 'unreachable') throw directoryUnreachableError(directory);
    watch();
    return await task();
  })().then(
    (result) => finish(() => resolve(result)),
    (error) => finish(() => reject(error)),
  );
});
