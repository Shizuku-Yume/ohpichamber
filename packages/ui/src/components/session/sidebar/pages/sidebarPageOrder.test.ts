import { describe, expect, test } from 'bun:test';
import { nextSidebarPageOrder, orderSidebarPages } from './sidebarPageOrder';

const pages = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (list: readonly { id: string }[]) => list.map((page) => page.id);

describe('orderSidebarPages', () => {
  test('lists the pages in the stored order', () => {
    expect(ids(orderSidebarPages(pages('overview', 'archive', 'stats', 'integrations'), ['integrations', 'stats', 'overview', 'archive'])))
      .toEqual(['integrations', 'stats', 'overview', 'archive']);
  });

  test('a page the stored order does not name appears after the page it follows by default', () => {
    const available = pages('overview', 'source-board', 'archive', 'stats', 'integrations');
    expect(ids(orderSidebarPages(available, ['archive', 'stats', 'overview'])))
      .toEqual(['archive', 'stats', 'integrations', 'overview', 'source-board']);
    expect(ids(orderSidebarPages(pages('new-first', 'archive'), ['archive']))).toEqual(['new-first', 'archive']);
  });

  test('a stored page this surface lacks takes no place', () => {
    expect(ids(orderSidebarPages(pages('archive', 'stats'), ['removed-page', 'stats', 'overview', 'archive']))).toEqual(['stats', 'archive']);
  });
});

describe('nextSidebarPageOrder', () => {
  test('keeps pages this surface lacks after the page they followed', () => {
    expect(nextSidebarPageOrder(['stats', 'archive'], ['overview', 'archive', 'removed-elsewhere', 'stats']))
      .toEqual(['overview', 'stats', 'archive', 'removed-elsewhere']);
  });

  test('stores the arrangement as it is when nothing was stored', () => {
    expect(nextSidebarPageOrder(['stats', 'archive'], [])).toEqual(['stats', 'archive']);
  });
});
