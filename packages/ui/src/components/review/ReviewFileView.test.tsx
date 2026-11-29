import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import type { Root } from 'react-dom/client';

import type { ReviewThread } from '@/lib/source-control/types';
import type { ChangeRequestReview } from './useChangeRequestReview';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  sessionStorage: browser.sessionStorage,
  Element: browser.Element, HTMLElement: browser.HTMLElement, Node: browser.Node, Text: browser.Text,
  HTMLTextAreaElement: browser.HTMLTextAreaElement, HTMLAnchorElement: browser.HTMLAnchorElement,
  Event: browser.Event, CustomEvent: browser.CustomEvent, KeyboardEvent: browser.KeyboardEvent, MouseEvent: browser.MouseEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser), requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});
globalThis.fetch = Object.assign(() => new Promise<Response>(() => { }), globalThis.fetch);

const { createRoot } = await import('react-dom/client');
// The review context and cards resolve only after the happy-dom globals exist.
const { I18nProvider } = await import('@/lib/i18n');
const { ChangeRequestReviewContext } = await import('./useChangeRequestReview');
const { ReviewFileMark } = await import('./ReviewFileMark');
const { useWholeFileComment } = await import('@/components/comments/useWholeFileComment');
const { SyncProvider } = await import('@/sync/sync-context');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { useInputStore } = await import('@/sync/input-store');
const { useInlineCommentDraftStore } = await import('@/stores/useInlineCommentDraftStore');

let root: Root;
let host: HTMLDivElement;

const directory = '/repo';

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useProjectsStore.setState({ projects: [{ id: 'repo', path: directory }] });
  useSessionUIStore.setState({ currentSessionId: 'ses_parent', currentSessionDirectory: directory });
  useInputStore.setState({ composerAddress: null });
  useInlineCommentDraftStore.setState({ drafts: {} });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useInlineCommentDraftStore.setState({ drafts: {} });
  useInputStore.setState({ composerAddress: null });
});

const thread = (overrides: Partial<ReviewThread>): ReviewThread => ({
  id: 'T1', path: 'src/login.ts', side: 'new', line: null, startLine: null, resolved: false,
  canReply: true, canResolve: true,
  comments: [{ id: 'C1', body: 'A file-level note', createdAt: '2026-01-01T00:00:00Z', url: 'https://forge.example.com/c/1', author: { login: 'notedauthor' } }],
  ...overrides,
});

const review = (overrides: Partial<ChangeRequestReview>): ChangeRequestReview => ({
  state: null,
  readFailed: false,
  fileComments: true,
  canWrite: true,
  addComment: async () => true,
  updateComment: async () => true,
  deleteComment: async () => true,
  attachThread: () => undefined,
  submit: async () => true,
  discard: async () => true,
  ...overrides,
});

const WholeFileCards = () => {
  const { cards } = useWholeFileComment({ fileLabel: 'src/login.ts' });
  return <>{cards}</>;
};

const renderWholeFile = async (context: ChangeRequestReview) => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <SyncProvider directory={directory}>
          <ChangeRequestReviewContext.Provider value={context}>
            <WholeFileCards />
          </ChangeRequestReviewContext.Provider>
        </SyncProvider>
      </I18nProvider>,
    );
  });
};

const renderMark = async (context: ChangeRequestReview) => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <ChangeRequestReviewContext.Provider value={context}>
          <ReviewFileMark path="src/login.ts" />
        </ChangeRequestReviewContext.Provider>
      </I18nProvider>,
    );
  });
};

describe('the whole-file review threads of a file view', () => {
  test('a current whole-file thread renders on the file card', async () => {
    await renderWholeFile(review({
      state: { viewerIsAuthor: false, headSha: 'abc', truncated: false, draft: null, threads: [thread({ line: null })] },
    }));
    expect(host.textContent).toContain('notedauthor');
  });

  test('an outdated thread stays off the current file card', async () => {
    await renderWholeFile(review({
      state: { viewerIsAuthor: false, headSha: 'abc', truncated: false, draft: null, threads: [thread({ line: null, outdated: true })] },
    }));
    expect(host.textContent ?? '').not.toContain('notedauthor');
  });

  test('a failed read with no state warns instead of posing as an empty file', async () => {
    await renderWholeFile(review({ readFailed: true, state: null }));
    expect(host.textContent).toContain('Threads are unavailable');
  });

  test('a failed read with a cached state keeps the threads and shows no warning', async () => {
    await renderWholeFile(review({
      readFailed: true,
      state: { viewerIsAuthor: false, headSha: 'abc', truncated: false, draft: null, threads: [thread({ line: null })] },
    }));
    expect(host.textContent).toContain('notedauthor');
    expect(host.textContent ?? '').not.toContain('Threads are unavailable');
  });
});

describe('the file mark of a diff file row', () => {
  const markState = (threads: ReviewThread[]): ChangeRequestReview => review({
    state: { viewerIsAuthor: false, headSha: 'abc', truncated: false, draft: null, threads },
  });

  test('an unresolved current thread counts', async () => {
    await renderMark(markState([thread({ line: 4 })]));
    expect(host.querySelector('[role="img"]')).toBeTruthy();
  });

  test('an outdated unresolved thread does not count', async () => {
    await renderMark(markState([thread({ line: null, outdated: true })]));
    expect(host.querySelector('[role="img"]')).toBeFalsy();
  });

  test('a resolved current thread does not count', async () => {
    await renderMark(markState([thread({ line: 4, resolved: true })]));
    expect(host.querySelector('[role="img"]')).toBeFalsy();
  });

  test('a failed read with no state shows the warning icon', async () => {
    await renderMark(review({ readFailed: true, state: null }));
    const status = host.querySelector('[role="status"]');
    expect(status).toBeTruthy();
    expect(status?.getAttribute('aria-label')).toContain('Threads are unavailable');
  });

  test('a failed read with a cached state keeps counting instead of warning', async () => {
    await renderMark(review({
      readFailed: true,
      state: { viewerIsAuthor: false, headSha: 'abc', truncated: false, draft: null, threads: [thread({ line: 4 })] },
    }));
    expect(host.querySelector('[role="status"]')).toBeFalsy();
    expect(host.querySelector('[role="img"]')).toBeTruthy();
  });
});
