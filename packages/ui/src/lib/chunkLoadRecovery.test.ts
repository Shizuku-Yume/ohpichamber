import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { importWithChunkRecovery, lazyWithChunkRecovery, subscribePartLoadFailed, usePartLoadFailedNotice } from './chunkLoadRecovery';
import { LOCALE_STORAGE_KEY } from './i18n/runtime';

const missingChunk = () => new Error('Failed to fetch dynamically imported module: /assets/old.js');

describe('chunk recovery', () => {
  let dom: Window;
  let reloads: number;
  let descriptors: Map<string, PropertyDescriptor | undefined>;
  let unsubscribe: (() => void) | undefined;

  beforeEach(() => {
    dom = new Window({ url: 'http://localhost/' });
    reloads = 0;
    dom.location.reload = () => { reloads += 1; };
    const globals = {
      window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
      Element: dom.Element, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true,
    };
    descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    Object.assign(globalThis, globals);
  });

  afterEach(async () => {
    unsubscribe?.();
    unsubscribe = undefined;
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await dom.happyDOM.close();
  });

  test('retries the import, preserves the error, and reloads only on explicit action', async () => {
    const failure = missingChunk();
    const actions: Array<{ label: string; onClick: () => void }> = [];
    unsubscribe = subscribePartLoadFailed('en', (_title, action) => actions.push(action));
    let attempts = 0;
    const result = importWithChunkRecovery(async () => {
      attempts++;
      throw failure;
    });
    expect(await result.catch((error: Error) => error)).toBe(failure);
    expect(attempts).toBe(2);
    expect(actions).toHaveLength(1);
    expect(actions[0].label).toBe('Reload');
    expect(reloads).toBe(0);
    actions[0].onClick();
    expect(reloads).toBe(1);
  });

  test('no notice for unrelated failures, detached imports or a successful retry', async () => {
    const failure = new Error('Invalid component');
    let notices = 0;
    unsubscribe = subscribePartLoadFailed('en', () => { notices++; });
    await expect(importWithChunkRecovery(async () => { throw failure; })).rejects.toEqual(failure);
    await expect(importWithChunkRecovery(async () => { throw missingChunk(); },
      { retries: 0, reloadOnFailure: false })).rejects.toThrow('Failed to fetch');
    let tries = 0;
    expect(await importWithChunkRecovery(async () => {
      if (tries++ === 0) throw missingChunk();
      return 'loaded';
    })).toBe('loaded');
    expect(notices).toBe(0);
    expect(reloads).toBe(0);
  });

  test('the startup fallback is localized, deduplicated, and leaves existing page content alone', async () => {
    dom.localStorage.setItem(LOCALE_STORAGE_KEY, JSON.stringify({ locale: 'zh-CN' }));
    const host = document.createElement('div');
    host.id = 'root';
    const draft = document.createElement('textarea');
    draft.value = 'Unsaved';
    host.append(draft);
    document.body.append(host);
    for (let i = 0; i < 2; i++) {
      await expect(importWithChunkRecovery(async () => { throw missingChunk(); }, { retries: 0 })).rejects.toThrow();
    }
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
    const button = document.querySelector('button');
    expect(button?.textContent).toBe('重新加载');
    expect(host.firstChild).toBe(draft);
    expect(draft.value).toBe('Unsaved');
    expect(reloads).toBe(0);
    button?.click();
    expect(reloads).toBe(1);
  });

  test('a late-mounted toaster adopts the startup notice and unsubscribes on unmount', async () => {
    const fail = () => importWithChunkRecovery(async () => { throw missingChunk(); }, { retries: 0 });
    await expect(fail()).rejects.toThrow();
    const root = createRoot(document.createElement('div'));
    const notices: string[] = [];
    const Harness = () => {
      usePartLoadFailedNotice('zh-CN', (_title, action) => notices.push(action.label));
      return null;
    };
    await act(async () => root.render(React.createElement(Harness)));
    expect(document.querySelector('[role="status"]')).toBeNull();
    expect(notices).toEqual(['重新加载']);
    await act(async () => root.unmount());
    await expect(fail()).rejects.toThrow();
    expect(notices).toHaveLength(1);
    expect(document.querySelector('[role="status"]')).not.toBeNull();
    expect(reloads).toBe(0);
  });

  test('a missing lazy view keeps its neighbors mounted', async () => {
    const noticed = Promise.withResolvers<void>();
    unsubscribe = subscribePartLoadFailed('en', () => noticed.resolve());
    const Part = lazyWithChunkRecovery(async (): Promise<{ default: React.FC }> => {
      throw missingChunk();
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(
        React.createElement('main', null,
          React.createElement('textarea', { defaultValue: 'Before' }),
          React.createElement(React.Suspense, { fallback: 'Loading' }, React.createElement(Part)),
        ),
      ));
      const draft = host.querySelector('textarea');
      if (!draft) throw new Error('Missing draft');
      draft.value = 'Unsaved';
      await act(async () => { await noticed.promise; });
      expect(host.querySelector('textarea')).toBe(draft);
      expect(draft.value).toBe('Unsaved');
      expect(host.textContent).not.toContain('Loading');
      expect(reloads).toBe(0);
    } finally {
      await act(async () => root.unmount());
    }
  });
});
