import { act } from 'react';
import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { WalkthroughReview } from './useWalkthroughReview';
import type { WalkthroughTarget } from '@/lib/walkthrough/types';

const installDom = () => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const globals = {
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    location: dom.location,
    localStorage: dom.localStorage,
    Element: dom.Element,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    Node: dom.Node,
    customElements: dom.customElements,
    CSSStyleSheet: dom.CSSStyleSheet,
    Event: dom.Event,
    CustomEvent: dom.CustomEvent,
    KeyboardEvent: dom.KeyboardEvent,
    MouseEvent: dom.MouseEvent,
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
  return () => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    dom.close();
    // DOM globals must exist before React/UI modules evaluate.
  };
};

test('WalkthroughBlocker distinguishes provider overflow refusal from pre-send size limits', async () => {
  const restoreDom = installDom();
  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { WalkthroughBlocker } = await import('./WalkthroughBlocker');

  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const model = { providerID: 'anthropic', modelID: 'claude-haiku-4-5', source: 'config' };

  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <WalkthroughBlocker
            reason="context-too-small"
            model={model}
            onRetry={() => { }}
            onModelSaved={() => { }}
          />
        </I18nProvider>,
      );
    });
    expect(container.textContent).toContain('anthropic/claude-haiku-4-5 refused this diff because it is too long.');
    expect(container.textContent).not.toContain('0K');

    await act(async () => {
      root.render(
        <I18nProvider>
          <WalkthroughBlocker
            reason="context-too-small"
            model={model}
            requiredChars={120_000}
            availableChars={80_000}
            onRetry={() => { }}
            onModelSaved={() => { }}
          />
        </I18nProvider>,
      );
    });
    expect(container.textContent).toContain('anthropic/claude-haiku-4-5 fits about 80K characters and this diff needs about 120K.');
  } finally {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    restoreDom();
  }
});

test('useWalkthroughReview drops readiness sizes on provider refusal and clears selected model on switchToSavedModel', async () => {
  const restoreDom = installDom();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => {
    return Response.json({
      source: { kind: 'working-tree', scope: 'all' },
      walkthrough: null,
      // DOM globals and fetch must exist before store/UI modules evaluate.
      hunks: [],
      hunkCount: 0,
      generating: false,
      readiness: { ready: true, hunkCount: 1, fileCount: 1 },
    });
  }, originalFetch);

  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { useWalkthroughStore } = await import('@/stores/useWalkthroughStore');
  const { getRuntimeKey } = await import('@/lib/runtime-switch');
  const { useWalkthroughReview } = await import('./useWalkthroughReview');

  const directory = '/repo-c28-test';
  const target: WalkthroughTarget = { source: { kind: 'working-tree', scope: 'all' } };
  const storeKey = JSON.stringify([getRuntimeKey(), directory, 'working-tree:all']);
  const model = { providerID: 'anthropic', modelID: 'claude-haiku-4-5', source: 'config' };

  useWalkthroughStore.getState().reset();
  useWalkthroughStore.getState().selectModel(directory, target, 'anthropic/claude-haiku-4-5');
  useWalkthroughStore.setState((state) => ({
    entries: {
      ...state.entries,
      [storeKey]: {
        status: 'error',
        stage: null,
        result: null,
        readiness: {
          ready: true,
          model,
          requiredChars: 42_000,
          availableChars: 100_000,
          hunkCount: 1,
          fileCount: 1,
        },
        error: {
          message: 'refused',
          code: 'context-too-small',
          model,
        },
      },
    },
  }));

  let latestReview: WalkthroughReview | undefined;
  const Harness = () => {
    latestReview = useWalkthroughReview({
      directory,
      target,
      visible: false,
      needsSourceSelection: false,
      revision: '1',
    });
    return null;
  };

  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <Harness />
        </I18nProvider>,
      );
    });
    expect(latestReview?.blocked).toEqual({
      reason: 'context-too-small',
      model,
      requiredChars: undefined,
      availableChars: undefined,
    });

    await act(async () => {
      latestReview?.switchToSavedModel();
    });
    expect(useWalkthroughStore.getState().getSelectedModel(directory, target)).toBeUndefined();
  } finally {
    useWalkthroughStore.getState().reset();
    await act(async () => {
      root.unmount();
    });
    container.remove();
    globalThis.fetch = originalFetch;
    restoreDom();
  }
});
