import { expect, spyOn, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';
import { clearAnnouncedDevServers, setAnnouncedDevServers } from '@/lib/browser/announcedServers';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { BrowserEmptyState } from './BrowserEmptyState';

test('the server picker groups visible rows, reveals hidden ports and opens the announced path', async () => {
  const dom = new Window({ url: 'http://localhost/' });
  const globals = {
    window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    Element: dom.Element, HTMLElement: dom.HTMLElement, ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom), Node: dom.Node,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    MutationObserver: dom.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);

  const { projects } = useProjectsStore.getState();
  const { availableWorktreesByProject } = useSessionWorktreeStore.getState();
  const directory = '/fixture/feature';
  const preview = 'http://localhost:5101/app';
  const server = (port: number, directory?: string, command = 'bun') => ({
    url: `http://localhost:${port}/`, port, command, directory,
  });
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
    servers: [
      server(5100, '/fixture'), server(5101, directory, 'Chromium'), server(5102, directory),
      server(5103), server(5104, directory, 'Google Chrome H'),
    ],
  }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const opened: string[] = [];
  try {
    useProjectsStore.setState({ projects: [{ id: 'fixture', path: '/fixture', label: 'Editor' }] });
    useSessionWorktreeStore.setState({
      availableWorktreesByProject: new Map([['/fixture', [{
        path: directory, projectDirectory: '/fixture', branch: 'feature', label: 'feature', title: 'Fast launch',
      }]]]),
    });
    setAnnouncedDevServers(directory, [preview]);
    await act(async () => root.render(
      <I18nProvider>
        <BrowserEmptyState visible directory={directory} onOpen={(url) => opened.push(url)} />
      </I18nProvider>,
    ));
    const groups = [...host.querySelectorAll('section')];
    expect(groups.map((group) => group.querySelector('h3')?.textContent)).toEqual(['Fast launch', 'Editor', 'Other']);
    expect(groups[0]?.textContent).toContain('localhost:5101/app');
    expect(groups[0]?.textContent).toContain('localhost:5102');
    expect(groups[0]?.textContent).not.toContain('localhost:5104');
    expect(groups[1]?.textContent).toContain('localhost:5100');
    expect(groups[2]?.textContent).toContain('localhost:5103');
    const showHidden = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Show 1 hidden port');
    if (!showHidden) throw new Error('Missing hidden ports control');
    await act(async () => showHidden.click());
    expect(groups[0]?.textContent).toContain('localhost:5104');
    await act(async () => host.querySelector<HTMLElement>('button [title="localhost:5101/app"]')?.click());
    expect(opened).toEqual([preview]);
  } finally {
    await act(async () => root.unmount());
    clearAnnouncedDevServers(directory);
    useSessionWorktreeStore.setState({ availableWorktreesByProject });
    useProjectsStore.setState({ projects });
    fetch.mockRestore();
    await dom.happyDOM.close();
    for (const key of Object.keys(globals)) {
      const descriptor = descriptors[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
