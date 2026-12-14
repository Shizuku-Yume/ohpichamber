import { onEachFrame } from '@/lib/timing/onEachFrame';

export function observeTerminalViewport(
  mount: HTMLElement,
  canvas: HTMLCanvasElement,
  isVisible: () => boolean,
  fit: () => void,
) {
  const resize = new ResizeObserver(fit);
  resize.observe(mount);
  let disposed = false;
  let cancelCheck: (() => void) | null = null;
  const release = () => {
    if (!disposed && !isVisible() && canvas.width !== 0) canvas.width = 0;
  };
  const observer = globalThis.IntersectionObserver && new IntersectionObserver(([entry]) => {
    if (entry && entry.intersectionRect.width * entry.intersectionRect.height === 0) release();
  });
  observer?.observe(mount);
  const recheck = () => {
    observer?.unobserve(mount);
    observer?.observe(mount);
    if (cancelCheck || canvas.width === 0) return;
    cancelCheck = onEachFrame(() => {
      cancelCheck = null;
      if (disposed || isVisible()) return false;
      const transitions: Promise<Animation>[] = [];
      for (let host: HTMLElement | null = mount; host; host = host.parentElement) {
        for (const animation of host.getAnimations?.() ?? []) {
          if (globalThis.CSSTransition && animation instanceof CSSTransition) transitions.push(animation.finished);
        }
      }
      void Promise.allSettled(transitions).then(() => {
        if (disposed || isVisible()) return;
        const paints = mount.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true })
          ?? (mount.getClientRects().length > 0);
        if (!paints) release();
      });
      return false;
    });
  };
  if (!isVisible()) recheck();
  return {
    recheck,
    disconnect() {
      disposed = true;
      cancelCheck?.();
      observer?.disconnect();
      resize.disconnect();
    },
  };
}
