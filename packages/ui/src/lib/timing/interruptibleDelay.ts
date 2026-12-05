type InterruptibleDelay = {
  promise: Promise<void>;
  interrupt: () => void;
};

export const interruptibleDelay = (ms: number): InterruptibleDelay => {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolvePromise) => {
    const timer = setTimeout(() => {
      release = () => undefined;
      resolvePromise();
    }, ms);
    release = () => {
      clearTimeout(timer);
      resolvePromise();
    };
  });
  return { promise, interrupt: () => release() };
};
