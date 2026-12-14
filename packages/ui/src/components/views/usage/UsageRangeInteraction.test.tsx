import { expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import type { UsageStats } from '@ohpichamber/agent-contract';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, Event: browser.Event, KeyboardEvent: browser.KeyboardEvent, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement, HTMLInputElement: browser.HTMLInputElement,
  ResizeObserver: browser.ResizeObserver, MutationObserver: browser.MutationObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser), cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
});
// Directory/settings stores initialize alongside the report.
const originalFetch = globalThis.fetch;
globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => (
  Response.json(String(input).includes('/api/fs/home') ? { home: '/fixture' } : {})
), originalFetch);
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { canonicalClient } = await import('@/api/canonicalClient');
const { UsageStatsReport } = await import('./UsageStatsView');
const { useUsageStatsStore } = await import('./usageStatsStore');

const report: UsageStats = {
  range: { from: new Date(2025, 2, 1).getTime(), to: new Date(2025, 2, 4).getTime() },
  sessions: 1, subagents: 0, prompts: 1, steps: 1,
  tokens: { input: 2, output: 3, reasoning: null, cacheRead: 0, cacheWrite: 0, total: 5 },
  dailyTokens: [{ date: '2025-03-01', total: 5 }, { date: '2025-03-03', total: null }],
  cost: 0, tools: { mode: 'none' }, activeDays: 1, streak: 1, activity: [], providers: [], models: [], partial: false,
};

test('custom dates apply as a pair; editing and exploring the series never trigger per-day reads', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const stats = spyOn(canonicalClient, 'getUsageStats').mockResolvedValue(report);
  const click = async (label: string) => {
    const button = Array.from(host.querySelectorAll('button')).find((item) => item.textContent === label);
    if (!button) throw new Error('Missing action: ' + label);
    await act(async () => button.click());
  };
  const choose = async (index: number, value: string) => {
    const field = host.querySelectorAll<HTMLInputElement>('input[type=date]')[index];
    const set = Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  try {
    await act(async () => root.render(<I18nProvider><UsageStatsReport /></I18nProvider>));
    expect(stats).toHaveBeenCalledTimes(1);
    await click('Custom');
    await choose(0, '2025-03-01');
    await choose(1, '2025-02-28');
    expect(host.querySelector<HTMLButtonElement>('form button[type=submit]')?.disabled).toBe(true);
    await choose(1, '2025-03-03');
    expect(stats).toHaveBeenCalledTimes(1);
    await click('Apply');
    expect(stats.mock.calls[1][0]).toMatchObject(report.range);
    const chart = host.querySelector<HTMLElement>('[role=slider]');
    if (!chart) throw new Error('Missing daily token chart');
    expect(chart.getAttribute('aria-valuetext')?.endsWith('· —')).toBe(true);
    for (const value of ['0', '5']) {
      await act(async () => { chart.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' })); });
      expect(chart.getAttribute('aria-valuetext')?.endsWith('· ' + value)).toBe(true);
    }
    await click('30 days');
    await click('Custom');
    expect(host.querySelector<HTMLInputElement>('input[type=date]')?.value).toBe('2025-03-01');
    await click('Cancel');
    expect(stats).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    stats.mockRestore();
    globalThis.fetch = originalFetch;
    useUsageStatsStore.getState().reset();
  }
});
