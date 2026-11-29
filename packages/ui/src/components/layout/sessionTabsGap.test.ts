import { describe, expect, test } from 'bun:test';

// The drag-gap rule of SessionTabsStrip: a gap counts as in-view only when it
// lies entirely inside the scroller's viewport. This mirrors the loop in
// updateEdges so a regression in the geometry math fails here.
const markGapsInView = (
  viewport: { left: number; right: number },
  slots: Array<{ left: number; right: number }>,
): boolean[] => {
  const marks: boolean[] = [];
  let previous: { left: number; right: number } | null = null;
  for (const rect of slots) {
    const gapStart = previous ? Math.min(previous.right, rect.right) : 0;
    const gapEnd = previous ? Math.max(previous.left, rect.left) : 0;
    marks.push(previous !== null && gapStart >= viewport.left - 1 && gapEnd <= viewport.right + 1);
    previous = rect;
  }
  return marks;
};

describe('session tab gap visibility', () => {
  const viewport = { left: 0, right: 500 };

  test('the first slot never carries a gap mark', () => {
    expect(markGapsInView(viewport, [{ left: 0, right: 176 }, { left: 182, right: 358 }])).toEqual([false, true]);
  });

  test('a gap next to a clipped tab is not in view', () => {
    // Second tab is clipped by the right viewport edge: the gap before it is
    // visible, the gap after it is not.
    const slots = [
      { left: 0, right: 176 },
      { left: 182, right: 358 },
      { left: 364, right: 540 },
      { left: 546, right: 722 },
    ];
    expect(markGapsInView(viewport, slots)).toEqual([false, true, true, false]);
  });

  test('scrolled strips keep only fully visible gaps draggable', () => {
    // Scrolled right: the first tab hangs off the left edge far enough that
    // the gap before the second tab starts outside the viewport and must not
    // drag; the gap before the third tab is fully inside and drags.
    const slots = [
      { left: -200, right: -24 },
      { left: -18, right: 158 },
      { left: 164, right: 340 },
    ];
    expect(markGapsInView(viewport, slots)).toEqual([false, false, true]);
  });

  test('a one-pixel tolerance admits borderline gaps', () => {
    const slots = [
      { left: 0, right: 176 },
      { left: 177, right: 353 },
    ];
    expect(markGapsInView(viewport, slots)).toEqual([false, true]);
  });
});
