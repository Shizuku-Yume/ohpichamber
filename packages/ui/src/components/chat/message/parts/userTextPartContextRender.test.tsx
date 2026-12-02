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

import UserTextPart from './UserTextPart';

const unavailable = (): never => { throw new Error('Context chip render tests must not call runtime APIs'); };
const runtimeApis: RuntimeAPIs = {
  runtime: { platform: 'web', isDesktop: false, isVSCode: false },
  get terminal() { return unavailable(); },
  get git() { return unavailable(); },
  get files() { return unavailable(); },
  get settings() { return unavailable(); },
  get permissions() { return unavailable(); },
  get notifications() { return unavailable(); },
  get sourceControl() { return unavailable(); },
};

useUIStore.setState({ userMessageRenderingMode: 'plain', collapsibleUserMessages: true });

const contextPart: Part = {
  type: 'text',
  partId: 'msg:context:0',
  content: 'The user selected `src/app.ts` lines 40-40',
  metadata: {
    ohpichamberContext: {
      kind: 'code-comment', source: 'diff', fileLabel: 'src/app.ts', startLine: 40, endLine: 40,
      language: 'typescript', code: 'export const value40 = 4000;', text: 'Worth a second look.',
      origin: { kind: 'branch', baseRef: 'refs/heads/main', headRef: 'feature', directory: '/tmp/x' },
    },
  },
};

const plainPart: Part = { type: 'text', partId: 'msg:0', content: 'The user selected `src/app.ts` lines 40-40' };

let happyWindow: Window;
let previous: Array<readonly [string, PropertyDescriptor | undefined]>;
let container: HTMLDivElement;
let root: Root;

const DOM_KEYS = [
  'window', 'document', 'navigator', 'localStorage', 'customElements', 'Node', 'NodeList', 'Element',
  'HTMLElement', 'SVGElement', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent',
  'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'ResizeObserver', 'MutationObserver',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

beforeEach(() => {
  happyWindow = new Window({ url: 'http://localhost' });
  class ResizeObserverStub implements ResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) { void this.callback; }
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

const renderPart = async (part: Part): Promise<void> => {
  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={runtimeApis}>
        <SyncProvider client={nativeClient()} directory="">
          <I18nProvider>
            <UserTextPart
              part={part}
              isMobile={false}
              messageExpanded
              onExpandMessage={() => { }}
              partIndex={1}
              onTruncationChange={() => { }}
              attachmentFilenames={[]}
            />
          </I18nProvider>
        </SyncProvider>
      </RuntimeAPIContext.Provider>,
    );
  });
};

test('a canonical metadata text part renders as a context chip, not raw text', async () => {
  await renderPart(contextPart);
  const text = container.textContent ?? '';
  expect(text).toContain('app.ts');
  expect(text).toContain('Worth a second look.');
  expect(text).not.toContain('The user selected');
});

test('a plain text part without context metadata renders its own words', async () => {
  await renderPart(plainPart);
  const text = container.textContent ?? '';
  expect(text).toContain('The user selected');
});
