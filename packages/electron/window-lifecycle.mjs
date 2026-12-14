export const FLUSH_WINDOW_STATE = `(() => {
  document.dispatchEvent(new Event('freeze'));
  window.dispatchEvent(new Event('ohpichamber:flush-persisted-state'));
})()`;

export const createWindowLifecycle = () => {
  const closing = new Map();
  const openingHosts = new Map();
  let toggling = false;

  const trackClose = (event, window) => {
    if (event.defaultPrevented || closing.has(window)) return;
    const pending = Promise.withResolvers();
    const contents = window.webContents;
    const finish = () => {
      window.removeListener('closed', finish);
      contents.removeListener('will-prevent-unload', finish);
      closing.delete(window);
      pending.resolve(undefined);
    };
    closing.set(window, pending.promise);
    window.once('closed', finish);
    contents.once('will-prevent-unload', finish);
    queueMicrotask(() => { if (event.defaultPrevented) finish(); });
  };

  const waitForClose = () => Promise.all(closing.values());

  const reuseHost = async (hostId, open) => {
    const previous = openingHosts.get(hostId);
    const current = (async () => {
      if (previous) await previous.catch(() => {});
      await waitForClose();
      await open();
    })();
    openingHosts.set(hostId, current);
    try {
      await current;
    } finally {
      if (openingHosts.get(hostId) === current) openingHosts.delete(hostId);
    }
  };

  const toggleTray = async (toggle) => {
    if (toggling) return;
    toggling = true;
    try {
      await waitForClose();
      await toggle();
    } finally {
      toggling = false;
    }
  };

  return { trackClose, waitForClose, isClosing: (window) => closing.has(window), reuseHost, toggleTray };
};

export const createMainWindowHandoffs = ({ ready, emit }) => {
  const pending = new WeakMap();
  const flush = (window) => {
    const actions = pending.get(window);
    if (!actions || !ready(window)) return;
    pending.delete(window);
    for (const { event, payload } of actions) emit(window, event, payload);
  };
  return {
    flush,
    deliver(window, { sessionId, directory = '', mode, projectId = '', messageId }) {
      if (!window || window.isDestroyed()) return;
      if (!sessionId && mode !== 'draft') return;
      const actions = pending.get(window) || [];
      actions.push(sessionId
        ? { event: 'ohpichamber:open-session', payload: messageId ? { sessionId, directory, messageId } : { sessionId, directory } }
        : { event: 'ohpichamber:open-draft-session', payload: { directory, projectId } });
      pending.set(window, actions);
      flush(window);
    },
  };
};

export const isLastVisibleMacWindow = (platform, window, windows, isPopup) =>
  platform === 'darwin' && window.isVisible() && !window.__ocContextWindowOwnerId
  && !windows.some((other) => other !== window && !other.isDestroyed() && other.isVisible()
    && !other.__ocIdleUpdate && !other.__ocContextWindowOwnerId && !isPopup(other));
