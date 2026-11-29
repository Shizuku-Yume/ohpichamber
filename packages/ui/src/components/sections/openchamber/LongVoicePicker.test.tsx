import { act } from 'react';
import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

// Harness mirrors NewWorktreeBranchPicker.desktop.behavior.test.tsx: happy-dom
// globals go in before React and the dropdown implementation load, because
// both capture them at import time.
type ListEndCallback = (entries: Array<{ isIntersecting: boolean }>) => void;
const listEndObservers = new Set<ListEndCallback>();
class FakeIntersectionObserver {
  constructor(private readonly callback: ListEndCallback) { }
  observe() { listEndObservers.add(this.callback); }
  disconnect() { listEndObservers.delete(this.callback); }
}
const revealListEnd = () => {
  for (const callback of [...listEndObservers]) callback([{ isIntersecting: true }]);
};

const openPicker = async (
  run: (picked: string[]) => Promise<void>,
  voices: readonly string[],
) => {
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
    Event: dom.Event,
    KeyboardEvent: dom.KeyboardEvent,
    MouseEvent: dom.MouseEvent,
    PointerEvent: dom.PointerEvent,
    MutationObserver: dom.MutationObserver,
    ResizeObserver: dom.ResizeObserver,
    IntersectionObserver: FakeIntersectionObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  // Dynamic imports: React, the i18n provider and the dropdown implementation
  // capture DOM globals at module load, so they must load after the harness
  // installs happy-dom — same pattern as the branch-picker behavior test.
  const { createRoot } = await import('react-dom/client');
  const { LongVoicePicker } = await import('./LongVoicePicker');
  const { I18nProvider } = await import('@/lib/i18n');
  const React = await import('react');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const picked: string[] = [];
  try {
    await act(async () => root.render(
      React.createElement(I18nProvider, null,
        React.createElement(LongVoicePicker, {
          voices,
          value: null,
          onPick: (id: string) => picked.push(id),
          onPickCustom: () => picked.push('custom'),
        })),
    ));
    const trigger = container.querySelector<HTMLButtonElement>('button');
    if (!trigger) throw new Error('Missing picker trigger');

    // The menu opens on the pointer sequence, not a bare click.
    await act(async () => {
      const pointerInit: PointerEventInit = { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse' };
      const mouseInit: MouseEventInit = { bubbles: true, cancelable: true, button: 0 };
      trigger.dispatchEvent(new window.PointerEvent('pointerdown', pointerInit));
      trigger.dispatchEvent(new window.MouseEvent('mousedown', mouseInit));
      trigger.dispatchEvent(new window.PointerEvent('pointerup', pointerInit));
      trigger.dispatchEvent(new window.MouseEvent('mouseup', mouseInit));
      trigger.dispatchEvent(new window.MouseEvent('click', mouseInit));
    });

    await run(picked);
  } finally {
    await act(async () => root.unmount());
    await dom.happyDOM.abort();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
};

const voiceItems = () => [...document.querySelectorAll('[cmdk-item]')]
  .map((element) => element.textContent ?? '')
  .filter((text) => text.startsWith('voice_'));

const typeSearch = async (value: string) => {
  const search = document.querySelector<HTMLInputElement>('input[data-slot="command-input"]');
  if (!search) throw new Error('Missing voice search input');
  await act(async () => {
    // React controlled inputs track the value through the native setter; a
    // direct assignment is invisible to the change handler.
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(search, value);
    search.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
};

const manyVoices = Array.from({ length: 130 }, (_, index) => `voice_${String(index).padStart(3, '0')}`);

describe('LongVoicePicker', () => {
  test('a long list mounts the first batch and grows when its end intersects', async () => {
    await openPicker(async () => {
      expect(voiceItems()).toHaveLength(50);
      expect(voiceItems()).toContain('voice_000');
      expect(voiceItems()).not.toContain('voice_050');
      await act(async () => revealListEnd());
      expect(voiceItems()).toHaveLength(100);
      expect(voiceItems()).toContain('voice_050');
    }, manyVoices);
  });

  test('the search field filters the list down to matching voices', async () => {
    await openPicker(async () => {
      await typeSearch('voice_12');
      const matches = voiceItems();
      expect(matches.length).toBeGreaterThan(0);
      expect(matches.every((text) => text.includes('voice_12'))).toBe(true);
      expect(matches).toContain('voice_120');
    }, manyVoices);
  });

  test('a query with no match says so instead of listing everything', async () => {
    await openPicker(async () => {
      await typeSearch('no-such-voice');
      expect(voiceItems()).toHaveLength(0);
      const { dict } = await import('@/lib/i18n/messages/en');
      expect(document.body.textContent).toContain(dict['settings.voice.page.voiceList.noMatches']);
    }, manyVoices);
  });

  test('picking a voice reports it', async () => {
    await openPicker(async (picked) => {
      const item = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')]
        .find((element) => element.textContent === 'voice_003');
      expect(item).toBeDefined();
      await act(async () => item?.click());
      expect(picked).toEqual(['voice_003']);
    }, manyVoices);
  });
});
