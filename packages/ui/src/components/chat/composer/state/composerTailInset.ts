
/**
 * Gap between the last transcript row and the resting composer's top edge,
 * on top of the status row reserve. Generous on purpose: the recap note and
 * the rows docked above the composer (context chips, linked references, the
 * queue) land in this band, and a follow glide that trails the live edge
 * should still leave the last line clear of the glass.
 */
export const FLOATING_COMPOSER_GAP_PX = 80;
/**
 * How far the composer grows above its resting height before it pushes the
 * transcript. The visible band at rest is the gap plus the last turn's own
 * bottom padding (about 104px); this leaves about 16px of it above the glass.
 * The recap hint hides while the composer is grown, so nothing else needs
 * the band.
 */
const FLOATING_COMPOSER_GROWTH_ALLOWANCE_PX = 88;
const FLOATING_COMPOSER_DEFAULT_HEIGHT = 128;
export const FLOATING_COMPOSER_DEFAULT_TAIL_INSET_PX = FLOATING_COMPOSER_DEFAULT_HEIGHT + FLOATING_COMPOSER_GAP_PX;

const restingHeights = new WeakMap<HTMLElement, number>();
const persistentHeights = new WeakMap<HTMLElement, number>();

export const resolveComposerTailInset = (restingHeight: number, height: number): number => Math.max(
    restingHeight + FLOATING_COMPOSER_GAP_PX,
    height + FLOATING_COMPOSER_GAP_PX - FLOATING_COMPOSER_GROWTH_ALLOWANCE_PX,
);

export const recordComposerSlotHeight = (column: HTMLElement, height: number, composer = true, persistentHeight = 0) => {
    const previous = restingHeights.get(column);
    if (!composer) {
        if (previous === undefined) return { tailInset: FLOATING_COMPOSER_DEFAULT_TAIL_INSET_PX, grown: false };
        const effectiveResting = previous + persistentHeight;
        return { tailInset: resolveComposerTailInset(effectiveResting, height), grown: height > effectiveResting };
    }
    const bareHeight = height - persistentHeight;
    const resting = bareHeight > 0 ? Math.min(previous ?? bareHeight, bareHeight) : previous;
    if (resting === undefined) {
        return { tailInset: FLOATING_COMPOSER_DEFAULT_TAIL_INSET_PX, grown: false };
    }
    restingHeights.set(column, resting);
    persistentHeights.set(column, persistentHeight);
    const effectiveResting = resting + persistentHeight;
    return { tailInset: resolveComposerTailInset(effectiveResting, height), grown: height > effectiveResting };
};

export const forgetComposerSlot = (column: HTMLElement): void => {
    restingHeights.delete(column);
    persistentHeights.delete(column);
};

export const composerTailInsetFor = (column: HTMLElement, height: number): number => {
    const resting = restingHeights.get(column);
    const effectiveResting = resting === undefined ? height : resting + (persistentHeights.get(column) ?? 0);
    return resolveComposerTailInset(Math.min(effectiveResting, height), height);
};
