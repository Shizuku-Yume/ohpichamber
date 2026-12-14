import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { renderToStaticMarkup } from 'react-dom/server';

import type { runtimeFetch } from '@/lib/runtime-fetch';
import { readInlineHtmlPreview } from '../useHtmlPreviewUrl';
import { renderFileHtmlPreview } from './renderFileHtmlPreview';

test('a granted relay page is a passive document with no further reads or annotation frame', async () => {
  const browser = new Window();
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ document: browser.document, Node: browser.Node })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const calls: string[] = [];
  const controller = new AbortController();
  try {
    const fetcher: typeof runtimeFetch = async (input, init) => {
      expect(init?.signal).toBe(controller.signal);
      calls.push(String(input));
      return new Response('<h1 id="heading">Report</h1><p>Tea &amp; <strong>coffee</strong></p><a href="notes.html">Notes</a>', {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    };
    const path = '/repo/monthly report.html';
    const srcDoc = await readInlineHtmlPreview('grant-1', path, controller.signal, fetcher);
    expect(calls).toEqual(['/api/fs/preview/grant-1/repo/monthly%20report.html']);
    expect(srcDoc).toContain("default-src 'none'");
    expect(srcDoc).toContain('<h1>Report</h1>');
    expect(srcDoc).toContain('<p>Tea &amp; <strong>coffee</strong></p>');
    expect(srcDoc).toContain('Notes');
    expect(srcDoc).not.toContain('notes.html');
    expect(srcDoc).not.toContain('grant-1');
    const markup = renderToStaticMarkup(renderFileHtmlPreview({
      fileAssets: {
        htmlPreview: { status: 'inline', srcDoc },
        htmlPreviewFrameRef: { current: null },
        annotateWhenLoadedRef: { current: null },
        htmlPreviewAnnotation: { isAnnotating: false, toggle: () => {} },
      },
      tabs: { selectedFile: { type: 'file', path, name: 'monthly report.html' } },
      t: (key) => key,
    }));
    expect(markup).toContain('sandbox=""');
    expect(markup).toContain('no-referrer');
    expect(markup).not.toContain('allow-');
    expect(markup).not.toContain(' src=');
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await browser.happyDOM.close();
  }
});

test('a refused or cancelled relay preview never falls back to a direct URL', async () => {
  let calls = 0;
  const fetcher: typeof runtimeFetch = async () => {
    calls += 1;
    return new Response(null, { status: 403 });
  };
  const controller = new AbortController();
  const read = () => readInlineHtmlPreview('grant-2', '/repo/report.html', controller.signal, fetcher);
  await expect(read()).rejects.toThrow();
  controller.abort();
  await expect(read()).rejects.toThrow();
  expect(calls).toBe(1);
});
