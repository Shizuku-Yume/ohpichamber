import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { nativeClient } from '@/sync/session-message-loader-test-fixtures';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { SyncProvider } from '@/sync/sync-context';
import { getSyncChildStores } from '@/sync/sync-refs';
import { useChatColumnSelection } from './useChatColumnSelection';

const directory = '/repo';
let win: Window;
let root: Root;
let host: HTMLElement;
let blocked: boolean;
const originalProjects = useProjectsStore.getState().projects;
const original = useSessionUIStore.getState();
const descriptors = new Map<string, PropertyDescriptor | undefined>();

// Leave the deferred render pending, with no promise resolution that could
// wake it. Only the column's own deadline can commit the latest selection.
const suspended = new Promise<void>(() => {});
function Column() {
    const { currentSessionId, currentSessionDirectory } = useChatColumnSelection({ pinnedSession: undefined, autoOpenDraft: false });
    if (blocked && currentSessionId && currentSessionId !== 'a') throw suspended;
    return <span>{currentSessionId ?? 'draft'}:{currentSessionDirectory}</span>;
}

const select = (id: string) => act(() => useSessionUIStore.setState({ currentSessionId: id }));
const advance = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

beforeEach(async () => {
    jest.useFakeTimers();
    win = new Window({ url: 'http://localhost' });
    Object.assign(win, { setTimeout, clearTimeout });
    const globals = { window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    blocked = false;
    useProjectsStore.setState({ projects: [{ id: 'project', path: directory }] });
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<SyncProvider client={nativeClient()} directory={directory}>
        <Suspense fallback="loading"><Column /></Suspense>
    </SyncProvider>));
    const store = getSyncChildStores().getChild(directory);
    if (!store) throw new Error('Missing directory store');
    act(() => store.setState({ message: { a: [], b: [], c: [] } }));
    act(() => useSessionUIStore.setState({ currentSessionId: 'a', currentSessionDirectory: directory }));
});

afterEach(async () => {
    await act(async () => root.unmount());
    useSessionUIStore.setState(original);
    useProjectsStore.setState({ projects: originalProjects });
    jest.useRealTimers();
    await win.happyDOM.close();
    for (const [key, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
});

test('under uninterrupted stream pressure the column switches to the latest ready session', () => {
    blocked = true;
    select('b');
    select('c');
    advance(299);
    expect(host.textContent).toBe('a:/repo');
    blocked = false;
    advance(1);
    expect(host.textContent).toBe('c:/repo');
});

test('a cold timeline retains the previous one for at most the original hold', () => {
    select('cold');
    advance(399);
    expect(host.textContent).toBe('a:/repo');
    advance(1);
    expect(host.textContent).toBe('cold:/repo');
});

test('a draft supersedes a starved switch without replaying it later', () => {
    blocked = true;
    select('b');
    act(() => useSessionUIStore.setState({ currentSessionId: null, newSessionDraft: { ...original.newSessionDraft, open: true } }));
    expect(host.textContent).toBe('draft:/repo');
    blocked = false;
    advance(800);
    expect(host.textContent).toBe('draft:/repo');
});
