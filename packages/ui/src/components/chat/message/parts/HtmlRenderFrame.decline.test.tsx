import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { JsonValueSchema, type JsonValue } from '@ohpichamber/agent-contract';
import type { CanonicalToolView } from './toolView';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator,
  localStorage: browser.localStorage, sessionStorage: browser.sessionStorage,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement,
  HTMLTextAreaElement: browser.HTMLTextAreaElement, HTMLInputElement: browser.HTMLInputElement,
  HTMLButtonElement: browser.HTMLButtonElement, SVGElement: browser.SVGElement, Text: browser.Text,
  Event: browser.Event, CustomEvent: browser.CustomEvent, MessageEvent: browser.MessageEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  IntersectionObserver: browser.IntersectionObserver, DOMParser: browser.DOMParser,
  getComputedStyle: browser.getComputedStyle.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
});

const originalFetch = globalThis.fetch;
const answers: JsonValue[] = [];
let respond = async () => Response.json({ ok: true });
globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input), browser.location.origin);
  if (url.pathname !== '/api/ohpichamber/render/answer') return Response.json([]);
  const request = input instanceof Request ? input : new Request(url, init);
  answers.push(JsonValueSchema.parse(await request.json()));
  return respond();
}, originalFetch);

const React = await import('react');
const { act } = React;
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { TooltipProvider } = await import('@/components/ui/tooltip');
const { ThemeSystemContext } = await import('@/contexts/theme-system-context');
const { getDefaultTheme } = await import('@/lib/theme/themes');
const { SyncRuntimeContext } = await import('@/sync/sync-runtime-context');
const { ChildStoreManager } = await import('@/sync/child-store');
const { SessionMessageLoader } = await import('@/sync/session-message-loader');
const { nativeClient } = await import('@/sync/session-message-loader-test-fixtures');
const { getRuntimeKey } = await import('@/lib/runtime-switch');
const { useUiBlockComponent } = await import('../../uiBlocks/useUiBlockComponent');
const { KeepAlive } = await import('@/components/ui/KeepAlive');
const timing = await import('@/lib/timing/afterDelay');
const assets = await import('../../markdown/markdownImageAssets');
const { ShownPage } = await import('./HtmlRenderFrame');
await useUiBlockComponent.load();

const childStores = new ChildStoreManager();
const client = nativeClient();
const runtimeKey = getRuntimeKey();
const runtime = {
  childStores, client, runtimeKey,
  messageLoader: new SessionMessageLoader(childStores, { client, runtimeKey }),
  currentDirectory: { get: () => '/repo', subscribe: () => () => {} },
};
// SAFETY: the page and block only read currentTheme.
const theme = { currentTheme: getDefaultTheme(false) } as React.ContextType<typeof ThemeSystemContext>;
const host = document.createElement('div');
document.body.append(host);
const root = createRoot(host);
const show = (kind: 'ui' | 'html', status: 'running' | 'error' = 'running', session = 's', html = '<p>Pick one</p>') => {
  const input: CanonicalToolView['state']['input'] = kind === 'ui'
    ? { ui: 'root = Stack([Choice("scope", ["API", "UI"]), Button("Go")])', awaitAnswer: true }
    : { html, awaitAnswer: true };
  const part: CanonicalToolView = {
    sessionID: session, callID: 'c', messageID: 'm', id: 'part', tool: 'ohpichamber_render',
    call: { type: 'tool_call', partId: 'part', toolCallId: 'c', toolName: 'ohpichamber_render', input, status: 'running' },
    state: status === 'running' ? { status, input, time: { start: 0 }, metadata: {} }
      : { status, input, time: { start: 0, end: 1 }, metadata: {}, error: 'Stopped' },
    result: undefined,
  };
  return act(async () => root.render(
    <I18nProvider>
      <ThemeSystemContext.Provider value={theme}>
        <TooltipProvider>
          <SyncRuntimeContext.Provider value={runtime}>
            <KeepAlive cacheKey={session} capacity={2}>
              <ShownPage part={part} />
            </KeepAlive>
          </SyncRuntimeContext.Provider>
        </TooltipProvider>
      </ThemeSystemContext.Provider>
    </I18nProvider>,
  ));
};

afterEach(async () => {
  await act(async () => root.render(null));
  answers.length = 0;
  respond = async () => Response.json({ ok: true });
});
afterAll(async () => {
  await act(() => root.unmount());
  runtime.messageLoader.dispose();
  childStores.disposeAll();
  browser.happyDOM.abort();
  globalThis.fetch = originalFetch;
});

function button(label: string, scope: ParentNode = document) {
  const result = [...scope.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
  if (!result) throw new Error('Missing button: ' + label);
  return result;
}
const click = (label: string, scope?: ParentNode) => act(async () => button(label, scope).click());
const confirmation = () => {
  const dialog = document.querySelector('[data-slot="dialog-content"]');
  if (!dialog) throw new Error('No confirmation dialog');
  return dialog;
};
const typeNote = async (text: string) => {
  await click('Add a note');
  const note = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note"]');
  if (!note) throw new Error('Missing page note');
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(note, text);
    note.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(note.value).toBe(text);
  return note;
};
function post(frame: HTMLIFrameElement, type: 'decline' | 'decline-placed', placed?: boolean) {
  const event = new MessageEvent('message', { data: { type: 'ohpichamber:html-render:' + type, placed } });
  Object.defineProperty(event, 'source', { value: frame.contentWindow });
  window.dispatchEvent(event);
}
const showHtml = async (placed: boolean) => {
  await show('html');
  const frame = host.querySelector('iframe');
  if (!frame?.contentWindow) throw new Error('Missing HTML frame');
  await act(() => post(frame, 'decline-placed', placed));
  return frame;
};

for (const kind of ['ui', 'html'] as const) {
  test(kind + ': cancel keeps the note and focus; only one confirmed decline reaches the host', async () => {
    if (kind === 'ui') await show('ui');
    else await showHtml(false);
    const note = await typeNote('Check first');
    note.setSelectionRange(2, 6);
    button('Decline', host).focus();
    await click('Decline', host);
    expect(answers).toEqual([]);
    expect(confirmation().textContent).toContain('Check first');
    await click('Cancel', confirmation());
    expect(answers).toEqual([]);
    expect(note.value).toBe('Check first');
    expect(document.activeElement === note).toBe(true);
    expect([note.selectionStart, note.selectionEnd]).toEqual([2, 6]);
    await click('Decline', host);
    const confirm = button('Decline', confirmation());
    await act(async () => { confirm.click(); confirm.click(); });
    expect(answers).toEqual([{ sessionId: 's', callId: 'c', declined: true }]);
    expect(host.querySelector('[data-html-render-status="declined"]')).not.toBeNull();
    expect(host.querySelector('textarea')).toBeNull();
  });

  test(kind + ': whitespace needs no confirmation', async () => {
    if (kind === 'ui') await show('ui');
    else await showHtml(false);
    await typeNote('   ');
    await click('Decline', host);
    expect(document.querySelectorAll('[data-slot="dialog-content"]').length).toBe(0);
    expect(answers).toEqual([{ sessionId: 's', callId: 'c', declined: true }]);
  });
}

test('a completed page cannot be declined from a stale confirmation', async () => {
  await show('ui');
  await typeNote('Stop before launch');
  await click('Decline', host);
  await show('ui', 'error');
  await click('Decline', confirmation());
  expect(answers).toEqual([]);
});

test('an in-frame decline re-enables the button on cancel and never posts the draft', async () => {
  const frame = await showHtml(true);
  const note = await typeNote('Wait until Friday');
  const posted: JsonValue[] = [];
  Object.defineProperty(frame.contentWindow, 'postMessage', { value: (message: JsonValue) => posted.push(message) });
  await act(() => { post(frame, 'decline'); post(frame, 'decline'); });
  await click('Cancel', confirmation());
  expect(answers).toEqual([]);
  expect(note.value).toBe('Wait until Friday');
  expect(posted).toContainEqual({ type: 'ohpichamber:html-render:answer-state', waiting: true, answer: null });
  expect(JSON.stringify(posted)).not.toContain('Wait until Friday');
  await act(() => post(frame, 'decline'));
  await click('Decline', confirmation());
  expect(answers).toEqual([{ sessionId: 's', callId: 'c', declined: true }]);
});

test('an answer in flight excludes a competing decline', async () => {
  const pending = Promise.withResolvers<Response>();
  respond = () => pending.promise;
  await show('ui');
  const go = button('Go');
  const decline = button('Decline');
  await act(async () => { go.click(); decline.click(); });
  expect(answers).toEqual([{ sessionId: 's', callId: 'c', summary: 'Go', data: { button: 'Go', values: {} } }]);
  await act(async () => pending.resolve(Response.json({ ok: true })));
});

test('a failed decline releases the claim without losing the draft', async () => {
  await show('ui');
  const note = await typeNote('Try again');
  respond = async () => new Response(null, { status: 409 });
  await click('Decline', host);
  await click('Decline', confirmation());
  expect(answers).toHaveLength(1);
  const restored = host.querySelector('textarea');
  expect(restored?.value).toBe(note.value);
  expect(restored?.disabled).toBe(false);
  respond = async () => Response.json({ ok: true });
  await click('Decline', host);
  await click('Decline', confirmation());
  expect(answers).toHaveLength(2);
  expect(host.querySelector('[data-html-render-status="declined"]')).not.toBeNull();
});

test('fullscreen shares the host note and restores focus inside the open page', async () => {
  await showHtml(false);
  await typeNote('Review first');
  const fullscreen = host.querySelector<HTMLButtonElement>('button[aria-label="Open full screen"]');
  if (!fullscreen) throw new Error('Missing fullscreen button');
  await act(() => fullscreen.click());
  const page = confirmation();
  const note = page.querySelector('textarea');
  expect(note?.value).toBe('Review first');
  button('Decline', page).focus();
  await click('Decline', page);
  await click('Cancel');
  expect(answers).toEqual([]);
  expect(document.activeElement === note).toBe(true);
  await click('Answer with the note only', page);
  expect(answers).toEqual([{ sessionId: 's', callId: 'c', summary: 'Note: Review first', data: { note: 'Review first' } }]);
});

test('unrelated windows and inactive iframe messages cannot decline a page', async () => {
  const frame = await showHtml(true);
  const other = document.createElement('iframe');
  document.body.append(other);
  const activation = Object.getOwnPropertyDescriptor(navigator, 'userActivation');
  try {
    await act(() => post(other, 'decline'));
    Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { isActive: false } });
    await act(() => post(frame, 'decline'));
    expect(answers).toEqual([]);
    expect(document.querySelectorAll('[data-slot="dialog-content"]').length).toBe(0);
  } finally {
    other.remove();
    if (activation) Object.defineProperty(navigator, 'userActivation', activation);
    else Reflect.deleteProperty(navigator, 'userActivation');
  }
});

test('a retained session cannot leave a full-screen page above the next session', async () => {
  await show('html');
  const fullscreen = host.querySelector<HTMLButtonElement>('button[aria-label="Open full screen"]');
  if (!fullscreen) throw new Error('Missing fullscreen button');
  await act(() => fullscreen.click());
  expect(confirmation().querySelector('iframe')).not.toBeNull();
  await show('html', 'running', 'next');
  expect(document.querySelectorAll('[data-slot="dialog-content"]').length).toBe(0);
  expect(document.querySelectorAll('[data-slot="dialog-overlay"]').length).toBe(0);
  expect(document.documentElement.classList.contains('oc-dialog-open')).toBe(false);
  await show('html');
  expect(document.querySelectorAll('[data-slot="dialog-content"]').length).toBe(0);
  expect(fullscreen.isConnected).toBe(true);
  await act(() => fullscreen.click());
  expect(confirmation().querySelector('iframe')).not.toBeNull();
  expect(answers).toEqual([]);
});

test('a single 30 s deadline draws a page with the images ready, then remount retries the others', async () => {
  const html = '<img src="/repo/one.png"><img src="/repo/two.png">';
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
  const schedule = timing.afterDelay;
  const deadlines = new Set<() => void>();
  const timer = spyOn(timing, 'afterDelay').mockImplementation((ms, fire) => {
    if (ms !== 30_000) return schedule(ms, fire);
    deadlines.add(fire);
    return () => { deadlines.delete(fire); };
  });
  const signals: AbortSignal[] = [];
  const grant = Promise.withResolvers<Awaited<ReturnType<typeof assets.prepareLocalMarkdownImages>>>();
  const grants = spyOn(assets, 'prepareLocalMarkdownImages').mockImplementation(async ({ signal, sources, sessionId }) => {
    signals.push(signal);
    if (sessionId === 'waiting') return grant.promise;
    return new Map(sources.map((source) => [source, { status: 'ready', path: source }]));
  });
  const slow = Promise.withResolvers<string>();
  const reads = spyOn(assets, 'loadPreparedImageAsDataUrl').mockImplementation(async (image, _directory, signal) => {
    signals.push(signal);
    return image.path === '/repo/one.png' ? png : slow.promise;
  });
  try {
    await show('html', 'running', 'images', html);
    expect(host.querySelector('[data-html-render-loading]')?.textContent).toContain('Loading image');
    expect(host.querySelectorAll('button[aria-label="Open full screen"], iframe').length).toBe(0);
    expect(deadlines.size).toBe(1);
    expect(signals).toHaveLength(3);
    expect(new Set(signals).size).toBe(1);
    await act(() => { for (const fire of deadlines) fire(); });
    expect(signals[0].aborted).toBe(true);
    const frame = host.querySelector('iframe');
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    expect(frame?.srcdoc).toContain(png);
    expect(frame?.srcdoc).toContain('/repo/two.png');
    expect(host.querySelectorAll('button[aria-label="Open full screen"]').length).toBe(1);
    await act(async () => slow.resolve(png));
    expect(frame?.srcdoc).toContain('/repo/two.png');
    await act(() => root.render(null));
    await show('html', 'running', 'images', html);
    expect(reads).toHaveBeenCalledTimes(4);
    expect(host.querySelector('iframe')?.srcdoc).not.toContain('/repo/two.png');
    expect(deadlines.size).toBe(0);
    await act(() => root.render(null));
    await show('html', 'running', 'images', html);
    expect(reads).toHaveBeenCalledTimes(4);

    await act(() => root.render(null));
    await show('html', 'running', 'waiting', html);
    expect(deadlines.size).toBe(1);
    expect(host.querySelectorAll('iframe').length).toBe(0);
    await act(() => { for (const fire of deadlines) fire(); });
    expect(signals.at(-1)?.aborted).toBe(true);
    expect(host.querySelector('iframe')?.srcdoc).toContain('/repo/one.png');
    await act(async () => grant.resolve(new Map([['/repo/one.png', { status: 'ready', path: '/repo/one.png' }]])));
    expect(reads).toHaveBeenCalledTimes(4);
  } finally {
    grants.mockRestore();
    reads.mockRestore();
    timer.mockRestore();
  }
});
