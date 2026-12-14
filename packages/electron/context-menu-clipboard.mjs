export const createCopyLinkMenuHook = ({ clipboard, ClipboardItem, onError }) => (defaultActions, properties) => {
  // external: https://github.com/sindresorhus/electron-context-menu/tree/v4.1.2 defaultActions.copyLink returns the existing item, so replace only its handler.
  defaultActions.copyLink().click = async () => {
    try {
      await clipboard.write([
        new ClipboardItem({
          'text/plain': properties.linkURL,
          'electron application/bookmark': {
            title: properties.linkText,
            url: properties.linkURL,
          },
        }),
      ]);
    } catch {
      onError();
    }
  };
  return [];
};

// external: https://github.com/openchamber/openchamber/pull/8400
// electron-dl 4 assumes the originating window always exists. Leave the
// Save As dialog to Chromium and observe only this page's requested item.
const observedDownloads = new WeakSet();

/**
 * @param {import('electron').WebContents} contents
 * @param {string} url
 * @param {(reason: string) => void} report
 */
export const saveImageAs = (contents, url, report) => {
  if (!contents || contents.isDestroyed()) return;
  const session = contents.session;
  const detach = () => {
    clearTimeout(deadline);
    session.off('will-download', onDownload);
    contents.off('destroyed', detach);
    contents.off('did-start-navigation', onNavigation);
  };
  const onNavigation = ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) detach();
  };

  /** @param {import('electron').DownloadItem} item */
  const onDownload = (_event, item, source) => {
    if (source !== contents || observedDownloads.has(item)) return;
    if ((item.getURLChain()[0] || item.getURL()) !== url) return;
    observedDownloads.add(item);
    detach();

    const done = (_event, state) => {
      item.off('updated', updated);
      if (state === 'interrupted') report('interrupted');
    };
    const updated = (_event, state) => {
      if (state !== 'interrupted') return;
      item.off('updated', updated);
      item.off('done', done);
      item.cancel();
      report('interrupted');
    };
    item.on('updated', updated);
    item.once('done', done);
  };

  const deadline = setTimeout(() => {
    detach();
    if (!contents.isDestroyed()) report('timed out');
  }, 60_000);
  deadline.unref();
  contents.once('destroyed', detach);
  contents.on('did-start-navigation', onNavigation);
  session.on('will-download', onDownload);
  try {
    contents.downloadURL(url);
  } catch {
    detach();
    if (!contents.isDestroyed()) report('could not start');
  }
};
