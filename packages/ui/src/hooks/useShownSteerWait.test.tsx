import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { Root } from 'react-dom/client';
import { useShownSteerWait } from './useShownSteerWait';

let dom: Window;
let root: Root;
let host: HTMLDivElement;
const originals = new Map<string, PropertyDescriptor | undefined>();

function Probe({ waiting, createdAt, report }: { waiting: boolean; createdAt: number | null; report: (shown: boolean) => void }) {
    report(useShownSteerWait(waiting, createdAt));
    return null;
}

async function render(waiting: boolean, createdAt: number | null, report: (shown: boolean) => void): Promise<void> {
    await act(async () => {
        root.render(<Probe waiting={waiting} createdAt={createdAt} report={report} />);
    });
}

beforeEach(async () => {
    jest.useFakeTimers();
    dom = new Window({ url: 'http://steer-wait.test' });
    for (const [name, value] of Object.entries({
        window: dom, document: dom.document, navigator: dom.navigator,
        Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node,
        IS_REACT_ACT_ENVIRONMENT: true,
    })) {
        originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(async () => {
    await act(async () => root.unmount());
    jest.useRealTimers();
    for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
    }
    originals.clear();
});

test('a steer inside its grace period is not shown yet, and is shown once 1.5 seconds have passed', async () => {
    const now = Date.now();
    const states: boolean[] = [];
    await render(true, now, (shown) => states.push(shown));
    expect(states.at(-1)).toBe(false);

    await act(async () => {
        jest.advanceTimersByTime(1499);
    });
    expect(states.at(-1)).toBe(false);

    await act(async () => {
        jest.advanceTimersByTime(2);
    });
    expect(states.at(-1)).toBe(true);
});

test('a steer already past its grace period — one the user reloaded onto — is shown at once', async () => {
    const states: boolean[] = [];
    await render(true, Date.now() - 5000, (shown) => states.push(shown));
    expect(states.at(-1)).toBe(true);
});

test('delivery clears the mark immediately, even inside the grace period', async () => {
    const now = Date.now();
    const states: boolean[] = [];
    await render(true, now, (shown) => states.push(shown));
    await render(false, now, (shown) => states.push(shown));
    expect(states.at(-1)).toBe(false);

    await act(async () => {
        jest.advanceTimersByTime(5000);
    });
    expect(states.at(-1)).toBe(false);
});

test('a message that is not waiting never shows the mark', async () => {
    const states: boolean[] = [];
    await render(false, null, (shown) => states.push(shown));
    await act(async () => {
        jest.advanceTimersByTime(5000);
    });
    expect(states.every((shown) => shown === false)).toBe(true);
});

test('a later echo with a different server time cannot restart the wait', async () => {
    const first = Date.now();
    const states: boolean[] = [];
    await render(true, first, (shown) => states.push(shown));
    await act(async () => {
        jest.advanceTimersByTime(1000);
    });
    // A server-stamped time seconds newer must not extend the remaining wait.
    await render(true, first + 1000, (shown) => states.push(shown));
    await act(async () => {
        jest.advanceTimersByTime(501);
    });
    expect(states.at(-1)).toBe(true);
});
