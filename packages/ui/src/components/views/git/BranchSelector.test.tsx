import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';

for (const action of ['create', 'rename']) {
  test(`branch ${action} keeps IME input, cancels with Escape and submits once while busy`, async () => {
    const dom = new Window({ url: 'http://localhost/' });
    const originals = new Map<string, PropertyDescriptor | undefined>();
    for (const [name, value] of Object.entries({
      window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
      Element: dom.Element, HTMLElement: dom.HTMLElement, HTMLInputElement: dom.HTMLInputElement,
      Node: dom.Node, Event: dom.Event, KeyboardEvent: dom.KeyboardEvent, MouseEvent: dom.MouseEvent,
      MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
      getComputedStyle: dom.getComputedStyle.bind(dom), requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
      cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
    })) {
      originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    }
    const { createRoot } = await import('react-dom/client');
    const { I18nProvider } = await import('@/lib/i18n');
    const { BranchSelector } = await import('./BranchSelector');
    const { WorktreeBranchDisplay } = await import('./WorktreeBranchDisplay');
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const pending = Promise.withResolvers<void>();
    const saves: string[][] = [];
    const save = (...names: string[]) => {
      saves.push(names);
      return pending.promise;
    };
    const creating = action === 'create';
    const field = () => document.querySelector<HTMLInputElement>(`input[aria-label="${creating ? 'New branch name' : 'Branch name'}"]`);
    const open = () => act(async () => {
      const trigger = document.querySelector<HTMLElement>(creating ? '[cmdk-item]' : 'button[aria-label="Rename branch"]');
      if (!trigger) throw new Error('Missing branch editor trigger');
      trigger.click();
    });
    const press = (key: string, isComposing = false) => act(async () => {
      field()?.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true }));
    });
    try {
      await act(async () => root.render(
        <I18nProvider>
          {creating ? (
            <BranchSelector currentBranch={null} localBranches={[]} remoteBranches={[]} directory="/repo"
              onCheckout={() => { throw new Error('Unexpected checkout'); }} onCreate={save} />
          ) : <WorktreeBranchDisplay currentBranch="main" onRename={save} />}
        </I18nProvider>,
      ));
      if (creating) await act(async () => host.querySelector('button')?.click());
      await open();
      await press('Escape');
      expect(field()).toBeNull();
      await open();
      const input = field();
      const confirm = document.querySelector<HTMLButtonElement>(`button[aria-label="${creating ? 'Create' : 'Save branch name'}"]`);
      const cancel = document.querySelector<HTMLButtonElement>(`button[aria-label="${creating ? 'Cancel' : 'Cancel branch rename'}"]`);
      if (!input || !confirm || !cancel) throw new Error('Missing branch editor controls');
      expect(input.value).toBe(creating ? '' : 'main');
      expect(confirm.type).toBe(creating ? 'button' : 'submit');
      expect(cancel.type).toBe('button');
      const type = (value: string) => act(async () => {
        Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await type(' / ');
      expect(confirm.disabled).toBe(true);
      await type('feature/测试 分支');
      expect(confirm.disabled).toBe(false);
      await press('Enter', true);
      await press('Escape', true);
      expect(saves).toEqual([]);
      expect(field()?.value).toBe('feature/测试 分支');
      await press('Enter');
      expect(confirm.disabled).toBe(true);
      expect(cancel.disabled).toBe(true);
      await press('Enter');
      await press('Escape');
      expect(field()?.readOnly).toBe(true);
      expect(saves).toEqual([creating ? ['feature/测试-分支'] : ['main', 'feature/测试-分支']]);
      await act(async () => pending.resolve());
      expect(field()).toBeNull();
    } finally {
      await act(async () => root.unmount());
      await dom.happyDOM.close();
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  });
}
