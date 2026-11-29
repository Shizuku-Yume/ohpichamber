import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import type { Root } from 'react-dom/client';

import type { ReviewThread } from '@/lib/source-control/types';
import type { ChangeRequestReview } from './useChangeRequestReview';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Element: browser.Element, HTMLElement: browser.HTMLElement, Node: browser.Node, Text: browser.Text,
  HTMLTextAreaElement: browser.HTMLTextAreaElement, HTMLAnchorElement: browser.HTMLAnchorElement,
  Event: browser.Event, CustomEvent: browser.CustomEvent, KeyboardEvent: browser.KeyboardEvent, MouseEvent: browser.MouseEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser), requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});
globalThis.fetch = Object.assign(() => new Promise<Response>(() => { }), globalThis.fetch);

const { createRoot } = await import('react-dom/client');

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const thread = (outdated?: boolean, resolved = false): ReviewThread => {
  const next: ReviewThread = {
    id: 'T1', path: 'src/login.ts', side: 'new', line: 12, startLine: null, resolved,
    canReply: true, canResolve: true,
    comments: [{ id: 'C1', body: 'This needs a test', createdAt: '2026-01-01T00:00:00Z', url: 'https://forge.example.com/c/1', author: { login: 'mona' } }],
  };
  if (outdated) next.outdated = true;
  return next;
};

const review = (overrides: Partial<ChangeRequestReview> = {}): ChangeRequestReview => ({
  state: null,
  readFailed: false,
  fileComments: true,
  canWrite: true,
  addComment: async () => true,
  updateComment: async () => true,
  deleteComment: async () => true,
  reply: async () => true,
  setResolved: async () => true,
  attachThread: () => undefined,
  submit: async () => true,
  discard: async () => true,
  ...overrides,
});

const { I18nProvider } = await import('@/lib/i18n');
const { ReviewThreadCard } = await import('./ReviewCards');
const { SyncProvider } = await import('@/sync/sync-context');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { useInputStore } = await import('@/sync/input-store');

const renderThread = async (next: ReviewThread, context: ChangeRequestReview) => {
  useProjectsStore.setState({ projects: [{ id: 'repo', path: '/repo' }] });
  useSessionUIStore.setState({ currentSessionId: 'ses_parent', currentSessionDirectory: '/repo' });
  useInputStore.setState({ composerAddress: null });
  await act(async () => {
    root.render(
      <I18nProvider>
        <SyncProvider directory="/repo">
          <ReviewThreadCard thread={next} review={context} excerpt={null} />
        </SyncProvider>
      </I18nProvider>,
    );
  });
};

describe('a review thread the host marks as outdated', () => {
  test('keeps the thread on screen and marks it', async () => {
    await renderThread(thread(true, true), review());
    expect(host.textContent).toContain('This needs a test');
    expect(host.textContent).toContain('Outdated');
  });

  test('a thread the host says nothing about carries no marker', async () => {
    await renderThread(thread(false, true), review());
    expect(host.textContent).toContain('This needs a test');
    expect(host.textContent).not.toContain('Outdated');
  });
});

describe('the reply and resolve actions of a thread card', () => {
  const replyButton = () => [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Write a reply'));
  const resolveButton = () => [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Resolve');

  test('a host that serves both shows them on a thread that allows them', async () => {
    await renderThread(thread(), review());
    expect(replyButton()).toBeTruthy();
    expect(resolveButton()).toBeTruthy();
  });

  test('a host without a reply route offers none, however the thread is stamped', async () => {
    await renderThread(thread(), review({ reply: undefined }));
    expect(replyButton()).toBeFalsy();
    expect(resolveButton()).toBeTruthy();
  });

  test('a host without a resolve route offers none, however the thread is stamped', async () => {
    await renderThread(thread(), review({ setResolved: undefined }));
    expect(replyButton()).toBeTruthy();
    expect(resolveButton()).toBeFalsy();
  });

  test('a host without either route offers neither', async () => {
    await renderThread(thread(), review({ reply: undefined, setResolved: undefined }));
    expect(replyButton()).toBeFalsy();
    expect(resolveButton()).toBeFalsy();
  });
});
