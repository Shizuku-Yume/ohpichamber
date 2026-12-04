export const everyInterval = (ms: number, tick: () => void): (() => void) => {
  const timer = window.setInterval(tick, ms);
  return () => window.clearInterval(timer);
};
