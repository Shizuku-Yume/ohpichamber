import contextMenu from 'electron-context-menu';

import { createCopyLinkMenuHook } from './context-menu-clipboard.mjs';
import { createHistoryContextMenuItems } from './menu-history-action.mjs';
import { createContextMenuLabels } from './menu-locales.mjs';

const resolveMenuWebContents = (menuTarget) => ('webContents' in menuTarget ? menuTarget.webContents : menuTarget);

/**
 * @param {object} options
 * @param {typeof import('electron').clipboard} options.clipboard
 * @param {typeof import('electron').ClipboardItem} options.ClipboardItem
 * @param {(message: string) => void} options.logCopyError
 * @param {(action: 'undo' | 'redo', contents: import('electron').WebContents) => void} options.onHistoryAction
 * @param {boolean} options.showInspectElement
 */
export const registerDesktopContextMenu = ({ clipboard, ClipboardItem, logCopyError, onHistoryAction, showInspectElement }) => {
  const { labels, apply } = createContextMenuLabels();
  const prependCopyLinkMenuItems = createCopyLinkMenuHook({
    clipboard,
    ClipboardItem,
    onError: logCopyError,
  });
  let historyMenuLocale = 'en';
  contextMenu({
    labels,
    prepend: (/**
      * @param {import('electron-context-menu').Actions} defaultActions
      * @param {import('electron').ContextMenuParams} properties
      * @param {import('electron').BrowserWindow | import('electron').BrowserView | import('electron').WebContentsView | import('electron').WebviewTag | import('electron').WebContents} browserWindow
      * @returns {import('electron').MenuItemConstructorOptions[]}
      */
      (defaultActions, properties, browserWindow) => {
        const target = resolveMenuWebContents(browserWindow);
        return [
          .../** @type {import('electron').MenuItemConstructorOptions[]} */ (prependCopyLinkMenuItems(defaultActions, properties)),
          .../** @type {import('electron').MenuItemConstructorOptions[]} */ (createHistoryContextMenuItems(properties, historyMenuLocale, process.platform, (action) => onHistoryAction(action, target))),
        ];
      }),
    showInspectElement,
    showSaveImageAs: true,
    showCopyImage: true,
    showCopyLink: true,
  });
  return {
    /**
     * @param {string} locale
     * @returns {string}
     */
    setLocale: (locale) => {
      historyMenuLocale = locale;
      apply(locale);
      return locale;
    },
  };
};
