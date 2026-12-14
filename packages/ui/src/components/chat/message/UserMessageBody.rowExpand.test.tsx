import { act } from 'react';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { Part } from '@ohpichamber/agent-contract';

import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import type { RuntimeAPIs } from '@/lib/api/types';
import { I18nProvider } from '@/lib/i18n';
import { SyncProvider } from '@/sync/sync-context';
import { nativeClient } from '@/sync/session-message-loader-test-fixtures';
import { useUIStore } from '@/stores/useUIStore';
import { onRowExpand } from '@/components/chat/lib/scroll/timelineScrollIntent';

const { default: MessageBody } = await import('./MessageBody');

const unavailable = (): never => { throw new Error('User message expand tests must not call runtime APIs'); };
const runtimeApis: RuntimeAPIs = {
  runtime: { platform: 'web', isDesktop: false },
  get terminal() { return unavailable(); },
  get git() { return unavailable(); },
  get files() { return unavailable(); },
  get settings() { return unavailable(); },
  get permissions() { return unavailable(); },
  get notifications() { return unavailable(); },
  get sourceControl() { return unavailable(); },
};

useUIStore.setState({ userMessageRenderingMode: 'plain', collapsibleUserMessages: true });

const longText: Part = {
  type: 'text',
  partId: 'prt_text',
  content: 'Long user report. '.repeat(40),
};

let happyWindow: Window;
let previous: Array<readonly [string, PropertyDescriptor | undefined]>;
let observers: Array<() => void>;
let container: HTMLDivElement;
let root: Root;

const DOM_KEYS = [
  'window',
  'document',
  'navigator',
  'localStorage',
  'customElements',
  'Node',
  'NodeList',
  'Element',
  'HTMLElement',
  'SVGElement',
  'Event',
  'CustomEvent',
  'MouseEvent',
  'KeyboardEvent',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'getComputedStyle',
  'ResizeObserver',
  'MutationObserver',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

beforeEach(() => {
  happyWindow = new Window({ url: 'http://localhost' });
  observers = [];
  class ResizeObserverStub implements ResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {
      observers.push(() => this.callback([], this));
    }
    observe() { }
    unobserve() { }
    disconnect() { }
  }
  const values = {
    window: happyWindow,
    document: happyWindow.document,
    navigator: happyWindow.navigator,
    localStorage: happyWindow.localStorage,
    customElements: happyWindow.customElements,
    Node: happyWindow.Node,
    NodeList: happyWindow.NodeList,
    Element: happyWindow.Element,
    HTMLElement: happyWindow.HTMLElement,
    SVGElement: happyWindow.SVGElement,
    Event: happyWindow.Event,
    CustomEvent: happyWindow.CustomEvent,
    MouseEvent: happyWindow.MouseEvent,
    KeyboardEvent: happyWindow.KeyboardEvent,
    requestAnimationFrame: happyWindow.requestAnimationFrame.bind(happyWindow),
    cancelAnimationFrame: happyWindow.cancelAnimationFrame.bind(happyWindow),
    getComputedStyle: happyWindow.getComputedStyle.bind(happyWindow),
    ResizeObserver: ResizeObserverStub,
    MutationObserver: happyWindow.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  previous = DOM_KEYS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const name of DOM_KEYS) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: values[name] });
  }
  container = document.createElement('div');
  container.dataset.scrollbar = 'chat';
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  await happyWindow.happyDOM.abort();
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const renderPrompt = async (parts: Part[], stuck = false) => {
  const body = (
    <MessageBody
      messageId="user"
      parts={parts}
      isUser
      isMessageCompleted
      messageFinish="stop"
      isMobile={false}
      copiedCode={null}
      onCopyCode={() => { }}
      expandedTools={new Set()}
      onToggleTool={() => { }}
      onShowPopup={() => { }}
      streamPhase="completed"
      allowAnimation={false}
      hasTextContent
      onCopyMessage={() => { }}
      userMessagePart="bubble"
    />
  );
  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={runtimeApis}>
        <SyncProvider client={nativeClient()} directory="">
          <I18nProvider>
            {stuck ? <div data-turn-sticky-header="">{body}</div> : body}
          </I18nProvider>
        </SyncProvider>
      </RuntimeAPIContext.Provider>,
    );
  });
};

const measureTwoLines = async () => {
  const text = container.querySelector('div.typography-markdown-body');
  if (!(text instanceof HTMLElement)) throw new Error('Expected the clamped user text');
  text.style.lineHeight = '20px';
  Object.defineProperties(text, {
    clientHeight: { configurable: true, value: 40 },
    scrollHeight: { configurable: true, value: 400 },
  });
  await act(async () => { observers.forEach((notify) => notify()); });
  return text;
};

const link = () => [...container.querySelectorAll('button')].find((button) => /Show (more|less)$/.test(button.textContent ?? ''));
const clickLink = () => act(async () => { link()?.click(); });

for (const stuck of [false, true]) {
  test(
    stuck
      ? 'expanding a prompt stuck in the sticky header keeps the timeline following'
      : 'expanding a long user message tells the timeline; collapsing it does not',
    async () => {
      let expands = 0;
      const stop = onRowExpand(container, () => { expands += 1; });
      const opened = stuck ? 0 : 1;

      try {
        await renderPrompt([longText], stuck);
        const text = await measureTwoLines();

        expect(link()?.textContent).toBe('Show more');
        await clickLink();
        expect(link()?.textContent).toBe('Show less');
        expect(expands).toBe(opened);

        await clickLink();
        expect(link()?.textContent).toBe('Show more');
        expect(expands).toBe(opened);

        text.click();
        await act(async () => { });
        expect(link()?.textContent).toBe('Show less');
        expect(expands).toBe(opened * 2);
      } finally {
        stop();
      }
    },
  );
}

const fileQuote = (name: string): Part => ({
  type: 'text',
  partId: name,
  content: 'Selected text',
  metadata: { ohpichamberContext: { kind: 'file-quote', fileLabel: name, quote: 'Quoted body', text: '' } },
});

test('counts only hidden references, then restores that count on collapse', async () => {
  await renderPrompt([fileQuote('one.ts'), fileQuote('two.ts'), fileQuote('three.ts'), fileQuote('four.ts')]);
  expect(link()?.textContent).toBe('+2 more · Show more');
  expect(container.textContent).toContain('two.ts');
  expect(container.textContent).not.toContain('three.ts');
  await clickLink();
  expect(container.textContent).toContain('four.ts');
  expect(link()?.textContent).toBe('Show less');
  await clickLink();
  expect(link()?.textContent).toBe('+2 more · Show more');
});

test('a single caption-only card can expand without claiming a hidden reference', async () => {
  await renderPrompt([fileQuote('only.ts')]);
  expect(container.textContent).toContain('only.ts');
  expect(container.textContent).not.toContain('Quoted body');
  expect(link()?.textContent).toBe('Show more');
  await clickLink();
  expect(container.textContent).toContain('Quoted body');
});

test('only a clipped chat quote needs a toggle', async () => {
  const quote = (text: string): Part => ({
    type: 'text', partId: 'quote', content: 'Quoted text',
    metadata: { ohpichamberContext: { kind: 'chat-quote', quote: text, text: '' } },
  });
  await renderPrompt([quote('first')]);
  expect(link()).toBeUndefined();
  await renderPrompt([quote('first\nsecond')]);
  expect(link()?.textContent).toBe('Show more');
  await clickLink();
  expect(container.textContent).toContain('second');
});
