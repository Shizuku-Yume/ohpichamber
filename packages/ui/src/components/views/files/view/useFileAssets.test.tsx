import { expect, jest, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider } from '@/lib/i18n';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { FilesAPI } from '@/lib/api/types';
import { toast } from '@/components/ui';
import { Toaster } from '@/components/ui/sonner';

import { ThemeSystemProvider } from '@/contexts/ThemeSystemContext';
import { useFileAssets } from './useFileAssets';

test('Files keeps the selected scope, reports progress and cancels from the shared toast', async () => {
  const dom = new Window({ url: 'http://localhost/' });
  const globals = {
    window: dom, document: dom.document, CustomEvent: dom.CustomEvent, localStorage: dom.localStorage, sessionStorage: dom.sessionStorage, Event: dom.Event, navigator: dom.navigator,
    Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node, MutationObserver: dom.MutationObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    fetch: async () => Response.json({}),
  };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const path = '/external/sample.zip';
  const reads: unknown[] = [];
  const aborted: string[] = [];
  const failure = spyOn(toast, 'error');
  const files: FilesAPI = {
    listDirectory: async (directory) => ({ directory, entries: [] }),
    search: async () => [],
    createDirectory: async () => ({ success: false, path: '' }),
    downloadFile: async (requested, options, transfer) => {
      reads.push([requested, options]);
      transfer?.onProgress?.({ receivedBytes: 2, totalBytes: 4 });
      await new Promise<void>((resolve) => transfer?.signal?.addEventListener('abort', () => {
        aborted.push(requested);
        resolve();
      }, { once: true }));
      transfer?.onComplete?.({ status: 'canceled' });
    },
  };
  function FileView() {
    return useFileAssets({
      files, isMobile: false, t: (key) => key, scope: { runtimeKey: getRuntimeKey(), root: '/repo' },
      draft: { draftContent: '' }, viewModes: { htmlViewMode: 'edit' },
      fileSaving: { readFileStat: async () => null },
      fileDocument: { desktopImageSrc: '', fileContent: '', fileContentRevision: 1, lastLoadedFileStatRef: React.useRef(null), setFileError() {} },
      fileKinds: { isHtml: false, isSelectedFont: false, isSelectedImage: false, isSelectedMedia: false, isSelectedPdf: false, isSelectedSvg: false, isTable: false },
      tabs: {
        selectedFile: { path, type: 'file', name: 'sample.zip' }, selectedFilePathRef: React.useRef(path),
        selectedFileReadOptions: { directory: '/repo', allowOutsideWorkspace: true },
        resolveFileReadOptions: () => ({ allowOutsideWorkspace: false }),
      },
    }).downloadButton;
  }
  jest.useFakeTimers();
  try {
    await act(async () => root.render(<I18nProvider><ThemeSystemProvider><FileView /><Toaster /></ThemeSystemProvider></I18nProvider>));
    await act(async () => host.querySelector('button')?.click());
    await act(async () => { jest.advanceTimersByTime(1); });
    expect(reads).toEqual([[path, { directory: '/repo', allowOutsideWorkspace: true }]]);
    expect(host.textContent).toContain('2 B / 4 B');
    await act(async () => host.querySelector<HTMLElement>('[data-cancel]')?.click());
    expect(aborted).toEqual([path]);
    expect(failure).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    toast.dismiss();
    failure.mockRestore();
    jest.useRealTimers();
    await dom.happyDOM.close();
    for (const name of Object.keys(globals)) {
      if (previous[name]) Object.defineProperty(globalThis, name, previous[name]);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
