import { act } from 'react';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import type { RuntimeAPIs } from '@/lib/api/types';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useInlineCommentDraftStore } from '@/stores/useInlineCommentDraftStore';
import { useInputStore } from '@/sync/input-store';
import { SyncProvider } from '@/sync/sync-context';
import { nativeClient } from '@/sync/session-message-loader-test-fixtures';

import UserContextPart from './message/parts/UserContextPart';
import { ComposerContextRows } from './composer/ui/ComposerContextRows';

const unavailable = (): never => { throw new Error('Chat quote tests must not call runtime APIs'); };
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

let happyWindow: Window;
let previous: Array<readonly [string, PropertyDescriptor | undefined]>;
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
  'MutationObserver',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

beforeEach(() => {
  happyWindow = new Window({ url: 'http://localhost' });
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
    MutationObserver: happyWindow.MutationObserver,
    KeyboardEvent: happyWindow.KeyboardEvent,
    requestAnimationFrame: happyWindow.requestAnimationFrame.bind(happyWindow),
    cancelAnimationFrame: happyWindow.cancelAnimationFrame.bind(happyWindow),
    getComputedStyle: happyWindow.getComputedStyle.bind(happyWindow),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  previous = DOM_KEYS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const name of DOM_KEYS) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: values[name] });
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  useInlineCommentDraftStore.setState({ drafts: {} });
  useInputStore.setState({ attachedFiles: [] });
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  await happyWindow.happyDOM.abort();
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

describe('ChatQuoteBody in sent messages and composer', () => {
  test('sent message chat-quote shows surrounding prefix and suffix with the quoted phrase highlighted in mark', async () => {
    await act(async () => {
      root.render(
        <RuntimeAPIContext.Provider value={runtimeApis}>
          <SyncProvider client={nativeClient()} directory="">
            <I18nProvider>
              <UserContextPart
                payload={{
                  kind: 'chat-quote',
                  quote: 'quoted phrase',
                  anchor: {
                    text: 'quoted phrase',
                    prefix: 'words right before ',
                    suffix: ' words right after',
                    start: 19,
                  },
                  text: 'Check this',
                }}
                attachmentFilenames={[]}
              />
            </I18nProvider>
          </SyncProvider>
        </RuntimeAPIContext.Provider>,
      );
    });

    const mark = container.querySelector('mark');
    expect(mark?.textContent).toBe('quoted phrase');
    expect(container.textContent).toContain('words right before quoted phrase words right after');
    expect(container.textContent).toContain('Check this');
  });

  test('composer chat-quote row shows surrounding prefix and suffix with the quoted phrase highlighted when expanded', async () => {
    const target = { directory: '/repo/project', sessionKey: 'ses_quote' };
    useInlineCommentDraftStore.getState().addDraft(target, {
      source: 'chat-quote',
      fileLabel: 'msg_1',
      startLine: 0,
      endLine: 0,
      code: 'middle excerpt',
      language: 'markdown',
      text: 'Note on excerpt',
      composing: true,
      anchor: {
        text: 'middle excerpt',
        prefix: 'leading words ',
        suffix: ' trailing words',
        start: 14,
      },
    });
    expect(useInlineCommentDraftStore.getState().getDrafts(target)).toHaveLength(1);
    expect(getRuntimeKey()).toBeTruthy();

    await act(async () => {
      root.render(
        <RuntimeAPIContext.Provider value={runtimeApis}>
          <SyncProvider client={nativeClient()} directory="">
            <I18nProvider>
              <ComposerContextRows draftTarget={target} isMobile={false} surfaceActive onOpenAttachment={() => { }} />
            </I18nProvider>
          </SyncProvider>
        </RuntimeAPIContext.Provider>,
      );
    });

    const mark = container.querySelector('mark');
    expect(mark?.textContent).toBe('middle excerpt');
    expect(container.textContent).toContain('leading words middle excerpt trailing words');
  });
});
