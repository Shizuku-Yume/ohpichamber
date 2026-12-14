import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, Event: browser.Event, KeyboardEvent: browser.KeyboardEvent, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement,
  ResizeObserver: browser.ResizeObserver, IntersectionObserver: browser.IntersectionObserver, IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser), cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
});
// React DOM and the i18n store read the DOM when imported, so it goes in first.
Object.defineProperties(browser.HTMLElement.prototype, {
  clientWidth: { configurable: true, get: () => 416 },
  clientHeight: { configurable: true, get: () => 400 },
});
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { PdfArtifact } = await import('./PdfArtifact');
type OpenedPdf = import('./pdfjs').OpenedPdf;
type PdfDocument = import('./pdfjs').PdfDocument;

const SRC = 'http://h/api/fs/raw?path=%2Frepo%2Fbook.pdf&oc_url_token=t';

let reactRoot: Root | null = null;
let container: HTMLElement | null = null;

const setPdfViewer = (enabled: boolean | undefined) => {
  Object.defineProperty(browser.navigator, 'pdfViewerEnabled', { configurable: true, get: () => enabled });
};

const fakeDocument = (pages: number): PdfDocument => ({
  numPages: pages,
  getPage: async () => ({
    getViewport: () => ({ width: 612, height: 792 }),
    render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
  }),
});

const render = async (openPdf: (url: string) => Promise<OpenedPdf>) => {
  container = document.createElement('div');
  document.body.appendChild(container);
  reactRoot = createRoot(container);
  await act(async () => reactRoot?.render(
    <I18nProvider>
      <PdfArtifact src={SRC} name="book.pdf" sizeBytes={2048} download={<button type="button">Download</button>} openPdf={openPdf} />
    </I18nProvider>,
  ));
};

afterEach(async () => {
  await act(async () => reactRoot?.unmount());
  container?.remove();
  reactRoot = null;
  container = null;
});

describe('PdfArtifact', () => {
  test('a runtime without a PDF viewer gets the pages from pdf.js, not an empty frame', async () => {
    setPdfViewer(false);
    const opened: string[] = [];
    let destroyed = 0;
    await render(async (url) => {
      opened.push(url);
      return { promise: Promise.resolve(fakeDocument(3)), destroy: async () => { destroyed += 1; } };
    });
    expect(container?.querySelector('iframe')).toBeNull();
    expect(opened).toEqual([SRC]);
    expect(container?.textContent).toContain('3 pages');
    expect(container?.textContent).toContain('2.0 KB');

    await act(async () => reactRoot?.unmount());
    reactRoot = null;
    expect(destroyed).toBe(1);
  });

  test('zoom steps, actual width, wheel and fit preserve the page point without reopening the PDF', async () => {
    setPdfViewer(false);
    let opened = 0;
    await render(async () => {
      opened++;
      return { promise: Promise.resolve(fakeDocument(5)), destroy: async () => {} };
    });
    const scroller = container?.querySelector<HTMLElement>('.overlay-scrollbar-target');
    const page = container?.querySelector<HTMLElement>('[data-pdf-page="2"]');
    const zoomIn = container?.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]');
    const zoomOut = container?.querySelector<HTMLButtonElement>('button[aria-label="Zoom out"]');
    const actual = container?.querySelector<HTMLButtonElement>('button[aria-label="100%"]');
    const fit = container?.querySelector<HTMLButtonElement>('button[aria-pressed]');
    if (!scroller || !page || !zoomIn || !zoomOut || !fit || !actual) throw new Error('Missing viewer controls');
    expect(page.style.width).toBe('400px');
    expect(zoomOut.disabled).toBe(true);
    expect(actual.textContent).toBe('49%');
    // Page 2 starts after padding, a 518px page and the 8px gutter.
    scroller.scrollTop = 8 + 518 + 8 + 259 - 200;
    await act(async () => zoomIn.click());
    expect(page.style.width).toBe('500px');
    expect(scroller.scrollTop).toBeCloseTo(8 + 647 + 8 + 647 / 2 - 200, 0);
    expect(scroller.scrollLeft).toBe(50);
    await act(async () => actual.click());
    expect(page.style.width).toBe('816px');
    expect(actual.textContent).toBe('100%');
    const wheel = Object.assign(new Event('wheel', { cancelable: true }), { ctrlKey: true, clientX: 208, clientY: 200, deltaY: -25, deltaMode: 0 });
    await act(async () => { scroller.dispatchEvent(wheel); });
    expect(wheel.defaultPrevented).toBe(true);
    expect(parseInt(page.style.width, 10)).toBeGreaterThan(816);
    await act(async () => fit.click());
    expect(page.style.width).toBe('400px');
    expect(scroller.scrollTop).toBeCloseTo(8 + 518 + 8 + 259 - 200, 0);
    expect(opened).toBe(1);
  });

  test('pinch scales from the first span and stops at six times fit', async () => {
    setPdfViewer(false);
    await render(async () => ({ promise: Promise.resolve(fakeDocument(2)), destroy: async () => {} }));
    const scroller = container?.querySelector<HTMLElement>('.overlay-scrollbar-target');
    const page = container?.querySelector<HTMLElement>('[data-pdf-page="1"]');
    if (!scroller || !page) throw new Error('Missing PDF');
    const gesture = (name: string, span: number) => {
      const event = new Event(name, { cancelable: true });
      Object.assign(event, { touches: [{ clientX: 200 - span / 2, clientY: 150 }, { clientX: 200 + span / 2, clientY: 150 }] });
      scroller.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await act(async () => { gesture('touchstart', 20); });
    await act(async () => { expect(gesture('touchmove', 40)).toBe(true); });
    expect(page.style.width).toBe('800px');
    await act(async () => { gesture('touchmove', 60); });
    expect(page.style.width).toBe('1200px');
    await act(async () => { gesture('touchmove', 160); });
    expect(page.style.width).toBe('2400px');
    expect(container?.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')?.disabled).toBe(true);
  });

  test('a PDF pdf.js cannot read says so and offers the download', async () => {
    setPdfViewer(false);
    const invalid = new Error('Invalid PDF structure.');
    invalid.name = 'InvalidPDFException';
    await render(async () => ({ promise: Promise.reject(invalid), destroy: async () => {} }));
    expect(container?.textContent).toContain('This PDF cannot be shown here');
    expect(container?.querySelector('button')?.textContent).toBe('Download');
  });

  test('a read that fails is not blamed on the PDF', async () => {
    setPdfViewer(false);
    const response = new Error('Unexpected server response (401).');
    response.name = 'ResponseException';
    await render(async () => ({ promise: Promise.reject(response), destroy: async () => {} }));
    expect(container?.textContent).toContain('Failed to read file');
    expect(container?.textContent).not.toContain('This PDF cannot be shown here');
  });

  test('a runtime with a PDF viewer keeps the frame and never loads pdf.js', async () => {
    setPdfViewer(true);
    let calls = 0;
    await render(async () => {
      calls += 1;
      throw new Error('not expected');
    });
    expect(container?.querySelector('iframe')?.getAttribute('src')).toBe(SRC);
    expect(calls).toBe(0);
  });

  test('a runtime that does not say whether it has a PDF viewer keeps the frame', async () => {
    setPdfViewer(undefined);
    await render(async () => {
      throw new Error('not expected');
    });
    expect(container?.querySelector('iframe')?.getAttribute('src')).toBe(SRC);
  });
});
