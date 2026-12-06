import { describe, expect, test } from 'bun:test';

import { orderMobileWorkspaceTabs, shownMobileWorkspaceTabs, stripMobileWorkspaceTabs, withReceivedPagesTab } from './mobileWorkspaceTabs';

describe('mobile workspace tabs', () => {
  test('the native app adds the browser before Project knowledge, also to an order saved without it', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { Capacitor: { isNativePlatform: () => true }, location: { protocol: 'https:' } },
    });
    try {
      expect(orderMobileWorkspaceTabs([])).toEqual(['status', 'changes', 'files', 'terminal', 'preview', 'notes']);
      expect(orderMobileWorkspaceTabs(['notes', 'status', 'changes', 'files', 'terminal'])).toEqual(['preview', 'notes', 'status', 'changes', 'files', 'terminal']);
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'window', descriptor);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });

  test('hosted mobile never offers the browser and drops it from a saved order', () => {
    expect(orderMobileWorkspaceTabs(['preview', 'files'])).toEqual(['status', 'changes', 'files', 'terminal', 'notes']);
  });

  test('a saved order keeps its tabs and places tabs it does not name where they go by default', () => {
    expect(orderMobileWorkspaceTabs(['terminal', 'gone', 'changes', 'terminal'])).toEqual(['status', 'files', 'terminal', 'changes', 'notes']);
    expect(orderMobileWorkspaceTabs([])).toEqual(['status', 'changes', 'files', 'terminal', 'notes']);
  });

  test('an order saved before Status existed gets it first and loses the MCP tab', () => {
    expect(orderMobileWorkspaceTabs(['mcp', 'files', 'changes', 'terminal', 'notes'])).toEqual(['status', 'files', 'changes', 'terminal', 'notes']);
  });

  test('hidden tabs leave the strip, but never all of them', () => {
    expect(shownMobileWorkspaceTabs(['files'], ['changes', 'mcp'])).toEqual(['status', 'files', 'terminal', 'notes']);
    expect(shownMobileWorkspaceTabs([], ['status', 'changes', 'files', 'terminal', 'notes'])).toEqual(['status', 'changes', 'files', 'terminal', 'notes']);
  });

  test('a hidden tab something opened stays in the strip, in its place, while it is open', () => {
    expect(stripMobileWorkspaceTabs([], ['files', 'terminal'], 'files')).toEqual(['status', 'changes', 'files', 'notes']);
    expect(stripMobileWorkspaceTabs([], ['files', 'terminal'], 'notes')).toEqual(['status', 'changes', 'notes']);
  });

});

describe('the shared pages tab', () => {
  test('sits right after Status wherever the user put Status, and first without it', () => {
    expect(withReceivedPagesTab(['changes', 'status', 'files'])).toEqual(['changes', 'status', 'pages', 'files']);
    expect(withReceivedPagesTab(['status', 'changes'])).toEqual(['status', 'pages', 'changes']);
    expect(withReceivedPagesTab(['changes', 'files'])).toEqual(['pages', 'changes', 'files']);
    expect(withReceivedPagesTab(['changes', 'pages', 'status'])).toEqual(['changes', 'status', 'pages']);
  });
});
