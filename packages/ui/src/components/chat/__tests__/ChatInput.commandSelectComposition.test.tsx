import { afterAll, expect, spyOn, test } from 'bun:test';
import { plugin } from 'bun';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import type { RuntimeAPIs } from '@/lib/api/types';

// #7000 upstream / C94 port: a mobile keyboard that composes the typed slash
// word is still composing when a command row's touch pick runs. The controlled
// writeback skips every write during composition, so the pick must go into the
// editor directly.
const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  localStorage: browser.localStorage,
  sessionStorage: browser.sessionStorage,
  ...Object.fromEntries(([
    'Window', 'Node', 'Text', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLFormElement', 'Range', 'Selection', 'DocumentFragment', 'Event', 'KeyboardEvent', 'CompositionEvent',
    'MouseEvent', 'PointerEvent', 'FocusEvent', 'InputEvent', 'CustomEvent', 'MutationObserver',
    'ResizeObserver', 'IntersectionObserver', 'HTMLDivElement', 'HTMLSpanElement',
    'SVGElement', 'ShadowRoot', 'CSSStyleSheet', 'DOMParser',
  ] satisfies (keyof Window)[]).map((name) => [name, browser[name]])),
  matchMedia: browser.matchMedia.bind(browser),
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  customElements: browser.customElements,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const DIRECTORY = '/composition-fixture';
spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
  const path = new URL(input instanceof Request ? input.url : input.toString(), 'http://localhost/').pathname;
  if (path.endsWith('/location')) {
    return Response.json({ directory: DIRECTORY, project: { id: 'project', directory: DIRECTORY, canonical: DIRECTORY } });
  }
  if (path === '/api/agent/v1/workspaces/resolve') return Response.json({ workspaceId: 'workspace', projectId: 'project', name: 'Workspace' });
  if (path === '/api/agent/v1/workspaces/workspace/commands') return Response.json({
    workspaceId: 'workspace', revision: '0',
    commands: [{
      commandId: 'command_summary', name: 'summary', description: 'Summarize this session', content: 'Summarize',
      scope: 'workspace', source: 'project', editable: false,
    }],
    builtinCommands: [],
  });
  if (path === '/api/agent/v1/workspaces/workspace/skills/catalog') return Response.json({ workspaceId: 'workspace', skills: [] });
  if (path === '/api/config/settings') return Response.json({ projects: [{ path: DIRECTORY, label: 'Workspace' }], activeProjectId: 'project' });
  if (path.endsWith('/event')) return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
  return Response.json({});
});

plugin({
  name: 'composer-composition-vite-modules',
  setup(build) {
    build.onLoad({ filter: /useProviderLogo\.ts$/ }, ({ path }) => {
      const directory = resolve(dirname(path), '../assets/provider-logos');
      const logos = Object.fromEntries(readdirSync(directory).filter((name) => name.endsWith('.svg')).map((name) => [
        `../assets/provider-logos/${name}`, pathToFileURL(resolve(directory, name)).href,
      ]));
      return { contents: readFileSync(path, 'utf8').replace(/import\.meta\.glob<string>\([\s\S]*?\);/, `${JSON.stringify(logos)};`), loader: 'ts' };
    });
  },
});

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { EditorView } = await import('@codemirror/view');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { ChatInput } = await import('../ChatInput');
const { SyncProvider } = await import('@/sync/sync-context');
const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { useCommandsStore } = await import('@/stores/useCommandsStore');

// SAFETY: no runtime API method is invoked for this surface.
const runtimeAPIs = { runtime: { platform: 'web', isDesktop: false }, sourceControl: {} } as RuntimeAPIs;

const settle = async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  await act(async () => { await promise; });
};

test('a command tapped while the keyboard still composes the typed word replaces it', async () => {
  localStorage.removeItem('openchamber.chatDrafts.v2');
  useDirectoryStore.setState({ currentDirectory: DIRECTORY });
  useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null });
  useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: DIRECTORY });
  const summaryCommand = {
    commandId: 'command_summary', name: 'summary', description: 'Summarize this session', content: 'Summarize',
    scope: 'workspace' as const, source: 'project' as const, editable: false,
  };
  useCommandsStore.setState({
    catalogsByDirectory: {
      [DIRECTORY]: { workspaceId: 'workspace', revision: '1', commands: [summaryCommand], builtinCommands: [] },
    },
    commandsByDirectory: { [DIRECTORY]: [summaryCommand] },
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
        root.render(
          <RuntimeAPIContext.Provider value={runtimeAPIs}>
            <ThemeSystemProvider>
              <I18nProvider>
                <SyncProvider directory={DIRECTORY}>
                  <ChatInput />
                </SyncProvider>
              </I18nProvider>
            </ThemeSystemProvider>
          </RuntimeAPIContext.Provider>,
        );
      });
      for (let index = 0; index < 50 && useProjectsStore.getState().projects.length === 0; index += 1) {
        await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
      }
      const content = container.querySelector<HTMLElement>('.cm-content');
      const view = content ? EditorView.findFromDOM(content) : null;
      if (!view) throw new Error('The composer editor did not mount');

      const type = async (text: string) => {
        await act(async () => {
          view.dispatch({ changes: { from: view.state.doc.length, insert: text }, userEvent: 'input.type' });
        });
      };
      await type('/summ');
      const rows = () => [...container.querySelectorAll<HTMLElement>('div')]
        .filter((el) => el.className.includes('cursor-pointer') && el.textContent?.includes('/'));
      for (let index = 0; index < 30 && rows().length === 0; index += 1) {
        await settle();
      }
      const row = rows().find((option) => option.textContent?.includes('/summary'));
      if (!row) throw new Error('No /summary autocomplete row; catalog did not load');

      // Mid-IME composition: the keyboard is still composing the typed word.
      view.focus();
      await act(async () => view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
      expect(view.compositionStarted).toBe(true);

      for (const name of ['pointerdown', 'pointerup']) {
        await act(async () => row.dispatchEvent(new PointerEvent(name, { pointerType: 'touch', bubbles: true, cancelable: true })));
      }
      await settle();
      await settle();
      expect(view.state.doc.toString()).toBe('/summary ');
      expect(view.state.selection.main.head).toBe('/summary '.length);

      await act(async () => view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
      await settle();
      await type('arg');
      expect(view.state.doc.toString()).toBe('/summary arg');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}, 30_000);

afterAll(() => {
  browser.close();
});
