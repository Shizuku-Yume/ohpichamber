import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Message } from '@ohpichamber/agent-contract';
import { I18nProvider } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';
import { useColumnTurnNavigation } from '../column/useColumnTurnNavigation';
import { usePromptRail } from '../column/usePromptRail';
import { useChatTimelineController } from '../hooks/useChatTimelineController';
import { PromptNavigatorRail } from './PromptNavigatorRail';

const prompt = (id: number, content = `Prompt ${id}`): Message => ({
    role: 'user', messageId: `message-${id}`, turnId: `turn-${id}`, sessionId: 'session', createdAt: id,
    parts: [{ type: 'text', partId: `part-${id}`, content }],
});
const prompts = (count: number) => Array.from({ length: count }, (_, i) => prompt(i + 1));

let dom: Window;
let root: Root;
let container: HTMLDivElement;
let scroll: HTMLDivElement;
let previous: Map<string, PropertyDescriptor | undefined>;
const jumps: string[] = [];
const ui = useUIStore.getState();

beforeEach(() => {
    dom = new Window({ url: 'http://localhost/' });
    previous = new Map();
    for (const [name, value] of Object.entries({
        window: dom, document: dom.document, navigator: dom.navigator, Element: dom.Element,
        HTMLElement: dom.HTMLElement, Node: dom.Node, HTMLInputElement: dom.HTMLInputElement,
        KeyboardEvent: dom.KeyboardEvent, Event: dom.Event, MouseEvent: dom.MouseEvent,
        IS_REACT_ACT_ENVIRONMENT: true,
    })) {
        previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }
    useUIStore.setState({ promptNavigatorEnabled: true, isPromptNavigatorPanelOpen: false });
    jumps.length = 0;
    scroll = document.createElement('div');
    scroll.tabIndex = 0;
    container = document.createElement('div');
    document.body.append(scroll, container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    useUIStore.setState({
        promptNavigatorEnabled: ui.promptNavigatorEnabled,
        isPromptNavigatorPanelOpen: ui.isPromptNavigatorPanelOpen,
    });
    await dom.happyDOM.close();
    for (const [name, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
    }
});

// Exercise both keyboard entry points, including the real timeline turn index,
// scroll pin, URL hash and the viewport's existing prompt preview projection.
function Column({ messages }: { messages: Message[] }) {
    const scrollRef = { current: scroll };
    const timelineController = useChatTimelineController({
        sessionId: 'session', sessionKey: 'session', messages, historyMeta: null, scrollRef,
        messageListRef: { current: {
            scrollToTurnId: (id) => { jumps.push(id); return true; },
            scrollToMessageId: () => false, hasMessageRow: () => true,
            captureViewportAnchor: () => null, restoreViewportAnchor: () => false,
            alignViewportAnchor: () => 'missing', holdViewportAnchor: () => {},
            isHistoryVirtualized: () => false, scrollToBottom: () => {},
            resolveUiPageMessageId: (id) => id, scrollToUiPageRow: () => false,
        } },
        isPinned: true, showScrollButton: false, loadMoreMessages: async () => {},
        goToBottom: () => {}, releaseAutoFollow: () => {},
    });
    const column = useColumnTurnNavigation({
        pinned: false, isMobile: false, chatSurfaceMode: 'default', isDesktopExpandedInput: false,
        currentSessionId: 'session', timelineController, scrollRef,
    });
    const rail = usePromptRail({
        renderedMessages: messages, turnIds: column.promptTurnIds, activeTurnId: column.railActiveTurnId,
    });
    return column.showPromptNavigator ? (
        <PromptNavigatorRail
            turnIds={rail.promptTurnIds} previewsByTurnId={rail.promptPreviewsByTurnId}
            activeTurnId={rail.railActiveTurnId} onSelectTurn={column.handlePromptNavigatorSelect}
            canLoadEarlier={false} isLoadingOlder={false} onLoadEarlier={() => {}}
        />
    ) : null;
}

const render = (messages: Message[]) => act(async () => {
    root.render(<I18nProvider><Column messages={messages} /></I18nProvider>);
});
const open = (value = true) => act(async () => ui.setPromptNavigatorPanelOpen(value));
const selected = () => container.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('aria-label');
const field = () => {
    const input = container.querySelector('input');
    if (!input) throw new Error('Missing prompt search');
    return input;
};
const search = (value: string) => act(async () => {
    const input = field();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
});
const press = (key: string, options: KeyboardEventInit = {}) => act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...options }));
});

test('finds later parts beyond the preview, navigates matches, respects IME and resets on close', async () => {
    const messages = prompts(21);
    messages[1] = prompt(2, 'a'.repeat(180) + 'Needle');
    messages[7].parts.push({ type: 'text', partId: 'more', content: 'a NEEDLE' });
    await render(messages);
    await open();
    expect(document.activeElement).toBe(field());
    await search(' needle ');
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(2);
    expect(selected()).toBe('a'.repeat(160));
    await press('n', { ctrlKey: true });
    expect(selected()).toContain('Prompt 8');
    await press('p', { ctrlKey: true });
    expect(selected()).toBe('a'.repeat(160));
    await press('ArrowDown');
    await press('Enter', { isComposing: true });
    expect(jumps).toEqual([]);
    await render([prompt(0, 'needle'), ...messages]);
    expect(selected()).toContain('Prompt 8');
    await press('Enter');
    expect(jumps).toEqual(['turn-8']);
    expect(window.location.hash).toBe('#turn-turn-8');
    await open();
    expect(field().value).toBe('');
    await search('not found');
    expect(container.textContent).toContain('No matching prompts');
    await press('Enter');
    expect(jumps).toHaveLength(1);
    await open(false);
    expect(container.querySelector('input')).toBeNull();
    await open();
    expect(field().value).toBe('');
    await press('Escape');
    expect(container.querySelector('input')).toBeNull();
});

test('a short rail keeps keyboard selection, while hover never takes input focus', async () => {
    await render(prompts(20));
    await open();
    expect(container.querySelector('input')).toBeNull();
    await press('ArrowUp');
    await press('Enter');
    expect(jumps).toEqual(['turn-19']);
    await render(prompts(21));
    scroll.focus();
    await act(async () => {
        container.querySelector('[role="listbox"]')?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(scroll);
});

test('arrows skip non-prompts and do not jump backwards from a trailing continuation', async () => {
    const messages: Message[] = [
        prompt(1), { ...prompt(2), role: 'assistant' }, prompt(3, '   '), prompt(4),
        { ...prompt(5), role: 'system' },
        { ...prompt(6), parts: [{ type: 'attachment', partId: 'file', attachmentId: 'a', name: 'a.txt',
            mediaType: 'text/plain', size: 1, uri: 'attachment://a' }] },
        { ...prompt(7), role: 'assistant' },
    ];
    await render(messages);
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(3);
    scroll.focus();
    await press('ArrowDown');
    expect(jumps).toEqual([]);
    await press('ArrowUp');
    await press('ArrowUp');
    await press('ArrowUp');
    await press('ArrowDown');
    expect(jumps).toEqual(['turn-6', 'turn-4', 'turn-1', 'turn-4']);
});
