import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
// The module under test is imported inside each test (never statically) so its
// evaluation always happens after the happy-dom window is installed as globalThis.window.

type IntervalRecord = {
  callback: () => void;
  delay: number | undefined;
  id: number;
  cleared: boolean;
};

let dom: Window;
let intervals: IntervalRecord[];
let nextIntervalId: number;
let restoreTimers: () => void;
let restoreFetch: () => void;
let restoreFocus: () => void;
let viewPosts: string[];
let focused: boolean;
const originals = new Map<string, PropertyDescriptor | undefined>();

const liveIntervals = (delay: number): IntervalRecord[] => intervals.filter((record) => !record.cleared && record.delay === delay);

const fireInterval = (record: IntervalRecord): void => {
  if (!record.cleared) record.callback();
};

const drainMicrotasks = async (): Promise<void> => {
  for (let index = 0; index < 50; index += 1) await Promise.resolve();
};

const setVisibility = (value: 'visible' | 'hidden'): void => {
  Object.defineProperty(dom.document, 'visibilityState', { value, configurable: true });
};

beforeEach(() => {
  focused = true;
  viewPosts = [];
  intervals = [];
  nextIntervalId = 1;
  dom = new Window({ url: 'http://localhost' });
  dom.document.write('<!doctype html><html><body></body></html>');
  for (const [name, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    localStorage: dom.localStorage,
    Event: dom.Event,
    HTMLElement: dom.HTMLElement,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }

  // SAFETY: happy-dom types setInterval as returning NodeJS.Timeout while the DOM
  // contract is a numeric handle; the mock never runs a real timer and the handle
  // is only an opaque key matching the same mock's clearInterval.
  const setIntervalSpy = spyOn(dom, 'setInterval').mockImplementation(((callback: () => void, delay?: number) => {
    const record: IntervalRecord = { callback, delay, id: nextIntervalId, cleared: false };
    nextIntervalId += 1;
    intervals.push(record);
    return record.id;
  }) as typeof setInterval);
  // SAFETY: same happy-dom/NodeJS.Timeout mismatch as the setInterval mock above;
  // lookup by the opaque id the paired mock issued is the whole contract.
  const clearIntervalSpy = spyOn(dom, 'clearInterval').mockImplementation(((id?: number) => {
    const record = intervals.find((entry) => entry.id === id);
    if (record) record.cleared = true;
  }) as typeof clearInterval);
  restoreTimers = () => {
    setIntervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  };

  const hasFocusSpy = spyOn(dom.document, 'hasFocus').mockImplementation(() => focused);
  restoreFocus = () => hasFocusSpy.mockRestore();

  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (init?.method === 'POST' && /\/api\/sessions\/[^/]+\/view/.test(url)) {
      const match = url.match(/\/api\/sessions\/([^/]+)\/view/);
      if (match) viewPosts.push(decodeURIComponent(match[1]));
    }
    return new Promise<Response>(() => { });
  });
  restoreFetch = () => fetchSpy.mockRestore();
});

afterEach(async () => {
  restoreTimers();
  restoreFocus();
  restoreFetch();
  await dom.happyDOM.close();
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  originals.clear();
});

test('marks every registered chat viewed through one shared interval while attentive', async () => {
  const { registerViewedChat, VIEWED_CHAT_TICK_MS } = await import('../viewedChatTicker');
  const releaseA = registerViewedChat('/repo', 'sess-1');
  const releaseB = registerViewedChat('/repo', 'sess-2');
  try {
    await drainMicrotasks();
    expect(viewPosts).toEqual(['sess-1', 'sess-2']);
    expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(1);
    viewPosts.length = 0;
    fireInterval(liveIntervals(VIEWED_CHAT_TICK_MS)[0]);
    await drainMicrotasks();
    expect(viewPosts).toEqual(['sess-1', 'sess-2']);
  } finally {
    releaseA();
    releaseB();
  }
});

test('stops the ticker entirely while the window is blurred and resumes on focus', async () => {
  const { registerViewedChat, VIEWED_CHAT_TICK_MS } = await import('../viewedChatTicker');
  const release = registerViewedChat('/repo', 'sess-1');
  try {
    await drainMicrotasks();
    expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(1);
    focused = false;
    dom.window.dispatchEvent(new dom.Event('blur'));
    expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(0);
    await drainMicrotasks();
    viewPosts.length = 0;
    focused = true;
    dom.window.dispatchEvent(new dom.Event('focus'));
    expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(1);
    await drainMicrotasks();
    expect(viewPosts).toEqual(['sess-1']);
    viewPosts.length = 0;
    fireInterval(liveIntervals(VIEWED_CHAT_TICK_MS)[0]);
    await drainMicrotasks();
    expect(viewPosts).toEqual(['sess-1']);
  } finally {
    release();
  }
});

test('creates no interval at all when registering while blurred', async () => {
  focused = false;
  const { registerViewedChat, VIEWED_CHAT_TICK_MS } = await import('../viewedChatTicker');
  const release = registerViewedChat('/repo', 'sess-1');
  try {
    await drainMicrotasks();
    expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(0);
    expect(viewPosts).toEqual([]);
    focused = true;
    dom.window.dispatchEvent(new dom.Event('focus'));
    expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(1);
    await drainMicrotasks();
    expect(viewPosts).toEqual(['sess-1']);
  } finally {
    release();
  }
});

test('stops the ticker when the document hides and resumes on visibilitychange', async () => {
  const { registerViewedChat, VIEWED_CHAT_TICK_MS } = await import('../viewedChatTicker');
  const release = registerViewedChat('/repo', 'sess-1');
  try {
    await drainMicrotasks();
    expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(1);
    setVisibility('hidden');
    dom.document.dispatchEvent(new dom.Event('visibilitychange'));
    expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(0);
    setVisibility('visible');
    await drainMicrotasks();
    viewPosts.length = 0;
    dom.document.dispatchEvent(new dom.Event('visibilitychange'));
    expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(1);
    await drainMicrotasks();
    expect(viewPosts).toEqual(['sess-1']);
  } finally {
    release();
  }
});

test('keeps the lease for a duplicated registration until the last release', async () => {
  const { registerViewedChat, VIEWED_CHAT_TICK_MS } = await import('../viewedChatTicker');
  const releaseFirst = registerViewedChat('/repo', 'sess-1');
  const releaseSecond = registerViewedChat('/repo', 'sess-1');
  releaseFirst();
  try {
    await drainMicrotasks();
    expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(1);
    viewPosts.length = 0;
    fireInterval(liveIntervals(VIEWED_CHAT_TICK_MS)[0]);
    await drainMicrotasks();
    expect(viewPosts).toEqual(['sess-1']);
  } finally {
    releaseSecond();
  }
  expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(0);
});

test('clears the ticker once the final registration releases', async () => {
  const { registerViewedChat, VIEWED_CHAT_TICK_MS } = await import('../viewedChatTicker');
  const release = registerViewedChat('/repo', 'sess-1');
  expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(1);
  await drainMicrotasks();
  release();
  expect(liveIntervals(VIEWED_CHAT_TICK_MS).length).toBe(0);
  viewPosts.length = 0;
  focused = true;
  dom.window.dispatchEvent(new dom.Event('focus'));
  await drainMicrotasks();
  expect(viewPosts).toEqual([]);
});
