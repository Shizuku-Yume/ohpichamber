import { expect, spyOn, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { Message } from '@ohpichamber/agent-contract';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { I18nProvider, useI18nStore } from '@/lib/i18n';
import { getRuntimeUrlResolver, setRuntimeUrlResolver } from '@/lib/runtime-url';
import { nativeClient } from '@/sync/session-message-loader-test-fixtures';
import { SyncProvider } from '@/sync/sync-context';
import { getSyncChildStores } from '@/sync/sync-refs';

test('latest reply cache share counts prompt reads, writes and uncached input but not output', async () => {
  const win = new Window({ url: 'http://status.test' });
  const globals = {
    window: win, Window: win.Window, document: win.document, navigator: win.navigator,
    Element: win.Element, HTMLElement: win.HTMLElement, Node: win.Node, Event: win.Event,
    localStorage: win.localStorage, getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    ResizeObserver: win.ResizeObserver, IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const directory = '/cache-test';
  const sessionId = 'status-test';
  const usage = {
    input: 10, output: 800, reasoning: 500, cacheRead: 60, cacheWrite: 30, totalTokens: 900,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const reply: Message = { messageId: 'answer', role: 'assistant', createdAt: 2, sessionId, turnId: 't', parts: [], usage };
  const previousLocale = useI18nStore.getState().locale;
  const urls = getRuntimeUrlResolver();
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}));
  try {
    const { createWebAPIs } = await import('../../../../../web/src/api/index');
    const { WorkStatusPrimaryGroup } = await import('./WorkStatusPrimaryGroup');
    await act(async () => root.render(
      <RuntimeAPIContext.Provider value={createWebAPIs()}>
        <SyncProvider client={nativeClient()} directory={directory}>
          <I18nProvider>
            <WorkStatusPrimaryGroup sessionId={sessionId} directory={directory} goalRow={null} showSession showRepository={false}>
              {({ session }) => session}
            </WorkStatusPrimaryGroup>
          </I18nProvider>
        </SyncProvider>
      </RuntimeAPIContext.Provider>,
    ));
    const store = getSyncChildStores().getChild(directory);
    if (!store) throw new Error('Expected directory store');
    const publish = async (latest: Message['usage']) => act(async () => store.setState({
      message: { [sessionId]: [
        { ...reply, messageId: 'step', createdAt: 1, usage: { ...usage, input: 1000, cacheRead: 0 } },
        { ...reply, usage: latest },
      ] },
    }));
    await publish(usage);
    const row = host.querySelector<HTMLElement>('[data-slot="tooltip-trigger"]');
    expect(row?.textContent).toBe('Latest · Cache hit (reply)60.0%');
    expect(row?.tabIndex).toBe(0);
    await act(async () => row?.focus());
    expect(document.body.textContent).toContain('Cache read ÷ (Input + Cache read + Cache write)');
    await act(async () => { await useI18nStore.getState().setLocale('zh-CN'); });
    expect(row?.textContent).toBe('最新 · 缓存命中（回复）60.0%');
    expect(document.body.textContent).toContain('缓存读取 ÷ (输入 + 缓存读取 + 缓存写入)');
    await publish({ ...usage, cacheRead: 0 });
    expect(row?.textContent).toContain('0.0%');
    await publish({ ...usage, input: 0, cacheRead: 0, cacheWrite: 0 });
    expect(host.textContent).not.toContain('缓存命中');
    await publish(undefined);
    expect(host.textContent).not.toContain('缓存命中');
  } finally {
    await act(async () => root.unmount());
    await useI18nStore.getState().setLocale(previousLocale);
    setRuntimeUrlResolver(urls);
    fetch.mockRestore();
    await win.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
