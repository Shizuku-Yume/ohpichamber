import { afterAll, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const browser = new Window({ url: 'http://localhost/' });
const original = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
    window: browser, document: browser.document, Event: browser.Event,
    CustomEvent: browser.CustomEvent, navigator: browser.navigator,
    localStorage: browser.localStorage, sessionStorage: browser.sessionStorage,
    HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node,
    Text: browser.Text, customElements: browser.customElements,
    CSSStyleSheet: browser.CSSStyleSheet, SVGElement: browser.SVGElement,
    MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
    IntersectionObserver: browser.IntersectionObserver,
    requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
    cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
    getComputedStyle: browser.getComputedStyle.bind(browser),
    IS_REACT_ACT_ENVIRONMENT: true,
})) {
    original.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

const { default: ToolPartDiffPreview } = await import('./ToolPartDiffPreview');
const host = document.createElement('div');
document.body.append(host);
const root = createRoot(host);

afterAll(async () => {
    await act(() => root.unmount());
    await browser.happyDOM.close();
    for (const [name, descriptor] of original) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
    }
});

const long = 'x'.repeat(1100);
const diff = [
    '--- a/example.txt', '+++ b/example.txt', '@@ -1,2 +1,2 @@',
    '-keep old middle one tail', `-${long} old`,
    '+keep new middle two tail', `+${long} new`, '',
].join('\n');

for (const mode of ['unified', 'side-by-side'] as const) {
    test(`${mode} preview groups word edits and skips an oversized line`, async () => {
        await act(async () => {
            root.render(<ToolPartDiffPreview key={mode} diff={diff} diffViewMode={mode} />);
        });
        const shadow = host.querySelector('diffs-container')?.shadowRoot;
        if (!shadow) throw new Error('PatchDiff did not mount');
        if (!shadow.querySelector('[data-diff-span]')) {
            const painted = Promise.withResolvers<void>();
            const observer = new MutationObserver(() => {
                if (shadow.querySelector('[data-diff-span]')) painted.resolve();
            });
            observer.observe(shadow, { childList: true, subtree: true });
            try {
                await act(async () => { await painted.promise; });
            } finally {
                observer.disconnect();
            }
        }
        const spans = Array.from(shadow.querySelectorAll('[data-line] [data-diff-span]'));
        expect(spans.map((span) => span.textContent).sort()).toEqual(['new middle two', 'old middle one']);
        expect(shadow.textContent).toContain(long);
    });
}
