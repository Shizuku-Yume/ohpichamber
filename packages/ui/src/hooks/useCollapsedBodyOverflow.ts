import * as React from 'react';

const TABBABLE_SELECTOR = 'a[href], button, input, select, textarea, summary, video[controls], audio[controls], iframe, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';
const CLIP_EPSILON = 1;

const useIsomorphicLayoutEffect = globalThis.window ? React.useLayoutEffect : React.useEffect;

const hideFromTabOrder = (root: HTMLElement, clippedBottom: number) => {
    const saved: Array<[HTMLElement, string | null]> = [];
    for (const element of root.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)) {
        if (element.getBoundingClientRect().top < clippedBottom - CLIP_EPSILON) continue;
        saved.push([element, element.getAttribute('tabindex')]);
        element.setAttribute('tabindex', '-1');
    }
    return () => {
        for (const [element, tabIndex] of saved) {
            if (tabIndex === null) element.removeAttribute('tabindex');
            else element.setAttribute('tabindex', tabIndex);
        }
    };
};

export function useCollapsedBodyOverflow(clipping: boolean) {
    const [overflowing, setOverflowing] = React.useState(true);
    const clippedRef = React.useRef<HTMLDivElement>(null);
    const contentRef = React.useRef<HTMLDivElement>(null);

    useIsomorphicLayoutEffect(() => {
        if (!clipping) return;
        const clipped = clippedRef.current;
        const content = contentRef.current;
        if (!clipped || !content) return;
        let restoreTabOrder = () => { };
        const measure = () => {
            restoreTabOrder();
            restoreTabOrder = () => { };
            const contentHeight = Math.max(clipped.scrollHeight, content.getBoundingClientRect().height);
            const overflow = contentHeight > clipped.clientHeight + 1;
            setOverflowing(overflow);
            if (overflow) restoreTabOrder = hideFromTabOrder(clipped, clipped.getBoundingClientRect().bottom);
        };
        measure();
        const Mutations = globalThis.MutationObserver;
        const mutations = Mutations ? new Mutations(measure) : null;
        mutations?.observe(content, { childList: true, subtree: true, characterData: true });
        const Resize = globalThis.ResizeObserver;
        const resizes = Resize ? new Resize(measure) : null;
        resizes?.observe(clipped);
        resizes?.observe(content);
        return () => {
            mutations?.disconnect();
            resizes?.disconnect();
            restoreTabOrder();
        };
    }, [clipping]);

    return { overflowing, clippedRef, contentRef };
}
