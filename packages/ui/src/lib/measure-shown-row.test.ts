import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { Virtualizer } from '@tanstack/react-virtual';

import { measureShownRow, shownRowsOf } from './measure-shown-row';

const domWindow = new Window();
Object.assign(globalThis, { document: domWindow.document });

/**
 * Stands in for a Virtualizer: the cache holds sizes settled while the list
 * was visible, and the estimate is what an unmeasured row would get.
 */
type ListOptions = Virtualizer<Element, Element>['options'];
type MeasuredListMembers = Pick<Virtualizer<Element, Element>, 'indexFromElement' | 'itemSizeCache' | 'options'>;

const fakeOptions = (estimate: number | undefined): ListOptions => {
  const partial: Partial<ListOptions> = {
    horizontal: false,
    getItemKey: () => 'row-key',
    estimateSize: () => estimate ?? 20,
  };
  // SAFETY: estimateSize is the only option member the measure path reads.
  return partial as ListOptions;
};

const fakeList = (input: {
  cached?: number;
  estimate?: number;
}): Virtualizer<Element, Element> => {
  const members: MeasuredListMembers = {
    indexFromElement: () => 0,
    itemSizeCache: new Map(input.cached === undefined ? [] : [['row-key', input.cached]]),
    options: fakeOptions(input.estimate),
  };
  // SAFETY: the measure path under test reads only these three members.
  return members as Virtualizer<Element, Element>;
};

const rowWithHeight = (height: number): Element => {
  const row = document.createElement('div');
  Object.defineProperty(row, 'offsetHeight', { configurable: true, value: height });
  row.setAttribute('data-index', '0');
  return row;
};

test('a shown row keeps the size the DOM reports', () => {
  const row = rowWithHeight(42);
  expect(measureShownRow(row, undefined, fakeList({}))).toBe(42);
});

test('a hidden row measuring 0 keeps its last measured size instead of collapsing', () => {
  const row = rowWithHeight(0);
  expect(measureShownRow(row, undefined, fakeList({ cached: 42 }))).toBe(42);
});

test('a hidden row never measured falls back to the estimate', () => {
  const row = rowWithHeight(0);
  expect(measureShownRow(row, undefined, fakeList({ estimate: 24 }))).toBe(24);
});

test('shownRowsOf spreads estimate and hidden-safe measurement into virtualizer options', () => {
  const options = shownRowsOf(30);
  expect(options.estimateSize()).toBe(30);
  expect(options.measureElement(rowWithHeight(0), undefined, fakeList({ cached: 55 }))).toBe(55);
  expect(options.measureElement(rowWithHeight(61), undefined, fakeList({}))).toBe(61);
});
