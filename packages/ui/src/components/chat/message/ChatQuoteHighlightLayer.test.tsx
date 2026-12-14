import { act } from 'react';
import { expect, test } from 'bun:test';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import type { ChatQuoteAnchor } from '@/lib/chatQuoteAnchor';
import type { ChatQuoteHighlightStore, ChatQuoteMark } from '../hooks/chatQuoteHighlightStore';
import { ChatQuoteHighlightLayer } from './ChatQuoteHighlightLayer';
import { ChatColumnSessionContext } from '../chatColumnSession';

test('loads an older quote source before scrolling to it', async () => {
    const dom = new Window({ url: 'https://app.test' });
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    const requestAnimationFrame = (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame; };
    const cancelAnimationFrame = (id: number) => { frames.delete(id); };
    class TestHighlight extends Set<Range> {
        priority = 0;
        constructor(...ranges: Range[]) { super(ranges); }
    }
    Object.assign(dom, { requestAnimationFrame, cancelAnimationFrame, Highlight: TestHighlight });
    const highlights = new Map<string, TestHighlight>();
    const globals = {
        window: dom,
        document: dom.document,
        navigator: dom.navigator,
        HTMLElement: dom.HTMLElement,
        Element: dom.Element,
        Node: dom.Node,
        Event: dom.Event,
        KeyboardEvent: dom.KeyboardEvent,
        MutationObserver: dom.MutationObserver,
        requestAnimationFrame,
        cancelAnimationFrame,
        Highlight: TestHighlight,
        CSS: { highlights, escape: (value: string) => value },
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    for (const [name, value] of Object.entries(globals)) {
        Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }

    const events: string[] = [];
    let sourceState: 'available' | 'missing' | 'failed' | 'pending' = 'available';
    let finishLoad: ((loaded: boolean) => void) | undefined;
    const emptyMarks: ChatQuoteMark[] = [];
    let revealHandler: ((messageId: string, anchor: ChatQuoteAnchor) => void) | null = null;
    let pageRowScrolls = 0;
    const store: ChatQuoteHighlightStore = {
        publishMarks: () => undefined,
        focusMark: () => undefined,
        reveal: () => undefined,
        subscribe: () => () => undefined,
        getMarks: () => emptyMarks,
        getChipFocus: () => null,
        setRevealHandler: (handler) => { revealHandler = handler; },
    };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const scrollNode = document.createElement('div');
    document.body.append(scrollNode);
    const frame = async () => act(async () => {
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach((callback) => callback(0));
    });

    try {
        const render = async (sessionId = 'session') => act(async () => {
            root.render(
                <ChatColumnSessionContext.Provider value={{ sessionId, directory: '/repo' }}>
                    <ChatQuoteHighlightLayer
                        store={store}
                        scrollNode={scrollNode}
                        loadHistoryUntilMessage={async (messageId) => {
                            events.push(`load:${messageId}`);
                            if (sourceState === 'failed') throw new Error('History unavailable');
                            if (sourceState === 'pending') return new Promise<boolean>((resolve) => { finishLoad = resolve; });
                            return sourceState === 'available';
                        }}
                        scrollToMessage={async (messageId) => {
                            events.push(`scroll:${messageId}`);
                            return true;
                        }}
                        scrollToUiPageRow={() => { pageRowScrolls += 1; return true; }}
                    />
                </ChatColumnSessionContext.Provider>,
            );
        });
        await render();

        expect(revealHandler).not.toBeNull();
        await act(async () => {
            revealHandler?.('older-message', { text: 'quoted text', prefix: '', suffix: '', start: 0 });
        });
        expect(events).toEqual(['load:older-message', 'scroll:older-message']);
        await frame();
        expect(highlights.size).toBe(0);
        // Frame retry keeps polling while the row mounts
        expect(frames.size).toBe(1);
        for (let index = 0; index < 15; index += 1) {
            expect(frames.size).toBe(1);
            await frame();
        }
        expect(frames.size).toBe(1);
        // Expansion and lazy Markdown can commit after the first scroll frame.
        scrollNode.innerHTML = '<div data-message-id="older-message"><div data-chat-quote-root><p>Earlier <strong>quoted</strong> text here.</p></div></div>';
        await act(async () => { await dom.happyDOM.waitUntilComplete(); });
        await frame();
        expect([...highlights.get('oc-chat-quote') ?? []].map((range) => range.toString())).toEqual(['quoted text']);

        highlights.clear();
        await act(async () => {
            revealHandler?.('exhaust-frames', { text: 'never mounts', prefix: '', suffix: '', start: 0 });
        });
        for (let index = 0; index < 25; index += 1) await frame();
        expect(frames.size).toBe(0);
        expect(highlights.size).toBe(0);

        highlights.clear();
        await act(async () => {
            revealHandler?.('superseded', { text: 'obsolete text', prefix: '', suffix: '', start: 0 });
        });
        await act(async () => {
            revealHandler?.('replacement', { text: 'replacement text', prefix: '', suffix: '', start: 0 });
        });
        scrollNode.innerHTML = '<div data-message-id="superseded"><div data-chat-quote-root>obsolete text</div></div>';
        await act(async () => { await dom.happyDOM.waitUntilComplete(); });
        await frame();
        expect(highlights.size).toBe(0);
        await render('another-session');
        scrollNode.innerHTML = '<div data-message-id="replacement"><div data-chat-quote-root>replacement text</div></div>';
        await act(async () => { await dom.happyDOM.waitUntilComplete(); });
        await frame();
        expect(highlights.size).toBe(0);
        // These reveal attempts are independent of the loader failure cases.
        events.length = 0;

        for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'ohpichamber:frame-scroll']) {
            scrollNode.innerHTML = '<div data-message-id="cancelled"><div data-chat-quote-root><div data-chat-quote-pending /></div></div>';
            await act(async () => {
                revealHandler?.('cancelled', { text: 'late text', prefix: '', suffix: '', start: 0 });
            });
            scrollNode.innerHTML = '<div data-message-id="cancelled"><div data-chat-quote-root>late text</div></div>';
            await act(async () => { await dom.happyDOM.waitUntilComplete(); });
            expect(frames.size).toBe(1);
            scrollNode.dispatchEvent(type === 'keydown' ? new KeyboardEvent(type, { key: 'PageUp' }) : new Event(type));
            await frame();
            expect(highlights.size).toBe(0);
        }

        // Wait for the lazy renderer, but unrelated streaming must not retry.
        scrollNode.innerHTML = '<div data-message-id="pending-markdown"><div data-chat-quote-root><div data-chat-quote-pending /></div></div><div data-message-id="streaming">other text</div>';
        await act(async () => {
            revealHandler?.('pending-markdown', { text: 'ready text', prefix: '', suffix: '', start: 0 });
        });
        await act(async () => { await dom.happyDOM.waitUntilComplete(); });
        await frame();
        scrollNode.querySelector('[data-message-id="streaming"]')!.textContent = 'more tokens';
        await act(async () => { await dom.happyDOM.waitUntilComplete(); });
        expect(frames.size).toBe(0);
        scrollNode.querySelector('[data-chat-quote-root]')!.innerHTML = '<p>ready text</p>';
        await act(async () => { await dom.happyDOM.waitUntilComplete(); });
        await frame();
        expect([...highlights.get('oc-chat-quote') ?? []].map((range) => range.toString())).toEqual(['ready text']);
        highlights.clear();

        // An expanded page row mounts without a message element, then its
        // renderer replaces the raw program after loading.
        scrollNode.innerHTML = '';
        await act(async () => {
            revealHandler?.('page-source', { text: 'rendered text', prefix: '', suffix: '', start: 0, page: { partId: 'page', kind: 'ui' } });
        });
        expect(pageRowScrolls).toBe(1);
        const pageRow = document.createElement('div');
        pageRow.innerHTML = '<div data-ui-render-message="page-source" data-ui-render-part="page"><pre data-chat-quote-pending>raw program</pre></div>';
        scrollNode.append(pageRow);
        await act(async () => { await new Promise<void>((resolve) => dom.setTimeout(resolve, 0)); });
        await frame();
        expect(highlights.size).toBe(0);
        scrollNode.querySelector('[data-ui-render-part="page"]')!.innerHTML = '<p>rendered text</p>';
        await act(async () => { await new Promise<void>((resolve) => dom.setTimeout(resolve, 0)); });
        await frame();
        expect([...highlights.get('oc-chat-quote') ?? []].map((range) => range.toString())).toEqual(['rendered text']);
        highlights.clear();

        // A mounted, finished source cannot resolve an ambiguous or changed quote.
        for (const text of ['same and same', 'changed text']) {
            scrollNode.innerHTML = `<div data-message-id="unresolved"><div data-chat-quote-root>${text}</div></div>`;
            await act(async () => {
                revealHandler?.('unresolved', { text: 'same', prefix: '', suffix: '', start: 0 });
            });
            await act(async () => { await dom.happyDOM.waitUntilComplete(); });
            await frame();
            scrollNode.querySelector('[data-chat-quote-root]')!.textContent = 'same';
            await act(async () => { await dom.happyDOM.waitUntilComplete(); });
            expect(frames.size).toBe(0);
            expect(highlights.size).toBe(0);
        }

        sourceState = 'pending';
        events.length = 0;
        await act(async () => {
            revealHandler?.('cancelled-load', { text: 'late text', prefix: '', suffix: '', start: 0 });
        });
        scrollNode.dispatchEvent(new Event('wheel'));
        await act(async () => { finishLoad?.(true); });
        expect(events).toEqual(['load:cancelled-load']);
        events.length = 0;

        sourceState = 'missing';
        await act(async () => {
            revealHandler?.('missing-message', { text: 'quoted text', prefix: '', suffix: '', start: 0 });
        });
        expect(events).toEqual(['load:missing-message']);

        sourceState = 'failed';
        await act(async () => {
            revealHandler?.('failed-message', { text: 'quoted text', prefix: '', suffix: '', start: 0 });
        });
        expect(events).toEqual(['load:missing-message', 'load:failed-message']);

        sourceState = 'pending';
        await act(async () => {
            revealHandler?.('obsolete-message', { text: 'quoted text', prefix: '', suffix: '', start: 0 });
        });
        await act(async () => { root.render(null); });
        await act(async () => { finishLoad?.(true); });
        expect(events).toEqual(['load:missing-message', 'load:failed-message', 'load:obsolete-message']);

        sourceState = 'available';
        await render();
        await act(async () => {
            revealHandler?.('unmounted', { text: 'late text', prefix: '', suffix: '', start: 0 });
        });
        await act(async () => { root.render(null); });
        scrollNode.innerHTML = '<div data-message-id="unmounted"><div data-chat-quote-root>late text</div></div>';
        await act(async () => { await dom.happyDOM.waitUntilComplete(); });
        await frame();
        expect(highlights.size).toBe(0);
    } finally {
        await act(async () => root.unmount());
        for (const [name, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
        await dom.happyDOM.close();
    }
});

test('editing a long quote survives outside presses and page mark clicks until explicit close', async () => {
    const { I18nProvider } = await import('@/lib/i18n');
    const { emitPageMarkClick } = await import('./pageQuoteBridge');
    const dom = new Window({ url: 'https://app.test' });
    const globals = {
        window: dom, document: dom.document, navigator: dom.navigator, Element: dom.Element, HTMLElement: dom.HTMLElement,
        Node: dom.Node, getComputedStyle: dom.getComputedStyle.bind(dom), localStorage: dom.localStorage,
        requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
    const root = createRoot(document.createElement('div'));
    const marks: ChatQuoteMark[] = [{
        id: 'note', messageId: 'message', comment: 'long'.repeat(400),
        anchor: { text: 'word', prefix: '', suffix: '', start: 0, page: { partId: 'page' } },
        updateComment: () => true, remove: () => {},
    }];
    const store: ChatQuoteHighlightStore = {
        publishMarks: () => {}, focusMark: () => {}, reveal: () => {},
        subscribe: () => () => {}, getMarks: () => marks, getChipFocus: () => null, setRevealHandler: () => {},
    };
    const open = () => emitPageMarkClick({
        partId: 'page', markId: 'note', measure: () => document.body.getBoundingClientRect(), portalTarget: null,
    });
    try {
        await act(async () => root.render(
            <I18nProvider><ChatQuoteHighlightLayer store={store} scrollNode={null}
                loadHistoryUntilMessage={async () => true} scrollToMessage={async () => true} />
            </I18nProvider>,
        ));
        await act(async () => open());
        await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Edit comment"]')?.click());
        const editor = document.querySelector('textarea');
        expect(editor?.value).toBe(marks[0].comment);
        await act(async () => { document.body.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true })); });
        expect(document.querySelector('textarea')).toBe(editor);
        await act(async () => open());
        expect(document.querySelector('textarea')).toBe(editor);
        await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Cancel"]')?.click());
        expect(document.querySelector('textarea')).toBeNull();
    } finally {
        await act(async () => root.unmount());
        await dom.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
