import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { createProjectIdFromPath } from '@/lib/projectId';

const directory = '/workspace/epub-reader';
const project = {
  id: createProjectIdFromPath(directory),
  label: 'EPUB File Reader with Markdown Annotations',
  path: directory,
  addedAt: 1,
  lastOpenedAt: 1,
};
const settings = { projects: [project], activeProjectId: project.id };

const browser = new Window({ url: 'http://localhost/' });
const previous = Object.getOwnPropertyDescriptors(globalThis);
const globals = {
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  Node: browser.Node,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  HTMLHeadingElement: browser.HTMLHeadingElement,
  HTMLSpanElement: browser.HTMLSpanElement,
  Event: browser.Event,
  localStorage: browser.localStorage,
  sessionStorage: browser.sessionStorage,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  ResizeObserver: browser.ResizeObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
};
Object.assign(globalThis, globals);
const realFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  const url = new URL(input instanceof Request ? input.url : String(input), browser.location.href);
  if (url.pathname === '/api/config/settings') return Response.json(settings);
  return Response.json({ skills: [], commands: [], items: [] });
};

// Happy-DOM globals must exist before React DOM initializes.
const { createRoot } = await import('react-dom/client');
const { CanonicalClient } = await import('@/api/canonicalClient');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { I18nProvider } = await import('@/lib/i18n');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { SyncProvider } = await import('@/sync/sync-context');
const { DraftWelcome } = await import('../column/DraftWelcome');
const { DraftProjectName } = await import('../DraftProjectName');
const { renderDraftTitle } = await import('../composer/input/ComposerDraftTitle');
const { useDraftHeading } = await import('../useDraftHeading');

const client = new CanonicalClient();
const resolveWorkspaceSpy = spyOn(client, 'resolveWorkspace').mockImplementation(() => Promise.withResolvers<never>().promise);

let host: HTMLElement;
let root: Root;

const projectsInitial = useProjectsStore.getState();
const sessionInitial = useSessionUIStore.getState();

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useProjectsStore.setState(projectsInitial, true);
  useSessionUIStore.setState(sessionInitial, true);
});

afterAll(async () => {
  resolveWorkspaceSpy.mockRestore();
  globalThis.fetch = realFetch;
  await browser.happyDOM.close();
  for (const key of Object.keys(globals)) {
    const descriptor = previous[key];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test('DraftWelcome wraps long project names and keeps punctuation attached to the last grapheme', async () => {
  useProjectsStore.setState(settings);
  useSessionUIStore.getState().openNewSessionDraft({ selectedProjectId: project.id });

  await act(async () => root.render(
    <SyncProvider client={client} directory={directory}>
      <ThemeSystemProvider>
        <I18nProvider>
          <DraftWelcome />
        </I18nProvider>
      </ThemeSystemProvider>
    </SyncProvider>,
  ));

  const heading = host.querySelector('h1');
  expect(heading).not.toBeNull();
  expect(heading?.className).toContain('w-full');
  expect(heading?.className).toContain('wrap-anywhere');
  expect(heading?.textContent).toContain(project.label);

  const morphSpan = heading?.querySelector('span');
  expect(morphSpan).not.toBeNull();
  expect(morphSpan?.className).not.toContain(' whitespace-nowrap');
  expect(morphSpan?.className).not.toContain(' overflow-hidden');
  expect(morphSpan?.className).toContain('data-[width-morphing]:whitespace-nowrap');
});

test('DraftProjectName keeps trailing punctuation with the last grapheme while words follow normally', async () => {
  await act(async () => root.render(
    <h1>
      <DraftProjectName label="SuperLongProjectName" trailingText=", bevor das Jahr endet?" />
    </h1>,
  ));

  const heading = host.querySelector('h1');
  expect(heading?.textContent).toBe('SuperLongProjectName, bevor das Jahr endet?');
  const nowrapTail = heading?.querySelector('span > span.whitespace-nowrap');
  expect(nowrapTail?.textContent).toBe('e,');
});

test('useDraftHeading returns literal {project} template when requested', async () => {
  let templateResult = '';
  let textResult = '';
  function Probe() {
    templateResult = useDraftHeading('MyProject', 'template');
    textResult = useDraftHeading('MyProject', 'text');
    return null;
  }

  await act(async () => root.render(
    <I18nProvider>
      <Probe />
    </I18nProvider>,
  ));

  expect(templateResult).toContain('{project}');
  expect(textResult).toContain('MyProject');
  expect(textResult).not.toContain('{project}');
});

test('renderDraftTitle keeps RTL isolation and trailing punctuation intact', async () => {
  await act(async () => root.render(
    <h1>{renderDraftTitle('מה בונים ב-{project}?', 'MyProject')}</h1>,
  ));
  const heading = host.querySelector('h1');
  expect(heading?.textContent).toBe('מה בונים ב-\u2068MyProject\u2069?');
  const nowrapTail = heading?.querySelector('span > span.whitespace-nowrap');
  expect(nowrapTail?.textContent).toBe('t\u2069?');
});
