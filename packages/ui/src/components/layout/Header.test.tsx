import { expect, test } from 'bun:test';
import { act } from 'react';
import { Window } from 'happy-dom';

test('the header keeps the session rename shortcut, focus, Escape and work status toggle', async () => {
  const browser = new Window({ url: 'http://localhost/' });
  const project = { id: 'project', path: '/fixture' };
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
    Element: browser.Element, HTMLElement: browser.HTMLElement, HTMLInputElement: browser.HTMLInputElement,
    customElements: browser.customElements, CSSStyleSheet: browser.CSSStyleSheet, Range: browser.Range,
    Node: browser.Node, Document: browser.Document, DocumentFragment: browser.DocumentFragment,
    SVGElement: browser.SVGElement, ShadowRoot: browser.ShadowRoot,
    Event: browser.Event, KeyboardEvent: browser.KeyboardEvent, CustomEvent: browser.CustomEvent,
    MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
    getComputedStyle: browser.getComputedStyle.bind(browser),
    requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
    cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), browser.location.href);
      if (pathname === '/api/fs/home') return Response.json({ home: '/home' });
      if (pathname === '/api/config/settings') return Response.json({ projects: [project] });
      return Response.json({});
    },
  })) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }

  try {
    const { createRoot } = await import('react-dom/client');
    const { I18nProvider } = await import('@/lib/i18n');
    const { RuntimeAPIProvider } = await import('@/contexts/RuntimeAPIProvider');
    const { createWebAPIs } = await import('../../../../web/src/api');
    const { SyncProvider } = await import('@/sync/sync-context');
    const { shortcutRegistry } = await import('@/lib/shortcuts');
    const { useUIStore } = await import('@/stores/useUIStore');
    const { useProjectsStore } = await import('@/stores/useProjectsStore');
    const { useSessionUIStore } = await import('@/sync/session-ui-store');
    const { useGlobalSessionsStore } = await import('@/stores/useGlobalSessionsStore');
    const { Header } = await import('./Header');

    const ui = useUIStore.getState();
    const projects = useProjectsStore.getState();
    const sessionUI = useSessionUIStore.getState();
    const globalSessions = useGlobalSessionsStore.getState();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        useProjectsStore.setState({ projects: [project] });
        useUIStore.setState({
          isSidebarOpen: true, sessionTabsEnabled: false, workStatusPanelEnabled: true,
          workStatusPanelFits: false, workStatusOverlayOpen: false,
        });
        useSessionUIStore.setState({
          currentSessionId: 'session', currentSessionDirectory: project.path,
          newSessionDraft: { ...sessionUI.newSessionDraft, open: false },
        });
        useGlobalSessionsStore.setState({ activeSessions: [{
          sessionId: 'session', projectId: project.id, workspaceId: project.path, displayPath: project.path,
          rootSessionId: 'session', title: 'Session title', createdAt: 1, updatedAt: 1, epoch: 'epoch-1',
          headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' },
          metadata: null, metadataRevision: '0', archiveRevision: '0',
        }] });
      });
      await act(async () => root.render(
        <RuntimeAPIProvider apis={createWebAPIs()}>
          <I18nProvider>
            <SyncProvider directory={project.path}><Header /></SyncProvider>
          </I18nProvider>
        </RuntimeAPIProvider>,
      ));
      expect(host.querySelector('header')?.textContent).toContain('Session title');
      await act(async () => { expect(shortcutRegistry.invoke('rename_current_session')).toBe(true); });
      const input = host.querySelector<HTMLInputElement>('form[data-session-rename-form="header"] input');
      if (!input) throw new Error('Session title input missing');
      expect(input.value).toBe('Session title');
      expect(document.activeElement).toBe(input);
      const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      await act(async () => { input.dispatchEvent(escape); });
      expect(escape.defaultPrevented).toBe(true);
      expect(host.querySelector('form[data-session-rename-form="header"]')).toBeNull();
      expect(host.querySelector('header')?.textContent).toContain('Session title');

      const toggle = host.querySelector<HTMLButtonElement>('button[data-work-status-toggle]');
      if (!toggle) throw new Error('Work status toggle missing');
      expect(toggle.getAttribute('aria-pressed')).toBe('false');
      await act(async () => toggle.click());
      expect(toggle.getAttribute('aria-pressed')).toBe('true');
      expect(useUIStore.getState().workStatusOverlayOpen).toBe(true);
    } finally {
      await act(async () => root.unmount());
      useUIStore.setState(ui, true);
      useProjectsStore.setState(projects, true);
      useSessionUIStore.setState(sessionUI, true);
      useGlobalSessionsStore.setState(globalSessions, true);
    }
    expect(shortcutRegistry.get('rename_current_session')).toBeUndefined();
  } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    await browser.happyDOM.close();
  }
});
