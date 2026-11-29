import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { Window } from 'happy-dom';

import type { ScheduledTask } from '@/lib/scheduledTasksApi';

const dom = new Window({ url: 'http://localhost/' });
const originals = new Map<string, PropertyDescriptor | undefined>();
const originalFetch = globalThis.fetch;

const baseTask = (overrides: { state: Partial<ScheduledTask['state']> } & Partial<Omit<ScheduledTask, 'state'>>): ScheduledTask => {
  const { state: stateOverrides, ...rest } = overrides;
  return {
    id: 'task-1',
    name: 'Nightly build',
    enabled: true,
    schedule: { kind: 'once', date: '2026-12-01', time: '09:00' },
    execution: { prompt: 'build it' },
    ...rest,
    state: {
      createdAt: 1,
      updatedAt: 1,
      ...stateOverrides,
    },
  };
};

beforeAll(() => {
  const globals = {
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    location: dom.location,
    localStorage: dom.localStorage,
    sessionStorage: dom.sessionStorage,
    Element: dom.Element,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    Node: dom.Node,
    Event: dom.Event,
    CustomEvent: dom.CustomEvent,
    KeyboardEvent: dom.KeyboardEvent,
    MouseEvent: dom.MouseEvent,
    PointerEvent: dom.PointerEvent,
    MutationObserver: dom.MutationObserver,
    ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  dom.close();
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const renderView = async (tasks: ScheduledTask[]) => {
  const { createRoot } = await import('react-dom/client');
  const { ScheduledTasksView } = await import('./ScheduledTasksDialog');
  const { I18nProvider } = await import('@/lib/i18n');
  const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
  const { useProjectsStore } = await import('@/stores/useProjectsStore');
  const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
  const { SyncProvider } = await import('@/sync/sync-context');

  // SAFETY: the stub preserves the fetch signature; afterAll restores globalThis.fetch.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.includes('scheduled-tasks')) {
      return Response.json({ tasks });
    }
    return new Promise<Response>(() => undefined);
  }) as typeof fetch;

  useProjectsStore.setState({
    projects: [{ id: 'proj-1', path: '/offline-share/project' }],
    activeProjectId: 'proj-1',
  });
  useDirectoryStore.setState({ homeDirectory: '/home/tester' });

  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(
    <SyncProvider directory="">
      <I18nProvider>
        <ThemeSystemProvider>
          <ScheduledTasksView layout="page" onLeave={() => { }} />
        </ThemeSystemProvider>
      </I18nProvider>
    </SyncProvider>,
  ));
  for (let attempt = 0; attempt < 100 && !container.textContent?.includes('Nightly build'); attempt++) await act(async () => {});
  return { root, container };
};

describe('ScheduledTasksView waiting-for-folder display', () => {
  test('a once-task waiting for its folder shows the queued status, not never, with a warning note', async () => {
    const task = baseTask({
      state: {
        lastStatus: 'queued',
        waitingForFolder: 1780000000000,
        lastError: 'The folder does not answer: /offline-share/project. Its drive or network share may be offline.',
      },
    });
    const { root, container } = await renderView([task]);
    try {
      const text = container.textContent ?? '';
      expect(text).toContain('Queued');
      expect(text).not.toContain('never');
      expect(text).toContain('Waiting for the project folder');
      expect(text).not.toContain('The folder does not answer');
      const note = container.querySelector('[class*="typography-micro"][style*="warning"]');
      expect(note).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });

  test('a failed task keeps its raw error in error tone', async () => {
    const task = baseTask({
      state: {
        lastStatus: 'error',
        lastRunAt: 1780000000000,
        lastError: 'The agent exploded.',
      },
    });
    const { root, container } = await renderView([task]);
    try {
      const text = container.textContent ?? '';
      expect(text).toContain('The agent exploded.');
      expect(text).not.toContain('Waiting for the project folder');
      const note = container.querySelector('[class*="typography-micro"][style*="status-error"]');
      expect(note).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });
});
