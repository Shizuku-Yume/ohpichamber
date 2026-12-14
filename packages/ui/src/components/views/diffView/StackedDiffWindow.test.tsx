import React, { act } from 'react';
import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { FileEntry } from './types';

interface ManualObserver {
  fire(el: Element, intersecting: boolean): void;
  has(el: Element): boolean;
}

const withDom = async (run: (instances: ManualObserver[]) => Promise<void>) => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  class ManualIntersectionObserver implements ManualObserver {
    readonly root = null;
    readonly rootMargin = '0px';
    readonly scrollMargin = '0px';
    readonly thresholds = [0];
    private elements = new Set<Element>();
    constructor(private readonly callback: IntersectionObserverCallback) { }
    observe(el: Element) { this.elements.add(el); }
    unobserve(el: Element) { this.elements.delete(el); }
    disconnect() { this.elements.clear(); }
    takeRecords(): IntersectionObserverEntry[] { return []; }
    fire(el: Element, intersecting: boolean) {
      const entry = { target: el, isIntersecting: intersecting };
      // SAFETY: happy-dom implements no IntersectionObserverEntry constructor; the hook only reads target and isIntersecting, both present here. The observer itself satisfies the full interface above.
      this.callback([entry as IntersectionObserverEntry], this);
    }
    has(el: Element) { return this.elements.has(el); }
  }
  const instances: ManualObserver[] = [];
  class TrackedObserver extends ManualIntersectionObserver {
    constructor(callback: IntersectionObserverCallback) {
      super(callback);
      instances.push(this);
    }
  }
  const globals = {
    window: dom, document: dom.document, navigator: dom.navigator,
    Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node,
    MutationObserver: dom.MutationObserver,
    IntersectionObserver: TrackedObserver,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  try {
    await run(instances);
  } finally {
    await dom.happyDOM.abort();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
};

const fileOf = (path: string): FileEntry => ({
  path,
  index: ' ',
  working_dir: 'M',
  insertions: 1,
  deletions: 0,
  isNew: false,
});

type RenderedRoot = { render: (node: React.ReactNode) => void };

const renderWindow = async (root: RenderedRoot, windowed: boolean, count: number) => {
  // Module load must follow the HappyDOM global install, so a static import cannot work here.
  const { StackedDiffWindow } = await import('./StackedDiffWindow');
  const scrollRef = { current: document.createElement('div') };
  const files = Array.from({ length: count }, (_, index) => fileOf(`f${index}.ts`));
  root.render(
    <StackedDiffWindow
      files={files}
      windowed={windowed}
      scrollRef={scrollRef}
      expandedFiles={new Set(files.map((file) => file.path))}
      pinnedFiles={new Set()}
      registerPlaceholder={() => { }}
      onActivate={() => { }}
      renderEntry={(file) => <div data-entry={file.path}>entry</div>}
    />,
  );
};

test('a windowed stacked diff mounts only rows the observer reports near', async () => {
  await withDom(async (instances) => {
    // Module load must follow the HappyDOM global install, so a static import cannot work here.
    const { createRoot } = await import('react-dom/client');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await renderWindow(root, true, 5);
    await act(async () => undefined);
    // Nothing intersecting yet: windowed rows stay unmounted, placeholders carry the paths.
    expect(container.querySelectorAll('[data-entry]').length).toBe(0);
    expect(container.querySelectorAll('[data-stacked-diff-path]').length).toBe(5);
    const observer = instances[0];
    expect(observer).toBeTruthy();
    const rows = Array.from(container.querySelectorAll('[data-stacked-diff-path]'));
    await act(async () => {
      observer.fire(rows[2], true);
    });
    const mounted = Array.from(container.querySelectorAll('[data-entry]')).map((el) => el.getAttribute('data-entry'));
    expect(mounted).toEqual(['f2.ts']);
    // Leaving the viewport unmounts the row again, keeping mount counts bounded.
    await act(async () => {
      observer.fire(rows[2], false);
    });
    expect(container.querySelectorAll('[data-entry]').length).toBe(0);
    await act(async () => root.unmount());
  });
});

test('without windowing every stacked row mounts regardless of intersection', async () => {
  await withDom(async () => {
    // Module load must follow the HappyDOM global install, so a static import cannot work here.
    const { createRoot } = await import('react-dom/client');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await renderWindow(root, false, 5);
    await act(async () => undefined);
    expect(container.querySelectorAll('[data-entry]').length).toBe(5);
    await act(async () => root.unmount());
  });
});

test('a resize above the reader keeps their row, without overriding navigation or anchoring at the top', async () => {
  await withDom(async () => {
    const { createRoot } = await import('react-dom/client');
    const { StackedDiffWindow } = await import('./StackedDiffWindow');
    const original = globalThis.ResizeObserver;
    const notify = new Set<() => void>();
    class ManualResize implements ResizeObserver {
      constructor(private readonly handler: ResizeObserverCallback) {}
      fire = () => this.handler([], this);
      observe() { notify.add(this.fire); }
      unobserve() { notify.delete(this.fire); }
      disconnect() { notify.delete(this.fire); }
    }
    globalThis.ResizeObserver = ManualResize;
    const scroller = document.createElement('div');
    document.body.append(scroller);
    let height = 100;
    const root = createRoot(scroller);
    const files = [fileOf('before'), fileOf('reading'), fileOf('after')];
    const resize = (value: number) => {
      height = value;
      notify.forEach((fire) => fire());
    };
    const scroll = (top: number) => {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new window.Event('scroll'));
    };
    try {
      await act(async () => root.render(
        <div data-diff-virtual-content="">
          <StackedDiffWindow
            files={files} windowed={false} scrollRef={{ current: scroller }} expandedFiles={new Set()}
            pinnedFiles={new Set()} registerPlaceholder={() => {}} onActivate={() => {}} renderEntry={() => null}
          />
        </div>
      ));
      const rows = scroller.querySelectorAll<HTMLElement>('[data-stacked-diff-path]');
      rows.forEach((row, i) => {
        row.getBoundingClientRect = () => new window.DOMRect(0, (i ? height + (i - 1) * 100 : 0) - scroller.scrollTop, 300, i ? 100 : height);
      });
      scroll(135);
      resize(175);
      expect(scroller.scrollTop).toBe(210);
      scroller.scrollTop = 45;
      resize(200);
      expect(scroller.scrollTop).toBe(45);
      scroll(0);
      resize(240);
      expect(scroller.scrollTop).toBe(0);
    } finally {
      await act(async () => root.unmount());
      globalThis.ResizeObserver = original;
      scroller.remove();
    }
    expect(notify.size).toBe(0);
  });
});
